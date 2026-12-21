import type {FileInformationPolicy} from './file-information-policy.js';
export interface HypothesisAdvice {predictions:Record<string,number>;probabilities:Record<string,number>}
export interface HypothesisAdvicePair {source:HypothesisAdvice;local:HypothesisAdvice}
const SIZE=2**48;
function validate(pair:HypothesisAdvicePair){
  if(!pair?.source?.predictions||!pair.local?.predictions)throw new Error('missing hypothesis forecasts');
  const scopes=Object.keys(pair.source.predictions);
  if(scopes.length<2||scopes.length>16)throw new Error('invalid hypothesis candidates');
  for(const advice of [pair.source,pair.local]){
    if(!advice.probabilities||Object.keys(advice.predictions).join('\0')!==scopes.join('\0')||Object.keys(advice.probabilities).join('\0')!==scopes.join('\0')
      ||[...Object.values(advice.predictions),...Object.values(advice.probabilities)].some(v=>typeof v!=='number'||!Number.isFinite(v)||v<0||v>1)
      ||Math.abs(Object.values(advice.probabilities).reduce((s,v)=>s+v,0)-1)>1e-12)throw new Error('invalid or unknown hypothesis advice probability');
  }
  return scopes;
}
const epsilon=(ps:Record<string,number>,scopes:string[])=>{
  const best=scopes.reduce((a,b)=>ps[b]>ps[a]?b:a);
  return Object.fromEntries(scopes.map(s=>[s,.1/scopes.length+(s===best?.9:0)]));
};
/** A complete executable distribution, including finite crypto draw resolution.
 * Equal advice weighting is a declared baseline, not an inferred posterior or
 * policy-value certificate. Observation is exact for the retained revision only. */
export function hypothesisDistribution(pair:HypothesisAdvicePair,observation?:{scope:string;qualifies:boolean}){
  const scopes=validate(pair);
  if(observation&&(!scopes.includes(observation.scope)||typeof observation.qualifies!=='boolean'))throw new Error('invalid hypothesis observation');
  const source={...pair.source.predictions},local={...pair.local.predictions};
  if(observation){source[observation.scope]=Number(observation.qualifies);local[observation.scope]=Number(observation.qualifies);}
  const sourcePolicy=observation?epsilon(source,scopes):pair.source.probabilities,localPolicy=observation?epsilon(local,scopes):pair.local.probabilities;
  const predictions=Object.fromEntries(scopes.map(s=>[s,(source[s]+local[s])/2]));
  const probabilities:Record<string,number>={};let sum=0,previous=0;
  for(const [i,s]of scopes.entries()){
    sum+=(sourcePolicy[s]+localPolicy[s])/2;
    const threshold=i===scopes.length-1?SIZE:Math.min(SIZE,Math.max(previous,Math.round(sum*SIZE)));
    probabilities[s]=(threshold-previous)/SIZE;previous=threshold;
  }
  return {predictions,probabilities,source,local};
}
export function chooseHypothesisAction(pair:HypothesisAdvicePair,numerator:number,observation?:{scope:string;qualifies:boolean}){
  if(!Number.isSafeInteger(numerator)||numerator<0||numerator>=SIZE)throw new Error('invalid original hypothesis random draw');
  const d=hypothesisDistribution(pair,observation);let threshold=0,chosen=Object.keys(d.probabilities).at(-1)!;
  for(const [s,p]of Object.entries(d.probabilities)){threshold+=p*SIZE;if(numerator<threshold){chosen=s;break;}}
  return {...d,chosen};
}
/** One-step value under independent marginal Bernoulli outcomes and the actual
 * executable mixture. It includes query price but predicts no future learning
 * benefit. That longer-horizon claim requires a separate trajectory experiment. */
export function chooseHypothesisInformation(pair:HypothesisAdvicePair,mode:FileInformationPolicy,cost:number,draw?:number){
  const scopes=validate(pair);
  if(!['none','value','always','randomized'].includes(mode)||!Number.isFinite(cost)||cost<0||mode==='randomized'&&(typeof draw!=='number'||!Number.isFinite(draw)||draw<0||draw>=1))throw new Error('invalid hypothesis information choice');
  const value=(o?:{scope:string;qualifies:boolean})=>{const d=hypothesisDistribution(pair,o);return scopes.reduce((n,s)=>n+d.predictions[s]*d.probabilities[s],0);};
  const predictions:Record<string,number>={none:value()},predictedGain:Record<string,number>={none:0};
  for(const s of scopes){const p=(pair.source.predictions[s]+pair.local.predictions[s])/2,key=`inspect:${s}`;predictions[key]=p*value({scope:s,qualifies:true})+(1-p)*value({scope:s,qualifies:false});predictedGain[key]=10.5*(predictions[key]-predictions.none)-cost;}
  const best=scopes.map(s=>`inspect:${s}`).reduce((a,b)=>predictedGain[b]>predictedGain[a]?b:a);
  const selected=mode==='randomized'?(draw!<.5?'none':best):mode==='none'||mode==='value'&&predictedGain[best]<=0?'none':best;
  const probabilities=Object.fromEntries(Object.keys(predictions).map(a=>[a,mode==='randomized'?(a==='none'||a===best?.5:0):a===selected?1:0]));
  return {selected,predictions,predictedGain,probabilities};
}
