import { isDeepStrictEqual as equal } from 'node:util';
import { importanceWeights } from '../core/off-policy-evaluation.js';
import { fileActionDistribution, FILE_ACTION_GRID as grid, validateFileActionDraw } from './file-action-sampling.js';
import { FILE_INFORMATION_COST, VALID_CONFIG_CHANGE_CONTRACT } from './file-change-contract.js';
import type { InspectionExperiment } from './file-inspection-experiment.js';
import { selectInspection } from './file-inspection-allocation.js';

type Plan=ReturnType<InspectionExperiment['plan']>['plan'];
type Fact=ReturnType<InspectionExperiment['settle']>;
type Log={panel:number;index:number;key:string;plan:Plan;facts:Fact[]};
type TrialContext={model:string;streams:number;firstAt:number};
const roles=['s0','s1'];
const high=fileActionDistribution(roles,'s0').probabilities.s0*grid;
const low=fileActionDistribution(roles,'s1').probabilities.s0*grid;
const unit=VALID_CONFIG_CHANGE_CONTRACT.benefit+VALID_CONFIG_CHANGE_CONTRACT.failedGoal;
const arm=(j:number|null)=>j===null?0:j+1;
const sum=(xs:number[])=>xs.reduce((a,b)=>a+b,0);
const round=(value:number)=>Math.round(value*1e8)/1e8;

/** Exact two-sided 95% randomization radius, in units of HALF a rescue.
 * Conditional on the fixed dispatch draws, one eligible proposal gives
 * +/-1. Two eligible proposals give +/-2 if labels match, 0 otherwise.
 * Maximize the discrete quantile over every possible count of matches. */
export function halfHitRadius(single:number,double:number) {
  if (![single,double].every(v=>Number.isInteger(v)&&v>=0)||single+double>192)
    throw Error('invalid number of randomized comparisons');
  let mass=new Map<number,bigint>([[0,1n]]);
  const step=(size:number)=>{
    const next=new Map<number,bigint>();
    for(const [v,w] of mass) for(const x of [v-size,v+size]) next.set(x,(next.get(x)??0n)+w);
    mass=next;
  };
  for(let i=0;i<single;i++) step(1);
  let radius=0;
  for(let k=0;k<=double;k++) {
    const total=1n<<BigInt(single+k);
    let outside=0n;
    for(const [v,w] of mass) if(Math.abs(v)>radius) outside+=w;
    while(20n*outside>total) {
      radius++;
      outside-=(mass.get(radius)??0n)+(mass.get(-radius)??0n);
    }
    if(k<double) step(2);
  }
  return radius;
}

function examine(row:Log,context:TrialContext,remaining:number,tape:number[][],known:Set<string>) {
  const {panel,index,plan:p,facts}=row;
  const n=context.streams,at=context.firstAt+3000*index;
  const reserve=(v:string|null)=>{
    if(typeof v!=='string'||!v||known.has(v)) throw Error('missing or duplicate trial identity');
    known.add(v);
  };
  reserve(row.key);
  if(p.version!=='inspection-trial.v1'||p.mode!=='randomized'||p.phase!=='test'||p.price!==FILE_INFORMATION_COST||
     p.index!==index||p.model!==context.model||p.remaining!==remaining||remaining<1||
     !equal(p.orders,Array(n).fill(0))||!equal(p.ordering,p.reference.map(q=>[1-q.first,q.first]))||
     facts.length!==n||p.quotes.length!==n||p.reference.length!==n||
     p.coin!==tape[panel][index]||!equal(p.direct,p.reference.map(x=>x.joint))||
     !equal(p.candidates,['none',...p.quotes.map((q,j)=>j+'/s'+q.first)]))
    throw Error('invalid trial context');
  validateFileActionDraw(p.coin);
  const select=(quotes:Plan['quotes'])=>selectInspection(quotes,(index-32)%n,0).winner;
  const a=select(p.quotes),b=select(p.reference);
  const selected=p.coin<grid/2?a:b;
  const mu=p.candidates.map((_,j)=>(Number(j===arm(a))+Number(j===arm(b)))/2);
  if(p.retain!==a||p.mask!==b||p.lottery!==(a!==b)||p.selected!==selected||!equal(mu,p.probabilities))
    throw Error('missing or inconsistent trial propensity');
  const can=facts.map((f,j)=>{
    reserve(f.key);reserve(f.action);reserve(f.query);reserve(f.attempt);reserve(f.operation);
    if(!Number.isSafeInteger(f.observedAt)||f.observedAt<at+1000||f.observedAt>at+2000)
      throw Error('trial outcome outside verification window');
    validateFileActionDraw(f.draw);
    const first=p.quotes[j].first,paid=selected===j;
    if(paid){reserve(f.inspection);reserve(f.probeAttempt);}
    if(first!==p.reference[j].first||typeof f.hit!=='boolean'||
       (paid?typeof f.inspected!=='boolean':f.inspected!==null||f.inspection!==null||f.probeAttempt!==null)||
       f.chosen!==(first^Number(f.draw>=(f.inspected===false?low:high)))||
       (paid&&first===f.chosen&&f.inspected!==f.hit)) throw Error('unverified trial feedback');
    return f.draw>=low&&f.draw<high&&!(paid?f.inspected:f.hit);
  });
  const eligible=(j:number|null)=>j!==null&&can[j];
  const rescue=selected!==null&&can[selected]&&facts[selected].hit;
  const reward=unit*Number(rescue)-FILE_INFORMATION_COST*Number(selected!==null);
  if(reward< -0.4||reward>10.1) throw Error('reward outside registered range');
  const u=Number(eligible(a)),v=Number(eligible(b));
  const sign=Number(selected===a)-Number(selected===b);
  const knownHit=sign*Number(rescue);
  const fee=FILE_INFORMATION_COST*(Number(a!==null)-Number(b!==null));
  const unknown=a===b?0:selected===a?-v:u;
  const halfHits=u-v+2*sign*(2*Number(rescue)-Number(eligible(selected)));
  return {key:row.key,panel,index,behavior:p.probabilities,action:arm(selected),retain:arm(a),mask:arm(b),
    reward,eligible:a===b?0:u+v,halfHits,fee,low:knownHit+Math.min(0,unknown),high:knownHit+Math.max(0,unknown)};
}

/** Only verified randomized test receipts, in registered order. One-step
 * weights identify an entire path here because the shared direct history
 * and the two proposals are invariant to earlier allocation coins. */
export function evaluateInspectionTrial(log:Log[],tape:number[][],context:TrialContext) {
  if(!Array.isArray(log)||log.length!==192||!Array.isArray(tape)||tape.length!==4||
     !Array.from(tape).every(t=>Array.isArray(t)&&t.length===96&&Array.from(t).every(v=>Number.isSafeInteger(v)&&v>=0&&v<grid)))
    throw Error('incomplete trial');
  const n=context.streams,seen=new Set<string>();
  if(!Number.isSafeInteger(n)||n<1||n>64||typeof context.model!=='string'||!/^[a-f0-9]{64}$/.test(context.model)||
     !Number.isSafeInteger(context.firstAt)||context.firstAt<0||!Number.isSafeInteger(context.firstAt+288000))
    throw Error('invalid registered context');
  // All 16 collection slots have been used before the test starts.
  let remaining=0;
  const rows=Array.from(log,(r,i)=>{
    if(r.panel!==Math.floor(i/48)||r.index!==48+i%48) throw Error('trial gap or duplicate');
    if(r.index===48) remaining=64-16;
    const entry=examine(r,context,remaining,tape,seen);
    if(r.plan.selected!==null) remaining--;
    return entry;
  });
  const episodes=rows.map((r,i)=>({states:[i,192],actions:[r.action],rewards:[r.reward]}));
  const behavior={numActions:n+1,prob:(s:number,j:number)=>rows[s].behavior[j]};
  function evaluate(key:'retain'|'mask') {
    const target={numActions:n+1,prob:(s:number,j:number)=>Number(rows[s][key]===j)};
    const w=importanceWeights(episodes,target,behavior).map(x=>x.trajectory);
    const weight=sum(w),ss=sum(w.map(x=>x*x));
    const ess=ss?weight*weight/ss:0;
    return {weight,maximum:Math.max(...w),ess,ips:ess<64?null:round(sum(w.map((x,i)=>x*rows[i].reward)))};
  }
  const retain=evaluate('retain'),mask=evaluate('mask');
  const single=rows.filter(r=>r.eligible===1).length,double=rows.filter(r=>r.eligible===2).length;
  const radius=halfHitRadius(single,double);
  const center=sum(rows.map(r=>r.halfHits));
  const cost=sum(rows.map(r=>r.fee));
  const credits=(hits:number)=>round(unit*hits-cost);
  const feasible=[credits(sum(rows.map(r=>r.low))),credits(sum(rows.map(r=>r.high)))];
  const interval=[Math.max(feasible[0],credits((center-radius)/2)),Math.min(feasible[1],credits((center+radius)/2))];
  const informative=retain.ips!==null&&mask.ips!==null&&interval[0]<=interval[1];
  return {retain,mask,disagreements:rows.filter(r=>r.retain!==r.mask).length,single,double,radius,feasible,
    estimate:informative?credits(center/2):null,interval:informative?interval:null,
    verdict:!informative?'unidentified':interval[0]>0?'positive':interval[1]<0?'negative':'inconclusive',
    rows};
}
