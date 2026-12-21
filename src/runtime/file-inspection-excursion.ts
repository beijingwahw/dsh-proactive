import { FILE_ACTION_GRID, fileActionDistribution } from './file-action-sampling.js';
import { FILE_INFORMATION_COST, VALID_CONFIG_CHANGE_CONTRACT as contract } from './file-change-contract.js';
import type { AllocationFact } from './file-inspection-allocation.js';
import { inspectionSample } from './file-inspection-design.js';
import { planTransition } from './file-inspection-transition.js';

const grid=FILE_ACTION_GRID;
const H=fileActionDistribution(['s0','s1'],'s0').actionDistribution.thresholds.s0;
const L=fileActionDistribution(['s0','s1'],'s1').actionDistribution.thresholds.s0;
const reward=10*(contract.benefit+contract.failedGoal),fee=10*FILE_INFORMATION_COST;
const bit=(z:number,f:number)=>Boolean(z & (2>>f));
const states=[0,1,2,3];
type Table=number[][];
type Signal=ReturnType<typeof inspectionSample>;
export type Bounds={lower:number;upper:number};
export type Opening={direct:number[];paired:number[];tables:Table[];facts:AllocationFact[];chosen:number[]};
const extrema=(values:number[]):Bounds=>({lower:Math.min(...values),upper:Math.max(...values)});
const compatible=(s:Signal,z:number)=>bit(z,s.role)===s.hit &&
  (s.disclosed===null || bit(z,1-s.role)===s.disclosed);

function consistent(a:number,f:AllocationFact) {
  const sample=inspectionSample(f,a%2,a>=2);
  return states.filter(z=>compatible(sample,z));
}
function replay(z:number,a:number,draw:number) {
  const first=a%2;
  const inspected=a>=2?bit(z,first):null;
  const chosen=first^Number(draw>=(inspected===false?L:H));
  const hit=bit(z,chosen);
  return {pay:reward*Number(hit)-fee*Number(a>=2),
    sample:inspectionSample({chosen,hit,inspected,draw},first,a>=2)};
}

// Condition the pre-action pair forecast on the branch's own observed
// symbols. The next direct choice cannot see an uninspected label.
function continuation(table:Table,s:Signal) {
  let diff=0,mass=0;
  for(const z of states)if(compatible(s,z)){
    const row=table[z];
    diff+=row[1]-row[2];
    mass+=row[0]+row[1]+row[2]+row[3];
  }
  if(!(mass>0))throw Error('unsupported excursion branch');
  return Number(diff>1e-12*mass);
}

function validActions(actions:number[],n:number,direct=false) {
  if(!Array.isArray(actions) || actions.length!==n ||
     !Array.from(actions).every(a=>Number.isInteger(a)&&a>=0&&a<(direct?2:4)) ||
     actions.filter(a=>a>=2).length>1)throw Error('invalid excursion actions');
}

export function excursionInterval(open:Opening,next:number[],facts:AllocationFact[]) {
  const n=open.tables.length;
  if(!n || n>8 || open.facts.length!==n || facts.length!==n)throw Error('incomplete excursion');
  for(const a of [open.direct,open.paired,open.chosen])validActions(a,n);
  validActions(next,n,true);
  if(![open.direct,open.paired].some(a=>a.every((k,j)=>k===open.chosen[j])))
    throw Error('unregistered treatment');
  // Validate probability masses independently of the treatment label.
  planTransition(open.tables,1,false);
  const streams=Array.from({length:n},(_,j)=>{
    const today=consistent(open.chosen[j],open.facts[j]);
    const tomorrow=consistent(next[j],facts[j]);
    const draw=open.facts[j].draw;
    const table=open.tables[j];
    const given=inspectionSample(open.facts[j],open.chosen[j]%2,open.chosen[j]>=2);
    if(continuation(table,given)!==next[j])throw Error('wrong common continuation');
    const now:number[]=[],later:number[]=[],total:number[]=[];
    for(const z of today) {
      const d=replay(z,open.direct[j],draw),p=replay(z,open.paired[j],draw);
      const da=continuation(table,d.sample),pa=continuation(table,p.sample);
      for(const y of tomorrow) {
        const x=p.pay-d.pay;
        const v=replay(y,pa,facts[j].draw).pay-replay(y,da,facts[j].draw).pay;
        now.push(x);
        later.push(v);
        total.push(x+v);
      }
    }
    if(!total.length)throw Error('contradictory excursion evidence');
    return {now:extrema(now),later:extrema(later),total:extrema(total),worlds:total.length};
  });
  const sum=(key:'now'|'later'|'total')=>streams.reduce((s,x)=>({
    lower:s.lower+x[key].lower,upper:s.upper+x[key].upper}),{lower:0,upper:0});
  return {unit:'tenths' as const,now:sum('now'),later:sum('later'),total:sum('total'),streams};
}

export function releaseProbability(bound:Bounds) {
  if(!bound || !Number.isSafeInteger(bound.lower) || !Number.isSafeInteger(bound.upper) ||
     bound.lower>bound.upper)throw Error('invalid excursion interval');
  return bound.lower>0 ? 0.75 : bound.upper<0 ? 0.25 : 0.5;
}

export function chooseOpening(direct:number[],paired:number[],probability:number,coin:number) {
  const n=direct.length;
  if(!n || n>8 || ![0,.25,.5,.75,1].includes(probability) ||
      !Number.isSafeInteger(coin) || coin<0 || coin>=grid)throw Error('invalid assignment');
  validActions(direct,n);
  validActions(paired,n);
  const distinct=paired.some((a,j)=>a!==direct[j]);
  const assigned=Number(coin<grid*probability);
  const actions=assigned?paired:direct;
  const choices=distinct?[direct.slice(),paired.slice()]:[direct.slice()];
  const probabilities=distinct?[1-probability,probability]:[1];
  const chosen=distinct?assigned:0;
  const readProbabilities=Array(n+1).fill(0) as number[];
  choices.forEach((a,i)=>{readProbabilities[1+a.findIndex(x=>x>=2)]+=probabilities[i];});
  return {coin,distinct,assigned,probability,choices,probabilities,chosen,actions:actions.slice(),readProbabilities};
}
