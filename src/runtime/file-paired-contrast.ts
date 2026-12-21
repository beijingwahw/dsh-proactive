import { fileActionDistribution, FILE_ACTION_GRID, validateFileActionDraw } from './file-action-sampling.js';
import { probeEstimate } from './file-paired-probe.js';
import type { PairMass } from './file-paired-switch.js';
import type { RetentionPlan } from './file-paired-retention.js';
import type { RankingPlan } from './file-paired-ranking.js';

const modes=['minimax','prior','legacy','average','guard','adapt','masked','frozen','reset','shuffle','static','noRead','adaptNone'] as const;
type Mode=typeof modes[number];
export type ContrastConfig={rule:'paired-contrast.v1'; coins:number[]} & (
  {mode:'shuffle'; swaps:number[]} | {mode:Exclude<Mode,'shuffle'>; swaps?:never}
);

export function validContrast(cfg:ContrastConfig) {
  if(!modes.includes(cfg.mode)||!Array.isArray(cfg.coins)||cfg.coins.length!==16)return false;
  for(const x of cfg.coins)validateFileActionDraw(x);
  return cfg.mode==='shuffle'?Array.isArray(cfg.swaps)&&cfg.swaps.length===96&&
    Array.from(cfg.swaps).every(v=>v===0||v===1):cfg.swaps===undefined;
}

const H=fileActionDistribution(['left','right'],'left').probabilities.left;
const L=fileActionDistribution(['left','right'],'right').probabilities.left;
const singlePass=1/(1+Math.sqrt(2-H));
export const bound=(2-H*singlePass)/(2-H);
const minimax={pass:singlePass,fail:bound,pair:bound};
type Coefficients=typeof minimax;

// Among role-antisymmetric, cellwise unbiased estimates, these minimize
// the conditional second moment under the PRE-inspection joint forecast.
// Misspecified forecasts can increase the worst-cell variance.
export function priorCoefficients(q:PairMass):Coefficients {
  const discord=q[1]+q[2];
  if(q.length!==4||!(discord>0)||!Array.from(q).every(x=>x>=0&&Number.isFinite(x))||Math.abs(q.reduce((s,x)=>s+x,0)-1)>1e-12)
    throw Error('invalid contrast prior');
  const pass=discord/(discord+2*q[3]);
  const fail=discord/(discord+2*q[0]);
  const pair=2/(2-H-L+H*pass+L*fail);
  return {pass:pass*pair,fail:fail*pair,pair};
}

/** Target is right label minus left label. A singleton is a signed
 * observation, never an imputed result for the unexecuted action.
 * Requires a fair role coin independent of the native action draw.
 */
export function contrastSample(first:number,labels:(boolean|null)[],c:Coefficients=minimax){
  if((first!==0&&first!==1)||labels.length!==2||typeof labels[first]!=='boolean'||
      !Array.from(labels).every(y=>y===null||typeof y==='boolean'))throw Error('invalid contrast observation');
  if(labels[1-first]!==null)return (Number(labels[1])-Number(labels[0]))*c.pair;
  return (first?1:-1)*(labels[first]?c.pass:-c.fail);
}

export function initialContrast(){
  return {count:0,frozen:0,adaptive:0,combined:0};
}
type Totals=ReturnType<typeof initialContrast>;
const square=(x:number)=>x*x;
const gap=(q:PairMass)=>q[1]-q[2];

// Strong aggregation for scaled squared loss on [-radius,radius].
// Interpolate the two endpoint inequalities. The observed cumulative
// squared gap loss exceeds either expert's by at most 2*radius^2*log(2).
// This does not bound native hits or policy regret on another trajectory.
export function combine(frozen:number,adaptive:number,totals:Totals,radius:number){
  const rate=1/(2*radius*radius);
  const weight=1/(1+Math.exp(rate*(totals.adaptive-totals.frozen)));
  const mix=(endpoint:number)=>-Math.log((1-weight)*Math.exp(-rate*square(endpoint-frozen))+
    weight*Math.exp(-rate*square(endpoint-adaptive)));
  const estimate=radius*(mix(-radius)-mix(radius))/2;
  return {radius,weight,estimate};
}

export function planContrast(mode:Mode,anchor:PairMass,world:RetentionPlan,rank:RankingPlan|undefined,totals:Totals){
  const {reference,draw,preferred:proposal}=world;
  const frozen=gap(anchor),adaptive=gap(world.joint);
  const coefficients=mode==='prior'?priorCoefficients(world.joint):minimax;
  const radius=mode==='prior'?2:mode==='legacy'?1.5:mode==='masked'?1:bound;
  const mix=combine(frozen,adaptive,totals,radius);
  const learn=['minimax','legacy','prior','masked','shuffle','noRead'].includes(mode);
  const estimate=mode==='average'?(frozen+adaptive)/2:learn?mix.estimate:adaptive;
  const side=Math.abs(estimate)<=1e-12?reference:Number(estimate>0);
  if(mode==='guard'&&!rank)throw Error('missing ranking control');
  const preferred=mode==='guard'?rank!.preferred:learn||mode==='average'?side:proposal;
  const method=mode==='legacy'?'probe.v1':mode==='masked'?'inspection':mode==='prior'?'prior':'minimax';
  return {version:'contrast-aggregation.v1',method,learn,reference,proposal,preferred,draw,
    first:draw===null?preferred:Number(draw>=FILE_ACTION_GRID/2),
    frozen,adaptive,coefficients:mode==='legacy'||mode==='masked'?null:coefficients,
    totals:{...totals},radius,weight:learn?mix.weight:mode==='average' ? .5:1,estimate};
}
export type ContrastPlan=ReturnType<typeof planContrast>;

export function updateContrast(plan:ContrastPlan,labels:(boolean|null)[],valid:boolean,swapped:boolean){
  if(!valid||plan.draw===null||!plan.learn)return null;
  const first=swapped?1-plan.first:plan.first;
  const sample=plan.method==='probe.v1'?probeEstimate(1,first,labels).contrast:
    plan.method==='inspection'?probeEstimate(1,first,labels).centered:
      contrastSample(first,labels,plan.coefficients!);
  if(!(Math.abs(sample)<=plan.radius)||plan.totals.count>=16)throw Error('contrast outside contract');
  const prev=plan.totals;
  return {sample,totals:{count:prev.count+1,frozen:prev.frozen+square(sample-plan.frozen),
    adaptive:prev.adaptive+square(sample-plan.adaptive),combined:prev.combined+square(sample-plan.estimate)}};
}
