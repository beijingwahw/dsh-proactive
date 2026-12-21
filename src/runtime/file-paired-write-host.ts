import { WriteMemory,type WriteMode } from './file-paired-write.js';
import type { DriftPrior } from './file-paired-drift.js';
import { operationId } from './operation-ledger.js';
import { FileChangeDomain } from './file-change-domain.js';
import { fileDigest,verifyFileChange,acceptsFileConfiguration } from './file-change-contract.js';
import { readFileActionDraw,sampleFileAction } from './file-action-sampling.js';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';

const roles=['s0','s1'];
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
// A malformed configuration is an execution verdict, not a distance label.
// Reject it before either the actual or paid feature can reach the filter.
export function revisionValue(bytes:string,accepted:boolean):number {
  const row=JSON.parse(Buffer.from(bytes,'base64').toString('utf8'));
  if(!row||typeof row!=='object'||Object.keys(row).sort().join(',')!=='revision,schema,unit,value'||
     row.revision!==1||row.schema!=='config.v1'||row.unit!=='ms'||
     !Number.isSafeInteger(row.value)||row.value<0||(row.value<=1000)!==accepted||
     acceptsFileConfiguration(bytes)!==accepted)throw Error('unusable numeric revision');
  return row.value;
}
type Config={series:string;tenantId:string;firstAt:number;mode:WriteMode};
function admit(p:ReturnType<WriteMemory['plan']>,cfg:Config,previous:string|null){
  const ordered=[roles[p.first],roles[1-p.first]];
  const enable=p.choice!==0;
  return {...p,id:cfg.series+'-'+p.index,tenantId:cfg.tenantId,at:cfg.firstAt+3000*p.index,
    previous,ordered,enable,selected:enable?'inspect:'+ordered[0]:'none',
    budget:{actions:1,reads:Number(enable),maxCredits:2.6,modelTokens:0}};
}
type Admission=ReturnType<typeof admit>;

/** Opt-in native host. Only the selected action and the paid observation
 * are visible. Only numeric revisions of the registered schema are eligible. */
export class WriteHost {
  private readonly cfg:Config;
  private readonly memory:WriteMemory;
  private pending?:Admission;
  private bound?:{domain:FileChangeDomain;key:string};
  private previous:string|null=null;
  constructor(cfg:Config,prior:DriftPrior){
    if(!cfg.tenantId||!/^[a-zA-Z0-9_-]{1,90}$/.test(cfg.series)||!Number.isSafeInteger(cfg.firstAt)||
       cfg.firstAt<0||!Number.isSafeInteger(cfg.firstAt+288000))throw Error('invalid path series');
    this.cfg=structuredClone(cfg);
    this.memory=new WriteMemory(prior,cfg.mode);
  }
  plan(order:number){
    this.pending??=admit(this.memory.plan(order),this.cfg,this.previous);
    return structuredClone(this.pending);
  }
  bind(a:Admission,d:FileChangeDomain){
    if(!this.pending||!equal(a,this.pending)||!(d instanceof FileChangeDomain))throw Error('unbound write decision');
    const {config:c,records}=d.snapshot(),r=records[0],q=r?.information;
    if(records.length!==1||c.tenantId!==a.tenantId||!equal(c.scopes,a.ordered)||c.objective!=='valid-config'||
       c.mode!=='full'||c.actionSampling!=='epsilon-uniform-48.v1'||c.informationBudget!==1||
       r.task.id!==a.id||r.task.windowStart!==a.at||r.task.windowEnd!==a.at+1000||
       r.task.deadlineAt!==a.at+2000||r.task.phase!=='eval'||r.task.purpose||!r.priorDecision||
       !q||q.policy!==(a.enable?'value':'none')||q.decision.chosenModel!==a.selected||
       !equal(q.decision.behaviorProbabilities,a.enable?{none:0,[a.selected]:1,['inspect:'+a.ordered[1]]:0}:{none:1})||
       q.attempts!==Number(a.enable)||!!q.observation!==a.enable||q.decision.context.parentDecisionId!==r.priorDecision.id||
       r.decision.context.priorDecisionId!==r.priorDecision.id||r.decision.context.informationDecisionId!==q.decision.id)
      throw Error('unbound write operation');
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
    if(this.bound&&(this.bound.domain!==d||key!==this.bound.key))throw Error('changed native decision');
    this.bound={domain:d,key};
    return key;
  }
  settle(a:Admission,d:FileChangeDomain,flip=0){
    if(!this.bound||this.bound.domain!==d)throw Error('missing native decision');
    const key=this.bind(a,d);
    const {records,operations}=d.snapshot(),r=records[0],q=r.information!,v=r.verdict,o=r.observation;
    const op=(occurrence:string)=>operations.records.find(x=>x.id===operationId({
      tenantId:a.tenantId,instanceId:a.id,occurrence}));
    const action=op('verify-valid-config-v1'),probe=op('inspect-config-v1');
    if(!v||!o||!v.conditionalEligible||!r.applied||typeof v.goalAchieved!=='boolean'||
       !equal(v,verifyFileChange(r,1))||o.at<a.at+1000||o.at>a.at+2000||
       operations.records.length!==1+Number(a.enable)||!action||action.id!==r.operationId||
       action.attempts.length!==1||action.state!==(v.goalAchieved?'goal-verified':'tool-completed'))
      throw Error('unverified write action');
    const x=q.observation;
    if(a.enable&&(!probe||probe.state!=='effect-confirmed'||probe.attempts.length!==1||probe.id!==q.operationId||
        !x||x.scope!==a.ordered[0]||x.taskId!==a.id||x.decisionId!==q.decision.id||x.operationId!==probe.id||
        x.at<a.at+1000||x.at>o.at||x.bytes!==o.files[x.scope]||x.digest!==fileDigest(x.bytes)||
        !v.changed[x.scope]||x.qualifies!==acceptsFileConfiguration(x.bytes)))throw Error('unverified probe');
    const chosen=roles.indexOf(r.decision.chosenModel);
    const fact={key,action:r.decision.id,operation:r.operationId,chosen,hit:v.goalAchieved,
      query:q.decision.id,inspection:probe?.id??null,inspected:x?.qualifies??null,observedAt:o.at};
    const draw=readFileActionDraw(r.decision.context.actionRandomization,
      {method:'host-uniform-48.v1',sourceId:'paired-stream'},'action').numerator;
    const value=revisionValue(o.files[roles[chosen]],fact.hit);
    const inspected=x ? revisionValue(x.bytes,x.qualifies) : null;
    const state=this.memory.settle(chosen,value,inspected,draw,flip);
    this.previous=hash([this.previous,fact,state]);
    this.pending=this.bound=undefined;
    return {fact,state,anchor:this.previous};
  }
}
