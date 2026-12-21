import type {CounterfactualDecisionReceipt} from './counterfactual-decision-ledger.js';
import type {FileChangeRecord} from './file-change-contract.js';
import {FILE_INFORMATION_COST, VALID_CONFIG_CHANGE_CONTRACT as tariff} from './file-change-contract.js';
import {fileActionDistribution} from './file-action-sampling.js';

import {isMarginRule,marginForecast,planMargin,type MarginRule} from './file-margin-goal.js';
import type {FileLearningMode} from './file-change-contract.js';
import {isArchiveRule,planArchived,type ArchiveRule} from './file-archived-policy.js';

export type TemporalRule=MarginRule|ArchiveRule|'temporal-safe.v1'|'temporal-product.v1'|'temporal-pooled.v1'|'temporal-dynamic.v1';
export function isTemporalRule(x:unknown):x is TemporalRule {
  return isMarginRule(x)||isArchiveRule(x)||x==='temporal-safe.v1'||x==='temporal-product.v1'||x==='temporal-pooled.v1'||x==='temporal-dynamic.v1';
}

const threshold=20;
const preferred=(p:number[])=>Number(p[1]>p[0]+1e-12);
type Mode='pooled'|'dynamic'|'gated';
interface Evidence {
  n:number;wins:number;lastTick:number|null;lastLabel:number|null;
  stayLikelihood:number;flipLikelihood:number;e:number;peak:number;first:number|null;
}
function initial():Evidence {
  return {n:0,wins:0,lastTick:null,lastLabel:null,stayLikelihood:1,flipLikelihood:1,e:1,peak:1,first:null};
}
// Restrict arithmetic to the bounded task journal. Multiplication by hand
// keeps the serialized likelihoods reproducible across JS engine versions.
function power(x:number,n:number){
  let v=1;
  for(let i=0;i<n;i++)v*=x;
  return v;
}
function likelihood(a:Evidence,tick:number,y:number,sign:number){
  if(a.lastTick===null)return .5;
  const parity=power(sign*.875,tick-a.lastTick);
  return .5*(1+(a.lastLabel===y?parity:-parity));
}
function observe(a:Evidence,tick:number,y:number):Evidence {
  if(a.lastTick!==null&&tick<=a.lastTick)throw Error('temporal evidence requires distinct increasing windows');
  const n=a.n+1,wins=a.wins+y;
  const stayLikelihood=a.stayLikelihood*likelihood(a,tick,y,1);
  const flipLikelihood=a.flipLikelihood*likelihood(a,tick,y,-1);
  // For ANY fixed stationary Bernoulli parameter the fitted likelihood
  // dominates its likelihood. The ratio below is not itself a martingale.
  const fitted=power(wins/n,wins)*power((n-wins)/n,n-wins);
  const e=.5*(stayLikelihood+flipLikelihood)/fitted;
  if(!Number.isFinite(e)||!(stayLikelihood+flipLikelihood>0))throw Error('invalid temporal evidence');
  return {n,wins,lastTick:tick,lastLabel:y,stayLikelihood,flipLikelihood,e,
    peak:Math.max(a.peak,e),first:a.first??(e>=threshold?tick:null)};
}
function forecast(a:Evidence,tick:number,mode:Mode){
  const pooled=(1+a.wins)/(a.n+2);
  const total=a.stayLikelihood+a.flipLikelihood;
  const temporal=(a.stayLikelihood*likelihood(a,tick,1,1)+a.flipLikelihood*likelihood(a,tick,1,-1))/total;
  const active=mode==='dynamic'||mode==='gated'&&a.first!==null;
  return {...a,pooled,temporal,active,forecast:active?temporal:pooled};
}

/** Both the read and action distributions are fixed before the window.
 * Never condition the action on a purchased label. Unobserved windows
 * advance the task clock, without contributing a Bernoulli outcome. */
export function temporalForecast(scopes:readonly string[],prefix:readonly FileChangeRecord[],rule:TemporalRule,masked:boolean,learning:FileLearningMode='full'){
  if(isMarginRule(rule))return marginForecast(scopes,prefix,rule,masked,learning);
  const state=[initial(),initial()],sources:string[]=[];
  const mode:Mode=rule==='temporal-pooled.v1'?'pooled':rule==='temporal-dynamic.v1'?'dynamic':'gated';
  function add(scope:string,tick:number,y:boolean,id:string){
    const j=scopes.indexOf(scope);
    if(j<0||typeof y!=='boolean')throw Error('invalid temporal evidence source');
    state[j]=observe(state[j],tick,Number(y));sources.push(id);
  }
  for(const [i,r] of prefix.entries()){
    const v=r.verdict,o=r.observation;
    if(!r.applied||!v||!o||o.at>r.task.deadlineAt)continue;
    const y=v.conditionalEligible||v.reason==='unchanged-file'?v.goalAchieved:null;
    const chosen=r.decision.chosenModel,read=r.information?.observation;
    if(!masked&&read&&read.at<=r.task.deadlineAt&&read.bytes===o.files[read.scope]&&
        (y===null||chosen!==read.scope))add(read.scope,i,read.qualifies,read.decisionId);
    if(y!==null)add(chosen,i,y,r.decision.id);
  }
  const tick=prefix.length;
  const arms=state.map(a=>forecast(a,tick,mode));
  const p=arms.map(a=>a.forecast);
  const predictions=Object.fromEntries(scopes.map((s,i)=>[s,p[i]]));
  const temporalGoal={version:'markov-evidence.v1' as const,tick,mode,threshold,arms,sources,preferred:scopes[preferred(p)],
    ...(isArchiveRule(rule)?{archiveClock:tick>=8&&prefix.every((r,i)=>i<8?r.task.phase==='train':
      r.task.phase==='eval'&&r.task.remainingTasks===24-i)}:{})};
  return {predictions,temporalGoal};
}
export type TemporalGoal=ReturnType<typeof temporalForecast>['temporalGoal'];

/** Value only the next action. With fixed present marginals the expected
 * gain is affine in P(both succeed). Evaluate both feasible endpoints.
 * No claim about future dynamics beyond the two successor models. */
export function planTemporal(d:CounterfactualDecisionReceipt,remaining:number,rule:TemporalRule,masked:boolean){
  const g=d.context.temporalGoal as TemporalGoal,scopes=d.candidates!;
  if(isMarginRule(rule)){
    if(g?.version!=='margin-goal.v1')throw Error('missing margin posterior');
    return planMargin(d,g,remaining,rule,masked);
  }
  if(!g||g.version!=='markov-evidence.v1'||!Number.isSafeInteger(remaining)||remaining<1||remaining>16)
    throw Error('temporal planning requires 1..16 remaining windows');
  if(isArchiveRule(rule))return planArchived(d,g,remaining,rule,masked);
  const [x,y]=g.arms.map(a=>a.forecast);
  const law=scopes.map(s=>fileActionDistribution(scopes,s).probabilities[scopes[0]]);
  const current=law[preferred([x,y])];
  const now=current*x+(1-current)*y;
  const projected=g.arms.map(a=>[0,1,2].map(z=>
    forecast(z===2?a:observe(a,g.tick,z),g.tick+1,g.mode).forecast));
  const netByScope=scopes.map((_,target)=>{
    // No incremental label if the chosen file was also inspected.
    const probOther=target===0?1-current:current;
    const values=[0,0,0,0];
    if(remaining>1)for(let k=0;k<4;k++){
      const full=[projected[0][k>>1],projected[1][k&1]];
      const single=[...full];single[target]=projected[target][2];
      values[k]=probOther*(law[preferred(full)]-law[preferred(single)])*(full[0]-full[1]);
    }
    return [Math.max(0,x+y-1),Math.min(x,y),x*y].map(c=>{
      const gain=values[0]*(1-x-y+c)+values[1]*(y-c)+values[2]*(x-c)+values[3]*c;
      return (tariff.benefit+tariff.failedGoal)*gain-FILE_INFORMATION_COST;
    });
  });
  const gains=netByScope.map(v=>rule==='temporal-product.v1'?v[2]:Math.min(v[0],v[1]));
  const j=preferred(gains),keys=['none',...scopes.map(s=>'inspect:'+s)];
  const selected=keys[gains[j]>1e-12?j+1:0];
  return {selected,probabilities:Object.fromEntries(keys.map(k=>[k,Number(k===selected)])),
    predictedGain:Object.fromEntries(keys.map((k,i)=>[k,i?gains[i-1]:0])),
    predictions:Object.fromEntries(keys.map(k=>[k,now])),
    plan:{version:rule,remainingTasks:remaining,horizon:Math.min(2,remaining),currentActionLocked:true,
      consumer:masked?'action-only-feedback.v1':'verified-pair.v1',terminal:remaining===1,netByScope,returnBoundClaimed:false}};
}
