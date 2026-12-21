import { allocation, planAcquisition, sampleChoice, validAcquisition,
  type AcquisitionConfig, type AcquisitionPlan } from './file-paired-acquisition.js';
import { horizonCoefficients } from './file-paired-horizon-table.js';
import { calibratedLowerBound, horizonCalibration } from './file-paired-horizon-calibration.js';
import type { RetentionFilter, RetentionPlan } from './file-paired-retention.js';

type Mode = AcquisitionConfig['mode'] | 'horizon' | 'short' | 'safe' | 'risk' | 'calibrated-risk';
export type HorizonConfig = {rule:'paired-horizon.v1'; coins:number[]} & (
  {mode:'shuffle'; swaps:number[]} | {mode:Exclude<Mode,'shuffle'>; swaps?:never}
);

function base(cfg:HorizonConfig):AcquisitionConfig {
  if(cfg.mode==='shuffle')return {...cfg,rule:'paired-acquisition.v1'};
  return {...cfg,rule:'paired-acquisition.v1',
    mode:cfg.mode==='horizon'||cfg.mode==='short'||cfg.mode==='safe'||cfg.mode==='risk'||cfg.mode==='calibrated-risk'?'impact':cfg.mode};
}

export function validHorizon(cfg:HorizonConfig) {
  return validAcquisition(base(cfg));
}

type Forecast = AcquisitionPlan['forecast'];
const eps=1e-10;

// Predict the difference between left and right inspections. Both branches
// follow impact on their own observations after the first decision. This
// prediction is only for unpaid windows. It cannot authorize a purchase.
function predict({options:[a,b]}:Forecast) {
  const gap=a.pass-b.pass, change=a.change-b.change;
  const level=(a.pass+b.pass-1)/2;
  // A signed zero is not stable across a JSON journal round trip.
  // Canonicalize the feature at its source, keeping strict receipt checks.
  const features=[gap,Math.abs(a.pass-.5)-Math.abs(b.pass-.5),change,
    a.future-b.future,a.later[0]-b.later[0],gap*level,change*level].map(x=>x===0?0:x);
  const [near,tail]=horizonCoefficients.map(row=>
    row.reduce((s,w,i)=>s+w*features[i],0));
  if(!Number.isFinite(near+tail))throw Error('invalid horizon forecast');
  return {version:'unpaid-contrast.v1',continuation:'impact',horizon:16,
    features,near,tail,total:near+tail};
}

export function horizonChoice(mode:Mode,t:number,f:Forecast) {
  if(!Number.isInteger(t)||t<0||t>=64||t%4)throw Error('invalid horizon slot');
  if(mode!=='horizon'&&mode!=='short'&&mode!=='safe'&&mode!=='risk'&&mode!=='calibrated-risk'&&mode!=='masked'&&mode!=='shuffle')
    return {parts:allocation(mode,f)};
  const baseParts=allocation('impact',f);
  if(mode==='calibrated-risk') {
    if(t%16!==0)return {parts:baseParts,gate:'calibrated-risk'};
    const contrast=predict(f);
    const lower=calibratedLowerBound(contrast.total);
    const eligible=Math.max(...f.options.map(x=>x.net))>horizonCalibration.threshold;
    const certified=eligible && lower>horizonCalibration.threshold;
    return {
      parts: certified ? [1,14,1] : [14,1,1],
      contrast: {
        ...contrast,
        calibration: horizonCalibration.version,
        radius: horizonCalibration.radius,
        lower,
        threshold: horizonCalibration.threshold,
        certified,
      },
      // The fallback keeps the pre-registered 1/8 exploration lottery. It is
      // therefore an exploration gate, not a claim that every attempt is
      // rejected. Only calibrated-positive authorizes directed acquisition.
      gate: certified ? 'calibrated-positive' : eligible ? 'uncertainty-explore' : 'below-margin-explore',
    };
  }
  const parts=mode==='risk'?
    (Math.max(...f.options.map(x=>x.net))>0.5?allocation('impact',f):[14,1,1]):
    baseParts;
  if(mode==='risk')return {parts,gate:'risk-margin'};
  if(t%16!==0)return {parts};
  const contrast=predict(f);
  if(f.options.some(x=>x.net<=eps))return {parts,contrast};
  const immediate=(f.options[0].net>eps&&f.options[1].net>eps)?
    f.options[0].change-f.options[1].change:0;
  const gap=mode==='short'?contrast.near:contrast.total;
  const safe=mode==='safe' && (Math.abs(gap)<=eps || Math.abs(contrast.near)<=eps ||
    Math.abs(immediate)<=eps || Math.sign(gap)!==Math.sign(contrast.near) ||
    Math.sign(gap)!==Math.sign(immediate));
  const selected=safe?0:gap;
  return {parts:Math.abs(selected)<=eps?(safe?parts:[1,7.5,7.5]):
    selected>0?[1,14,1]:[1,1,14],contrast,
    ...(mode==='safe'?{gate:safe?'impact-fallback':'concordant'}:{})};
}

export function planHorizon(cfg:HorizonConfig,i:number,filter:RetentionFilter,world:RetentionPlan) {
  const plan=planAcquisition(base(cfg),i,filter,world);
  const decision=horizonChoice(cfg.mode,i-32,plan.forecast);
  const choice=sampleChoice(decision.parts,plan.draw);
  return {...plan,...decision,version:cfg.rule,choice,read:choice!==0,
    first:choice===0?plan.preferred:choice-1};
}
export type HorizonPlan=ReturnType<typeof planHorizon>;
