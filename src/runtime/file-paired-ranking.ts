import { FILE_ACTION_GRID as grid, validateFileActionDraw } from './file-action-sampling.js';
import type { PairMass } from './file-paired-switch.js';
import type { RetentionPlan } from './file-paired-retention.js';

const modes=['guard','direction','fresh','adapt','masked','frozen','reset','shuffle','static','noRead','adaptNone'] as const;
type Mode=typeof modes[number];
export type RankingConfig={rule:'paired-ranking.v1'; coins:number[]} & (
  {mode:'shuffle'; swaps:number[]} | {mode:Exclude<Mode,'shuffle'>; swaps?:never}
);

export function validRanking(cfg:RankingConfig) {
  if(!modes.includes(cfg.mode)||!Array.isArray(cfg.coins)||cfg.coins.length!==16)return false;
  for(const x of cfg.coins)validateFileActionDraw(x);
  if(cfg.mode!=='shuffle')return cfg.swaps===undefined;
  return Array.isArray(cfg.swaps)&&cfg.swaps.length===96&&Array.from(cfg.swaps).every(x=>x===0||x===1);
}

const restart=1/8;
type Run={weight:number;right:number;left:number};

/** Separate clock for conditional comparisons. Under a fair inspection
 * and a fixed discordant pair, the probability of seeing BOTH labels
 * is 1-(high+low)/2 in either orientation. Neither a singleton nor a
 * concordance identifies a winner. Time here counts observed contests,
 * not calendar days. There is no anytime error guarantee.
 */
export class Orientation {
  private runs:Run[];
  constructor(anchor:PairMass,fresh:boolean){
    if(anchor.length!==4||!Array.from(anchor).every(x=>x>0&&Number.isFinite(x))||
        Math.abs(anchor.reduce((a,b)=>a+b,0)-1)>1e-12)throw Error('invalid orientation prior');
    const p=anchor[1]/(anchor[1]+anchor[2]);
    const strength=fresh?0:3;
    this.runs=[{weight:1,right:1+strength*p,left:1+strength*(1-p)}];
  }

  predict(){
    const mean=this.runs.reduce((s,r)=>s+r.weight*r.right/(r.right+r.left),0);
    return {events:this.runs.length-1,restart,right:(1-restart)*mean+restart/2};
  }

  observe(labels:(boolean|null)[]){
    if(labels.length!==2||!Array.from(labels).every(x=>x===null||typeof x==='boolean'))
      throw Error('invalid orientation labels');
    if(labels.includes(null)||labels[0]===labels[1])return null;
    if(this.runs.length>16)throw Error('orientation quota exceeded');
    const winner=Number(labels[1]);
    // A new segment starts immediately before the next observed contest.
    const prior=this.runs.map(r=>({...r,weight:r.weight*(1-restart)}));
    prior.push({weight:restart,right:1,left:1});
    let total=0;
    for(const r of prior){
      r.weight*=(winner?r.right:r.left)/(r.left+r.right);
      total+=r.weight;
      r.right+=winner;
      r.left+=1-winner;
    }
    for(const r of prior)r.weight/=total;
    this.runs=prior;
    return winner;
  }
  snapshot(){return this.runs.map(r=>({...r}));}
}

export function rankRoles(mode:Mode,world:RetentionPlan,filter:Orientation){
  const {reference,preferred:proposal,draw}=world;
  const prediction=filter.predict();
  const gap=2*prediction.right-1;
  const direction=Math.abs(gap)<=1e-12?reference:Number(gap>0);
  const consensus=direction===proposal?direction:reference;
  const preferred=mode==='direction'?direction:
    ['guard','fresh','shuffle','masked','noRead'].includes(mode)?consensus:proposal;
  return {version:'discordant-order.v1',...prediction,reference,proposal,direction,preferred,draw,
    first:draw===null?preferred:Number(draw>=grid/2)};
}
export type RankingPlan=ReturnType<typeof rankRoles>;
