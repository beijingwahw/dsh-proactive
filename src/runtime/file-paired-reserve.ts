import { fileActionDistribution, validateFileActionDraw } from './file-action-sampling.js';
import type { RetentionPlan } from './file-paired-retention.js';

const modes=['reserve','fifo','fixed','adapt','masked','frozen','reset','shuffle','static','noRead'] as const;
type Mode=typeof modes[number];
export type ReserveConfig={rule:'paired-reserve.v1';phase:number;coins:number[]} & (
  {mode:'shuffle';swaps:number[]} | {mode:Exclude<Mode,'shuffle'>;swaps?:never}
);
export function validReserve(c:ReserveConfig) {
  if(!modes.includes(c.mode)||!Number.isInteger(c.phase)||c.phase<0||c.phase>3||
     !Array.isArray(c.coins)||c.coins.length!==16)return false;
  for(const v of c.coins)validateFileActionDraw(v);
  return c.mode==='shuffle'?Array.isArray(c.swaps)&&c.swaps.length===96&&
    Array.from(c.swaps).every(v=>v===0||v===1):c.swaps===undefined;
}

type Offer={gain:number;miss:number};
type Reserve={remaining:number;offers:Offer[]};
const high=fileActionDistribution(['s0','s1'],'s0').probabilities.s0;
export function initialReserve():Reserve {return {remaining:4,offers:[]};}

// A miss consumes one unit. A hit leaves it available to spend again.
// This is a pricing heuristic under iid resampling of past opportunities.
// The deterministic loss bound below never assumes the model is right.
export function marginalLossValue(offers:Offer[],future:number,units:number) {
  if(!Number.isInteger(units)||units<1||units>4||!Number.isInteger(future)||future<0||future>63||
     offers.length>16||!offers.every(o=>o.gain>=0&&o.gain<=1&&o.miss>=0&&o.miss<=1))
    throw Error('invalid loss allocation');
  if(!offers.length||future<units)return 0;
  const values=Array<number>(units+1).fill(0);
  for(let t=0;t<future;t++){
    // Descending updates keep both arguments on the previous horizon.
    for(let b=units;b>=1;b--){
      const cost=values[b]-values[b-1];
      let extra=0;
      for(const o of offers)extra+=Math.max(0,o.gain-o.miss*cost);
      values[b]+=extra/offers.length;
    }
  }
  return Math.max(0,values[units]-values[units-1]);
}

export function planReserve(cfg:ReserveConfig,i:number,world:RetentionPlan,before:Reserve) {
  const {draw,reference,preferred:proposal,joint}=world;
  const {remaining,offers}=before;
  const {mode,phase}=cfg;
  const paid=draw!==null;
  if(!Number.isInteger(i)||i<32||i>95||paid!==(mode!=='noRead'&&i%4===phase)||
    !Number.isInteger(remaining)||remaining<0||remaining>4)throw Error('invalid reserve state');
  const guarded=!['adapt','reset','static','frozen'].includes(mode);
  const counts=guarded&&!paid;
  const challenge=proposal!==reference;
  const forecast=(j:number)=>joint[3]+high*joint[2-j]+(1-high)*joint[1+j];
  const base=forecast(reference),candidate=forecast(proposal);
  const offer=challenge?{gain:Math.max(0,candidate-base),miss:Math.max(0,1-candidate)}:{gain:0,miss:0};
  let future=0;
  for(let t=i+1;t<96;t++)if(mode==='noRead'||t%4!==phase)future++;
  const price=!counts||!remaining||mode==='fifo'?0:mode==='fixed'?.1:marginalLossValue(offers,future,remaining);
  const accept=counts&&challenge&&remaining>0&&(mode==='fifo'||offer.gain-offer.miss*price>1e-12);
  const preferred=counts&&!accept?reference:proposal;
  const first=paid?world.first:preferred;
  return {version:'unpaid-loss.v1',phase,reference,proposal,first,draw,preferred,
    guarded,counts,accept,base,candidate,offer,future,price,before};
}
export type ReservePlan=ReturnType<typeof planReserve>;

// Compare to the fixed training rank on identical exogenous revisions
// and action draws. When both orders agree the coupled difference is 0.
// On a departure, a verified hit cannot lose; anything else risks one.
// A debit is a worst-case charge, never evidence of a counterfactual win.
export function settleReserve(plan:ReservePlan,hit:boolean|null) {
  const charge=Number(plan.accept&&hit!==true);
  const remaining=plan.before.remaining-charge;
  if(remaining<0)throw Error('loss reserve exhausted');
  const offers=plan.counts?[...plan.before.offers,plan.offer].slice(-16):plan.before.offers;
  return {charge,after:{remaining,offers}};
}
