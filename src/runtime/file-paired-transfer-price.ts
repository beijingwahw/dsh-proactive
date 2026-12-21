import { planReserve, validReserve, type ReserveConfig, type ReservePlan } from './file-paired-reserve.js';
import { filePriceProfile as profile } from './file-paired-price-profile.js';
import type { RetentionPlan } from './file-paired-retention.js';

const modes=['transfer','pooled','global','swappedPrice','fixed','reserve','adapt','masked','frozen','reset','shuffle','static','noRead'] as const;
type Mode=typeof modes[number];
export type TransferConfig={rule:'paired-transfer-price.v1';phase:number;coins:number[]} & (
  {mode:'shuffle';swaps:number[]} | {mode:Exclude<Mode,'shuffle'>;swaps?:never}
);

// Reuse the existing scheduling, probability law and loss accounting.
// The fitted policy changes only the price of an unpaid departure.
function baseConfig(c:TransferConfig):ReserveConfig {
  const base={rule:'paired-reserve.v1' as const,phase:c.phase,coins:c.coins};
  switch(c.mode){
    case 'shuffle':return {...base,mode:'shuffle',swaps:c.swaps};
    case 'transfer':case 'pooled':case 'global':case 'swappedPrice':return {...base,mode:'fifo'};
    default:return {...base,mode:c.mode};
  }
}

export function validTransfer(c:TransferConfig) {
  return modes.includes(c.mode)&&(c.mode==='shuffle'||c.swaps===undefined)&&validReserve(baseConfig(c));
}

type PriceSource='transfer'|'pooled'|'global'|'swappedPrice';
function source(mode:Mode):PriceSource|null {
  switch(mode){
    case 'masked':case 'shuffle':case 'noRead':case 'transfer':return 'transfer';
    case 'pooled':case 'global':case 'swappedPrice':return mode;
    default:return null;
  }
}
export function planTransfer(c:TransferConfig,i:number,world:RetentionPlan,before:ReservePlan['before']) {
  const plan=planReserve(baseConfig(c),i,world,before);
  const selected=source(c.mode);
  if(selected===null)return {...plan,transfer:null};
  const {forecasts,probabilities,reference}=world;
  if(forecasts.length!==7||probabilities.length!==7||
      Math.abs(probabilities.reduce((s,p)=>s+p,0)-1)>1e-10||
      !Array.from(probabilities).every(x=>Number.isFinite(x)&&x>=0&&x<=1))
    throw Error('invalid voting mixture');
  const support=forecasts.reduce((s,q,j)=>
    s+(q[1+reference]>q[2-reference]+1e-12?probabilities[j]:0),0);
  const branch=support>=2/3-1e-12?1:0;
  const cents=selected==='swappedPrice'?profile.transfer[branch^1]:profile[selected][branch];
  const transfer={id:profile.id,source:selected,support,branch,cents};
  const price=plan.counts&&before.remaining>0?cents/100:0;
  const accept=plan.counts&&before.remaining>0&&plan.proposal!==reference&&
    plan.offer.gain-price*plan.offer.miss>1e-12;
  const preferred=plan.counts&&!accept?reference:plan.proposal;
  return {...plan,transfer,price,accept,preferred,first:plan.draw===null?preferred:plan.first};
}
