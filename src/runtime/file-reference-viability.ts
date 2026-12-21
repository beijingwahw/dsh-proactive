import {VALID_CONFIG_CHANGE_CONTRACT as tariff,type FileChangeRecord} from './file-change-contract.js';
import {sampleFileAction,type FileActionRandomization} from './file-action-sampling.js';
import {trackingBelief,type TrackingArm,type FileTaskMemorySnapshot} from './file-task-memory.js';

type Memory=Extract<FileTaskMemorySnapshot,{version:'tracking-task-evidence.v1'}>;
type Arm=0|1;
type Pair<T>=[T,T];
type World={arms:Pair<TrackingArm>; margin:number};
type History=Pair<boolean>[];
type Draw='common-zero'|'common-one'|'preferred';
type Ranked={world:World; best:Arm};

import {isAuditSuffixRule,type AuditSuffixRule} from './file-audit-timing.js';

export type ViabilityRule=AuditSuffixRule|'reference-viable.v1'|'viable-free.v1';
export function isViabilityRule(rule:unknown):rule is ViabilityRule {
  return isAuditSuffixRule(rule)||rule==='reference-viable.v1'||rule==='viable-free.v1';
}
const both:Arm[]=[0,1];
const observations:Pair<boolean>[]=[[false,false],[false,true],[true,false],[true,true]];
const {condition,project,probability}=trackingBelief;

function net(p:number){
  return tariff.benefit*p-tariff.reasoning-1000*tariff.waitPerMs-tariff.action-tariff.verification-tariff.failedGoal*(1-p);
}
function rank(worlds:World[],history:History):Ranked[]{
  const rates=both.map(j=>(1+history.filter(x=>x[j]).length)/(2+history.length));
  return worlds.map(world=>{
    const score=(j:Arm)=>net(rates[j]*probability(world.arms[j]));
    return {world,best:score(1)>score(0)?1:0};
  });
}
function select(draw:Draw,best:Arm):Arm {
  return draw==='preferred'?best:draw==='common-zero'?0:1;
}

// All worlds in the successor information set have exactly the same
// observable transcript. Never look at accepted[other] or count a missing
// label as a failed observation.
function successors(ranked:Ranked[],draw:Draw,chosen:Arm,changed:Pair<boolean>,hit:boolean,keep:number){
  const next:World[]=[];
  for(const {world,best} of ranked){
    const ref=select(draw,best);
    const labels=ref===chosen?[hit]:changed[ref]?[false,true]:[false];
    for(const y of labels){
      const advance=(j:Arm)=>{
        const a=world.arms[j];
        return project(j===ref&&changed[j]?condition(a,y):a,keep);
      };
      next.push({arms:[advance(0),advance(1)],margin:world.margin+Number(hit)-Number(y)});
    }
  }
  return next;
}

// Backward induction. A preference must survive BOTH common exploration
// intervals and the middle interval. A continuation can depend on observed
// feedback, but cannot be chosen separately for indistinguishable worlds.
function viable(worlds:World[],history:History,h:number,keep:number):Arm[]{
  if(worlds.some(w=>w.margin<0))return [];
  const relevant=worlds.filter(w=>w.margin<h);
  if(!relevant.length)return both; // at most one lost hit per remaining task
  const ranked=rank(relevant,history);
  if(h===1)return both.filter(j=>ranked.every(r=>r.best===j));
  function survives(draw:Draw,chosen:Arm){
    for(const flags of observations){
      const updated=[...history,flags].slice(-32);
      for(const hit of flags[chosen]?[false,true]:[false]){
        const next=successors(ranked,draw,chosen,flags,hit,keep);
        if(!viable(next,updated,h-1,keep).length)return false;
      }
    }
    return true;
  }
  if(!survives('common-zero',0)||!survives('common-one',1))return [];
  return both.filter(j=>survives('preferred',j));
}

/** Replay at most three completed suffix actions from the last shared
 * reference filter. A single verified rescue is the only starting credit.
 * Assumes timely settled tasks, exogenous revisions and a shared draw.
 * This is a goal-count constraint. It gives no net-return guarantee. */
export function viabilityProof(scopes:readonly string[],prefix:readonly FileChangeRecord[],
    origin:number,remaining:number,current:Memory,keep:number){
  if(scopes.length!==2||!Number.isInteger(remaining)||remaining<1||remaining>4)
    throw Error('invalid reference viability horizon');
  const start=Math.max(origin+1,prefix.length+remaining-4);
  const initial=start===prefix.length?current:prefix[start].priorDecision!.context.conditionalEvidence as Memory;
  const bits=(r:FileChangeRecord):Pair<boolean>=>[r.verdict!.changed[scopes[0]],r.verdict!.changed[scopes[1]]];
  let history=prefix.slice(Math.max(0,start-32),start).map(bits);
  let worlds:World[]=[{arms:[initial.arms[scopes[0]],initial.arms[scopes[1]]],margin:1}];
  for(const r of prefix.slice(start)){
    const {numerator}=r.decision.context.actionRandomization as FileActionRandomization;
    const [a,b]=scopes.map(s=>sampleFileAction(scopes,s,numerator).chosen);
    const draw=a!==b?'preferred':a===scopes[0]?'common-zero':'common-one';
    const chosen=r.decision.chosenModel===scopes[0]?0:1;
    const changed=bits(r);
    worlds=successors(rank(worlds,history),draw,chosen,changed,r.verdict!.goalAchieved!,keep);
    history=[...history,changed].slice(-32);
  }
  const safe=viable(worlds,history,remaining,keep).map(j=>scopes[j]);
  if(!safe.length)throw Error('no viable continuation for settled reference transcript');
  const margins=worlds.map(w=>w.margin);
  return {remaining,worlds:worlds.length,minimum:Math.min(...margins),maximum:Math.max(...margins),safe};
}
