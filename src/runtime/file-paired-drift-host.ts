import { isDeepStrictEqual as same } from 'node:util';
import { DriftLearner, type DriftPrior } from './file-paired-drift.js';
import { FileChangeDomain } from './file-change-domain.js';
import { fileDigest, verifyFileChange } from './file-change-contract.js';
import { fileActionDistribution } from './file-action-sampling.js';
import { operationId } from './operation-ledger.js';

export interface DriftSeries { tenantId:string; series:string; firstAt:number; mode:'full'|'free' }
const roles=['s0','s1'];
function measured(bytes:string) {
  const digest=fileDigest(bytes);
  const f=JSON.parse(Buffer.from(bytes,'base64').toString('utf8'));
  if(!same(Object.keys(f).sort(),['revision','schema','unit','value'])||f.schema!=='config.v1'||
      f.revision!==1||f.unit!=='ms'||!Number.isSafeInteger(f.value)||f.value<0)
    throw Error('invalid archived revision');
  return {digest,value:f.value};
}
function admission(cfg:DriftSeries,kernel:DriftLearner,order:number) {
  const p=kernel.plan(order);
  return {...p,tenantId:cfg.tenantId,id:cfg.series+'-'+p.index,at:cfg.firstAt+3000*p.index,
    enable:false,selected:'none',ordered:[roles[p.rank],roles[1-p.rank]],
    budget:{actions:1,modelTokens:0,maxCredits:2.2}};
}
type Admission=ReturnType<typeof admission>;

/** Offline host for archived revisions. Settle only verified native records.
 * Extra disclosure follows the action and is separately priced. The learner
 * never gets an inventory, control of the verifier or a future file. */
export class DriftHost {
  private readonly cfg:DriftSeries;
  private kernel:DriftLearner;
  private pending?:Admission;
  private index=0;
  constructor(cfg:DriftSeries,prior:DriftPrior) {
    if(!cfg.tenantId||!/^[a-zA-Z0-9_-]{1,90}$/.test(cfg.series)||
       !Number.isSafeInteger(cfg.firstAt)||cfg.firstAt<0||!Number.isSafeInteger(cfg.firstAt+288000)||
       !['full','free'].includes(cfg.mode))throw Error('invalid drift series');
    this.cfg=structuredClone(cfg);
    this.kernel=new DriftLearner(prior,cfg.mode);
  }
  plan(at:number,trainingOrder:number) {
    if(at!==this.cfg.firstAt+this.index*3000)throw Error('stale drift window');
    this.pending??=admission(this.cfg,this.kernel,trainingOrder);
    return structuredClone(this.pending);
  }
  settle(receipt:Admission,domain:FileChangeDomain) {
    const a=this.pending;
    if(!a||!same(a,receipt)||!(domain instanceof FileChangeDomain))throw Error('unbound drift receipt');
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
    const next=this.kernel.forkAction();
    const quote=next.condition(role,fact.value,0);
    const offer=quote?{...link,quote}:null;
    const disclosure=quote?.read?{...link,role:quote.other,...measured(r.observation.files[roles[quote.other]])}:null;
    next.advance(disclosure?.value??null);
    this.kernel=next;
    this.pending=undefined;
    this.index++;
    return {fact:{...link,role,...fact},offer,disclosure,state:this.kernel.checkpoint()};
  }
}
