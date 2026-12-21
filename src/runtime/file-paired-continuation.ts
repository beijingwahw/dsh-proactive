import { fileActionDistribution, FILE_ACTION_GRID as grid, validateFileActionDraw } from './file-action-sampling.js';
import type { RetentionFilter, RetentionPlan } from './file-paired-retention.js';

const modes=['tree','one','open','fair','weak','strong','reverse','masked','frozen','reset','shuffle','static','noRead'] as const;
type Mode=typeof modes[number];
export type ContinuationConfig={rule:'paired-continuation.v1';coins:number[]} & (
  {mode:'shuffle';swaps:number[]} | {mode:Exclude<Mode,'shuffle'>;swaps?:never}
);
export function validContinuation(c:ContinuationConfig) {
  if(!modes.includes(c.mode)||!Array.isArray(c.coins)||c.coins.length!==16)return false;
  for(const v of c.coins)validateFileActionDraw(v);
  return c.mode==='shuffle'?Array.isArray(c.swaps)&&c.swaps.length===96&&
    Array.from(c.swaps).every(v=>v===0||v===1):c.swaps===undefined;
}

type Belief=ReturnType<RetentionFilter['snapshot']>;
type Kernel=Belief['kernels'][number];
const H=fileActionDistribution(['s0','s1'],'s0').probabilities.s0;
const L=fileActionDistribution(['s0','s1'],'s1').probabilities.s0;
const sum=(v:number[])=>v.reduce((a,b)=>a+b,0);
const cells=Array.from({length:75},(_,i)=>{
  const a=Math.floor(i/15),b=Math.floor(i/3)%5,r=i%3;
  const x=(2*a+1)/10,y=(2*b+1)/10;
  const t=.25*x*y+.75*(r===0?Math.max(0,x+y-1):r===1?x*y:Math.min(x,y));
  return {a,b,r,q:[1-x-y+t,y-t,x-t,t]};
});

// Precompute P(z0,...,z3 | initial state, kernel) by prepending
// symbols to suffix likelihoods. Only exogenous outcomes enter this
// cache. No belief, actual task, draw or policy decision is cached.
const tables=new Map<Kernel,Float64Array[]>();
function paths(kind:Kernel) {
  const cached=tables.get(kind);
  if(cached)return cached;
  const pool=cells.map(({a,b,r})=>cells.flatMap((c,i)=>{
    switch(kind){
      case 'level':return a-b===c.a-c.b?[i]:[];
      case 'left':return b===c.b&&r===c.r?[i]:[];
      case 'right':return a===c.a&&r===c.r?[i]:[];
      default:return [i];
    }
  }));
  let rows:Float64Array[]=[0,1,2,3].map(z=>Float64Array.from(cells,c=>c.q[z]));
  for(let depth=1;depth<4;depth++){
    const next:Float64Array[]=[];
    rows.forEach((row,k)=>{
      const avg=row.reduce((s,x)=>s+x,0)/75;
      const suffix=cells.map(({a,b,r},i)=>{
        switch(kind){
          case 'stay':return row[i];
          case 'swap':return (7*row[i]+row[15*b+3*a+r])/8;
          case 'standard':return (23*row[i]+avg)/24;
          case 'fast':return (3*row[i]+avg)/4;
          case 'level':case 'left':case 'right':
            return (3*row[i]+pool[i].reduce((s,j)=>s+row[j],0)/pool[i].length)/4;
          default:throw Error('unknown transition');
        }
      });
      for(let z=0;z<4;z++)next[z*rows.length+k]=Float64Array.from(suffix,(p,i)=>p*cells[i].q[z]);
    });
    rows=next;
  }
  tables.set(kind,rows);
  return rows;
}

export function projectFourWindows({kernels,states,probabilities}:Belief) {
  const valid=(p:number[],n:number)=>p.length===n&&Array.from(p).every(x=>Number.isFinite(x)&&x>=0)&&Math.abs(sum(p)-1)<1e-10;
  if(!kernels.length||states.length!==kernels.length||!valid(probabilities,kernels.length))throw Error('invalid mixture');
  const out=new Float64Array(256);
  kernels.forEach((kind,k)=>{
    const state=states[k];
    if(!valid(state,75))throw Error('invalid state');
    const rows=paths(kind);
    for(let h=0;h<256;h++){
      let mass=0;
      const row=rows[h];
      for(let i=0;i<75;i++)mass+=state[i]*row[i];
      out[h]+=probabilities[k]*mass;
    }
  });
  return out;
}

const bit=(z:number,j:number)=>(z>>(1-j))&1;
function score(path:Float64Array,j:number,reference:number) {
  // Keep merges worlds that show the same inspected bit. Redirect
  // reveals both bits. Never condition on the unseen side of a keep.
  let immediate=0;
  const branches=Array.from({length:6},()=>new Float64Array(64));
  for(let z=0;z<4;z++){
    const y=bit(z,j),keep=y?H:L;
    for(let i=0;i<64;i++){
      const p=path[z*64+i];
      immediate+=p*(keep*y+(1-keep)*bit(z,j^1));
      branches[y][i]+=keep*p;
      branches[2+z][i]+=(1-keep)*p;
    }
  }
  const later=[0,0,0],blind=[0,0,0];
  function choose(p:Float64Array,stride:number,target:number[],lag:number){
    let x=0,y=0,m=0;
    for(let i=0;i<p.length;i++){
      const z=Math.floor(i/stride)%4;
      m+=p[i];x+=p[i]*bit(z,0);y+=p[i]*bit(z,1);
    }
    const best=Math.abs(x-y)<=1e-12*m?reference:Number(y>x);
    target[lag]+=best?H*y+(1-H)*x:H*x+(1-H)*y;
    return best;
  }
  function walk(p:Float64Array,lag:number) {
    const n=p.length/4;
    const best=choose(p,n,later,lag);
    if(lag===2)return;
    // Marginalize the unchosen outcome before the next decision.
    for(let action=0;action<2;action++){
      const q=action===best?H:1-H;
      const next=[new Float64Array(n),new Float64Array(n)];
      for(let z=0;z<4;z++){
        const v=next[bit(z,action)];
        for(let i=0;i<n;i++)v[i]+=q*p[z*n+i];
      }
      for(const v of next)walk(v,lag+1);
    }
  }
  for(const branch of branches){
    walk(branch,0);
    for(let k=0;k<3;k++)choose(branch,4**(2-k),blind,k);
  }
  return {immediate,later,blind,one:immediate+later[0],open:immediate+sum(blind),total:immediate+sum(later)};
}

// Expected native hits over precisely one fixed purchase interval.
// Unpaid decisions follow the deployed greedy rule, including its
// exploration and tie breaker. No optimality beyond that rule is implied.
export function evaluateContinuation(belief:Belief,reference:number) {
  if(reference!==0&&reference!==1)throw Error('invalid tie breaker');
  const path=projectFourWindows(belief);
  return [score(path,0,reference),score(path,1,reference)];
}
export function planContinuation(mode:Mode,world:RetentionPlan,filter:RetentionFilter) {
  const {draw,preferred,reference}=world;
  const scores=draw!==null&&['tree','one','open','reverse','masked','shuffle'].includes(mode)?
    evaluateContinuation(filter.snapshot(),reference):null;
  let probability=draw===null?0:.5;
  if(scores){
    const key=mode==='one'||mode==='open'?mode:'total';
    const gap=scores[0][key]-scores[1][key];
    if(Math.abs(gap)>1e-10)probability=(gap>0)!==(mode==='reverse')?7/8:1/8;
  }else if(draw!==null&&(mode==='weak'||mode==='strong')){
    probability=(preferred===0)===(mode==='strong')?7/8:1/8;
  }
  return {version:'four-window.v1',draw,preferred,first:draw===null?preferred:Number(draw>=probability*grid),probability,scores};
}
export type ContinuationPlan=ReturnType<typeof planContinuation>;
