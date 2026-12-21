import { revisionValue } from './file-paired-write-host.js';
import { InspectionAllocation,type AllocationMode } from './file-inspection-allocation.js';
import type {DatabaseSync} from 'node:sqlite';
import type { DirectionPrior } from './file-paired-direction.js';
import { operationId } from './operation-ledger.js';
import { FileChangeDomain } from './file-change-domain.js';
import { fileDigest,verifyFileChange,acceptsFileConfiguration } from './file-change-contract.js';
import { readFileActionDraw,sampleFileAction } from './file-action-sampling.js';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';

const roles=['s0','s1'];
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
type Config={series:string;tenantId:string;firstAt:number;mode:AllocationMode;streams:string[]};
type Plan=ReturnType<InspectionAllocation['plan']>;
function admission(cfg:Config,p:Plan,previous:string|null){
  const key=hash([cfg,p,previous]);
  const tasks=p.quotes.map(({first},j)=>{
    const ordered=[roles[first],roles[1-first]],enable=p.selected===j;
    return {key,stream:cfg.streams[j],index:p.index,id:cfg.series+'-'+j+'-'+p.index,
      tenantId:cfg.tenantId,at:cfg.firstAt+3000*p.index,ordered,enable,
      selected:enable?'inspect:'+ordered[0]:'none',
      budget:{actions:1,reads:Number(enable),maxCredits:2.6,modelTokens:0}};
  });
  return {key,previous,plan:p,tasks};
}
type Batch=ReturnType<typeof admission>;
type Task=Batch['tasks'][number];
function binding(a:Task,d:FileChangeDomain){
    if(!(d instanceof FileChangeDomain))throw Error('missing inspection domain');
    const {config:c,records}=d.snapshot(),r=records[0],q=r?.information;
    if(records.length!==1||c.tenantId!==a.tenantId||!equal(c.scopes,a.ordered)||c.objective!=='valid-config'||
       c.mode!=='full'||c.forecast!=='task-window'||c.acquisitionRule!=='margin-response.v1'||
       c.actionEntropy?.sourceId!=='paired-stream'||r.task.remainingTasks!==1||c.actionSampling!=='epsilon-uniform-48.v1'||c.informationBudget!==1||
       r.task.id!==a.id||r.task.windowStart!==a.at||r.task.windowEnd!==a.at+1000||
       r.task.deadlineAt!==a.at+2000||r.task.phase!=='eval'||r.task.purpose||!r.priorDecision||
       !q||q.decision.nodeId!==a.id||q.decision.at!==a.at||q.policy!==(a.enable?'value':'none')||q.decision.chosenModel!==a.selected||
       !equal(q.decision.behaviorProbabilities,a.enable?{none:0,[a.selected]:1,['inspect:'+a.ordered[1]]:0}:{none:1})||
       q.attempts!==Number(a.enable)||!!q.observation!==a.enable||q.decision.context.parentDecisionId!==r.priorDecision.id||
       r.decision.context.priorDecisionId!==r.priorDecision.id||r.decision.context.informationDecisionId!==q.decision.id)
      throw Error('unbound inspection operation');
    for(const [action,x] of [[false,r.priorDecision],[true,r.decision]] as const){
      const draw=readFileActionDraw(x.context.actionRandomization,
        {method:'host-uniform-48.v1',sourceId:'paired-stream'},action?'action':'prior');
      const preferred=action&&q.observation&&!q.observation.qualifies?1:0;
      const law=sampleFileAction(a.ordered,a.ordered[preferred],draw.numerator);
      if(x.at!==a.at+1000*Number(action)||x.nodeId!==a.id||!equal(x.candidates,a.ordered)||
         !equal(x.behaviorProbabilities,law.probabilities)||!equal(x.context.actionDistribution,law.actionDistribution)||
         x.chosenModel!==law.chosen)throw Error('invalid native action law');
    }
    const key=hash([a,r.priorDecision,q.decision,r.decision,q.observation?.digest??null]);
    return key;
}
function evidence(a:Task,d:FileChangeDomain,key:string){
    if(key!==binding(a,d))throw Error('changed native decision');
    const {records,operations}=d.snapshot(),r=records[0],q=r.information!,v=r.verdict,o=r.observation;
    const op=(occurrence:string)=>operations.records.find(x=>x.id===operationId({
      tenantId:a.tenantId,instanceId:a.id,occurrence}));
    const action=op('verify-valid-config-v1'),probe=op('inspect-config-v1');
    if(!v||!o||!v.conditionalEligible||!r.applied||r.resultQueries?.length||typeof v.goalAchieved!=='boolean'||
       !equal(v,verifyFileChange(r,1))||o.at<a.at+1000||o.at>a.at+2000||
       operations.records.length!==1+Number(a.enable)||!action||action.id!==r.operationId||
       action.attempts.length!==1||action.state!==(v.goalAchieved?'goal-verified':'tool-completed'))
      throw Error('unverified inspection action');
    const x=q.observation;
    if(a.enable&&(!probe||probe.state!=='effect-confirmed'||probe.attempts.length!==1||probe.id!==q.operationId||
        !x||x.version!=='file-inspection.v1'||x.scope!==a.ordered[0]||x.taskId!==a.id||x.decisionId!==q.decision.id||x.operationId!==probe.id||
        x.at<a.at+1000||x.at>o.at||x.bytes!==o.files[x.scope]||x.digest!==fileDigest(x.bytes)||
        !v.changed[x.scope]||x.qualifies!==acceptsFileConfiguration(x.bytes)))throw Error('unverified probe');
    const chosen=roles.indexOf(r.decision.chosenModel);
    const fact={key,action:r.decision.id,operation:r.operationId,chosen,hit:v.goalAchieved,
      query:q.decision.id,inspection:probe?.id??null,inspected:x?.qualifies??null,observedAt:o.at};
    const draw=readFileActionDraw(r.decision.context.actionRandomization,
      {method:'host-uniform-48.v1',sourceId:'paired-stream'},'action').numerator;
    revisionValue(o.files[roles[chosen]],fact.hit);
    if(x)revisionValue(x.bytes,x.qualifies);
    return {...fact,draw};
}
type Fact=ReturnType<typeof evidence>;
type RecordEvent={kind:'plan';batch:Batch}|{kind:'bind';j:number;key:string}|
  {kind:'fact';j:number;fact:Fact}|{kind:'commit';state:ReturnType<InspectionAllocation['settle']>};

/** Single-tenant, dedicated SQLite connection. Reserve the entire allocation
 * before any file is changed. Record partial receipts without updating the
 * model. Commit once, only after all verified native results are present.
 * Reopen from the same native domains, never re-plan or dispatch on recovery. */
export class InspectionQueue {
  private readonly learner:InspectionAllocation;
  private readonly cfg:Config;
  private seq=0;
  private cursor=0;
  private spent=0;
  private previous:string|null=null;
  private head:string;
  private batch?:Batch;
  private failed=false;
  private readonly bound=new Map<number,{key:string;domain:FileChangeDomain}>();
  private readonly facts=new Map<number,Fact>();
  private last?:{key:string;state:ReturnType<InspectionAllocation['settle']>};
  private constructor(private readonly db:DatabaseSync,cfg:Config,prior:DirectionPrior){
    if(!cfg||typeof cfg.tenantId!=='string'||!cfg.tenantId.trim()||typeof cfg.series!=='string'||
       !/^[a-zA-Z0-9_-]{1,72}$/.test(cfg.series)||!Number.isSafeInteger(cfg.firstAt)||cfg.firstAt<0||
       !Number.isSafeInteger(cfg.firstAt+288000)||!Array.isArray(cfg.streams)||
       !Array.from(cfg.streams).every(x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(x))||
       new Set(cfg.streams).size!==cfg.streams.length)throw Error('invalid inspection series');
    this.cfg=structuredClone(cfg);
    this.learner=new InspectionAllocation(prior,cfg.mode,cfg.streams.length);
    this.head=hash(['inspection-queue.v1',cfg,prior]);
  }
  static create(db:DatabaseSync,cfg:Config,prior:DirectionPrior){
    const x=new InspectionQueue(db,cfg,prior);
    db.exec('BEGIN IMMEDIATE');
    try{
      db.exec(`CREATE TABLE inspection_queue(id INTEGER PRIMARY KEY CHECK(id=1),header TEXT NOT NULL,
        seq INTEGER NOT NULL CHECK(seq BETWEEN 0 AND 12480),head TEXT NOT NULL) STRICT;
        CREATE TABLE inspection_receipts(seq INTEGER PRIMARY KEY CHECK(seq BETWEEN 1 AND 12480),payload TEXT NOT NULL) STRICT;`);
      db.prepare('INSERT INTO inspection_queue VALUES(1,?,0,?)').run(x.head,x.head);
      db.exec('COMMIT');
      return x;
    }catch(e){db.exec('ROLLBACK');throw e;}
  }
  static open(db:DatabaseSync,cfg:Config,prior:DirectionPrior,load:(id:string)=>FileChangeDomain){
    const x=new InspectionQueue(db,cfg,prior);
    const h=db.prepare('SELECT header,seq,head FROM inspection_queue WHERE id=1').get();
    if(!h||h.header!==x.head)throw Error('different inspection series');
    const events=db.prepare('SELECT seq,payload FROM inspection_receipts ORDER BY seq LIMIT 12481').all();
    if(events.length!==h.seq||events.length>96*(2+2*cfg.streams.length))throw Error('incomplete inspection log');
    for(const e of events){
      if(e.seq!==x.seq+1||typeof e.payload!=='string')throw Error('inspection log gap');
      const rec:RecordEvent=JSON.parse(e.payload);
      if(rec.kind==='plan'){
        if(x.batch)throw Error('out of order plan');
        const batch=admission(cfg,x.learner.plan(rec.batch.plan.orders),x.previous);
        if(!equal(rec,{kind:'plan',batch}))throw Error('invalid allocation receipt');
        x.batch=batch;
      }else if(rec.kind==='bind'){
        const t=x.batch?.tasks[rec.j];
        if(!t||!Number.isInteger(rec.j)||x.bound.has(rec.j))throw Error('out of order binding');
        const d=load(t.id),key=binding(t,d);
        if(!equal(rec,{kind:'bind',j:rec.j,key}))throw Error('changed inspection binding');
        x.bound.set(rec.j,{key,domain:d});
      }else if(rec.kind==='fact'){
        const saved=x.bound.get(rec.j);
        if(!saved||x.facts.has(rec.j))throw Error('out of order fact');
        const fact=evidence(x.batch!.tasks[rec.j],saved.domain,saved.key);
        if(!equal(rec,{kind:'fact',j:rec.j,fact}))throw Error('changed inspection outcome');
        x.facts.set(rec.j,fact);
      }else if(rec.kind==='commit'){
        const state=x.advance();
        if(!equal(rec,{kind:'commit',state}))throw Error('changed inspection posterior');
        x.finish(state);
      }else throw Error('invalid inspection event');
      x.head=hash([x.head,++x.seq,e.payload]);
    }
    x.check();
    return x;
  }
  private check(){
    if(this.failed)throw Error('reopen inspection queue after storage failure');
    const row=this.db.prepare('SELECT head,seq FROM inspection_queue WHERE id=1').get();
    if(!row||row.seq!==this.seq||row.head!==this.head)throw Error('stale inspection queue');
  }
  private append(event:RecordEvent){
    this.failed=true;
    const payload=JSON.stringify(event),seq=this.seq+1,head=hash([this.head,seq,payload]);
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const cas=this.db.prepare('UPDATE inspection_queue SET seq=?,head=? WHERE id=1 AND seq=? AND head=?')
        .run(seq,head,this.seq,this.head);
      if(cas.changes!==1)throw Error('stale inspection write');
      this.db.prepare('INSERT INTO inspection_receipts VALUES(?,?)').run(seq,payload);
      this.db.exec('COMMIT');
    }catch(e){this.db.exec('ROLLBACK');throw e;}
    this.seq=seq;
    this.head=head;
    this.failed=false;
  }
  status(){
    this.check();
    return {cursor:this.cursor,spent:this.spent,previous:this.previous,head:this.head,
      pending:this.batch?.key??null,bound:[...this.bound.keys()],verified:[...this.facts.keys()]};
  }
  plan(orders:number[]){
    this.check();
    if(!this.batch){
      const batch=admission(this.cfg,this.learner.plan(orders),this.previous);
      this.append({kind:'plan',batch});
      this.batch=batch;
    }
    if(!equal(this.batch.plan.orders,orders))throw Error('conflicting order');
    return structuredClone(this.batch);
  }
  private requireTask(a:Task,j:number){
    this.check();
    if(!this.batch||!Number.isInteger(j)||!a||!equal(this.batch.tasks[j],a))throw Error('unbound inspection task');
  }
  bind(a:Task,j:number,d:FileChangeDomain){
    this.requireTask(a,j);
    const key=binding(a,d),saved=this.bound.get(j);
    if(saved){
      if(saved.key!==key||saved.domain!==d)throw Error('conflicting binding');
      return key;
    }
    this.append({kind:'bind',j,key});
    this.bound.set(j,{domain:d,key});
    return key;
  }
  settle(a:Task,j:number,d:FileChangeDomain){
    this.requireTask(a,j);
    const saved=this.bound.get(j);
    if(!saved||saved.domain!==d)throw Error('missing native binding');
    const fact=evidence(a,d,saved.key),known=this.facts.get(j);
    if(known){
      if(!equal(known,fact))throw Error('conflicting inspection fact');
    }else{
      this.append({kind:'fact',j,fact});
      this.facts.set(j,fact);
    }
    return structuredClone(fact);
  }
  private advance(){
    if(!this.batch||this.facts.size!==this.cfg.streams.length)throw Error('incomplete inspection batch');
    return this.learner.settle(this.batch.tasks.map((_,j)=>this.facts.get(j)!));
  }
  private finish(state:ReturnType<InspectionAllocation['settle']>){
    const key=this.batch!.key;
    this.previous=hash([key,this.batch!.tasks.map((_,j)=>this.facts.get(j)),state]);
    this.last={key,state};
    this.cursor=state.cursor;
    this.spent=state.spent;
    this.batch=undefined;
    this.bound.clear();
    this.facts.clear();
  }
  commit(key:string){
    this.check();
    if(this.last?.key===key)return structuredClone(this.last.state);
    if(!this.batch||this.batch.key!==key)throw Error('wrong inspection batch');
    const state=this.advance();
    this.append({kind:'commit',state});
    this.finish(state);
    return structuredClone(state);
  }
}
