import { createHash } from 'node:crypto';
import {fileActionDistribution} from './file-action-sampling.js';
import {FILE_INFORMATION_COST as price, VALID_CONFIG_CHANGE_CONTRACT as goal} from './file-change-contract.js';
import { allocateHistory, twoDateValues } from './file-inspection-history-value.js';
import { planTransition, TransitionMemory } from './file-inspection-transition.js';
import type { TransitionPrior } from './file-inspection-transition-trial.js';
import type { inspectionSample } from './file-inspection-design.js';

type Matrix=number[][];
type Sample=ReturnType<typeof inspectionSample>;
const tol=1e-10;
const sum=(v:number[])=>v.reduce((a,b)=>a+b,0);
const role=(v:number[],i=0)=>Number(v[i+1]>v[i]+tol);
const signature=(p:TransitionPrior,h:Sample[][])=>createHash('sha256').update(JSON.stringify([p,h])).digest('hex');

export function projectHistory(prior:TransitionPrior,streams:Sample[][]) {
  return streams.map(samples=>{
    const model=new TransitionMemory(prior.cells,prior.chains);
    for(const sample of samples)model.advance(sample);
    return model.project();
  });
}

/** Evaluate all direct opening vectors. The observation identifies the
 * dispatched role and its verified bit. The closing decision can buy at
 * most one current probe. Streams must be independent under the model. */
export function reserveValue(laws:Matrix[]) {
  if(!Array.isArray(laws)||!laws.length||laws.length>8)throw Error('invalid timing panel');
  const branches=Array.from(laws,t=>{
    twoDateValues(t);
    if(Math.abs(sum(t.map(sum))-1)>tol)throw Error('unnormalized timing law');
    // With one stream, planTransition integrates dispatch probabilities
    // for its preferred role only. Build both event laws explicitly.
    return [0,1].map(f=>directBranches(t,f));
  });
  const candidates=Array.from({length:2**laws.length},(_,mask)=>{
    const actions=branches.map((_,j)=>(mask>>j)&1);
    const selected=branches.map((b,j)=>b[actions[j]]);
    const events=selected.flatMap((b,j)=>b.map(e=>({...e,j}))).sort((a,b)=>a.gain-b.gain);
    let value=sum(events.map(e=>e.p*e.value)),last=0;
    const cdf=laws.map(()=>0);
    for(const e of events){
      value+=(e.gain-last)*(1-cdf.reduce((x,y)=>x*y,1));
      cdf[e.j]+=e.p;
      last=e.gain;
    }
    return {actions,value};
  });
  const peak=Math.max(...candidates.map(c=>c.value));
  return candidates.find(c=>c.value>=peak-tol)!;
}

const H=fileActionDistribution(['s0','s1'],'s0').probabilities.s0;
const L=fileActionDistribution(['s0','s1'],'s1').probabilities.s0;
const benefit=goal.benefit+goal.failedGoal;
const fee=goal.reasoning+goal.action+goal.verification+goal.waitPerMs*goal.maxWindowMs+goal.failedGoal;
function directBranches(t:Matrix,f:number){
  const events=[];
  for(const r of [0,1])for(const hit of [0,1]){
    const rows=t.filter((_,z)=>Number(Boolean(z&(2>>r)))===hit);
    const q=rows[0].map((x,y)=>x+rows[1][y]);
    const m=sum(q);
    if(!m)continue;
    const major=Math.max(q[1],q[2]),minor=Math.min(q[1],q[2]);
    const direct=(q[3]+H*major+(1-H)*minor)/m;
    const paid=(q[3]+H*major+(1-L)*minor)/m;
    events.push({p:m*(r===f?H:1-H),value:benefit*(hit+direct)-2*fee,
      gain:Math.max(0,benefit*(paid-direct)-price)});
  }
  return events;
}

const modes=['flex','opening','archive','wait','never','myopic','frozen','reset','static','shuffle','masked'] as const;
export type TimingMode=typeof modes[number];

export function planTiming(prior:TransitionPrior,streams:Sample[][],mode:TimingMode,start=0){
  if(!modes.includes(mode))throw Error('invalid timing mode');
  if(!Array.isArray(streams)||!streams.length||streams.length>8||
    !Array.from(streams).every(s=>Array.isArray(s)&&s.length===streams[0].length&&s.length<96))
    throw Error('invalid timing streams');
  const compare=mode==='flex'||mode==='opening'||mode==='archive';
  const menu=compare?allocateHistory(prior,streams):null;
  const laws=menu?menu.proposals.map(p=>p.law):projectHistory(prior,streams);
  const reserve=reserveValue(laws);
  const v=laws.map(twoDateValues);
  const direct=v.map(x=>Math.max(x[0],x[1]));
  const baseline=sum(direct);
  const gains=v.map((x,j)=>Math.max(x[2],x[3])-direct[j]);
  const live=Math.max(...gains);
  const archive=menu?.archive??null;
  const alternatives={baseline,live,reserve:reserve.value-baseline,archive,ideal:menu?.ideal??null};
  let actions=v.map(x=>role(x));
  let choice:'archive'|'live'|'direct'|'wait'='direct';
  let request:{stream:number;index:number;role:number;prefix:string}|null=null;
  if(mode==='myopic'){
    const plan=planTransition(laws,1,true,false,start);
    const candidate=plan.candidates[plan.chosen];
    choice=candidate.selected===null?'direct':'live';
    actions=candidate.actions;
  }else if(mode==='wait'||(mode!=='opening'&&mode!=='never'&&mode!=='archive'&&
    alternatives.reserve>Math.max(0,live,archive??0)+tol)){
    choice='wait';
    actions=reserve.actions;
  }else if(mode==='archive'||menu?.choice==='archive'){
    if(!menu||archive===null)throw Error('no available archive');
    choice='archive';
    const j=menu.proposals.findIndex(p=>p.best!==null&&p.best-p.baseline>=archive-tol);
    const p=menu.proposals[j];
    const q=p.offers.find(o=>o.value-p.baseline>=archive-tol)!;
    request={stream:j,index:q.index,role:q.role,prefix:signature(prior,streams)};
    actions[j]=-1; // Dispatch requires an answer first.
  }else if(mode!=='never'&&live>tol){
    choice='live';
    const j=gains.findIndex(x=>x>=live-tol);
    actions[j]=2+role(v[j],2);
  }
  return {version:'inspection-timing.v1' as const,mode,choice,request,actions,laws,alternatives};
}

type Plan=ReturnType<typeof planTiming>;
type Answer=NonNullable<Plan['request']>&{hit:boolean};

/** For an archive, the caller verifies the source and revision against the
 * original task before supplying its bit. Replace the partial observation,
 * never append the same day a second time. */
export function resolveTiming(prior:TransitionPrior,streams:Sample[][],plan:Plan,answer:Answer|null){
  const {request:q}=plan;
  const actions=plan.actions.slice(),laws=plan.laws.slice();
  if(!q){
    if(answer!==null||plan.choice==='archive')throw Error('unexpected archive answer');
    return {actions,laws,streams};
  }
  if(plan.choice!=='archive'||!answer||typeof answer.hit!=='boolean'||q.stream!==answer.stream||
      q.index!==answer.index||q.role!==answer.role||q.prefix!==answer.prefix||
      q.prefix!==signature(prior,streams))throw Error('unbound archive answer');
  const old=streams[q.stream]?.[q.index];
  if(!old||old.disclosed!==null||q.role!==1-old.role)throw Error('unavailable archive');
  const next=streams.map(s=>s.slice());
  next[q.stream][q.index]={...old,disclosed:answer.hit};
  const [law]=projectHistory(prior,[next[q.stream]]);
  actions[q.stream]=role(twoDateValues(law));
  laws[q.stream]=law;
  return {actions,laws,streams:next};
}

export function closeTiming(prior:TransitionPrior,streams:Sample[][],reserve:boolean,start=0){
  const laws=projectHistory(prior,streams);
  const plan=planTransition(laws,1,reserve,true,start);
  return {actions:plan.candidates[plan.chosen].actions,laws};
}
