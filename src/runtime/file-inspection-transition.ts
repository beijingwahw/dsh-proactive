import { fileActionDistribution } from './file-action-sampling.js';
import { FILE_INFORMATION_COST as price, VALID_CONFIG_CHANGE_CONTRACT as goal } from './file-change-contract.js';

const H = fileActionDistribution(['s0','s1'],'s0').probabilities.s0;
const L = fileActionDistribution(['s0','s1'],'s1').probabilities.s0;
const cost = goal.reasoning + goal.action + goal.verification + goal.waitPerMs * goal.maxWindowMs + goal.failedGoal;
const benefit = goal.benefit + goal.failedGoal;
const sum = (xs:number[]) => xs.reduce((a,b)=>a+b,0);
const bit = (z:number,f:number) => (z >> (1-f)) & 1;
const tol = 1e-10;
type Matrix = number[][];
type Sample = {role:number;hit:boolean;disclosed:boolean|null};

function valid(p:number[]) {
  if (!Array.isArray(p) || p.length!==4 || !Array.from(p).every(x=>Number.isFinite(x) && x>=0)
      || Math.abs(sum(p)-1)>tol) throw Error('invalid outcome law');
}

/** Each hidden component is either iid or a four-state chain. The mass is
 * over (component,current truth). An unobserved bit stays marginalized. */
export class TransitionMemory {
  private readonly kernels:Matrix[];
  private mass:Matrix;
  private readonly initial:Matrix;

  constructor(rows:Matrix, chains:Matrix[], iidOnly=false) {
    if (!Array.isArray(rows) || !rows.length || !Array.isArray(chains) || chains.length!==rows.length)
      throw Error('invalid transition prior');
    const stationary=Array.from(rows,q=>{
      valid(q);
      return Array.from({length:4},()=>q.slice());
    });
    for(const m of chains) {
      if (!Array.isArray(m) || m.length!==4) throw Error('invalid transition matrix');
      for(const q of m) valid(q);
    }
    this.kernels=iidOnly ? stationary : stationary.concat(structuredClone(chains));
    this.initial=this.kernels.map((_,i)=>rows[i%rows.length].map(x=>x/this.kernels.length));
    this.mass=structuredClone(this.initial);
  }

  project() {
    const table=Array.from({length:4},()=>[0,0,0,0]);
    for (const [k,m] of this.mass.entries()) for(let z=0;z<4;z++) for(let t=0;t<4;t++)
      table[z][t]+=m[z]*this.kernels[k][z][t];
    return table;
  }

  advance(s:Sample) {
    if (!s || (s.role!==0 && s.role!==1) || typeof s.hit!=='boolean' ||
        (s.disclosed!==null && typeof s.disclosed!=='boolean')) throw Error('invalid observation');
    const mask=[0,1,2,3].map(z=>bit(z,s.role)===Number(s.hit) &&
      (s.disclosed===null || bit(z,1-s.role)===Number(s.disclosed)));
    let mass=0;
    const next=this.mass.map((m,k)=>{
      const q=[0,0,0,0];
      for(let z=0;z<4;z++) if(mask[z]) {
        mass+=m[z];
        for(let t=0;t<4;t++)q[t]+=m[z]*this.kernels[k][z][t];
      }
      return q;
    });
    if (!(mass>0)) throw Error('impossible observation');
    this.mass=next.map(q=>q.map(x=>x/mass));
  }
  reset() { this.mass=structuredClone(this.initial); }
  snapshot() { return structuredClone(this.mass); }
}

function value(q:number[],a:number) {
  const f=a%2;
  const hit=q[3]+H*q[2-f]+(1-(a>=2?L:H))*q[1+f];
  return benefit*hit-cost-(a>=2?price:0);
}

// Group by visible observation, then optimize. Branch probabilities include
// dispatch randomness but the action sampler is independent of tomorrow.
function branch(table:Matrix,a:number,paired:boolean) {
  const groups=new Map<number,number[]>();
  const f=a%2;
  for(let z=0;z<4;z++) {
    const paid=a>=2 && paired;
    const cut=paid && !bit(z,f)?L:H;
    for(const r of [f,1-f]) {
      const event=paid && r!==f ? z : 4+2*r+bit(z,r);
      const q=groups.get(event)??[0,0,0,0];
      for(let t=0;t<4;t++)q[t]+=table[z][t]*(r===f?cut:1-cut);
      groups.set(event,q);
    }
  }
  return [...groups.values()].filter(v=>sum(v)>0).map(v=>{
    const p=sum(v), q=v.map(x=>x/p);
    const direct=Math.max(value(q,0),value(q,1));
    return {p,direct,extra:Math.max(0,Math.max(value(q,2),value(q,3))-direct)};
  });
}

// Exact E[max gain] for independent streams, including an unused read.
function maximum(laws:ReturnType<typeof branch>[]) {
  const cdf=laws.map(()=>0);
  const events=laws.flatMap((law,j)=>law.map(x=>({...x,j}))).sort((a,b)=>a.extra-b.extra);
  let previous=0,expected=0;
  for(const e of events) {
    expected+=(e.extra-previous)*(1-cdf.reduce((a,b)=>a*b,1));
    cdf[e.j]+=e.p;
    previous=e.extra;
  }
  return expected;
}

/** Restricted policy class. Direct dispatches keep the current most likely
 * first role. Either order may be probed, today or after direct feedback.
 * This keeps the menu linear in stream count. Retain myopic ties. */
export function planTransition(tables:Matrix[],horizon:1|2,available:boolean,paired=true,start=0) {
  if (!Array.isArray(tables) || !tables.length || tables.length>64 || !Number.isInteger(start) ||
      start<0 || start>=tables.length || ![1,2].includes(horizon) || typeof available!=='boolean' ||
      typeof paired!=='boolean' || (horizon===2 && !available)) throw Error('invalid transition menu');
  const forecasts=Array.from(tables,m=>{
    if (!Array.isArray(m) || m.length!==4) throw Error('invalid joint forecast');
    const q=Array.from(m,row=>{
      if(!Array.isArray(row) || row.length!==4 || !Array.from(row).every(x=>Number.isFinite(x)&&x>=0))
        throw Error('invalid joint probability');
      return sum(row);
    });
    valid(q);
    return q;
  });
  const first=forecasts.map(q=>Number(q[1]>q[2]+1e-12));
  const laws=horizon===2 ? tables.map((m,j)=>branch(m,first[j],paired)) : [];
  const direct=(law:ReturnType<typeof branch>)=>sum(law.map(x=>x.p*x.direct));
  const base=sum(forecasts.map((q,j)=>value(q,first[j])));
  const future=sum(laws.map(direct));
  const candidates:{selected:number|null;actions:number[];now:number;next:number;value:number}[]=[];
  function push(selected:number|null,actions:number[],now:number,next:number) {
    candidates.push({selected,actions,now,next,value:now+next});
  }
  push(null,first,base,future+maximum(laws));
  if(available)for(let i=0;i<tables.length;i++) {
    const j=(start+i)%tables.length;
    for(const a of [2+first[j],3-first[j]]) {
      const actions=first.slice();
      actions[j]=a;
      const now=base-value(forecasts[j],first[j])+value(forecasts[j],a);
      const next=horizon===1?0:future-direct(laws[j])+direct(branch(tables[j],a,paired));
      push(j,actions,now,next);
    }
  }
  const best=(field:'now'|'value')=>{
    const peak=Math.max(...candidates.map(c=>c[field]));
    return candidates.findIndex(c=>c[field]>=peak-tol);
  };
  const greedy=best('now'), optimal=best('value');
  const gain=candidates[optimal].value-candidates[greedy].value;
  const chosen=gain>tol?optimal:greedy;
  return {version:'transition-plan.v1' as const,price,horizon,available,paired,start,
    forecasts,tables:structuredClone(tables),candidates,greedy,chosen,
    probabilities:candidates.map((_,i)=>Number(i===chosen))};
}
