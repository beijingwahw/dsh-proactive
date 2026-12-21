import { FILE_ACTION_GRID as grid, validateFileActionDraw } from './file-action-sampling.js';
import { VALID_CONFIG_CHANGE_CONTRACT as contract, FILE_INFORMATION_COST } from './file-change-contract.js';
import type { PairMass } from './file-paired-switch.js';

const modes = ['value','fair','reverse','masked','frozen','reset','shuffle','static','noRead'] as const;
export type ValueMode = typeof modes[number];
export type ValueConfig = {rule:'paired-value.v1'; coins:number[]} & (
  {mode:'shuffle'; swaps:number[]} | {mode:Exclude<ValueMode,'shuffle'>; swaps?:never}
);
export function validValue(cfg: ValueConfig) {
  if (!modes.includes(cfg.mode) || !Array.isArray(cfg.coins) || cfg.coins.length!==16) return false;
  for (const v of cfg.coins) validateFileActionDraw(v);
  if (cfg.mode!=='shuffle') return cfg.swaps===undefined;
  return Array.isArray(cfg.swaps) && cfg.swaps.length===96 && Array.from(cfg.swaps).every(v=>v===0||v===1);
}

const high = Math.floor(19*grid/20)/grid;
const low = Math.floor(grid/20)/grid;
const scale = contract.benefit+contract.failedGoal;
const cost = contract.reasoning+contract.waitPerMs*contract.maxWindowMs+contract.action+
  contract.verification+contract.failedGoal;
type Outcome = [boolean|null,boolean|null];
type Predict = (role:number, labels:Outcome)=>PairMass;

function nextHit(p:PairMass) {
  const x=p[2]+p[3], y=p[1]+p[3];
  return high*Math.max(x,y)+(1-high)*Math.min(x,y);
}

// An inspection always reveals its own label. The action sometimes exposes
// the other label too. Branch only on evidence available to the learner.
function evaluate(first:number, joint:PairMass, predict:Predict) {
  let now=0, next=0, paired=0;
  for(let z=0;z<4;z++){
    const truth:Outcome=[Boolean(z&2),Boolean(z&1)];
    const same=truth[first]?high:low;
    const partial:Outcome=[null,null];
    partial[first]=truth[first];
    now+=joint[z]*(same*Number(truth[first])+(1-same)*Number(truth[1-first]));
    next+=joint[z]*(same*nextHit(predict(first,partial))+(1-same)*nextHit(predict(first,truth)));
    paired+=joint[z]*(1-same);
  }
  return {now,next,paired,net:scale*(now+next)-2*cost-FILE_INFORMATION_COST};
}

/** Two-window prediction. The optional query is reserved for the first
 * window in this experiment. It has no effect on the next window's files.
 */
export function chooseValue(mode:ValueMode, draw:number, joint:PairMass, preferred:number, predict:Predict) {
  validateFileActionDraw(draw);
  const options=[evaluate(0,joint,predict),evaluate(1,joint,predict)];
  const gap=options[0].net-options[1].net;
  const direction=mode==='reverse'?-1:['value','masked','shuffle'].includes(mode)?1:0;
  const threshold=grid/2+(Math.abs(gap)<=1e-10?0:direction*Math.sign(gap)*grid/8);
  const first=Number(draw>=threshold);
  return {version:'two-window.v1',draw,grid,threshold,first,preferred,options,
    preferredProbability:preferred===0?threshold/grid:1-threshold/grid};
}

// A single observation and a fully observed pair occur with different
// probabilities. Assign the residual to the paired symbol so that the
// mean over the two independent draws equals the true binary contrast.
export function estimateValue(preferred:number, inspected:number, p:number, labels:(boolean|null)[]) {
  if (![0,1].includes(preferred)||![0,1].includes(inspected)||![.375,.5,.625].includes(p)||
      labels.length!==2||typeof labels[inspected]!=='boolean'||
      !Array.from(labels).every(y=>typeof y==='boolean'||y===null))throw Error('invalid value probe');
  const k=p===.5?1:4/3;
  const x=labels[preferred],y=labels[1-preferred];
  const pair=x!==null&&y!==null;
  const a=x?(1-p)*k:-1,b=y?-p*k:1;
  let contrast=inspected===preferred?a:b;
  if(pair){
    const u=p*(x?high:low),v=(1-p)*(y?high:low);
    contrast=(Number(x)-Number(y)-u*a-v*b)/(1-u-v);
  }
  const expectedHits=contrast*(2*high-1);
  return {contrast,expectedHits,logicalDelta:scale*expectedHits,pair};
}
