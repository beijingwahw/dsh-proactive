import { isDeepStrictEqual as same } from 'node:util';
import type { DriftPrior } from './file-paired-drift.js';
import { TrialMemory } from './file-paired-trial.js';
import { readFileActionDraw, sampleFileAction, validateFileActionDraw } from './file-action-sampling.js';
import { createHash } from 'node:crypto';
import { FileChangeDomain } from './file-change-domain.js';
import { fileDigest, verifyFileChange } from './file-change-contract.js';
import { fileActionDistribution } from './file-action-sampling.js';
import { operationId } from './operation-ledger.js';

export interface TrialSeries { tenantId:string; series:string; firstAt:number; mode:'trial'|'keep'|'expire'|'free' }
const roles=['s0','s1'];
function measured(bytes:string) {
  const digest=fileDigest(bytes);
  const f=JSON.parse(Buffer.from(bytes,'base64').toString('utf8'));
  if(!same(Object.keys(f).sort(),['revision','schema','unit','value'])||f.schema!=='config.v1'||
      f.revision!==1||f.unit!=='ms'||!Number.isSafeInteger(f.value)||f.value<0)
    throw Error('invalid archived revision');
  return {digest,value:f.value};
}
function hash(x:unknown) {
  return createHash('sha256').update(JSON.stringify(x)).digest('hex');
}
function admission(cfg:TrialSeries,kernel:TrialMemory,order:number,draw:number,model:string,previous:string|null) {
  const p=kernel.plan(order);
  return {...p,tenantId:cfg.tenantId,id:cfg.series+'-'+p.index,at:cfg.firstAt+3000*p.index,
    model,previous,observationDraw:draw,enable:false,selected:'none',ordered:[roles[p.rank],roles[1-p.rank]],
    budget:{actions:1,modelTokens:0,maxCredits:2.6,disclosures:p.remaining}};
}
type Admission=ReturnType<typeof admission>;
type Source={tenantId:string;taskId:string;operationId:string;decisionId:string;at:number};
type OfferResult=ReturnType<TrialMemory['condition']>;
type Intent={source:Source;fact:{role:number;value:number;digest:string};origin:Source|null;
  feedback:OfferResult;receipt:string};

/** Offline host for archived revisions. Settle only verified native records.
 * Extra disclosure follows the action and is separately priced. The learner
 * never gets an inventory, control of the verifier or a future file. */
export class TrialHost {
  private readonly cfg:TrialSeries;
  private kernel:TrialMemory;
  private pending?:Admission;
  private index=0;
  private model:string;
  private previous:string|null=null;
  private source:Source|null=null;
  private prepared?:{intent:Intent;next:TrialMemory;domain:FileChangeDomain};
  private action?:{domain:FileChangeDomain;receipt:string};
  constructor(cfg:TrialSeries,prior:DriftPrior) {
    if(!cfg.tenantId||!/^[a-zA-Z0-9_-]{1,90}$/.test(cfg.series)||
       !Number.isSafeInteger(cfg.firstAt)||cfg.firstAt<0||!Number.isSafeInteger(cfg.firstAt+288000)||
       !['trial','keep','expire','free'].includes(cfg.mode))throw Error('invalid trial series');
    this.cfg=structuredClone(cfg);
    this.model=hash(prior);
    this.kernel=new TrialMemory(prior,cfg.mode);
  }
  plan(at:number,trainingOrder:number,observationDraw:number) {
    if(at!==this.cfg.firstAt+this.index*3000)throw Error('stale drift window');
    validateFileActionDraw(observationDraw);
    if((this.index<31||this.index>91||this.index%4!==3)&&observationDraw!==0)throw Error('unexpected observation draw');
    this.pending??=admission(this.cfg,this.kernel,trainingOrder,observationDraw,this.model,this.previous);
    return structuredClone(this.pending);
  }
  bind(receipt:Admission,domain:FileChangeDomain) {
    const a=this.pending;
    if(!a||!same(a,receipt)||!(domain instanceof FileChangeDomain))throw Error('unbound trial receipt');
    const snapshot=domain.snapshot(),r=snapshot.records[0];
    if(snapshot.config.tenantId!==a.tenantId||r?.task.id!==a.id||!r.priorDecision||
        !same(snapshot.config.scopes,a.ordered)||r.information?.policy!=='none'||r.information.attempts||
        r.decision.nodeId!==a.id||r.decision.at!==a.at+1000||
        !same(r.decision.candidates,a.ordered))throw Error('unbound native action');
    const random=readFileActionDraw(r.decision.context.actionRandomization,
      {method:'host-uniform-48.v1',sourceId:'paired-stream'},'action');
    const plan=sampleFileAction(a.ordered,a.ordered[0],random.numerator);
    if(!same(r.decision.behaviorProbabilities,plan.probabilities)||
        !same(r.decision.context.actionDistribution,plan.actionDistribution)||
        r.decision.chosenModel!==plan.chosen)throw Error('invalid native law');
    const id=hash([a,r.priorDecision,r.information.decision,r.decision]);
    if(this.action&&(this.action.receipt!==id||this.action.domain!==domain))throw Error('native receipt changed');
    this.action={domain,receipt:id};
    return id;
  }
  prepare(receipt:Admission,domain:FileChangeDomain) {
    const a=this.pending;
    if(!a||!same(a,receipt)||!(domain instanceof FileChangeDomain))throw Error('unbound trial receipt');
    if(!this.action||this.action.domain!==domain)throw Error('no original native action');
    if(this.prepared)return structuredClone(this.prepared.intent);
    const {records,operations,config:c}=domain.snapshot();
    const r=records[0];
    if(records.length!==1||c.tenantId!==a.tenantId||c.objective!=='valid-config'||c.mode!=='full'||
       c.actionSampling!=='epsilon-uniform-48.v1'||!same(c.scopes,a.ordered)||
       r.task.id!==a.id||r.task.windowStart!==a.at||r.task.windowEnd!==a.at+1000||
       r.task.deadlineAt!==a.at+2000||r.task.phase!=='eval'||r.task.purpose||
       !r.applied||!r.verdict?.conditionalEligible||typeof r.verdict.goalAchieved!=='boolean'||
       !r.observation||r.observation.at<a.at+1000||r.observation.at>a.at+2000||
       r.information?.policy!=='none'||r.information.attempts||r.information.decision.chosenModel!=='none'||
       r.decision.context.informationDecisionId!==r.information.decision.id||
       !r.priorDecision||r.decision.context.priorDecisionId!==r.priorDecision.id||
       !same(r.decision.behaviorProbabilities,fileActionDistribution(a.ordered,a.ordered[0]).probabilities))
      throw Error('unresolved drift operation');
    const id=operationId({tenantId:a.tenantId,instanceId:a.id,occurrence:'verify-valid-config-v1'});
    const op=operations.records[0];
    if(operations.records.length!==1||op.id!==id||r.operationId!==id||op.attempts.length!==1||
       op.state!==(r.verdict.goalAchieved?'goal-verified':'tool-completed')||
       !same(r.verdict,verifyFileChange(r,1)))throw Error('unverified drift result');
    const role=roles.indexOf(r.decision.chosenModel);
    if(role<0)throw Error('unknown drift role');
    const fact=measured(r.observation.files[roles[role]]);
    if((fact.value<=1000)!==r.verdict.goalAchieved)throw Error('inconsistent goal');
    const link={tenantId:a.tenantId,taskId:a.id,operationId:id,decisionId:r.decision.id,at:r.observation.at};
    if(this.action.receipt!==hash([a,r.priorDecision,r.information.decision,r.decision]))
      throw Error('changed native evidence');
    const next=this.kernel.forkAction();
    const feedback=next.condition(role,fact.value,a.observationDraw);
    const intent={source:link,fact:{role,...fact},origin:this.source,feedback,receipt:this.action.receipt};
    this.prepared={intent,next,domain};
    return structuredClone(intent);
  }

  // Requiring the frozen intent here makes an observation contingent on
  // its own original decision. Replays run against the archived domain.
  commit(saved:Intent) {
    const pending=this.prepared;
    if(!pending||!same(saved,pending.intent))throw Error('missing or changed observation intent');
    const {intent,next,domain}=pending;
    const {quote,verdict}=intent.feedback;
    let disclosure=null;
    if(quote?.read){
      const r=domain.snapshot().records[0];
      if(!r.observation||intent.source.decisionId!==r.decision.id||
         intent.source.operationId!==r.operationId||intent.source.taskId!==r.task.id)
        throw Error('changed observation source');
      disclosure={source:intent.source,role:quote.other,...measured(r.observation.files[roles[quote.other]])};
    }
    next.advance(disclosure?.value??null);
    const state=next.checkpoint();
    const anchor=hash([this.previous,intent,disclosure,state]);
    if(verdict)this.source=null;
    if(disclosure)this.source=structuredClone(intent.source);
    this.kernel=next;
    this.previous=anchor;
    this.index++;
    this.pending=undefined;
    this.action=undefined;
    this.prepared=undefined;
    return structuredClone({disclosure,state,anchor});
  }
}
