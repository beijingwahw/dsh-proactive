import { fileActionDistribution, FILE_ACTION_GRID, validateFileActionDraw } from './file-action-sampling.js';
import { FILE_INFORMATION_COST, VALID_CONFIG_CHANGE_CONTRACT } from './file-change-contract.js';
import { type AllocationFact, quoteInspection } from './file-inspection-allocation.js';

const roles=['s0','s1'];
const H=fileActionDistribution(roles,'s0').probabilities.s0;
const L=fileActionDistribution(roles,'s1').probabilities.s0;
const unit=(H-L)*(VALID_CONFIG_CHANGE_CONTRACT.benefit+VALID_CONFIG_CHANGE_CONTRACT.failedGoal);
type Branch = {probability:number; bid:number};
type Sample = {role:number;hit:boolean;disclosed:boolean|null};
export type DesignState={direct:number[];allocation:number[]};
const sum=(xs:number[])=>xs.reduce((a,b)=>a+b,0);

export function inspectionSample(f:AllocationFact, first:number, paid:boolean):Sample {
  const {chosen,draw,inspected,hit}=f;
  validateFileActionDraw(draw);
  const role=first^Number(draw>=H*FILE_ACTION_GRID);
  if ((first!==0&&first!==1)||typeof hit!=='boolean'||(paid?typeof inspected!=='boolean':inspected!==null)||
      chosen!==(first^Number(draw>=(inspected===false?L:H)*FILE_ACTION_GRID))||
      (paid&&chosen===first&&inspected!==hit)) throw Error('invalid inspection observation');
  // The upper tail would have dispatched the alternate role anyway.
  // Its reference is the action, so it is the probe that adds evidence.
  if (chosen!==role) return {role,hit:false,disclosed:hit};
  return {role,hit,disclosed:role===first?null:inspected};
}

export function posterior(rows:number[][], mass:number[], s:Sample) {
  const weights=mass.map((w,i)=>{
    const q=rows[i];
    const z=s.role===0?2*Number(s.hit)+Number(s.disclosed):2*Number(s.disclosed)+Number(s.hit);
    return w*(s.disclosed!==null?q[z]:s.hit?q[3]+q[2-s.role]:q[0]+q[1+s.role]);
  });
  const norm=sum(weights);
  if (!(norm>0)) throw Error('unsupported observation');
  return weights.map(w=>w/norm);
}

// Conditional on the direct role and label, the next first role is known.
// A probe affects only the distribution used to price the next read.
function branches(rows:number[][], s:DesignState, first:number) {
  const q=quoteInspection(rows,s.allocation,first);
  const common:Branch[]=[];
  const splits:{probability:number; blind:number; outcomes:Branch[]}[]=[];
  for(const role of [first,1-first]) for(const hit of [false,true]) {
    const event={role,hit,disclosed:null};
    const direct=posterior(rows,s.direct,event);
    const a=sum(rows.map((r,i)=>r[1]*direct[i]));
    const b=sum(rows.map((r,i)=>r[2]*direct[i]));
    const next=Number(a>b+1e-12);
    const price=(weights:number[])=>unit*sum(rows.map((r,i)=>r[1+next]*weights[i]))-FILE_INFORMATION_COST;
    const blind=price(posterior(rows,s.allocation,event));
    const base=(role===0?2:1)*Number(hit);
    const alt=base+(role===0?1:2);
    const mass=q.joint[base]+q.joint[alt];
    common.push({probability:(role===first?H:1-H)*mass,bid:blind});
    // Middle bin with a failed first role, or either upper-tail outcome.
    const disclosure=role!==first?1-H:hit?0:H-L;
    if(!disclosure) continue;
    const outcomes=[false,true].map(disclosed=>({
      probability:q.joint[disclosed?alt:base]/mass,
      bid:price(posterior(rows,s.allocation,{...event,disclosed})),
    }));
    splits.push({probability:disclosure*mass,blind,outcomes});
  }
  return {common,splits,now:q.net};
}

/** Expected excess next-window net reward over a rival and the no-read
 * option. E[(x-max(0,R))_+] is the integral of the rival CDF from 0 to x.
 * One-step only. Conditional independence between streams is a model
 * assumption. Today's immediate rescue is never counted in this estimate. */
function excess(laws:Branch[][]) {
  const points=[...new Set([0,...laws.flatMap(xs=>xs.map(x=>Math.max(0,x.bid)))])].sort((a,b)=>a-b);
  const cdf=points.map(t=>laws.reduce((p,xs)=>p*sum(xs.filter(x=>x.bid<=t).map(x=>x.probability)),1));
  return (bid:number)=>sum(points.map((t,i)=>cdf[i]*Math.max(0,Math.min(points[i+1]??bid,bid)-t)));
}

export function designInspection(rows:number[][], states:DesignState[], first:number[]){
  if (!states.length||states.length>64||states.length!==first.length) throw Error('invalid design size');
  const nodes=states.map((s,j)=>{
    quoteInspection(rows,s.direct,first[j]);
    return branches(rows,s,first[j]);
  });
  return nodes.map((node,j)=>{
    const rivals=nodes.filter((_,i)=>j!==i);
    const moving=excess(rivals.map(r=>r.common));
    const fixed=Math.max(0,...rivals.map(r=>r.now));
    const value=(score:(x:number)=>number)=>sum(node.splits.map(e=>{
      const diff=sum(e.outcomes.map(y=>y.probability*score(y.bid)))-score(e.blind);
      if (diff < -1e-9 || !Number.isFinite(diff)) throw Error('invalid information value');
      return e.probability*Math.max(0,diff);
    }));
    return {moving:value(moving),fixed:value(x=>Math.max(0,x-fixed)),now:node.now,
      disclosure:sum(node.splits.map(x=>x.probability))};
  });
}

/** Exactly 1/4 for uniform exploration up to grid rounding. Each probability
 * is computed from the sampler's integer bin, including the greedy arm. */
export function collectInspection(values:number[],start:number,coin:number) {
  validateFileActionDraw(coin);
  const n=values.length;
  if(!Number.isSafeInteger(start)||start<0||start>=n||n>64||!Array.from(values).every(Number.isFinite))
    throw Error('invalid collection options');
  const maximum=Math.max(...values);
  const greedy=Array.from({length:n},(_,j)=>(j+start)%n).find(j=>values[j]>=maximum-1e-10)!;
  const quarter=FILE_ACTION_GRID/4;
  const edges=Array.from({length:n+1},(_,j)=>Math.floor(j*quarter/n));
  const selected=coin>=quarter?greedy:edges.findIndex(x=>x>coin)-1;
  const probabilities=[0,...values.map((_,j)=>(edges[j+1]-edges[j])/FILE_ACTION_GRID+Number(j===greedy)*.75)];
  return {greedy,selected,probabilities};
}
