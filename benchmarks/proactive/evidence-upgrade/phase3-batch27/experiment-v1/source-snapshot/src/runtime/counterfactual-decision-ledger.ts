import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { tabularPolicy, type Episode, type DiscretePolicy } from '../core/off-policy-evaluation.js';

export interface CounterfactualDecisionInput {
  nodeId: string;
  taskType: string;
  chosenModel: string;
  /** null means the routing path did not expose its actual candidate set. */
  candidates: string[] | null;
  policyVersion: string;
  context: Record<string, unknown>;
  predictions: Record<string, number | null>;
  behaviorProbabilities: Record<string, number> | null;
  budget: { tokens: number | null; cost: number | null; wallClockMs: number | null };
}
export interface CounterfactualDecisionReceipt extends CounterfactualDecisionInput { id: string; at: number }
export interface AttemptCosts {
  tokens: number | null; money: number | null; actionMs: number | null; waitingMs: number | null; reasoningMs: number | null;
  knownTokens?: number;
}
export type OutcomeEvidenceKind = 'tool-completed' | 'tool-failed' | 'capability-failure' | 'infrastructure-failure' | 'outcome-unknown' | 'not-executed';
export interface DecisionOutcomeInput {
  nodeId:string;modelId:string;quality:number;success:boolean;costs?:AttemptCosts;
  evidenceKind?:OutcomeEvidenceKind;failureMode?:'auth'|'network'|'timeout'|'integrity'|'quality';
}
export interface DecisionOutcomeRecord {
  at: number; sequence: number; taskType: string; nodeId: string; chosenModel: string; outcome: 0 | 1 | null; quality: number;
  costs?:AttemptCosts;
  failureMode?:DecisionOutcomeInput['failureMode'];
  arms: Array<{ modelId: string; estimatedProb: number | null; wilsonLower: number; samples: number; chosen: boolean }>;
  chosenPropensity: number | null;
  decision?: CounterfactualDecisionReceipt;
  /** Node completion/quality is not independent verification of a business goal. */
  evidenceKind: OutcomeEvidenceKind;
}
export interface CounterfactualSnapshot {
  version: 1; sequence: number; pending: CounterfactualDecisionReceipt[]; consumed: string[]; records: DecisionOutcomeRecord[];
  outbox?:DecisionOutcomeRecord[];
  policyOutbox?:DecisionOutcomeRecord[];
  unknownReported?:string[];
}
const evidenceKinds:OutcomeEvidenceKind[]=['tool-completed','tool-failed','capability-failure','infrastructure-failure','outcome-unknown','not-executed'];
const unresolved=(kind:OutcomeEvidenceKind)=>kind==='outcome-unknown'||kind==='not-executed';
function validateCosts(costs:AttemptCosts|undefined){if(!costs)return;for(const key of ['tokens','money','actionMs','waitingMs','reasoningMs'] as const){const v=costs[key];if(v!==null && (typeof v!=='number'||!Number.isFinite(v)||v<0))throw new Error('invalid actual cost');}if(costs.knownTokens!==undefined&&(!Number.isFinite(costs.knownTokens)||costs.knownTokens<0))throw new Error('invalid known token cost');}
function text(v: unknown): asserts v is string { if (typeof v !== 'string' || !v || v.length > 2048) throw new Error('invalid decision identifier'); }
function probability(v: unknown): asserts v is number { if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) throw new Error('invalid decision probability'); }
function jsonCopy<T>(input:T,maxNodes=100000):T {
  let count=0;
  const visit=(v:unknown,depth:number):unknown=>{
    if(depth>64 || ++count>maxNodes)throw new Error('decision data too large');
    if(v===null || typeof v==='string' || typeof v==='boolean')return v;
    if(typeof v==='number' && Number.isFinite(v))return v;
    if(Array.isArray(v))return Array.from(v,x=>visit(x,depth+1));
    if(typeof v!=='object' || (Object.getPrototypeOf(v)!==Object.prototype && Object.getPrototypeOf(v)!==null))throw new Error('decision requires plain JSON');
    const out:Record<string,unknown>={};
    for(const [key,d] of Object.entries(Object.getOwnPropertyDescriptors(v))) {
      if(['__proto__','prototype','constructor'].includes(key) || !('value' in d))throw new Error('unsafe decision field');
      out[key]=visit(d.value,depth+1);
    }
    return out;
  };
  return visit(input,0) as T;
}
function validate(input: CounterfactualDecisionInput): void {
  for (const id of [input.nodeId,input.taskType,input.chosenModel,input.policyVersion]) text(id);
  if (input.candidates !== null) {
    if (!Array.isArray(input.candidates) || input.candidates.length === 0 || input.candidates.length > 4096 || new Set(input.candidates).size !== input.candidates.length || !input.candidates.includes(input.chosenModel)) throw new Error('invalid decision candidates');
    input.candidates.forEach(text);
  }
  if (!input.context || Array.isArray(input.context) || !input.predictions || !input.budget) throw new Error('missing decision fields');
  for (const [id,p] of Object.entries(input.predictions)) { text(id); if (p !== null) probability(p); if (input.candidates && !input.candidates.includes(id)) throw new Error('prediction outside candidate set'); }
  if (input.behaviorProbabilities !== null) {
    const ps = input.behaviorProbabilities;
    if (!input.candidates || Object.keys(ps).length !== input.candidates.length || input.candidates.some(id => !Object.hasOwn(ps,id))) throw new Error('incomplete behavior distribution');
    Object.values(ps).forEach(probability);
    if (Math.abs(Object.values(ps).reduce((s,p)=>s+p,0)-1)>1e-12 || !(ps[input.chosenModel]>0)) throw new Error('invalid behavior distribution');
  }
  for (const k of ['tokens','cost','wallClockMs'] as const) { const v=input.budget[k]; if (v!==null && (typeof v!=='number' || !Number.isFinite(v) || v<0)) throw new Error('invalid decision budget'); }
}
/** Host-owned ledger: a receipt must be captured before dispatch. Results reference
 * it by ID; neither prediction nor propensity is read from mutable learning state. */
export class CounterfactualDecisionLedger {
  private pending = new Map<string,CounterfactualDecisionReceipt>();
  private consumed = new Set<string>();
  private records: DecisionOutcomeRecord[] = [];
  private sequence = 0;
  private outbox=new Map<number,DecisionOutcomeRecord>();
  private policyOutbox=new Map<number,DecisionOutcomeRecord>();
  private unknownReported=new Set<string>();
  private draining=false;
  constructor(private readonly options: { clock?:()=>number; maxEntries?:number; deliveryEnabled?:boolean; policyDeliveryEnabled?:boolean; persistPath?:string; persist?:(snapshot:CounterfactualSnapshot)=>void } = {}) {
    if(options.maxEntries!==undefined && (!Number.isSafeInteger(options.maxEntries)||options.maxEntries<1))throw new Error('invalid decision capacity');
    if(options.persistPath && fs.existsSync(options.persistPath)) {
      if(fs.statSync(options.persistPath).size>16*1024*1024)throw new Error('decision snapshot too large');
      this.restore(JSON.parse(fs.readFileSync(options.persistPath,'utf8')));
    }
  }
  capture(input: CounterfactualDecisionInput): CounterfactualDecisionReceipt {
    // Copy before dispatch; the caller cannot rewrite historical predictions.
    const copy = jsonCopy(input); validate(copy);
    if (JSON.stringify(copy).length > 1024*1024) throw new Error('decision too large');
    if (this.pending.size >= 100000) throw new Error('too many unsettled decisions');
    const receipt={...copy,id:`decision.${randomUUID()}`,at:this.now()};
    this.pending.set(receipt.id,receipt);
    try { this.persist(); } catch(e) { this.pending.delete(receipt.id); throw e; }
    return structuredClone(receipt);
  }
  settle(taskType:string,node:DecisionOutcomeInput,receiptId?:string): void {
    text(taskType);text(node.nodeId);text(node.modelId);probability(node.quality);
    if(typeof node.success!=='boolean')throw new Error('invalid outcome');
    const evidenceKind=node.evidenceKind??(node.success?'tool-completed':'tool-failed');
    if(!evidenceKinds.includes(evidenceKind))throw new Error('invalid outcome evidence kind');
    validateCosts(node.costs);
    if (receiptId && this.consumed.has(receiptId)) { this.persist(); return; }
    if(receiptId&&unresolved(evidenceKind)&&this.unknownReported.has(receiptId)){this.persist();return;}
    const decision=receiptId ? this.pending.get(receiptId) : undefined;
    if (receiptId && (!decision || decision.nodeId!==node.nodeId || decision.chosenModel!==node.modelId || decision.taskType!==taskType)) throw new Error('outcome does not match original decision');
    const record:DecisionOutcomeRecord={ at:this.now(),sequence:++this.sequence,taskType,nodeId:node.nodeId,chosenModel:node.modelId,
      outcome:unresolved(evidenceKind)?null:node.success?1:0, quality:node.quality, evidenceKind,
      ...(node.costs?{costs:structuredClone(node.costs)}:{}),...(node.failureMode?{failureMode:node.failureMode}:{}),
      arms:decision ? (decision.candidates ?? [decision.chosenModel]).map(modelId=>({modelId,estimatedProb:decision.predictions[modelId] ?? null,wilsonLower:0,samples:0,chosen:modelId===node.modelId})) : [],
      chosenPropensity:decision?.behaviorProbabilities?.[node.modelId] ?? null, ...(decision?{decision:structuredClone(decision)}:{}) };
    this.records.push(record); if (this.records.length>(this.options.maxEntries ?? 256)) this.records.shift();
    if (receiptId) {
      if(unresolved(evidenceKind))this.unknownReported.add(receiptId);
      else {this.pending.delete(receiptId);this.consumed.add(receiptId);}
      if(this.options.deliveryEnabled!==false)this.outbox.set(record.sequence,structuredClone(record));
      if(this.options.policyDeliveryEnabled===true)this.policyOutbox.set(record.sequence,structuredClone(record));
    }
    this.persist();
  }
  /** Durable result -> synchronous idempotent consumer -> durable acknowledgement.
   * A crash at either boundary leaves the unacknowledged record replayable. */
  drain(consumer:(record:DecisionOutcomeRecord)=>void,limit=256):number {
    return this.drainQueue(this.outbox,consumer,limit);
  }
  drainPolicy(consumer:(record:DecisionOutcomeRecord)=>void,limit=256):number {
    return this.drainQueue(this.policyOutbox,consumer,limit);
  }
  private drainQueue(queue:Map<number,DecisionOutcomeRecord>,consumer:(record:DecisionOutcomeRecord)=>void,limit:number):number {
    if(this.draining)throw new Error('learning delivery already active');
    if(!Number.isSafeInteger(limit)||limit<1)throw new Error('invalid delivery limit');
    if(queue.size===0)return 0;
    this.persist();this.draining=true;let delivered=0;
    try{
      for(const record of [...queue.values()].sort((a,b)=>a.sequence-b.sequence).slice(0,limit)){
        const result=consumer(structuredClone(record)) as unknown;
        if(result&&typeof result==='object'&&'then' in result){void Promise.resolve(result).catch(()=>undefined);throw new Error('learning consumer must acknowledge synchronously');}
        queue.delete(record.sequence);
        try{this.persist();}catch(e){queue.set(record.sequence,record);throw e;}
        delivered++;
      }
      return delivered;
    }finally{this.draining=false;}
  }
  list(limit=32):DecisionOutcomeRecord[] { return limit<=0?[]:structuredClone(this.records.slice(-limit).reverse()); }
  hasOutcome(receiptId:string):boolean { return this.consumed.has(receiptId)||this.unknownReported.has(receiptId); }
  after(cursor:number,limit=256) {
    if(!Number.isSafeInteger(cursor)||cursor<0||!Number.isSafeInteger(limit)||limit<1)throw new Error('invalid event cursor');
    const first=this.records[0]?.sequence ?? this.sequence+1;
    return { gap:cursor<first-1, events:structuredClone(this.records.filter(r=>r.sequence>cursor).slice(0,limit)), latest:this.sequence };
  }
  status():{identifiable:false;dataReady:boolean;reason:string} {
    if (!this.records.length) return {identifiable:false,dataReady:false,reason:'no-outcomes'};
    if(this.records.some(r=>r.outcome===null))return {identifiable:false,dataReady:false,reason:'unresolved-outcome'};
    if (this.records.some(r=>!r.decision)) return {identifiable:false,dataReady:false,reason:'missing-decision-receipt'};
    if (this.records.some(r=>!r.decision!.candidates || !r.decision!.behaviorProbabilities)) return {identifiable:false,dataReady:false,reason:'unknown-behavior-probabilities'};
    return {identifiable:false,dataReady:true,reason:'candidate-support-ESS-return-bounds-not-assessed; tool-completion-only; goal-value-not-verified'};
  }
  dataset():{episodes:Episode[];behavior:DiscretePolicy;armIndexByModel:Record<string,number>;contexts:Record<number,Record<string,unknown>>;rewardMetric:{unit:string;verifiedGoal:false}}|undefined {
    if (!this.status().dataReady) return undefined;
    const ids=[...new Set(this.records.flatMap(r=>r.decision!.candidates!))].sort();
    const armIndexByModel=Object.fromEntries(ids.map((id,i)=>[id,i]));
    const contexts:Record<number,Record<string,unknown>>={}, rows:number[][]=[];
    const episodes=this.records.map((record,i)=>{
      const d=record.decision!, s=2*i, probs=ids.map(id=>d.behaviorProbabilities![id] ?? 0);
      rows.push(probs,[...probs]); contexts[s]=structuredClone(d.context);
      return {states:[s,s+1],actions:[armIndexByModel[record.chosenModel]],rewards:[record.outcome as number]};
    });
    return {episodes,behavior:tabularPolicy(rows),armIndexByModel,contexts,rewardMetric:{unit:'completed-node',verifiedGoal:false}};
  }
  snapshot():CounterfactualSnapshot { return structuredClone({version:1,sequence:this.sequence,pending:[...this.pending.values()],consumed:[...this.consumed],records:this.records,outbox:[...this.outbox.values()],policyOutbox:[...this.policyOutbox.values()],unknownReported:[...this.unknownReported]}); }
  restore(snapshot:CounterfactualSnapshot):void {
    // A full backlog is larger than one decision. The same byte limit applies
    // on write and restore; the per-decision node cap cannot truncate history.
    const s=jsonCopy(snapshot,8*1024*1024), ids=new Map<string,CounterfactualDecisionReceipt>();
    if(Buffer.byteLength(JSON.stringify(s))>16*1024*1024)throw new Error('decision snapshot too large');
    if(s.version!==1 || !Number.isSafeInteger(s.sequence) || s.sequence<0 || !Array.isArray(s.pending) || !Array.isArray(s.consumed) || !Array.isArray(s.records)) throw new Error('invalid decision snapshot');
    const receipt=(d:CounterfactualDecisionReceipt)=>{validate(d); text(d.id); if(!Number.isSafeInteger(d.at)||d.at<0)throw new Error('invalid decision time');};
    for(const d of s.pending){receipt(d); if(ids.has(d.id))throw new Error('duplicate receipt'); ids.set(d.id,d);}
    const consumed=new Set(s.consumed); if(consumed.size!==s.consumed.length)throw new Error('duplicate consumed receipt');
    for(const id of consumed){text(id);if(ids.has(id))throw new Error('receipt both pending and consumed');}
    if(s.outbox!==undefined&&!Array.isArray(s.outbox) || s.policyOutbox!==undefined&&!Array.isArray(s.policyOutbox) || s.unknownReported!==undefined&&!Array.isArray(s.unknownReported))throw new Error('invalid delivery snapshot');
    const unknownReported=new Set(s.unknownReported??[]);
    if(unknownReported.size!==(s.unknownReported??[]).length)throw new Error('duplicate unknown receipt');
    for(const id of unknownReported){text(id);if(!ids.has(id)&&!consumed.has(id))throw new Error('unknown result without receipt');}
    for(const r of [...s.outbox??[],...s.policyOutbox??[]])if(!r.decision)throw new Error('delivery without original decision');
    const merged=new Map<number,DecisionOutcomeRecord>();
    for(const record of [...s.records,...(s.outbox??[]),...(s.policyOutbox??[])]){const prior=merged.get(record.sequence);if(prior&&JSON.stringify(prior)!==JSON.stringify(record))throw new Error('delivery differs from original outcome');merged.set(record.sequence,record);}
    let seq=0;const terminal=new Set<string>();
    for(const r of [...merged.values()].sort((a,b)=>a.sequence-b.sequence)){
      if(!Number.isSafeInteger(r.sequence)||r.sequence<=seq||r.sequence>s.sequence || ![0,1,null].includes(r.outcome)) throw new Error('invalid outcome sequence'); seq=r.sequence;
      text(r.nodeId);text(r.taskType);text(r.chosenModel);probability(r.quality);
      if(!Number.isSafeInteger(r.at)||r.at<0||!evidenceKinds.includes(r.evidenceKind)||unresolved(r.evidenceKind)!==(r.outcome===null))throw new Error('invalid outcome evidence');
      validateCosts(r.costs);
      if(r.decision){
        receipt(r.decision);const prior=ids.get(r.decision.id);
        if(r.outcome===null&&!unknownReported.has(r.decision.id))throw new Error('unknown outcome missing durable index');
        if((prior&&JSON.stringify(prior)!==JSON.stringify(r.decision))||(r.outcome!==null&&!consumed.has(r.decision.id))||r.chosenModel!==r.decision.chosenModel||r.nodeId!==r.decision.nodeId||r.taskType!==r.decision.taskType||r.chosenPropensity!==(r.decision.behaviorProbabilities?.[r.chosenModel]??null))throw new Error('outcome receipt mismatch');
        if(r.outcome!==null){if(terminal.has(r.decision.id))throw new Error('duplicate terminal outcome');terminal.add(r.decision.id);}
        ids.set(r.decision.id,r.decision);
        const expected=(r.decision.candidates??[r.chosenModel]).map(modelId=>({modelId,estimatedProb:r.decision!.predictions[modelId]??null,wilsonLower:0,samples:0,chosen:modelId===r.chosenModel}));
        if(JSON.stringify(r.arms)!==JSON.stringify(expected))throw new Error('outcome predictions contradict receipt');
      }
      else if(r.chosenPropensity!==null || r.arms.length!==0)throw new Error('unfounded outcome predictions');
    }
    if(s.sequence>0 && (!s.records.length || s.records.at(-1)!.sequence!==s.sequence))throw new Error('outcome cursor contradicts retained tail');
    for(let i=1;i<s.records.length;i++)if(s.records[i].sequence<=s.records[i-1].sequence)throw new Error('outcome audit tail is not ordered');
    if(new Set(s.records.map(r=>r.sequence)).size!==s.records.length || new Set((s.outbox??[]).map(r=>r.sequence)).size!==(s.outbox??[]).length)throw new Error('duplicate delivery sequence');
    if(new Set((s.policyOutbox??[]).map(r=>r.sequence)).size!==(s.policyOutbox??[]).length)throw new Error('duplicate policy delivery sequence');
    this.pending=new Map(s.pending.map(d=>[d.id,d]));this.consumed=consumed;this.records=s.records;this.sequence=s.sequence;
    this.outbox=new Map((s.outbox??[]).map(r=>[r.sequence,r]));this.unknownReported=unknownReported;
    this.policyOutbox=new Map((s.policyOutbox??[]).map(r=>[r.sequence,r]));
  }
  private now(){const t=this.options.clock?.()??Date.now();if(!Number.isSafeInteger(t)||t<0)throw new Error('invalid decision clock');return t;}
  private persist(){
    const snapshot=this.snapshot();
    const bytes=JSON.stringify(snapshot); if(Buffer.byteLength(bytes)>16*1024*1024)throw new Error('decision snapshot too large');
    this.options.persist?.(snapshot);
    if(!this.options.persistPath)return;
    const target=this.options.persistPath, tmp=`${target}.${randomUUID()}.tmp`;
    fs.mkdirSync(path.dirname(target),{recursive:true});
    const fd=fs.openSync(tmp,'wx',0o600);
    try {fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);} finally {fs.closeSync(fd);}
    fs.renameSync(tmp,target);
  }
}
