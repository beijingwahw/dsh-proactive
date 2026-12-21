import { planReserve, validReserve, type ReserveConfig, type ReservePlan } from './file-paired-reserve.js';
import { planTransfer, type TransferConfig } from './file-paired-transfer-price.js';
import { advantageProfile } from './file-paired-advantage-table.js';
import type { RetentionPlan } from './file-paired-retention.js';

const modes=['calibrated','now','ignoreCost','pooled','fixed','transfer','reserve','adapt','masked','frozen','reset','shuffle','static','noRead'] as const;
type Mode=typeof modes[number];
export type AdvantageConfig={rule:'paired-advantage.v1';phase:number;coins:number[]} & (
  {mode:'shuffle';swaps:number[]} | {mode:Exclude<Mode,'shuffle'>;swaps?:never}
);
type Score='calibrated'|'now'|'ignoreCost'|'pooled';
type Cell=Readonly<Record<Score,number|null> & {sources:number}>;
const tolerance=1e-12;

// Each score is a complete contrast. The three additive components are
// separately retained as a diagnostic mean; the worst omissions can differ.
export function selectAdvantage(row:Cell,source:Score) {
  const score=row[source];
  if(!Number.isSafeInteger(row.sources)||row.sources<0||
      (score!==null&&!Number.isFinite(score)))throw Error('invalid historical contrast');
  if(row.sources<6||score===null)return {score:null,accept:false};
  return {score,accept:score>tolerance};
}

function scorer(mode:Mode):Score|null {
  switch(mode){
    case 'calibrated':case 'masked':case 'shuffle':case 'noRead':return 'calibrated';
    case 'now':case 'ignoreCost':case 'pooled':return mode;
    default:return null;
  }
}

function base(c:AdvantageConfig):ReserveConfig {
  const common={rule:'paired-reserve.v1' as const,phase:c.phase,coins:c.coins};
  switch(c.mode){
    case 'shuffle':return {...common,mode:'shuffle',swaps:c.swaps};
    case 'calibrated':case 'now':case 'ignoreCost':case 'pooled':case 'transfer':
      return {...common,mode:'fifo'};
    default:return {...common,mode:c.mode};
  }
}

export function validAdvantage(c:AdvantageConfig) {
  return modes.includes(c.mode)&&(c.mode==='shuffle'||c.swaps===undefined)&&validReserve(base(c));
}

export function planAdvantage(c:AdvantageConfig,i:number,world:RetentionPlan,before:ReservePlan['before']) {
  const source=scorer(c.mode);
  if(source===null){
    // Preserve the original controller, including unguarded, frozen and
    // reset semantics. Never pass the new pooled arm to the B138 trainer.
    const mode=c.mode;
    if(mode!=='fixed'&&mode!=='transfer'&&mode!=='reserve'&&mode!=='adapt'&&
       mode!=='frozen'&&mode!=='reset'&&mode!=='static')throw Error('unknown controller');
    const control:TransferConfig={rule:'paired-transfer-price.v1',mode,phase:c.phase,coins:c.coins};
    return {...planTransfer(control,i,world,before),advantage:null};
  }
  const plan=planReserve(base(c),i,world,before);
  const {reference,forecasts,kernels}=world;
  if(kernels[0]!=='stay'||forecasts.length!==7||!Number.isFinite(plan.offer.gain))
    throw Error('missing calibrated forecast');
  const reason=!plan.counts?'inspection':plan.proposal===reference?'same':
    !before.remaining?'exhausted':'candidate';
  const stay=forecasts[0];
  const stable=stay[1+reference]>stay[2-reference]+tolerance;
  const bin=reason==='candidate'?(stable?3:0)+Number(plan.offer.gain+tolerance>=.05)
    +Number(plan.offer.gain+tolerance>=.15):null;
  const row=bin===null?null:advantageProfile.table[bin];
  const {score,accept}=row?selectAdvantage(row,source):{score:null,accept:false};
  const advantage={id:advantageProfile.id,source,reason,bin,score,
    sources:row?.sources??0,events:row?.events??0,mean:row?.mean??null};
  const preferred=plan.counts&&!accept?reference:plan.proposal;
  return {...plan,transfer:null,advantage,price:0,accept,preferred,
    first:plan.draw===null?preferred:plan.first};
}
export type AdvantagePlan=ReturnType<typeof planAdvantage>;
