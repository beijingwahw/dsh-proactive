import {sampleChoice,stressAcquisition,validAcquisition} from './file-paired-acquisition.js';
import {projectFourWindows} from './file-paired-continuation.js';
import {FILE_ACTION_GRID as grid} from './file-action-sampling.js';
import type {RetentionFilter,RetentionPlan} from './file-paired-retention.js';

const modes=['full','pooled','masked','shuffle','frozen','reset','static'] as const;
export type RobustConfig={rule:'paired-robust.v1';coins:number[]} & (
  {mode:'shuffle';swaps:number[]} | {mode:Exclude<typeof modes[number],'shuffle'>;swaps?:never}
);
export function validRobust(c:RobustConfig){
  if(c.rule!=='paired-robust.v1'||!modes.includes(c.mode))return false;
  if(c.mode==='shuffle')return validAcquisition({...c,rule:'paired-acquisition.v1'});
  return validAcquisition({...c,rule:'paired-acquisition.v1',mode:'impact'});
}

// Columns are the two paid policies, always relative to the SAME no-read
// continuation. This is a finite model sensitivity test, no coverage claim.
export function robustChoice(values:number[][]){
  if(!values.length||!Array.from(values).every(row=>Array.isArray(row)&&row.length===2&&
    Array.from(row).every(Number.isFinite)))throw Error('invalid kernel advantages');
  const floor=[0,1].map(k=>Math.min(...values.map(row=>row[k])));
  const eligible=floor.map(x=>x>1e-10);
  const parts=!eligible[0]&&!eligible[1]?[16,0,0]:
    eligible.every(Boolean)&&Math.abs(floor[0]-floor[1])<=1e-10?[0,8,8]:
    floor[0]>floor[1]?[0,16,0]:[0,0,16];
  return {floor,parts};
}

export function planRobust(cfg:RobustConfig,i:number,filter:RetentionFilter,world:RetentionPlan){
  if(!Number.isInteger(i)||i<32||i>=96||i%4)throw Error('not a four-window decision');
  const state=filter.snapshot(),{preferred,reference}=world;
  const locked=cfg.mode==='static'||cfg.mode==='reset'||cfg.mode==='frozen';
  const law=projectFourWindows(state);
  const {forecast,evaluate}=stressAcquisition(law,preferred,reference,locked);
  const values=state.kernels.map((kind,k)=>evaluate(projectFourWindows({
    kernels:[kind],states:[state.states[k]],probabilities:[1]
  })));
  const pooled=forecast.options.map(o=>o.net);
  for(const j of [0,1]){
    const mean=values.reduce((s,v,k)=>s+v[j]*state.probabilities[k],0);
    if(Math.abs(mean-pooled[j])>1e-9)throw Error('inconsistent contingent value');
  }
  const {floor,parts}=robustChoice(cfg.mode==='pooled'?[pooled]:values);
  const draw=cfg.coins[(i-32)/4],choice=sampleChoice(parts,draw);
  const stress={unit:'work-credit',reference:'none',kernels:state.kernels,values,floor,
    criterion:cfg.mode==='pooled'?'mean':'minimum'};
  return {version:cfg.rule,horizon:4,draw,grid,forecast,stress,parts,choice,preferred,
    first:choice?choice-1:preferred,read:choice!==0};
}
export type RobustPlan=ReturnType<typeof planRobust>;
