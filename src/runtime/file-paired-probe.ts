import {FILE_ACTION_GRID as grid, validateFileActionDraw} from './file-action-sampling.js';
import {VALID_CONFIG_CHANGE_CONTRACT} from './file-change-contract.js';

export interface ProbeConfig {
  rule:'paired-probe.v1';
  mode:'target'|'uniform'|'masked';
  draws:[number,number][];
  swaps?:never;
}
export function validProbe(cfg:ProbeConfig) {
  if(!['target','uniform','masked'].includes(cfg.mode)||cfg.swaps!==undefined||
     !Array.isArray(cfg.draws)||cfg.draws.length!==64)return false;
  for(const row of cfg.draws){
    if(!Array.isArray(row)||row.length!==2)return false;
    validateFileActionDraw(row[0]);
    validateFileActionDraw(row[1]);
  }
  return true;
}

export function planProbe(mode:ProbeConfig['mode'],draws:[number,number],index:number,spent:number,
    preferred:number,reference:number) {
  const [when,which]=draws;
  validateFileActionDraw(when);
  validateFileActionDraw(which);
  const disagreement=preferred!==reference;
  const left=4-index%4;
  const cutoff=spent?0:left===1?grid:mode==='uniform'?Math.floor(grid/left):
    disagreement?3*grid/4:grid/8;
  const read=when<cutoff;
  const first=read&&disagreement?Number(which>=grid/2):preferred;
  return {version:'probe-draw.v1',when,which,cutoff,grid,probability:cutoff/grid,disagreement,
    read,first,preferred,reference};
}
const high=Math.floor(19*grid/20)/grid, low=Math.floor(grid/20)/grid;
const fee=VALID_CONFIG_CHANGE_CONTRACT.benefit+VALID_CONFIG_CHANGE_CONTRACT.failedGoal;

// Conditional on a fair inspection coin, an independent native action draw,
// stable binary goals, and complete execution. Paired observations are more
// common when the first label fails. Missingness depends on what was seen.
export function probeEstimate(preferred:number,inspected:number,labels:(boolean|null)[]) {
  if(![0,1].includes(preferred)||![0,1].includes(inspected)||labels.length!==2||
     typeof labels[inspected]!=='boolean'||labels.some(y=>y!==null&&typeof y!=='boolean'))
    throw Error('missing or invalid inspection');
  const centered=(preferred===inspected?1:-1)*(labels[inspected]?1:-1);
  const pair=labels[1-inspected]!==null;
  // For discordant labels, the single-label symbol always has the right
  // sign. For equal labels its two signs have identical probability.
  const single=(high+low)/2;
  const contrast=pair?(Number(labels[preferred])-Number(labels[1-preferred]))*
    (1-single/2)/(1-single):centered/2;
  const expectedHits=contrast*(2*high-1);
  return {centered,contrast,expectedHits,logicalDelta:fee*expectedHits,pair};
}
