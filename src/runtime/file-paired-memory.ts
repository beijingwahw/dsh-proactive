import { fileActionDistribution, FILE_ACTION_GRID as grid, validateFileActionDraw } from './file-action-sampling.js';
import type { RetentionFilter, RetentionPlan } from './file-paired-retention.js';

const modes=['compact','full','aware','naive','select','first','next','entropy','decode','frozen','reset','shuffle','static','noRead'] as const;
type Mode=typeof modes[number];
export type MemoryConfig={rule:'paired-memory.v1';coins:number[]} & (
  {mode:'shuffle';swaps:number[]} | {mode:Exclude<Mode,'shuffle'>;swaps?:never}
);
export function validMemory(c:MemoryConfig){
  if(!modes.includes(c.mode)||!Array.isArray(c.coins)||c.coins.length!==16)return false;
  for(const v of c.coins)validateFileActionDraw(v);
  return c.mode==='shuffle'?Array.isArray(c.swaps)&&c.swaps.length===96&&
    Array.from(c.swaps).every(v=>v===0||v===1):c.swaps===undefined;
}

const H=fileActionDistribution(['s0','s1'],'s0').probabilities.s0;
const L=fileActionDistribution(['s0','s1'],'s1').probabilities.s0;
const bounded=['compact','select','first','next','entropy'];
const marginal=['select','first','next','entropy','aware'];
export const usesDraw=(mode:Mode)=>mode==='compact'||mode==='decode';

// A redirected action is evidence against success of the inspected
// role. Valuation is conditional on redirect and the verified action bit,
// but before reading the extra bit. Never use action scores or predictions
// as substitutes for that bit.
export function planMemory(mode:Mode,world:RetentionPlan,filter:RetentionFilter,used:number,left:number) {
  const {first,preferred,draw}=world;
  const horizon=Math.min(15,left);
  const remaining=bounded.includes(mode)?4-used:null;
  if(remaining!==null&&(!Number.isInteger(remaining)||remaining<0||remaining>4))throw Error('invalid memory allowance');
  const project=draw!==null&&marginal.includes(mode)?filter.futureGaps(horizon):null;
  const branches=project?[0,1].map(bit=>{
    const z=first?2*bit:bit;
    const t=z+(first?1:2);
    const mass=(1-L)*world.joint[z]+(1-H)*world.joint[t];
    const pass=(1-H)*world.joint[t]/mass;
    const entropy=-pass*Math.log(pass)-(1-pass)*Math.log1p(-pass);
    // Jensen gap of the two alternative decisions. No intervening
    // observations. Future paid windows have exogenous role order.
    const lift=project[z].map((x,j)=>{
      if((j+1)%4===0)return 0;
      const a=(1-L)*x,b=(1-H)*project[t][j];
      return a*b<0?(2*H-1)*Math.min(Math.abs(a),Math.abs(b))/mass:0;
    });
    const value=lift.reduce((a,b)=>a+b,0);
    const admit=!!remaining&&(mode==='first'||(mode==='select'&&value>1e-12)||
      (mode==='next'&&lift[0]>1e-12)||(mode==='entropy'&&entropy>=.5));
    return {mass,pass,entropy,lift,value,admit};
  }):[];
  return {version:'inspection-memory.v1',mode,first,preferred,draw,remaining,horizon,branches};
}
export type MemoryPlan=ReturnType<typeof planMemory>;
type Write={kind:'same'|'write'|'omit'|'invalid'|'decoded'|'marginal';inferred:boolean|null};
const result=(kind:Write['kind'],inferred:boolean|null=null):Write=>({kind,inferred});

// Called only on verified inspection windows. Hiding the action draw
// requires marginalizing selection. With the draw, the middle interval
// identifies the inspected bit exactly. In the upper tail it says nothing.
export function memoryWrite(plan:MemoryPlan,picked:number,hit:boolean,numerator?:number):Write{
  const {first,mode,remaining}=plan;
  if(plan.draw===null||typeof hit!=='boolean'||(picked!==0&&picked!==1))throw Error('invalid memory event');
  if(usesDraw(mode)){
    if(numerator===undefined)throw Error('missing action entropy');
    validateFileActionDraw(numerator);
    if(picked===first){
      if(numerator>=(hit?H:L)*grid)throw Error('inconsistent retained action');
      return result('same');
    }
    if(numerator<L*grid)throw Error('inconsistent redirected action');
    if(numerator<H*grid)return result('decoded',false);
    return result(mode==='compact'&&remaining?'write':'omit');
  }
  if(numerator!==undefined)throw Error('unexpected action entropy');
  if(picked===first)return result('same');
  if(marginal.includes(mode))return result(plan.branches[Number(hit)].admit?'write':'marginal');
  return result(mode==='naive'?'omit':'write');
}
