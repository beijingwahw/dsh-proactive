import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import type { DirectionPrior } from '../../../../src/runtime/file-paired-direction.js';
import { InspectionTrial, type TrialMode, type AuditProof } from '../../../../src/runtime/file-inspection-factorial-trial.js';
import { FileChangeDomain } from '../../../../src/runtime/file-change-domain.js';
import { verifyFileChange, fileDigest, acceptsFileConfiguration } from '../../../../src/runtime/file-change-contract.js';
import { readFileActionDraw, sampleFileAction } from '../../../../src/runtime/file-action-sampling.js';
import { operationId, operationBinding } from '../../../../src/runtime/operation-ledger.js';
import { revisionValue } from '../../../../src/runtime/file-paired-write-host.js';

const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const roles=['s0','s1'];
type Config={archiveScope:string;tenantId:string;series:string;streams:string[];mode:TrialMode;firstAt:number;coinCommitment:string};
type Plan=ReturnType<InspectionTrial['plan']>;
type State=ReturnType<InspectionTrial['settle']>;
function admit(c:Config,plan:Plan,previous:string|null) {
  const key=hash([c,plan,previous]);
  const tasks=plan.quotes.map(({first},j)=>{
    const ordered=[roles[first],roles[1-first]],enable=j===plan.selected;
    return {key,stream:c.streams[j],index:plan.index,id:c.series+'-'+j+'-'+plan.index,
      tenantId:c.tenantId,at:c.firstAt+3000*plan.index,ordered,enable,
      selected:enable?'inspect:'+ordered[0]:'none',
      budget:{actions:1,reads:Number(enable),maxCredits:2.6,modelTokens:0}};
  });
  return {key,previous,plan,tasks};
}
type Batch=ReturnType<typeof admit>;
type Task=Batch['tasks'][number];

function decision(task:Task,d:FileChangeDomain) {
  if (!(d instanceof FileChangeDomain)) throw Error('missing native domain');
  const {records,config:c,operations}=d.snapshot();
  const [r]=records,q=r?.information,p=r?.priorDecision,a=r?.decision;
  const {tenantId,id,at,ordered,enable,selected}=task;
  const version=enable?'value':'none';
  const law=enable?{none:0,[selected]:1,['inspect:'+ordered[1]]:0}:{none:1};
  if (records.length!==1||!q||!p||!a||c.tenantId!==tenantId||!equal(c.scopes,ordered)||
      c.objective!=='valid-config'||c.mode!=='full'||c.forecast!=='task-window'||c.informationBudget!==1||
      c.acquisitionRule!=='margin-response.v1'||c.actionSampling!=='epsilon-uniform-48.v1'||
      c.actionEntropy?.sourceId!=='paired-stream'||c.information!=='value'||c.trainingInformation!=='none'||
      !equal(r.task,{id,phase:'eval',windowStart:at,windowEnd:at+1000,deadlineAt:at+2000,remainingTasks:1})||
      q.policy!==version||q.decision.nodeId!==id||q.decision.at!==at||q.decision.chosenModel!==selected||
      !equal(q.decision.candidates,Object.keys(law))||!equal(q.decision.behaviorProbabilities,law)||
      q.attempts!==Number(enable)||!!q.observation!==enable||q.decision.context.parentDecisionId!==p.id||
      a.context.priorDecisionId!==p.id||a.context.informationDecisionId!==q.decision.id||
      new Set([p.id,q.decision.id,a.id]).size!==3) throw Error('invalid inspection trial decision');
  let draw=0;
  for (const x of [p,a]) {
    draw=readFileActionDraw(x.context.actionRandomization,
      {method:'host-uniform-48.v1',sourceId:'paired-stream'},x===p?'prior':'action').numerator;
    const actual=sampleFileAction(ordered,ordered[Number(x===a&&q.observation?.qualifies===false)],draw);
    if (x.nodeId!==id||x.at!==at+1000*Number(x===a)||!equal(x.candidates,ordered)||
        !equal(x.context.actionDistribution,actual.actionDistribution)||
        !equal(x.behaviorProbabilities,actual.probabilities)||x.chosenModel!==actual.chosen)
      throw Error('unbound trial dispatch');
  }
  return {r,q,a,operations,draw,key:hash([task,p,q.decision,a,q.observation?.digest??null])};
}
function evidence(t:Task,d:FileChangeDomain,expected:string) {
  const {r,q,a,operations,draw,key}=decision(t,d);
  const v=r.verdict,o=r.observation,x=q.observation;
  if (expected!==key||!r.applied||r.resultQueries?.length||!v||typeof v.goalAchieved!=='boolean'||!o||!v.conditionalEligible||
      !equal(verifyFileChange(r,1),v)||o.at<t.at+1000||o.at>t.at+2000||
      operations.records.length!==1+Number(t.enable)) throw Error('missing native trial evidence');
  const attempt=(probe:boolean)=>{
    const identity={tenantId:t.tenantId,instanceId:t.id,occurrence:probe?'inspect-config-v1':'verify-valid-config-v1'};
    const id=operationId(identity),op=operations.records.find(s=>s.id===id);
    const args={taskId:t.id,decisionId:probe?q.decision.id:a.id,scope:probe?t.ordered[0]:a.chosenModel};
    const state=probe?'effect-confirmed':v.goalAchieved?'goal-verified':'tool-completed';
    if (!op||op.state!==state||!equal(op.identity,identity)||op.attempts.length!==1||
        op.attempts[0].state!=='tool-completed'||op.id!==(probe?q.operationId:r.operationId)||
        op.binding!==operationBinding(probe?'file_change_inspection':'file_change_manifest',args))
      throw Error('invalid trial operation');
    return op.attempts[0].id;
  };
  if (x) {
    if (x.version!=='file-inspection.v1'||x.taskId!==t.id||x.decisionId!==q.decision.id||
        x.operationId!==q.operationId||x.scope!==t.ordered[0]||!v.changed[x.scope]||
        x.at<t.at+1000||x.at>o.at||x.bytes!==o.files[x.scope]||x.digest!==fileDigest(x.bytes)||
        x.qualifies!==acceptsFileConfiguration(x.bytes)) throw Error('unverified trial inspection');
    revisionValue(x.bytes,x.qualifies);
  }
  revisionValue(o.files[a.chosenModel],v.goalAchieved);
  return {key,action:a.id,operation:r.operationId,attempt:attempt(false),chosen:roles.indexOf(a.chosenModel),
    hit:v.goalAchieved,query:q.decision.id,inspection:x?.operationId??null,probeAttempt:x?attempt(true):null,
    inspected:x?.qualifies??null,observedAt:o.at,draw};
}
type Fact=ReturnType<typeof evidence>;
type AuditReader=Parameters<InspectionTrial['confirm']>[2];
type Offer=NonNullable<ReturnType<InspectionTrial['offer']>>;
type Answer=ReturnType<AuditReader>;
type Event={kind:'offer';request:Offer}|{kind:'answer';witness:Answer}|{kind:'audit';proof:AuditProof}|{kind:'plan';batch:Batch}|{kind:'bind';j:number;key:string}|
  {kind:'fact';j:number;fact:Fact}|{kind:'commit';state:State};

/** Dedicated append-only SQLite journal. The host supplies one precommitted
 * tape, separate from native action draws. Reopening never requests entropy. */
export class InspectionExperiment {
  private readonly model:InspectionTrial;
  private seq=0;
  private head:string;
  private pending?:Batch;
  private bound=new Map<number,{key:string;domain:FileChangeDomain}>();
  private verified=new Map<number,Fact>();
  private last?:{key:string;state:State;anchor:string};
  private failed=false;
  private constructor(private db:DatabaseSync,private cfg:Config,prior:DirectionPrior,private coins:number[],private authenticate:AuditReader) {
    if (!cfg||cfg.tenantId!=='paired'||typeof cfg.tenantId!=='string'||!cfg.tenantId.trim()||typeof cfg.series!=='string'||
        !/^[a-zA-Z0-9_-]{1,72}$/.test(cfg.series)||!Array.isArray(cfg.streams)||
        new Set(cfg.streams).size!==cfg.streams.length||
        !Array.from(cfg.streams).every(x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(x))||
        !Number.isSafeInteger(cfg.firstAt)||cfg.firstAt<0||!Number.isSafeInteger(cfg.firstAt+288000)||
        !Array.isArray(coins)||coins.length!==96||!Array.from(coins).every(x=>Number.isSafeInteger(x)&&x>=0&&x<2**48)||
        cfg.coinCommitment!==hash(coins)) throw Error('invalid trial configuration or coin tape');
    this.cfg=structuredClone(cfg);
    this.coins=coins.slice();
    this.model=new InspectionTrial(prior,cfg.mode,cfg.streams,cfg.archiveScope);
    this.head=hash(['matched-experiment.v1',cfg,prior]);
  }
  static create(db:DatabaseSync,c:Config,p:DirectionPrior,coins:number[],authenticate:AuditReader) {
    const x=new InspectionExperiment(db,c,p,coins,authenticate);
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`CREATE TABLE trial(id INTEGER PRIMARY KEY CHECK(id=1),header TEXT NOT NULL,
        seq INTEGER NOT NULL CHECK(seq BETWEEN 0 AND 12480),head TEXT NOT NULL) STRICT;
        CREATE TABLE trial_log(seq INTEGER PRIMARY KEY CHECK(seq BETWEEN 1 AND 12480),payload TEXT NOT NULL) STRICT;`);
      db.prepare('INSERT INTO trial VALUES(1,?,0,?)').run(x.head,x.head);
      db.exec('COMMIT');
      return x;
    } catch(e) { db.exec('ROLLBACK'); throw e; }
  }
  static open(db:DatabaseSync,c:Config,p:DirectionPrior,coins:number[],authenticate:AuditReader,load:(id:string)=>FileChangeDomain) {
    const x=new InspectionExperiment(db,c,p,coins,authenticate);
    const meta=db.prepare('SELECT * FROM trial WHERE id=1').get();
    if (meta?.header!==x.head) throw Error('wrong experiment');
    const rows=db.prepare('SELECT seq,payload FROM trial_log ORDER BY seq LIMIT 12481').all();
    if (rows.length!==meta.seq||rows.length>35+96*(2+2*c.streams.length)) throw Error('incomplete trial log');
    for (const row of rows) {
      if (row.seq!==x.seq+1||typeof row.payload!=='string') throw Error('trial log gap');
      const e:Event=JSON.parse(row.payload);
      const actual=e.kind==='audit'?x.verifyReview(e.proof):
        e.kind==='offer'?x.propose():e.kind==='answer'?x.receive(e.witness):x.prepare(e.kind,e.kind==='plan'?e.batch.plan.orders:[],
        'j' in e?e.j:-1,e.kind==='bind'?load(x.task(e.j).id):undefined);
      if (!equal(actual,e)) throw Error('changed trial event');
      x.head=hash([x.head,++x.seq,row.payload]);
    }
    x.check();
    return x;
  }
  private proof?:AuditProof;
  audit(){
    this.check();
    return this.model.audit();
  }
  private verifyReview(proof:AuditProof):Event {
    this.model.confirm(proof,this.coins[64],this.authenticate);
    this.proof=structuredClone(proof);
    return {kind:'audit',proof:this.proof};
  }
  confirm(proof:AuditProof){
    this.check();
    if(this.proof){
      if(!equal(proof,this.proof))throw Error('changed review');
      return;
    }
    this.write(this.verifyReview(proof));
  }
  private request?:Offer;
  private answer?:Answer;
  private propose():Event {
    if(this.pending||this.request)throw Error('duplicate offer');
    const request=this.model.offer();
    if(!request)throw Error('inactive offer');
    this.request=request;
    return {kind:'offer',request};
  }
  offer() {
    this.check();
    if(!this.request){
      if(!this.model.offer())return null;
      this.write(this.propose());
    }
    return structuredClone(this.request!);
  }
  private receive(witness:Answer):Event {
    const q=this.request?.next;
    if(this.pending||this.answer||!q||!equal(this.authenticate(q),witness))throw Error('unverified renewal');
    this.model.accept(witness);
    this.answer=structuredClone(witness);
    return {kind:'answer',witness:this.answer};
  }
  accept(witness:Answer){
    this.check();
    if(this.answer){
      if(!equal(witness,this.answer))throw Error('renewal conflict');
      return;
    }
    this.write(this.receive(witness));
  }
  private task(j:number) {
    if (!Number.isInteger(j)||!this.pending?.tasks[j]) throw Error('missing trial task');
    return this.pending.tasks[j];
  }
  private prepare(kind:Event['kind'],orders:number[]=[],j=-1,d?:FileChangeDomain):Event {
    switch(kind) {
      case 'plan': {
        if (this.pending) throw Error('duplicate trial plan');
        if(this.model.active()&&!this.request)throw Error('missing recorded offer');
        const coin=this.coins[this.last?.state.cursor??0];
        const batch=admit(this.cfg,this.model.plan(orders,coin),this.last?.anchor??null);
        this.pending=batch;
        return {kind,batch};
      }
      case 'bind': {
        const task=this.task(j);
        if (!d||this.bound.has(j)) throw Error('duplicate or absent trial binding');
        const key=decision(task,d).key;
        this.bound.set(j,{key,domain:d});
        return {kind,j,key};
      }
      case 'fact': {
        const s=this.bound.get(j);
        if (!s||this.verified.has(j)) throw Error('unbound or duplicate trial fact');
        const fact=evidence(this.task(j),s.domain,s.key);
        this.verified.set(j,fact);
        return {kind,j,fact};
      }
      case 'commit': {
        const batch=this.pending;
        if (!batch||this.verified.size!==batch.tasks.length) throw Error('incomplete trial');
        const facts=batch.tasks.map((_,j)=>this.verified.get(j)!);
        const state=this.model.settle(facts);
        this.last={key:batch.key,state,anchor:hash([batch.key,facts,state])};
        this.request=undefined;
        this.answer=undefined;
        this.bound.clear();
        this.verified.clear();
        this.pending=undefined;
        return {kind,state};
      }
      default:throw Error('unknown trial event');
    }
  }
  private check() {
    if (this.failed) throw Error('reopen trial after failure');
    const meta=this.db.prepare('SELECT head,seq FROM trial WHERE id=1').get();
    if (meta?.head!==this.head||meta.seq!==this.seq) throw Error('stale trial writer');
  }
  private write(event:Event) {
    this.failed=true;
    const payload=JSON.stringify(event),seq=this.seq+1,head=hash([this.head,seq,payload]);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (this.db.prepare('UPDATE trial SET head=?,seq=? WHERE id=1 AND seq=? AND head=?')
        .run(head,seq,this.seq,this.head).changes!==1) throw Error('stale trial write');
      this.db.prepare('INSERT INTO trial_log VALUES(?,?)').run(seq,payload);
      this.db.exec('COMMIT');
    } catch(e) {this.db.exec('ROLLBACK');throw e;}
    this.seq=seq;
    this.head=head;
    this.failed=false;
  }
  status() {
    this.check();
    return {head:this.head,cursor:this.last?.state.cursor??0,spent:this.model.spent(),pending:this.pending?.key??null,
      bound:[...this.bound.keys()],verified:[...this.verified.keys()]};
  }
  plan(orders:number[]):Batch {
    this.check();
    if (this.pending) {
      if (!equal(orders,this.pending.plan.orders)) throw Error('conflicting trial order');
    } else {
      this.write(this.prepare('plan',orders));
    }
    return structuredClone(this.pending!);
  }
  bind(t:Task,j:number,d:FileChangeDomain) {
    this.check();
    if (!equal(this.task(j),t)) throw Error('wrong trial task');
    const s=this.bound.get(j);
    if (s) {
      if (s.domain!==d||decision(t,d).key!==s.key) throw Error('binding conflict');
      return s.key;
    }
    this.write(this.prepare('bind',[],j,d));
    return this.bound.get(j)!.key;
  }
  settle(t:Task,j:number,d:FileChangeDomain) {
    this.check();
    const s=this.bound.get(j);
    if (!equal(this.task(j),t)||!s||s.domain!==d) throw Error('wrong trial binding');
    if (this.verified.has(j)) {
      if (!equal(evidence(t,d,s.key),this.verified.get(j))) throw Error('trial fact conflict');
    } else this.write(this.prepare('fact',[],j));
    return structuredClone(this.verified.get(j)!);
  }
  commit(key:string):State {
    this.check();
    if (this.last&&key===this.last.key) return structuredClone(this.last.state);
    if (!this.pending||this.pending.key!==key) throw Error('wrong trial commit');
    this.write(this.prepare('commit'));
    return structuredClone(this.last!.state);
  }
}
