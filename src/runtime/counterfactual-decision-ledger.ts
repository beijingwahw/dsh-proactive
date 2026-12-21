import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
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
export type OutcomeEvidenceKind = 'not-executed' | 'tool-completed' | 'goal-verified' | 'human-confirmed'
  | 'tool-failed' | 'capability-failure' | 'infrastructure-failure' | 'result-missing' | 'outcome-unknown';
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
  /** Latest receipt facts no longer present in the audit tail or delivery queues. */
  retained?:DecisionOutcomeRecord[];
}
const evidenceKinds:OutcomeEvidenceKind[]=['not-executed','tool-completed','goal-verified','human-confirmed','tool-failed','capability-failure','infrastructure-failure','result-missing','outcome-unknown'];
const unresolved=(kind:OutcomeEvidenceKind)=>kind==='outcome-unknown'||kind==='not-executed'||kind==='result-missing';
function requireSynchronous(result:unknown, message:string):void {
  if(result && (typeof result==='object'||typeof result==='function') && 'then' in result){
    void Promise.resolve(result).catch(()=>undefined);
    throw new Error(message);
  }
}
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
  /** References immutable records, including those still in a queue or the tail.
   * Only rows unavailable elsewhere need extra space in the checkpoint. */
  private latestByReceipt = new Map<string,DecisionOutcomeRecord>();
  private sequence = 0;
  private outbox=new Map<number,DecisionOutcomeRecord>();
  private policyOutbox=new Map<number,DecisionOutcomeRecord>();
  private unknownReported=new Set<string>();
  private draining=false;
  private awaitingOwner?: {queue:'outbox'|'policyOutbox'; records:readonly DecisionOutcomeRecord[]};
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
    this.record(taskType,node,receiptId,false);
  }
  /** A node summary may fill an empty slot for legacy executors. Only explicit
   * attempt evidence can resolve an unknown result. Return whether this summary
   * is usable for plan-level feedback, including after restart. */
  settleAggregate(taskType:string,node:DecisionOutcomeInput,receiptId?:string): boolean {
    return this.record(taskType,node,receiptId,true);
  }
  /** Append a stronger, independently verified fact for an already settled
   * receipt. The original tool result remains immutable. This is deliberately
   * separate from settle() so a goal verifier cannot rewrite execution history. */
  upgrade(taskType:string,node:DecisionOutcomeInput,receiptId:string): void {
    text(taskType);text(node.nodeId);text(node.modelId);probability(node.quality);text(receiptId);
    // Human confirmation remains an audit fact. It is not independent goal
    // verification and cannot enter the policy-promotion evidence path.
    if (typeof node.success !== 'boolean' || node.evidenceKind !== 'goal-verified' || node.quality !== Number(node.success)
      || node.failureMode !== undefined) throw new Error('invalid evidence upgrade');
    validateCosts(node.costs);
    const prior = this.latestByReceipt.get(receiptId);
    if (!prior?.decision) throw new Error('evidence upgrade requires retained decision receipt');
    if (prior.taskType !== taskType || prior.nodeId !== node.nodeId || prior.chosenModel !== node.modelId) throw new Error('evidence upgrade identity mismatch');
    if (node.costs !== undefined && !isDeepStrictEqual(node.costs, prior.costs)) throw new Error('evidence upgrade cannot change original costs');
    if (prior.evidenceKind === node.evidenceKind) {
      if (prior.outcome !== Number(node.success) || prior.quality !== node.quality) throw new Error('evidence upgrade identity conflict');
      this.persist();
      return;
    }
    if (prior.evidenceKind !== 'tool-completed') {
      throw new Error('evidence upgrade requires known tool completion');
    }
    // A goal verdict can change the label, never the action, costs or forecast.
    // Keep the two audit events independent even in a caller's mutable snapshot.
    const at = this.now();
    if (at < prior.at) throw new Error('evidence upgrade precedes tool completion');
    const record: DecisionOutcomeRecord = {
      ...structuredClone(prior), at, sequence: this.sequence + 1,
      outcome: node.success ? 1 : 0, quality: node.quality, evidenceKind: node.evidenceKind,
    };
    this.append(record, true);
  }
  private append(record:DecisionOutcomeRecord,upgrade=false): void {
    if (!Number.isSafeInteger(record.sequence)) throw new Error('decision event cursor exhausted');
    this.sequence=record.sequence;
    this.records.push(record);
    const limit=this.options.maxEntries ?? 256;
    if (this.records.length > limit) this.records.splice(0,this.records.length-limit);
    if (record.decision) {
      const id=record.decision.id;
      this.latestByReceipt.set(id,record);
      if (record.outcome===null) this.unknownReported.add(id);
      // Keep the historical unknown marker so stale summaries remain unusable.
      else { this.pending.delete(id); this.consumed.add(id); }
      // A goal upgrade must never replay an ordinary capability observation.
      if (!upgrade && this.options.deliveryEnabled!==false) this.outbox.set(record.sequence,record);
      if (this.options.policyDeliveryEnabled===true) this.policyOutbox.set(record.sequence,record);
    }
    this.persist();
  }
  private record(taskType:string,node:DecisionOutcomeInput,receiptId:string|undefined,aggregate:boolean): boolean {
    text(taskType);text(node.nodeId);text(node.modelId);probability(node.quality);
    if(receiptId!==undefined)text(receiptId);
    if(typeof node.success!=='boolean')throw new Error('invalid outcome');
    const evidenceKind=node.evidenceKind??(node.success?'tool-completed':'tool-failed');
    if(!evidenceKinds.includes(evidenceKind))throw new Error('invalid outcome evidence kind');
    if(evidenceKind==='goal-verified' && (!receiptId || aggregate)) throw new Error('goal evidence requires an explicit decision receipt');
    if ((evidenceKind === 'not-executed' || evidenceKind === 'tool-failed' || evidenceKind === 'capability-failure'
      || evidenceKind === 'infrastructure-failure') && node.success) throw new Error('failure evidence cannot report success');
    if ((evidenceKind === 'human-confirmed' || evidenceKind === 'tool-completed') && !node.success) {
      throw new Error('positive evidence cannot report failure');
    }
    validateCosts(node.costs);
    // Validate the identity against a retained original receipt before
    // applying idempotent duplicate handling. A repeated unknown result with
    // a different node/model must not be accepted merely because its receipt
    // was already marked as unresolved.
    const pending=receiptId ? this.pending.get(receiptId) : undefined;
    const prior=receiptId ? this.latestByReceipt.get(receiptId) : undefined;
    const decision=pending ?? prior?.decision;
    if (receiptId && decision && (decision.nodeId!==node.nodeId || decision.chosenModel!==node.modelId || decision.taskType!==taskType)) throw new Error('outcome does not match original decision');
    if (receiptId && this.consumed.has(receiptId)) {
      if (!aggregate && prior && !unresolved(evidenceKind)) {
        if (node.costs!==undefined && !isDeepStrictEqual(node.costs,prior.costs)) throw new Error('attempt cost conflict');
        // A retransmitted completion is weaker than a later verified verdict.
        // It cannot replace that verdict, even when the goal was not achieved.
        const weaker = evidenceKind==='tool-completed' && prior.evidenceKind==='goal-verified';
        if (!weaker && (prior.evidenceKind!==evidenceKind || prior.outcome!==Number(node.success) || prior.quality!==node.quality)) {
          throw new Error('conflicting terminal outcome');
        }
      }
      this.persist();
      // A trimmed ID is still a tombstone, but cannot vouch for a new
      // aggregate. A stale timed-out summary stays unusable after confirmation.
      // Failed nodes use zero for aggregate quality regardless of the actual
      // score. A successful node carries the original verdict verbatim.
      return !!prior && !this.unknownReported.has(receiptId) &&
        prior.evidenceKind!=='infrastructure-failure' && prior.outcome===Number(node.success) &&
        (!node.success || prior.quality===node.quality);
    }
    if (receiptId && !decision) throw new Error('outcome does not match original decision');
    if(receiptId && (aggregate || unresolved(evidenceKind)) && this.unknownReported.has(receiptId)){
      this.persist();
      return false;
    }
    const at=this.now();
    if (decision && at<decision.at) throw new Error('outcome precedes decision');
    if (prior && at < prior.at) throw new Error('settlement precedes unresolved outcome');
    const record:DecisionOutcomeRecord={ at,sequence:this.sequence+1,taskType,nodeId:node.nodeId,chosenModel:node.modelId,
      outcome:unresolved(evidenceKind)?null:node.success?1:0, quality:node.quality, evidenceKind,
      ...(node.costs?{costs:structuredClone(node.costs)}:{}),...(node.failureMode?{failureMode:node.failureMode}:{}),
      arms:decision ? (decision.candidates ?? [decision.chosenModel]).map(modelId=>({modelId,estimatedProb:decision.predictions[modelId] ?? null,wilsonLower:0,samples:0,chosen:modelId===node.modelId})) : [],
      chosenPropensity:decision?.behaviorProbabilities?.[node.modelId] ?? null, ...(decision?{decision:structuredClone(decision)}:{}) };
    this.append(record);
    return !unresolved(evidenceKind) && evidenceKind!=='infrastructure-failure';
  }
  /** Durable result -> synchronous idempotent consumer -> durable acknowledgement.
   * A crash at either boundary leaves the unacknowledged record replayable. */
  drain(consumer:(record:DecisionOutcomeRecord)=>void,limit=256):number {
    return this.drainQueue(this.outbox,consumer,limit);
  }
  drainPolicy(consumer:(record:DecisionOutcomeRecord)=>void,limit=256,checkpoint?:()=>void):number {
    return this.drainQueue(this.policyOutbox,consumer,limit,checkpoint);
  }
  /** Acknowledge an exact pending prefix already durably accepted by a consumer.
   * The owning aggregate may supply its checkpoint (one domain transaction).
   * On a write error restore the in-memory queue; disk may already contain the
   * acknowledgement, so recovery/consumer deduplication must resolve retries. */
  acknowledgePolicyBatch(records:readonly DecisionOutcomeRecord[],checkpoint?:()=>void):number {
    if(this.draining)throw new Error('learning delivery already active');
    if(!Array.isArray(records)||records.length>256)throw new Error('invalid acknowledgement batch limit');
    if(!records.length)return 0;
    const prefix=[...this.policyOutbox.values()].sort((a,b)=>a.sequence-b.sequence).slice(0,records.length);
    if(prefix.length!==records.length||prefix.some((r,i)=>JSON.stringify(r)!==JSON.stringify(records[i])))throw new Error('acknowledgement does not match pending original outcome prefix');
    this.draining=true;
    try{
      this.commitAcknowledgement(this.policyOutbox,prefix,checkpoint);
      return prefix.length;
    }finally{this.draining=false;}
  }
  private commitAcknowledgement(queue:Map<number,DecisionOutcomeRecord>,records:readonly DecisionOutcomeRecord[],checkpoint?:()=>void):void {
    for(const record of records)queue.delete(record.sequence);
    try{
      if(checkpoint){
        // The owner's snapshot sees a proposed acknowledgement. Appends during
        // its callback must still persist the unacknowledged local replay prefix.
        this.awaitingOwner={queue:queue===this.policyOutbox?'policyOutbox':'outbox',records};
        requireSynchronous(checkpoint(),'acknowledgement checkpoint must be synchronous');
        this.awaitingOwner=undefined;
      }
      this.persist();
    }catch(error){
      const pending=[...records,...queue.values()].sort((a,b)=>a.sequence-b.sequence);
      queue.clear();
      for(const record of pending)queue.set(record.sequence,record);
      throw error;
    }finally{this.awaitingOwner=undefined;}
  }
  private drainQueue(queue:Map<number,DecisionOutcomeRecord>,consumer:(record:DecisionOutcomeRecord)=>void,limit:number,checkpoint?:()=>void):number {
    if(this.draining)throw new Error('learning delivery already active');
    if(!Number.isSafeInteger(limit)||limit<1)throw new Error('invalid delivery limit');
    if(queue.size===0)return 0;
    this.draining=true;let delivered=0;
    try{
      this.persist();
      requireSynchronous(checkpoint?.(),'acknowledgement checkpoint must be synchronous');
      for(const record of [...queue.values()].sort((a,b)=>a.sequence-b.sequence).slice(0,limit)){
        requireSynchronous(consumer(structuredClone(record)),'learning consumer must acknowledge synchronously');
        this.commitAcknowledgement(queue,[record],checkpoint);
        delivered++;
      }
      return delivered;
    }finally{this.draining=false;}
  }
  list(limit=32):DecisionOutcomeRecord[] { return limit<=0?[]:structuredClone(this.records.slice(-limit).reverse()); }
  /** Latest evidence, independent of delivery and audit retention. A legacy
   * consumed tombstone with no original event cannot establish a verdict. */
  latestOutcome(receiptId:string):DecisionOutcomeRecord|undefined {
    text(receiptId);
    const row=this.latestByReceipt.get(receiptId);
    return row && structuredClone(row);
  }
  hasOutcome(receiptId:string):boolean { return this.consumed.has(receiptId)||this.unknownReported.has(receiptId); }
  isPending(receiptId:string):boolean { return this.pending.has(receiptId); }
  after(cursor:number,limit=256) {
    if(!Number.isSafeInteger(cursor)||cursor<0||!Number.isSafeInteger(limit)||limit<1)throw new Error('invalid event cursor');
    const first=this.records[0]?.sequence ?? this.sequence+1;
    return { gap:cursor<first-1, events:structuredClone(this.records.filter(r=>r.sequence>cursor).slice(0,limit)), latest:this.sequence };
  }
  /** An explicit cohort must be fixed by the host's task registry, never
   * selected by filtering outcomes. Missing or duplicate IDs block the cohort. */
  status(cohort?:readonly string[]):{identifiable:boolean;dataReady:boolean;reason:string;verifiedGoalRows:number;support:'missing'|'candidate-and-behavior-recorded';effectiveSampleSize:number|null;weightBounds:{min:number;max:number}|null;returnBounds:{min:number;max:number}|null} {
    const goals=this.goalRecords(cohort);
    const base={verifiedGoalRows:goals.length,support:'missing' as const,effectiveSampleSize:null as number|null,weightBounds:null as {min:number;max:number}|null,returnBounds:null as {min:number;max:number}|null};
    if(cohort&&new Set(cohort).size!==cohort.length)return {identifiable:false,dataReady:false,reason:'duplicate-cohort-receipt',...base};
    if (!this.records.length) return {identifiable:false,dataReady:false,reason:'no-outcomes',...base};
    if (!goals.length) return {identifiable:false,dataReady:false,reason:'no-independently-verified-goal-evidence',...base};
    const goalIds=new Set(goals.map(r=>r.decision!.id));
    // Legacy v1 may have only a consumed tombstone after trimming. Never
    // silently drop it from the cohort and analyse just the surviving labels.
    if (cohort ? cohort.some(id=>!goalIds.has(id)) : this.pending.size || [...this.consumed].some(id=>!goalIds.has(id)))
      return {identifiable:false,dataReady:false,reason:'partial-goal-labels',...base};
    if (!cohort&&this.records.some(r=>!r.decision)) return {identifiable:false,dataReady:false,reason:'missing-decision-receipt',...base};
    if (goals.some(r=>!r.decision!.candidates || !r.decision!.behaviorProbabilities)) return {identifiable:false,dataReady:false,reason:'unknown-behavior-probabilities',...base};
    for (const r of goals) {
      const d=r.decision!, ps=d.behaviorProbabilities!;
      if (!d.candidates!.includes(r.chosenModel)) return {identifiable:false,dataReady:false,reason:'chosen-action-outside-support',...base};
      if (Math.abs(Object.values(ps).reduce((sum,p)=>sum+p,0)-1)>1e-12 || !(ps[r.chosenModel]>0)) return {identifiable:false,dataReady:false,reason:'invalid-behavior-support',...base};
    }
    return {identifiable:false,dataReady:true,reason:'goal-values-and-behavior-probabilities-recorded; target-policy-support-ESS-and-importance-weights-require-an-explicit-evaluation-policy',...base,support:'candidate-and-behavior-recorded',verifiedGoalRows:goals.length};
  }
  dataset(cohort?:readonly string[]):{episodes:Episode[];behavior:DiscretePolicy;armIndexByModel:Record<string,number>;contexts:Record<number,Record<string,unknown>>;receipts:CounterfactualDecisionReceipt[];rewardMetric:{unit:string;verifiedGoal:true}}|undefined {
    if (!this.status(cohort).dataReady) return undefined;
    const records=this.goalRecords(cohort);
    const ids=[...new Set(records.flatMap(r=>r.decision!.candidates!))].sort();
    const armIndexByModel=Object.fromEntries(ids.map((id,i)=>[id,i]));
    const contexts:Record<number,Record<string,unknown>>={}, rows:number[][]=[];
    const episodes=records.map((record,i)=>{
      const d=record.decision!, s=2*i, probs=ids.map(id=>Object.hasOwn(d.behaviorProbabilities!,id)?d.behaviorProbabilities![id]:0);
      rows.push(probs,[...probs]); contexts[s]=structuredClone(d.context);
      return {states:[s,s+1],actions:[armIndexByModel[record.chosenModel]],rewards:[record.outcome as number]};
    });
    return {episodes,behavior:tabularPolicy(rows),armIndexByModel,contexts,
      receipts:records.map(r=>structuredClone(r.decision!)),rewardMetric:{unit:'verified-goal',verifiedGoal:true}};
  }
  /** A completion and its later goal verification are one decision, never two
   * independent OPE samples. Aggregate records without a receipt are excluded.
   */
  private goalRecords(cohort?:readonly string[]):DecisionOutcomeRecord[] {
    if (cohort) return Array.from(new Set(cohort)).flatMap(id=>{
      const r=this.latestByReceipt.get(id);
      return r?.evidenceKind==='goal-verified'&&r.outcome!==null?[r]:[];
    });
    return [...this.latestByReceipt.values()].filter(r=>r.evidenceKind==='goal-verified' && r.outcome!==null)
      .sort((a,b)=>a.sequence-b.sequence);
  }
  snapshot():CounterfactualSnapshot {
    const first=this.records[0]?.sequence ?? this.sequence+1;
    const retained=[...this.latestByReceipt.values()].filter(r=>r.sequence<first
      && !this.outbox.has(r.sequence) && !this.policyOutbox.has(r.sequence)).sort((a,b)=>a.sequence-b.sequence);
    // Public snapshots are detached even where several views share the same
    // immutable record internally. Removing a queue item transfers ownership
    // to retained in the same checkpoint, without an acknowledgement gap.
    return {
      version:1, sequence:this.sequence, pending:structuredClone([...this.pending.values()]),
      consumed:[...this.consumed], records:structuredClone(this.records),
      outbox:structuredClone([...this.outbox.values()]), policyOutbox:structuredClone([...this.policyOutbox.values()]),
      unknownReported:[...this.unknownReported], ...(retained.length ? {retained:structuredClone(retained)} : {}),
    };
  }
  restore(snapshot:CounterfactualSnapshot):void {
    if(this.draining)throw new Error('learning delivery already active');
    // A full backlog is larger than one decision. The same byte limit applies
    // on write and restore; the per-decision node cap cannot truncate history.
    const s=jsonCopy(snapshot,8*1024*1024), ids=new Map<string,CounterfactualDecisionReceipt>();
    if(Buffer.byteLength(JSON.stringify(s))>16*1024*1024)throw new Error('decision snapshot too large');
    if(s.version!==1 || !Number.isSafeInteger(s.sequence) || s.sequence<0 || !Array.isArray(s.pending) || !Array.isArray(s.consumed) || !Array.isArray(s.records)) throw new Error('invalid decision snapshot');
    const receipt=(d:CounterfactualDecisionReceipt)=>{validate(d); text(d.id); if(!Number.isSafeInteger(d.at)||d.at<0)throw new Error('invalid decision time');};
    for(const d of s.pending){receipt(d); if(ids.has(d.id))throw new Error('duplicate receipt'); ids.set(d.id,d);}
    const consumed=new Set(s.consumed); if(consumed.size!==s.consumed.length)throw new Error('duplicate consumed receipt');
    for(const id of consumed){text(id);if(ids.has(id))throw new Error('receipt both pending and consumed');}
    if(s.outbox!==undefined&&!Array.isArray(s.outbox) || s.policyOutbox!==undefined&&!Array.isArray(s.policyOutbox) || s.unknownReported!==undefined&&!Array.isArray(s.unknownReported) || s.retained!==undefined&&!Array.isArray(s.retained))throw new Error('invalid delivery snapshot');
    const unknownReported=new Set(s.unknownReported??[]);
    if(unknownReported.size!==(s.unknownReported??[]).length)throw new Error('duplicate unknown receipt');
    for(const id of unknownReported){text(id);if(!ids.has(id)&&!consumed.has(id))throw new Error('unknown result without receipt');}
    for(const r of [...s.outbox??[],...s.policyOutbox??[],...s.retained??[]])if(!r.decision)throw new Error('delivery without original decision');
    const merged=new Map<number,DecisionOutcomeRecord>();
    for(const record of [...s.records,...(s.outbox??[]),...(s.policyOutbox??[]),...(s.retained??[])]){const prior=merged.get(record.sequence);if(prior&&!isDeepStrictEqual(prior,record))throw new Error('delivery differs from original outcome');merged.set(record.sequence,record);}
    let seq=0;const latestByReceipt=new Map<string,DecisionOutcomeRecord>();
    for(const r of [...merged.values()].sort((a,b)=>a.sequence-b.sequence)){
      if(!Number.isSafeInteger(r.sequence)||r.sequence<=seq||r.sequence>s.sequence || ![0,1,null].includes(r.outcome)) throw new Error('invalid outcome sequence'); seq=r.sequence;
      text(r.nodeId);text(r.taskType);text(r.chosenModel);probability(r.quality);
      if(!Number.isSafeInteger(r.at)||r.at<0||!evidenceKinds.includes(r.evidenceKind)||unresolved(r.evidenceKind)!==(r.outcome===null))throw new Error('invalid outcome evidence');
      if ((r.evidenceKind === 'not-executed' || r.evidenceKind === 'tool-failed' || r.evidenceKind === 'capability-failure' || r.evidenceKind === 'infrastructure-failure') && r.outcome !== null && r.outcome !== 0) throw new Error('outcome evidence contradicts failure state');
      if ((r.evidenceKind === 'human-confirmed' || r.evidenceKind === 'tool-completed') && r.outcome !== 1) throw new Error('outcome evidence contradicts positive state');
      validateCosts(r.costs);
      if(r.decision){
        receipt(r.decision);const prior=ids.get(r.decision.id);
        if(r.outcome===null&&!unknownReported.has(r.decision.id))throw new Error('unknown outcome missing durable index');
        if(r.at<r.decision.at||(prior&&!isDeepStrictEqual(prior,r.decision))||(r.outcome!==null&&!consumed.has(r.decision.id))||r.chosenModel!==r.decision.chosenModel||r.nodeId!==r.decision.nodeId||r.taskType!==r.decision.taskType||r.chosenPropensity!==(r.decision.behaviorProbabilities?.[r.chosenModel]??null))throw new Error('outcome receipt mismatch');
        const previous=latestByReceipt.get(r.decision.id);
        if(previous) {
          if(r.outcome===null || r.at<previous.at) throw new Error('repeated or regressive unresolved outcome');
          if(previous.outcome!==null) {
            if(previous.evidenceKind!=='tool-completed' || r.evidenceKind!=='goal-verified') throw new Error('duplicate terminal outcome');
            if(r.at<previous.at || !isDeepStrictEqual(r.costs,previous.costs)) throw new Error('invalid goal verification provenance');
          }
        }
        latestByReceipt.set(r.decision.id,r);
        ids.set(r.decision.id,r.decision);
        const expected=(r.decision.candidates??[r.chosenModel]).map(modelId=>({modelId,estimatedProb:r.decision!.predictions[modelId]??null,wilsonLower:0,samples:0,chosen:modelId===r.chosenModel}));
        if(!isDeepStrictEqual(r.arms,expected))throw new Error('outcome predictions contradict receipt');
      }
      else if(r.chosenPropensity!==null || r.arms.length!==0)throw new Error('unfounded outcome predictions');
    }
    if(s.sequence>0 && (!s.records.length || s.records.at(-1)!.sequence!==s.sequence))throw new Error('outcome cursor contradicts retained tail');
    for(let i=1;i<s.records.length;i++)if(s.records[i].sequence!==s.records[i-1].sequence+1)throw new Error('outcome audit tail is not contiguous');
    for(const r of s.retained??[]){
      if(latestByReceipt.get(r.decision!.id)?.sequence!==r.sequence)throw new Error('stale retained decision outcome');
      if(r.outcome===null && consumed.has(r.decision!.id))throw new Error('retained decision contradicts terminal index');
    }
    // A legacy queue can still contain the historical timeout even though a
    // later terminal event was trimmed. Do not present it as the latest fact.
    for(const id of consumed)if(latestByReceipt.get(id)?.outcome===null)latestByReceipt.delete(id);
    if(new Set(s.records.map(r=>r.sequence)).size!==s.records.length || new Set((s.outbox??[]).map(r=>r.sequence)).size!==(s.outbox??[]).length || new Set((s.retained??[]).map(r=>r.decision?.id)).size!==(s.retained??[]).length)throw new Error('duplicate delivery sequence');
    if(new Set((s.policyOutbox??[]).map(r=>r.sequence)).size!==(s.policyOutbox??[]).length)throw new Error('duplicate policy delivery sequence');
    this.pending=new Map(s.pending.map(d=>[d.id,d]));this.consumed=consumed;this.records=s.records;this.sequence=s.sequence;
    this.latestByReceipt=latestByReceipt;
    this.outbox=new Map((s.outbox??[]).map(r=>[r.sequence,r]));this.unknownReported=unknownReported;
    this.policyOutbox=new Map((s.policyOutbox??[]).map(r=>[r.sequence,r]));
  }
  private now(){const t=this.options.clock?.()??Date.now();if(!Number.isSafeInteger(t)||t<0)throw new Error('invalid decision clock');return t;}
  private persist(){
    const snapshot=this.snapshot();
    if(this.awaitingOwner){
      const {queue,records}=this.awaitingOwner;
      snapshot[queue]=[...structuredClone(records),...(snapshot[queue]??[])].sort((a,b)=>a.sequence-b.sequence);
      // A nested append during the owner's checkpoint restores its replay
      // prefix here. Those rows now have an owner in this snapshot.
      if(snapshot.retained) {
        const replay=new Set(records.map(r=>r.sequence));
        snapshot.retained=snapshot.retained.filter(r=>!replay.has(r.sequence));
        if(!snapshot.retained.length)delete snapshot.retained;
      }
    }
    const bytes=JSON.stringify(snapshot); if(Buffer.byteLength(bytes)>16*1024*1024)throw new Error('decision snapshot too large');
    requireSynchronous(this.options.persist?.(snapshot),'decision persistence must be synchronous');
    if(!this.options.persistPath)return;
    const target=this.options.persistPath, tmp=`${target}.${randomUUID()}.tmp`;
    fs.mkdirSync(path.dirname(target),{recursive:true});
    const fd=fs.openSync(tmp,'wx',0o600);
    try {fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);} finally {fs.closeSync(fd);}
    fs.renameSync(tmp,target);
  }
}
