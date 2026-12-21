import { planRobust, validRobust, type RobustConfig, type RobustPlan } from './file-paired-robust.js';
import { planHorizon, validHorizon, type HorizonConfig, type HorizonPlan } from './file-paired-horizon.js';
import { planAcquisition, validAcquisition, type AcquisitionConfig, type AcquisitionPlan } from './file-paired-acquisition.js';
import { isDeepStrictEqual } from 'node:util';
import { FileChangeDomain } from './file-change-domain.js';
import { fileActionDistribution } from './file-action-sampling.js';
import { acceptsFileConfiguration, fileDigest, FILE_INFORMATION_COST, VALID_CONFIG_CHANGE_CONTRACT } from './file-change-contract.js';
import { operationId } from './operation-ledger.js';

import { compareForecasts, updateOdds, validSwitch, type Comparison, type SwitchConfig } from './file-paired-switch.js';

import { validProbe, planProbe, probeEstimate, type ProbeConfig } from './file-paired-probe.js';

import { chooseValue, estimateValue, validValue, type ValueConfig } from './file-paired-value.js';

import { planChallenge, resolveChallenge, validEvidence, type Challenge, type EvidenceConfig, type EvidenceLogs } from './file-paired-evidence.js';

import { RetentionFilter, validRetention, type RetentionConfig, type RetentionPlan } from './file-paired-retention.js';

import { planTransfer, validTransfer, type TransferConfig } from './file-paired-transfer-price.js';
import { planAdvantage, validAdvantage, type AdvantageConfig, type AdvantagePlan } from './file-paired-advantage.js';
import { initialReserve, planReserve, settleReserve, validReserve, type ReserveConfig, type ReservePlan } from './file-paired-reserve.js';
import { planContinuation, validContinuation, type ContinuationConfig, type ContinuationPlan } from './file-paired-continuation.js';
import { memoryWrite, planMemory, usesDraw, validMemory, type MemoryConfig, type MemoryPlan } from './file-paired-memory.js';
import { initialContrast, planContrast, updateContrast, validContrast, type ContrastConfig, type ContrastPlan } from './file-paired-contrast.js';
import { Orientation, rankRoles, validRanking, type RankingConfig, type RankingPlan } from './file-paired-ranking.js';
import { chooseSlot, fairLift, initialCalibration, measureLift, validTiming, type SlotPlan, type TimingConfig } from './file-paired-timing.js';

const modes = ['active','masked','passive','frozen','reset','swapped','static','independent','paced','pacedMask','naive'] as const;
type Mode = typeof modes[number];
type Pair = [string,string];
type Table = [number,number,number,number]; // 00, 01, 10, 11 in stable role order
export type StreamConfig = {
  tenantId:string; series:string; scopes:Pair; firstAt:number;
} & ({ mode: Mode; rule?: never; swaps?: never } | SwitchConfig | ProbeConfig | ValueConfig | EvidenceConfig | RetentionConfig | TimingConfig | RankingConfig | ContrastConfig | MemoryConfig | ContinuationConfig | ReserveConfig | TransferConfig | AdvantageConfig | AcquisitionConfig | HorizonConfig | RobustConfig);
const step=3000, limit=96, training=32, period=4, history=16;
const scale=VALID_CONFIG_CHANGE_CONTRACT.benefit+VALID_CONFIG_CHANGE_CONTRACT.failedGoal;
const hazard=1/24;
const tol=1e-12;

function states(independent:boolean){
  const cells:Table[]=[];
  for(const x of [.1,.3,.5,.7,.9])for(const y of [.1,.3,.5,.7,.9]){
    for(const r of independent?[0]:[-.75,0,.75]){
      const joint=x*y,edge=r<0?Math.max(0,x+y-1):Math.min(x,y);
      const both=joint+Math.abs(r)*(edge-joint);
      cells.push([1-x-y+both,y-both,x-both,both]);
    }
  }
  return cells;
}
const worlds=states(false),products=states(true);
function forecast(cells:Table[],weights:number[]){
  const p:Table=[0,0,0,0];
  for(const [i,c] of cells.entries())for(let j=0;j<4;j++)p[j]+=weights[i]*c[j];
  return p;
}
function advance(cells:Table[],prior:number[],labels:(boolean|null)[]){
  // A paid read always reveals the first file. Which other labels become
  // observable depends on that read. Marginalize the unobserved labels.
  const mass=cells.map((c,i)=>{
    let likelihood=0;
    for(let k=0;k<4;k++){
      if(labels[0]!==null&&labels[0]!==Boolean(k&2))continue;
      if(labels[1]!==null&&labels[1]!==Boolean(k&1))continue;
      likelihood+=c[k];
    }
    return prior[i]*likelihood;
  });
  const total=mass.reduce((s,p)=>s+p,0);
  if(!(total>0))throw Error('inconsistent paired observations');
  return mass.map(p=>(1-hazard)*p/total+hazard/mass.length);
}
function waitValue(offers:number[],future:number){
  if(!offers.length)return 0;
  let v=0;
  for(let t=0;t<future;t++){
    let sum=0;
    for(const gross of offers)sum+=Math.max(v,gross-FILE_INFORMATION_COST);
    v=sum/offers.length;
  }
  return v;
}

function quote(cfg:StreamConfig,i:number,probabilities:Table,offers:number[],spent:number,previous:string|null,comparison?:Comparison,value?:ReturnType<typeof chooseValue>,challenge?:Challenge,retention?:RetentionPlan,timing?:SlotPlan,ranking?:RankingPlan,contrast?:ContrastPlan,memory?:MemoryPlan,continuation?:ContinuationPlan,reserve?:ReservePlan & {transfer?:ReturnType<typeof planTransfer>['transfer'];advantage?:AdvantagePlan['advantage']},acquisition?:AcquisitionPlan|HorizonPlan|RobustPlan){
  const {tenantId,series,mode,firstAt,scopes}=cfg;
  const id=series+'-'+i,at=firstAt+i*step;
  const x=probabilities[2]+probabilities[3],y=probabilities[1]+probabilities[3];
  const probe=cfg.rule==='paired-probe.v1'&&comparison?
    planProbe(cfg.mode,cfg.draws[i-training],i,spent,comparison.preferred,comparison.reference):undefined;
  const orderPlan=reserve??continuation??memory??contrast??ranking;
  const fair=orderPlan??retention??challenge;
  const first=fair?.first??value?.first??probe?.first??comparison?.preferred??Number(y>x+tol);
  const ordered=[scopes[first],scopes[1-first]] as Pair;
  const base=fileActionDistribution(ordered,ordered[0]).probabilities;
  const redirect=fileActionDistribution(ordered,ordered[1]).probabilities;
  const gain=(base[ordered[0]]-redirect[ordered[0]])*probabilities[first?2:1];
  const gross=scale*gain,net=gross-FILE_INFORMATION_COST;
  const wait=waitValue(offers,period-1-i%period);
  const fixed=cfg.rule!==undefined||i<training||['paced','pacedMask','static'].includes(mode);
  const acquiring=(cfg.rule==='paired-acquisition.v1'||cfg.rule==='paired-horizon.v1'||cfg.rule==='paired-robust.v1')&&i>=training;
  const enable=acquiring?!!acquisition?.read:orderPlan?orderPlan.draw!==null:timing?timing.read:probe?probe.read:mode!=='passive'&&!((mode==='noProbe'||mode==='noRead')&&i>=training)&&!spent&&(fixed?i%period===0:net>tol&&net+tol>=wait);
  const none=base[scopes[0]]*x+base[scopes[1]]*y;
  const inspection='inspect:'+ordered[0];
  if(acquiring){
    if(!retention||!!acquisition!==(i%period===0)||(acquisition&&spent))throw Error('invalid acquisition slot');
    const left='inspect:'+scopes[0],right='inspect:'+scopes[1];
    const direct=base[ordered[0]]*(retention.preferred?y:x)+base[ordered[1]]*(retention.preferred?x:y);
    const scores=acquisition?.forecast.options;
    const [skip,l,r]=acquisition?.parts??[16,0,0];
    // The top-level gross and net describe the selected immediate action.
    // The full prospective contrasts stay on the immutable acquisition receipt.
    const selected=enable&&scores?scores[first]:null;
    const lift=selected?scale*selected.direct:0;
    return {...common(),gross:lift,net:lift-(enable?FILE_INFORMATION_COST:0),wait:0,
      assumption:'fixed revisions, one optional inspection then three unpaid decisions, coupled native draws',
      candidates:scores?['none',left,right]:['none'],
      probabilities:scores?{none:skip/16,[left]:l/16,[right]:r/16}:{none:1},
      predictedHits:scores?{none:direct,[left]:scores[0].immediate,[right]:scores[1].immediate}:{none:direct}};
  }
  if(orderPlan){
    if(enable&&spent)throw Error('duplicate ranked purchase');
    const left='inspect:'+scopes[0],right='inspect:'+scopes[1];
    const high=base[ordered[0]],low=redirect[ordered[0]];
    const direct=(k:number)=>k?high*y+(1-high)*x:high*x+(1-high)*y;
    const p=continuation&&enable?continuation.probability:.5;
    const gross=scale*(continuation?
      p*(direct(0)+(high-low)*probabilities[1])+(1-p)*(direct(1)+(high-low)*probabilities[2])-direct(orderPlan.preferred):
      fairLift(probabilities,orderPlan.preferred));
    return {...common(),gross,net:gross-FILE_INFORMATION_COST,wait:0,
      assumption:reserve?'fixed revisions, same paid schedule and draws, coupled unpaid hit deficit':
        continuation?'exogenous revisions, four windows, independent native draws':
        memory||contrast?'fixed revisions, independent role and action draws, complete verification':
        'exogenous revisions, fixed fair-role inspections, observed discordance clock',
      candidates:enable?['none',left,right]:['none'],
      probabilities:enable?{none:0,[left]:p,[right]:1-p}:{none:1},
      predictedHits:enable?{none:direct(orderPlan.preferred),[left]:direct(0)+(high-low)*probabilities[1],
        [right]:direct(1)+(high-low)*probabilities[2]}:{none}};
  }
  if(timing&&retention){
    if(enable!==(retention.draw!==null)||(enable&&spent))throw Error('invalid timed purchase');
    const left='inspect:'+scopes[0],right='inspect:'+scopes[1];
    const high=base[ordered[0]],low=redirect[ordered[0]];
    const direct=(k:number)=>k?high*y+(1-high)*x:high*x+(1-high)*y;
    const p=timing.probability;
    const costed=scale*timing.raw;
    const available=!spent&&i%period<2;
    return {...common(),gross:costed,net:costed-FILE_INFORMATION_COST,
      wait:scale*(timing.projection?.afterSkip.raw??0),
      assumption:'exogenous revisions, one fair inspection in first two slots, fixed native law',
      candidates:available?['none',left,right]:['none'],
      probabilities:available?{none:1-p,[left]:p/2,[right]:p/2}:{none:1},
      predictedHits:available?{none:direct(retention.preferred),[left]:direct(0)+(high-low)*probabilities[1],
        [right]:direct(1)+(high-low)*probabilities[2]}:{none:direct(retention.preferred)}};
  }
  if(fair?.draw!=null){
    if(!enable||spent)throw Error('evidence purchase not permitted');
    const left='inspect:'+scopes[0],right='inspect:'+scopes[1];
    const high=base[ordered[0]],low=redirect[ordered[0]];
    const direct=(k:number)=>k?high*y+(1-high)*x:high*x+(1-high)*y;
    return {...common(),candidates:['none',left,right],
      probabilities:{none:0,[left]:.5,[right]:.5},
      predictedHits:{none:direct(fair.preferred),[left]:direct(0)+(high-low)*probabilities[1],
        [right]:direct(1)+(high-low)*probabilities[2]}};
  }
  if(value){
    if(!enable||spent)throw Error('value purchase not permitted');
    const left='inspect:'+scopes[0],right='inspect:'+scopes[1];
    const high=base[ordered[0]];
    const p=value.threshold/value.grid;
    const direct=value.preferred===0?high*x+(1-high)*y:high*y+(1-high)*x;
    return {...common(),value,candidates:['none',left,right],
      probabilities:{none:0,[left]:p,[right]:1-p},
      predictedHits:{none:direct,[left]:value.options[0].now,[right]:value.options[1].now}};
  }
  if(probe){
    const probability=probe.probability;
    const inspections=spent?[]:probe.disagreement?[0,1]:[first];
    const candidates=['none',...inspections.map(k=>'inspect:'+scopes[k])];
    const sampling:Record<string,number>={none:1-probability};
    const high=base[ordered[0]],low=redirect[ordered[0]];
    const direct=(k:number)=>high*(k?y:x)+(1-high)*(k?x:y);
    const predictedHits:Record<string,number>={none:direct(probe.preferred)};
    for(const k of inspections){
      const key='inspect:'+scopes[k];
      sampling[key]=probability/inspections.length;
      predictedHits[key]=direct(k)+(high-low)*probabilities[k?2:1];
    }
    return {...common(),probe,candidates,probabilities:sampling,predictedHits};
  }
  return common();
  function common(){
    return {...(acquisition?{acquisition}:{}),...(reserve?{reserve}:{}),...(continuation?{continuation}:{}),...(memory?{memory}:{}),...(contrast?{contrast}:{}),...(ranking?{ranking}:{}),...(timing?{timing}:{}),...(retention?{retention}:{}),...(challenge?{challenge}:{}),...(comparison?{comparison}:{}),version:(cfg.rule??'paired-stream.v1')+'/'+mode,tenantId,series,id,at,deadlineAt:at+2000,
    previous,roles:[...scopes],ordered,phase:i<training?'train':'eval',
    candidates:spent?['none']:['none',inspection],selected:enable?inspection:'none',enable,
    probabilities:spent?{none:1}:{none:Number(!enable),[inspection]:Number(enable)},
    joint:probabilities,forecasts:{[scopes[0]]:x,[scopes[1]]:y},discordance:probabilities[1]+probabilities[2],
    predictedHits:spent?{none}:{none,[inspection]:none+gain},actionLaw:{base,redirect},
    price:FILE_INFORMATION_COST,gross,net,wait,offerHistory:[...offers],
    budget:{group:Math.floor(i/period),remaining:1-spent,actions:1,modelTokens:0,maxCredits:spent?2.2:2.6},
    assumption:'stable revisions within task, empirical future offers, exogenous files',returnBoundClaimed:false};
  }
}
type Admission=ReturnType<typeof quote>;
function feedback(d:FileChangeDomain,a:Admission){
  if(!(d instanceof FileChangeDomain))throw Error('paired stream requires a native domain');
  const {config:c,records,operations}=d.snapshot();
  const r=records[0],t=r?.task;
  if(c.tenantId!==a.tenantId||!isDeepStrictEqual(c.scopes,a.ordered)||c.objective!=='valid-config'||
      c.mode!=='full'||c.forecast!=='task-window'||c.acquisitionRule!=='margin-response.v1'||
      c.informationBudget!==1||c.actionSampling!=='epsilon-uniform-48.v1'||c.actionEntropy?.sourceId!=='paired-stream'||
      records.length!==1||t.id!==a.id||t.windowStart!==a.at||t.windowEnd!==a.at+1000||
      t.deadlineAt!==a.deadlineAt||t.phase!=='eval'||t.remainingTasks!==1||t.purpose)
    throw Error('wrong paired stream instance');
  const q=r.information,p=r.priorDecision,act=r.decision,o=r.observation,v=r.verdict;
  if(!q||!p||!o||!v||(!r.applied&&!r.closure)||q.decision.chosenModel!==a.selected||
      !isDeepStrictEqual(q.decision.behaviorProbabilities,a.enable?{none:0,['inspect:'+a.ordered[0]]:1,['inspect:'+a.ordered[1]]:0}:{none:1})||
      q.policy!==(a.enable?'value':'none')||q.decision.context.parentDecisionId!==p.id||
      act.context.priorDecisionId!==p.id||act.context.informationDecisionId!==q.decision.id||
      !isDeepStrictEqual(p.behaviorProbabilities,a.actionLaw.base))
    throw Error('unresolved or mismatched paired stream admission');
  const read=q.observation;
  const expected=read&&!read.qualifies?a.actionLaw.redirect:a.actionLaw.base;
  if(!isDeepStrictEqual(act.behaviorProbabilities,expected))throw Error('wrong paired action law');
  function op(occurrence:string,id:string){
    if(operationId({tenantId:a.tenantId,instanceId:a.id,occurrence})!==id)throw Error('wrong paired operation identity');
    return operations.records.find(k=>k.id===id);
  }
  const query=op('inspect-config-v1',q.operationId),action=op('verify-valid-config-v1',r.operationId);
  const attempts=query?.attempts.length??0;
  if(attempts!==q.attempts||attempts>Number(a.enable)||attempts>a.budget.remaining||
      (action?.attempts.length??0)>1||[query,action].some(k=>k&&['in-flight','outcome-unknown'].includes(k.state)))
    throw Error('unresolved paired operation or exceeded allowance');
  const chosen=act.chosenModel;
  const labels:(boolean|null)[]=[null,null];
  const evidence:string[]=[];
  const timely=o.at>=t.windowEnd&&o.at<=t.deadlineAt;
  const eligible=timely&&r.applied&&v.conditionalEligible&&typeof v.goalAchieved==='boolean'&&
      action?.state===(v.goalAchieved?'goal-verified':'tool-completed')&&v.changed[chosen]&&
      v.goalAchieved===acceptsFileConfiguration(o.files[chosen]);
  const inspected=timely&&read&&query?.state==='effect-confirmed'&&attempts===1&&read.version==='file-inspection.v1'&&
      read.scope===a.ordered[0]&&read.taskId===t.id&&read.operationId===q.operationId&&read.decisionId===q.decision.id&&
      read.at>=t.windowEnd&&read.at<=o.at&&v.changed[read.scope]&&read.bytes===o.files[read.scope]&&
      read.digest===fileDigest(read.bytes)&&read.qualifies===acceptsFileConfiguration(read.bytes);
  if(eligible){labels[a.roles.indexOf(chosen)]=v.goalAchieved;evidence.push(act.id);}
  if(inspected&&read&&eligible&&read.scope!==chosen){
    labels[a.roles.indexOf(read.scope)]=read.qualifies;evidence.push(read.decisionId);
  }
  return {decisionId:act.id,priorId:p.id,queryId:q.decision.id,operationId:r.operationId,attempts,
    chosen,labels,evidence,actionDraw:act.context.actionRandomization,observedAt:o.at,validProbe:Boolean(inspected&&eligible)};
}

/** Bounded host policy. Keep its original admission in the host journal.
 * Authoritative domain records remain the only source of results on replay.
 */
export class PairedFileStream {
  private readonly cfg:StreamConfig;
  private readonly cells:Table[];
  private weights:number[];
  private offers:number[]=[];
  private spent=0;
  private previous:string|null=null;
  private cursor=0;
  private pending?:Admission;
  private anchor:Table|null=null;
  private logOdds=0;
  private evidenceLogs:EvidenceLogs=null;
  private retention?:RetentionFilter;
  private orientation?:Orientation;
  private writes=0;
  private reserve=initialReserve();
  private contrasts=initialContrast();
  private readonly calibration=initialCalibration();
  constructor(cfg:StreamConfig){
    const valid=cfg&&(cfg.rule===undefined?modes.includes(cfg.mode)&&cfg.swaps===undefined:
      cfg.rule==='paired-robust.v1'?validRobust(cfg):
      cfg.rule==='paired-horizon.v1'?validHorizon(cfg):
      cfg.rule==='paired-acquisition.v1'?validAcquisition(cfg):
      cfg.rule==='paired-transfer-price.v1'?validTransfer(cfg):
      cfg.rule==='paired-advantage.v1'?validAdvantage(cfg):
      cfg.rule==='paired-reserve.v1'?validReserve(cfg):
      cfg.rule==='paired-continuation.v1'?validContinuation(cfg):
      cfg.rule==='paired-memory.v1'?validMemory(cfg):
      cfg.rule==='paired-contrast.v1'?validContrast(cfg):
      cfg.rule==='paired-ranking.v1'?validRanking(cfg):
      cfg.rule==='paired-timing.v1'?validTiming(cfg):
      cfg.rule==='paired-retention.v1'?validRetention(cfg):
      cfg.rule==='paired-evidence.v1'?validEvidence(cfg):
      cfg.rule==='paired-probe.v1'?validProbe(cfg):
      cfg.rule==='paired-value.v1'?validValue(cfg):validSwitch(cfg,limit));
    if(!valid||typeof cfg.series!=='string'||!/^[A-Za-z0-9._-]{1,88}$/.test(cfg.series)||
        !cfg.tenantId||typeof cfg.tenantId!=='string'||!Number.isSafeInteger(cfg.firstAt)||cfg.firstAt<0||
        !Number.isSafeInteger(cfg.firstAt+step*limit)||!Array.isArray(cfg.scopes)||cfg.scopes.length!==2||
        cfg.scopes[0]===cfg.scopes[1]||cfg.scopes.some(s=>typeof s!=='string'||!/^[a-z][a-z0-9_-]{0,31}$/.test(s)))
      throw Error('invalid paired stream');
    this.cfg=structuredClone(cfg);
    if(cfg.rule==='paired-evidence.v1'&&['gate','masked','noRead','shuffle'].includes(cfg.mode))
      this.evidenceLogs=[0,0,0];
    this.cells=cfg.mode==='independent'?products:worlds;
    this.weights=this.cells.map(()=>1/this.cells.length);
  }
  plan(at:number){
    if(this.cursor>=limit||at!==this.cfg.firstAt+step*this.cursor)throw Error('out of order or expired stream');
    if(!this.pending){
      const shadow=forecast(this.cells,this.weights);
      const cfg=this.cfg;
      const controlled=cfg.rule==='paired-value.v1'||cfg.rule==='paired-evidence.v1';
      const common=cfg.rule==='paired-probe.v1'||controlled;
      const freeze=controlled&&cfg.mode==='frozen';
      const reset=controlled&&cfg.mode==='reset';
      const reference=Number(this.anchor&&this.anchor[1]>this.anchor[2]+tol);
      const filter=this.retention;
      const timing=filter&&cfg.rule==='paired-timing.v1'?
        chooseSlot(cfg,this.cursor,this.spent,shadow,reference,this.calibration,()=>filter.project()):undefined;
      const retention=filter&&(cfg.rule==='paired-acquisition.v1'||cfg.rule==='paired-horizon.v1'||cfg.rule==='paired-robust.v1')?filter.plan(reference,null):
        filter&&(cfg.rule==='paired-transfer-price.v1'||cfg.rule==='paired-advantage.v1'||cfg.rule==='paired-reserve.v1'||cfg.rule==='paired-continuation.v1'||cfg.rule==='paired-memory.v1'||cfg.rule==='paired-retention.v1'||cfg.rule==='paired-timing.v1'||cfg.rule==='paired-ranking.v1'||cfg.rule==='paired-contrast.v1')?
        filter.plan(reference,(timing?timing.read:this.cursor%period===(cfg.rule==='paired-transfer-price.v1'||cfg.rule==='paired-advantage.v1'||cfg.rule==='paired-reserve.v1'?cfg.phase:0)&&cfg.mode!=='noRead'&&cfg.mode!=='adaptNone')?
          cfg.coins[Math.floor((this.cursor-training)/period)]:null):undefined;
      const acquisition=filter&&retention&&(cfg.rule==='paired-acquisition.v1'||cfg.rule==='paired-horizon.v1'||cfg.rule==='paired-robust.v1')&&this.cursor%period===0?
        cfg.rule==='paired-robust.v1'?planRobust(cfg,this.cursor,filter,retention):
        cfg.rule==='paired-horizon.v1'?planHorizon(cfg,this.cursor,filter,retention):
        planAcquisition(cfg,this.cursor,filter,retention):undefined;
      if(acquisition&&retention){
        retention.first=acquisition.first;
        retention.draw=acquisition.read?acquisition.draw:null;
      }
      const ranking=retention&&this.orientation?
        cfg.rule==='paired-ranking.v1'?rankRoles(cfg.mode,retention,this.orientation):
        cfg.rule==='paired-contrast.v1'&&cfg.mode==='guard'?rankRoles('guard',retention,this.orientation):undefined
        :undefined;
      const contrast=retention&&cfg.rule==='paired-contrast.v1'&&this.anchor?
        planContrast(cfg.mode,this.anchor,retention,ranking,this.contrasts):undefined;
      const memory=filter&&retention&&cfg.rule==='paired-memory.v1'?
        planMemory(cfg.mode,retention,filter,this.writes,limit-this.cursor-1):undefined;
      const continuation=filter&&retention&&cfg.rule==='paired-continuation.v1'?
        planContinuation(cfg.mode,retention,filter):undefined;
      if(continuation&&retention)retention.first=continuation.first;
      const reserve=filter&&retention&&cfg.rule==='paired-advantage.v1'?
        planAdvantage(cfg,this.cursor,retention,this.reserve):
        filter&&retention&&cfg.rule==='paired-transfer-price.v1'?
        planTransfer(cfg,this.cursor,retention,this.reserve):
        filter&&retention&&cfg.rule==='paired-reserve.v1'?
        planReserve(cfg,this.cursor,retention,this.reserve):undefined;
      if(reserve&&retention)retention.first=reserve.first;
      const comparison=cfg.rule&&cfg.rule!=='paired-robust.v1'&&cfg.rule!=='paired-horizon.v1'&&cfg.rule!=='paired-acquisition.v1'&&cfg.rule!=='paired-transfer-price.v1'&&cfg.rule!=='paired-advantage.v1'&&cfg.rule!=='paired-reserve.v1'&&cfg.rule!=='paired-continuation.v1'&&cfg.rule!=='paired-memory.v1'&&cfg.rule!=='paired-contrast.v1'&&cfg.rule!=='paired-ranking.v1'&&cfg.rule!=='paired-retention.v1'&&cfg.rule!=='paired-timing.v1'&&this.anchor?compareForecasts(
        common?(freeze?'anchor':reset?'reset':'blend'):cfg.mode,this.anchor,shadow,this.logOdds,
        !common&&this.cursor%period===0&&cfg.mode!=='passive'&&cfg.mode!=='noProbe'
      ):undefined;
      const joint=retention?.joint??comparison?.joint??shadow;
      const value=cfg.rule==='paired-value.v1'&&comparison&&this.cursor%period===0&&cfg.mode!=='noRead'?
        chooseValue(cfg.mode,cfg.coins[(this.cursor-training)/period],joint,comparison.preferred,(_,labels)=>{
          if(freeze||reset||cfg.mode==='static')return joint;
          const weights=advance(this.cells,this.weights,labels);
          return compareForecasts('blend',comparison.anchor,forecast(this.cells,weights),
            updateOdds(comparison,labels),false).joint;
        }):undefined;
      const challenge=cfg.rule==='paired-evidence.v1'&&comparison?
        planChallenge(cfg.mode,comparison,this.evidenceLogs,
          this.cursor%period===0&&cfg.mode!=='noRead'?cfg.coins[(this.cursor-training)/period]:null):undefined;
      this.pending=quote(cfg,this.cursor,joint,this.offers,this.spent,this.previous,comparison,value,challenge,retention,timing,ranking,contrast,memory,continuation,reserve,acquisition);
    }
    return structuredClone(this.pending);
  }
  settle(admission:Admission,domain:FileChangeDomain){
    if(!this.pending||!isDeepStrictEqual(this.pending,admission))throw Error('missing or changed stream receipt');
    const fact=feedback(domain,this.pending);
    const {mode}=this.cfg,evalPhase=this.cursor>=training;
    const labels=[...fact.labels],sources=[...fact.evidence];
    const probe='probe' in this.pending?this.pending.probe:undefined;
    const audit=probe?.read&&probe.disagreement&&mode!=='masked'?
      {probeEvidence:fact.validProbe&&typeof labels[probe.first]==='boolean'?
        probeEstimate(probe.preferred,probe.first,labels):null}:{};
    const value='value' in this.pending?this.pending.value:undefined;
    const estimate=value&&(mode==='value'||mode==='fair'||mode==='reverse')?
      {valueEvidence:fact.validProbe?estimateValue(value.preferred,value.first,value.preferredProbability,labels):null}:{};
    const challenge=this.pending.challenge;
    const evidenceRule=this.cfg.rule==='paired-evidence.v1';
    const reliable=sources.length>0&&(!this.pending.enable||fact.validProbe);
    const retention=this.pending.retention;
    if(retention&&!reliable){
      // A stale acquisition also invalidates the selection mechanism.
      // Preserve the native action but advance the model without a label.
      labels.fill(null);
      sources.length=0;
    }else if(challenge?.channel==='inspection'||(retention&&mode==='masked'&&this.pending.enable)){
      // Only the inspected role is a fair sample. The final action was
      // chosen using that observation and cannot replace it in this control.
      if(fact.validProbe&&sources.length===2){
        labels[1-(challenge??retention)!.first]=null;
        sources.shift();
      }else if(!fact.validProbe){labels.fill(null);sources.length=0;}
    }else if((mode==='masked'&&(this.cfg.rule===undefined||evalPhase))||mode==='pacedMask'||(mode==='blind'&&evalPhase)){
      if(sources.length===2){labels[this.cfg.scopes.indexOf(fact.chosen)^1]=null;sources.pop();}
    }
    if(this.cfg.rule===undefined&&mode==='naive'&&fact.attempts&&sources.length<2){labels.fill(null);sources.length=0;}
    if(evalPhase&&(mode==='swapped'||(this.cfg.mode==='shuffle'&&this.cfg.swaps[this.cursor]))){
      if(evidenceRule){
        for(let j=0;j<2;j++)if(labels[j]!==null)labels[j]=!labels[j];
      }else labels.reverse();
    }
    const update=mode!=='static'&&!((mode==='frozen'||mode==='anchor')&&evalPhase)&&!(mode==='reset'&&evalPhase);
    if(!update){labels.fill(null);sources.length=0;}
    const test=challenge&&['gate','masked','noRead','shuffle'].includes(mode)?
      resolveChallenge(challenge,labels,reliable):undefined;
    const memory=this.pending.memory;
    const picked=this.cfg.scopes.indexOf(fact.chosen);
    // Settlement uses the actual verified action, never a masked or
    // shuffled training label and never the planner's success forecast.
    const debit=this.pending.reserve?settleReserve(this.pending.reserve,fact.labels[picked]):undefined;
    const write=memory&&update&&this.pending.enable?
      !reliable?{kind:'invalid' as const,inferred:null}:memoryWrite(memory,picked,fact.labels[picked]!,
        usesDraw(memory.mode)?(fact.actionDraw as {numerator?:number}|undefined)?.numerator:undefined):undefined;
    if(write&&memory&&(write.kind==='omit'||write.kind==='marginal'||write.kind==='decoded')){
      if(sources.length!==2||memory.first===picked)throw Error('missing verified inspection');
      if(write.kind==='decoded'&&labels[memory.first]!==write.inferred)throw Error('inconsistent inspection certificate');
      // Keep the raw trail in the domain. The learning observation cites
      // the action receipt alone when the supplementary label is withheld.
      labels[memory.first]=write.inferred;
      sources.pop();
    }
    const reset=mode==='reset'&&this.cursor+1>=training;
    const timing=this.pending.timing;
    const calibrate=timing&&mode==='timed'&&timing.read&&retention;
    const sample=calibrate&&fact.validProbe?measureLift(calibrate.preferred,labels):null;
    // A full pair is admitted only after both pieces of evidence have
    // passed native verification and any experimental mask or permutation.
    const contrast=this.pending.contrast;
    const estimateGap=contrast?.learn&&contrast.draw!==null;
    const observation=estimateGap?updateContrast(contrast,labels,fact.validProbe,
      this.cfg.mode==='shuffle'&&!!this.cfg.swaps[this.cursor]):null;
    const comparisonResult=this.orientation&&this.pending.ranking?
      {winner:this.orientation.observe(labels)}:{};
    const redirect=memory&&write?.kind==='marginal'?{first:memory.first,
      fail:1-this.pending.actionLaw.redirect[this.pending.ordered[0]],
      pass:1-this.pending.actionLaw.base[this.pending.ordered[0]]}:undefined;
    const retained=this.retention&&update?this.retention.observe(labels,redirect):undefined;
    const next=this.retention?this.retention.weights():reset?this.cells.map(()=>1/this.cells.length):update?advance(this.cells,this.weights,labels):this.weights;
    if(this.cfg.rule){
      if(this.cursor+1===training){
        // Reset removes the predictor only. Preserve the common paid observation schedule.
        this.anchor=forecast(this.cells,reset?advance(this.cells,this.weights,labels):next);
        if(this.cfg.rule==='paired-ranking.v1'||(this.cfg.rule==='paired-contrast.v1'&&this.cfg.mode==='guard'))
          this.orientation=new Orientation(this.anchor,this.cfg.mode==='fresh'||reset);
        if(this.cfg.rule==='paired-transfer-price.v1'||this.cfg.rule==='paired-advantage.v1'||this.cfg.rule==='paired-reserve.v1'||this.cfg.rule==='paired-continuation.v1'||this.cfg.rule==='paired-robust.v1'||this.cfg.rule==='paired-horizon.v1'||this.cfg.rule==='paired-acquisition.v1'||this.cfg.rule==='paired-memory.v1'||this.cfg.rule==='paired-timing.v1'||this.cfg.rule==='paired-ranking.v1'||this.cfg.rule==='paired-contrast.v1'){
          const m=this.cfg.mode;
          this.retention=new RetentionFilter(m==='frozen'||m==='static'||m==='reset'?m:'adapt',this.cells,next);
        }
        if(this.cfg.rule==='paired-retention.v1')this.retention=new RetentionFilter(this.cfg.mode,this.cells,next);
      }
      if(evidenceRule&&!reliable)this.evidenceLogs=null;
      if(test)this.evidenceLogs=test.logs;
      if(this.pending.comparison&&update&&(mode!=='track'||evidenceRule)){
        this.logOdds=updateOdds(this.pending.comparison,labels);
      }
    }
    if(timing&&sample!==null){
      const bucket=this.calibration[timing.bin];
      bucket.count++;
      bucket.observed+=sample;
      bucket.predicted+=timing.raw;
    }
    if(write?.kind==='write')this.writes++;
    if(debit)this.reserve=structuredClone(debit.after);
    if(observation)this.contrasts={...observation.totals};
    this.weights=next;
    if(reset)this.offers=[];
    else if(update)this.offers=[...this.offers,admission.gross].slice(-history);
    this.previous=fact.decisionId;
    this.spent=(++this.cursor)%period===0?0:this.spent+fact.attempts;
    this.pending=undefined;
    return {decisionId:fact.decisionId,priorId:fact.priorId,queryId:fact.queryId,operationId:fact.operationId,
      attempts:fact.attempts,observedAt:fact.observedAt,sources,labels,...(debit?{debit}:{}),...(write?{write}:{}),...comparisonResult,...(estimateGap?{observation}:{}),...audit,...estimate,...(calibrate?{liftSample:sample}:{}),...(retained?{retained}:{}),...(test?{test:structuredClone(test)}:{})};
  }
  snapshot(){
    return structuredClone({version:this.cfg.rule??'paired-stream.v1',cfg:this.cfg,cursor:this.cursor,weights:this.weights,
      ...(this.cfg.rule==='paired-transfer-price.v1'||this.cfg.rule==='paired-advantage.v1'||this.cfg.rule==='paired-reserve.v1'?{reserve:this.reserve}:{}),
      ...(this.cfg.rule==='paired-memory.v1'?{writes:this.writes}:{}),
      ...(this.cfg.rule==='paired-contrast.v1'?{contrasts:this.contrasts}:{}),
      ...(this.cfg.rule==='paired-ranking.v1'||(this.cfg.rule==='paired-contrast.v1'&&this.cfg.mode==='guard')?{orientation:this.orientation?.snapshot()??null}:{}),
      ...(this.cfg.rule==='paired-timing.v1'?{calibration:this.calibration}:{}),
      ...(this.cfg.rule==='paired-transfer-price.v1'||this.cfg.rule==='paired-advantage.v1'||this.cfg.rule==='paired-reserve.v1'||this.cfg.rule==='paired-continuation.v1'||this.cfg.rule==='paired-robust.v1'||this.cfg.rule==='paired-horizon.v1'||this.cfg.rule==='paired-acquisition.v1'||this.cfg.rule==='paired-memory.v1'||this.cfg.rule==='paired-timing.v1'||this.cfg.rule==='paired-retention.v1'||this.cfg.rule==='paired-ranking.v1'||this.cfg.rule==='paired-contrast.v1'?{retention:this.retention?.snapshot()??null}:{}),
      ...(this.cfg.rule==='paired-evidence.v1'?{evidenceLogs:this.evidenceLogs}:{}),
      ...(this.cfg.rule?{anchor:this.anchor,logOdds:this.logOdds}:{}),
      offers:this.offers,spent:this.spent,previous:this.previous,pending:this.pending??null});
  }
}
