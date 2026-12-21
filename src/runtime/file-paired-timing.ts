import { fileActionDistribution, FILE_ACTION_GRID as grid, validateFileActionDraw } from './file-action-sampling.js';
import type { PairMass } from './file-paired-switch.js';

const modes=['timed','raw','early','late','uniform','masked','frozen','reset','shuffle','static','noRead'] as const;
type Mode=typeof modes[number];
export type TimingConfig={rule:'paired-timing.v1'; coins:number[]; when:number[]} & (
  {mode:'shuffle'; swaps:number[]} | {mode:Exclude<Mode,'shuffle'>; swaps?:never}
);

export function validTiming(cfg:TimingConfig) {
  if(!modes.includes(cfg.mode))return false;
  for(const tape of [cfg.coins,cfg.when]){
    if(!Array.isArray(tape)||tape.length!==16)return false;
    for(const v of tape)validateFileActionDraw(v);
  }
  return cfg.mode==='shuffle' ? Array.isArray(cfg.swaps)&&cfg.swaps.length===96&&
    Array.from(cfg.swaps).every(v=>v===0||v===1) : cfg.swaps===undefined;
}

const high=fileActionDistribution(['a','b'],'a').probabilities.a;
const low=fileActionDistribution(['a','b'],'b').probabilities.a;
const rounding=(1-high-low)/2;
const redirect=high-low;
const pairedOnDisagreement=1-(high+low)/2;

// The free decision puts its preferred role first. A paid decision puts a
// fair role first. The native 48-bit cumulative thresholds are asymmetric.
export function fairLift(q:PairMass,preferred:number) {
  return redirect*q[1+preferred]+rounding*(q[2-preferred]-q[1+preferred]);
}

// Conditional on a fixed discordant pair we reveal both bits iff the
// native action picks the uninspected role. On either orientation this
// happens with the same known probability. Missing evidence is excluded
// by the caller, a valid singleton contributes zero, not a negative label.
export function measureLift(preferred:number,labels:(boolean|null)[]) {
  if(labels.length!==2||!Array.from(labels).every(x=>x===null||typeof x==='boolean')||
     labels.every(x=>x===null))throw Error('invalid paid symbol');
  if(labels.includes(null)||labels[0]===labels[1])return 0;
  return (labels[preferred]?rounding:redirect-rounding)/pairedOnDisagreement;
}

export function initialCalibration() {
  return Array.from({length:2},()=>({observed:0,predicted:0,count:0}));
}
type Calibration=ReturnType<typeof initialCalibration>;
const group=(q:PairMass)=>Number(Math.abs(q[1]-q[2])>=.2-1e-12);
function factor({observed,predicted}:Calibration[number]) {
  return Math.min(1.5,Math.max(.25,(1.5+observed)/(1.5+predicted)));
}

// Sum over the symbols the host can see after the native action. Aggregate
// indistinguishable branches BEFORE ranking next day's roles. Maximizing
// within each hidden pair would price an observation the host never got.
function continuation(table:PairMass[],reference:number,preferred:number,paid:boolean,factors:number[]) {
  const rows:PairMass[]=Array.from({length:8},()=>[0,0,0,0]);
  for(let z=0;z<4;z++){
    const bits=[z>>1,z&1];
    for(const first of paid?[0,1]:[preferred]){
      const keep=paid&&!bits[first]?low:high;
      for(let role=0;role<2;role++){
        const symbol=paid&&role!==first?z:4+2*role+bits[role];
        const p=(role===first?keep:1-keep)*(paid ? .5:1);
        for(let j=0;j<4;j++)rows[symbol][j]+=p*table[z][j];
      }
    }
  }
  let direct=0,raw=0,adjusted=0;
  for(const row of rows){
    const mass=row.reduce((a,b)=>a+b,0);
    if(!mass)continue;
    const q=row.map(x=>x/mass) as PairMass;
    const k=Math.abs(q[1]-q[2])<=1e-12?reference:Number(q[1]>q[2]);
    direct+=row[3]+high*row[2-k]+(1-high)*row[1+k];
    const lift=fairLift(row,k);
    raw+=lift;
    adjusted+=lift*factors[group(q)];
  }
  return {direct,raw,adjusted};
}

/** A single read in two windows. Equal prices cancel. Use a frozen
 * calibration function for each hypothetical posterior. Only timed and
 * raw use this lookahead, other arms are matched schedule controls.
 */
export function chooseSlot(cfg:TimingConfig,i:number,spent:number,q:PairMass,reference:number,
    calibration:Calibration,project?:()=>PairMass[]) {
  const slot=i%4,block=Math.floor((i-32)/4);
  const tie=cfg.mode==='static'||cfg.mode==='reset'?0:reference;
  const preferred=Math.abs(q[1]-q[2])<=1e-12?tie:Number(q[1]>q[2]);
  const bin=group(q),raw=fairLift(q,preferred);
  const factors=calibration.map(factor);
  const adjusted=raw*factors[bin];
  let projection=null,advantage=null;
  let probability=0;
  const draw=slot===0?cfg.when[block]:null;
  if(!spent&&cfg.mode!=='noRead'){
    if(slot===1)probability=1;
    if(slot===0){
      if(cfg.mode==='timed'||cfg.mode==='raw'){
        if(!project)throw Error('missing two-window forecast');
        const table=project();
        const afterRead=continuation(table,reference,preferred,true,factors);
        const afterSkip=continuation(table,reference,preferred,false,factors);
        const future=afterRead.direct-afterSkip.direct;
        const baseline=raw-afterSkip.raw+future;
        advantage=cfg.mode==='timed'?adjusted-afterSkip.adjusted+future:baseline;
        probability=Math.abs(advantage)<=1e-10 ? .5:advantage>0?7/8:1/8;
        projection={afterRead,afterSkip,future,baseline};
      }else probability=cfg.mode==='early'?1:cfg.mode==='late'?0:.5;
    }
  }
  const read=(draw??0)<grid*probability;
  return {version:'two-window.v1',bin,raw,factors,adjusted,projection,advantage,probability,draw,read};
}
export type SlotPlan=ReturnType<typeof chooseSlot>;
