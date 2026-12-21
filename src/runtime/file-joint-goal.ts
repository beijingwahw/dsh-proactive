import type {CounterfactualDecisionReceipt} from './counterfactual-decision-ledger.js';
import {fileActionDistribution} from './file-action-sampling.js';
import {FILE_INFORMATION_COST, VALID_CONFIG_CHANGE_CONTRACT as tariff, type FileChangeRecord} from './file-change-contract.js';

export type JointRule='joint-horizon.v1'|'joint-short.v1'|'joint-independent.v1'|'joint-lock.v1';
export function isJointRule(x:unknown):x is JointRule {
  return x==='joint-horizon.v1'||x==='joint-short.v1'||x==='joint-independent.v1'||x==='joint-lock.v1';
}

type Counts=[number,number,number,number]; // hits and misses in candidate order
type Pair='none'|'hit'|'miss'|'different';
const scale=tariff.benefit+tariff.failedGoal;
const tolerance=1e-12;

function inverseBeta(a:number,b:number){
  let v=a+b+1;
  for(let k=1;k<=Math.min(a,b);k++)v*= (a+b+1-k)/k;
  return v;
}

function posterior([a,b,c,d]:Counts,pair:Pair,independent:boolean){
  const x=(a+1)/(a+b+2),y=(c+1)/(c+d+2);
  const wins=a+c-Number(pair==='hit'), misses=b+d-Number(pair==='miss');
  const shared=(wins+1)/(wins+misses+2);
  const normal=inverseBeta(a,b)*inverseBeta(c,d);
  const common=independent||pair==='different'?0:normal/(normal+inverseBeta(wins,misses));
  // A tiny independent component can still break a tie. Keep its likelihood
  // separately, avoiding cancellation in 1 - common.
  const free=independent||pair==='different'?1:inverseBeta(wins,misses)/(normal+inverseBeta(wins,misses));
  const preferred=Number((a+1)*(c+d+2)<(c+1)*(a+b+2));
  return {x,y,shared,common,free,preferred};
}

/** Rebuild from admitted outcomes only. A valid unchanged manifest is a
 * non-goal here, but supplies no conditional validity training label. */
export function jointForecast(scopes:readonly string[],prefix:readonly FileChangeRecord[],rule:JointRule,masked:boolean) {
  const counts:Counts=[0,0,0,0];
  const sources:string[]=[];
  let pair:Pair='none';
  for(const r of prefix){
    const v=r.verdict, o=r.observation;
    if(!r.applied||!v||!o||o.at>r.task.deadlineAt)continue;
    const chosen=r.decision.chosenModel, read=r.information?.observation;
    const outcome=v.conditionalEligible||v.reason==='unchanged-file'?v.goalAchieved:null;
    const extra=!masked&&read&&read.at<=r.task.deadlineAt&&read.bytes===o.files[read.scope]&&
      (outcome===null||chosen!==read.scope)?read:undefined;
    if(extra){
      counts[2*scopes.indexOf(extra.scope)+Number(!extra.qualifies)]++;
      sources.push(extra.decisionId);
    }
    if(outcome!==null){
      counts[2*scopes.indexOf(chosen)+Number(!outcome)]++;
      sources.push(r.decision.id);
      if(extra){
        if(pair!=='none')throw Error('joint goal allows only one paired read');
        pair=outcome!==extra.qualifies?'different':outcome?'hit':'miss';
      }
    }
  }
  const independent=rule==='joint-independent.v1';
  const {x,y,shared,common,free,preferred}=posterior(counts,pair,independent);
  const cells=[common*(1-shared)+free*(1-x)*(1-y),free*(1-x)*y,free*x*(1-y),common*shared+free*x*y];
  const predictions={[scopes[0]]:common*shared+free*x,[scopes[1]]:common*shared+free*y};
  const jointGoal={version:'paired-goal-mixture.v1' as const,independent,counts,pair,sources,
    commonProbability:common,cells,preferred:scopes[preferred]};
  return {predictions,jointGoal};
}

export type JointGoal=ReturnType<typeof jointForecast>['jointGoal'];

export function conditionJointGoal(scopes:readonly string[],goal:JointGoal,scope:string,hit:boolean){
  const [a,b,c,d]=goal.cells;
  const mass=scope===scopes[0]?(hit?[c,d]:[a,b]):(hit?[b,d]:[a,c]);
  return {[scope]:Number(hit),[scopes[Number(scope===scopes[0])]]:mass[1]/(mass[0]+mass[1])};
}

function increment(counts:Counts,j:number,y:number):Counts{
  const copy:Counts=[...counts];
  copy[2*j+1-y]++;
  return copy;
}

type Future={base:number;option:number;spend:number};

/** The common component has zero action advantage at every depth.
 * Both components rank the files by the independent Beta means. Thus the
 * no-read tail needs only four counts and one scalar independent value;
 * waiting still uses the updated mixture after EACH observed label. */
export function planJoint(prior:CounterfactualDecisionReceipt,remaining:number,rule:JointRule,masked:boolean){
  const scopes=prior.candidates!,goal=prior.context.jointGoal as JointGoal;
  const independent=rule==='joint-independent.v1',locked=rule==='joint-lock.v1';
  if(!goal||goal.independent!==independent||goal.pair!=='none'||!Number.isInteger(remaining)||remaining<1||remaining>16)
    throw Error('joint planning requires an unspent read and 1..16 windows');
  const horizon=rule==='joint-short.v1'?Math.min(5,remaining):remaining;
  const law=scopes.map(s=>scopes.map(k=>fileActionDistribution(scopes,s).probabilities[k]));
  const cache=new Map<number,Future>();
  const keys=['none',...scopes.map(s=>'inspect:'+s)];
  const named=(values:number[])=>Object.fromEntries(keys.map((k,i)=>[k,values[i]]));
  const now=[0,0,0],total=[0,0,0],gain=[0,0,0];
  let waitOption=0,waitSpendProbability=0,choice=0;
  // No shared memo across users, policies, or calls. The flag avoids
  // planning a second purchase in subtrees reached by a paired read.
  function visit(s:Counts,h:number,spent=false):Future {
    if(!h)return {base:0,option:0,spend:0};
    // Four counts, each <= 128 historical observations plus 16 projected.
    const key=s.reduce((k,v)=>k*256+v,h*2+Number(spent));
    const cached=cache.get(key);
    if(cached)return cached;
    const {x,y,common,free,shared,preferred}=posterior(s,'none',independent);
    const policy=law[preferred],immediate=policy[0]*x+policy[1]*y;
    let base=immediate,wait=0,spend=0;
    const child:number[][]=[[],[]];
    for(let j=0;j<2;j++)for(let hit=0;hit<2;hit++){
      const p=j?y:x;
      const next=visit(increment(s,j,hit),h-1,spent);
      child[j][hit]=next.base;
      base+=policy[j]*(hit?p:1-p)*next.base;
      const w=policy[j]*(common*(hit?shared:1-shared)+free*(hit?p:1-p));
      wait+=w*next.option;
      spend+=w*next.spend;
    }
    const result:Future={base,option:0,spend:0};
    if(!spent){
      const bought=[0,0],current=[0,0];
      for(let u=0;u<2;u++)for(let v=0;v<2;v++){
        const w=(u?x:1-x)*(v?y:1-y);
        const both=visit(increment(increment(s,0,u),1,v),h-1,true).base;
        for(let t=0;t<2;t++){
          const act=law[(t?v:u)?t:1-t];
          const hit=act[0]*u+act[1]*v;
          current[t]+=w*hit;
          bought[t]+=w*(hit+act[t]*child[t][t?v:u]+act[1-t]*both);
        }
      }
      const gains=bought.map(z=>scale*free*(z-base)-FILE_INFORMATION_COST);
      const best=gains[1]>gains[0]+tolerance?1:0;
      const buy=gains[best]>wait+tolerance;
      result.option=buy?gains[best]:wait;
      result.spend=buy?1:spend;
      if(h===horizon){
        choice=buy?best+1:0;
        waitOption=wait;
        waitSpendProbability=Math.min(1,spend);
        for(let k=0;k<3;k++){
          now[k]=common*shared+free*(k?current[k-1]:immediate);
          total[k]=h*common*shared+free*(k?bought[k-1]:base);
          if(k)gain[k]=gains[k-1];
        }
      }
    }
    cache.set(key,result);
    return result;
  }
  visit(goal.counts,horizon);
  const selected=keys[choice];
  return {selected,probabilities:named(keys.map(k=>Number(k===selected))),
    predictions:named(locked?now.map(()=>now[0]):now),
    predictedGain:named([0,gain[1]-waitOption,gain[2]-waitOption]),
    plan:{version:rule,horizon,remainingTasks:remaining,quotePolicy:locked?'joint-horizon.v1':rule,
      currentActionLocked:locked,consumer:masked?'action-only-feedback.v1':'verified-pair.v1',
      referenceImmediate:named(now),expectedGoals:named(total),buyGain:named(gain),waitOption,
      waitSpendProbability,returnBoundClaimed:false}};
}
