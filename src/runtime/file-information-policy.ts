export type FileInformationPolicy = 'none' | 'value' | 'always' | 'randomized';
import {fileActionDistribution,type FileActionSampling} from './file-action-sampling.js';
import type {LaggedPairForecast} from '../scope-history-pair.js';
import type {ScopePairForecast} from '../scope-window.js';

/** Condition the two-scope predictive table frozen before acquisition. The four
 * cells are 00, 01, 10 and 11 with half an observation of prior mass each. */
export function conditionFileInspection(prior:Record<string,number>,scope:string,changed:boolean,joint?:ScopePairForecast|LaggedPairForecast){
  if(!Object.hasOwn(prior,scope)||typeof changed!=='boolean')throw Error('unknown inspection outcome or scope');
  const posterior={...prior,[scope]:Number(changed)};
  if(!joint)return posterior;
  const [first,second]=joint.scopes;
  const n=joint.counts.reduce((sum,k)=>sum+k,0);
  if(joint.version==='lagged-pair.v1'){
    const m=joint.probabilities;
    if(m.length!==4||m.some(x=>!Number.isFinite(x)||x<=0)||Math.abs(m.reduce((a,b)=>a+b,0)-1)>1e-12||
      first===second||![first,second].includes(scope)||prior[first]!==m[2]+m[3]||prior[second]!==m[1]+m[3])throw Error('inconsistent lagged pair forecast');
    if(scope===first)posterior[second]=changed?m[3]/(m[2]+m[3]):m[1]/(m[0]+m[1]);
    else posterior[first]=changed?m[3]/(m[1]+m[3]):m[2]/(m[0]+m[2]);
    return posterior;
  }
  if(joint.version!=='joint-pair.v1'||joint.scopes.length!==2||first===second||![first,second].includes(scope)
    ||Object.keys(prior).length!==2||joint.counts.length!==4||joint.counts.some(x=>!Number.isSafeInteger(x)||x<0)
    ||n>32||n!==joint.windowIds.length||new Set(joint.windowIds).size!==n||prior[first]!==((joint.counts[2]+joint.counts[3]+1)/(n+2))
    ||prior[second]!==((joint.counts[1]+joint.counts[3]+1)/(n+2)))throw Error('inconsistent frozen pair forecast');
  const [zero,one,two,three]=joint.counts;
  if(scope===first)posterior[second]=changed?(three+.5)/(two+three+1):(one+.5)/(zero+one+1);
  else posterior[first]=changed?(three+.5)/(one+three+1):(two+.5)/(zero+two+1);
  return posterior;
}
/** One-step observation value under the frozen pair table or independent Bernoulli
 * marginals. The downstream action law includes exploration after acquisition. */
export function chooseFileInformation(prior:Record<string,number>,mode:FileInformationPolicy,cost:number,draw?:number,actionSampling?:FileActionSampling,priorPolicy?:Record<string,number>,joint?:ScopePairForecast|LaggedPairForecast){
  const scopes=Object.keys(prior);
  if(scopes.length<2||actionSampling!==undefined&&actionSampling!=='epsilon-uniform-48.v1'||!['none','value','always','randomized'].includes(mode)||!Number.isFinite(cost)||cost<0
    ||mode==='randomized'&&(typeof draw!=='number'||!Number.isFinite(draw)||draw<0||draw>=1)
    ||Object.values(prior).some(p=>typeof p!=='number'||!Number.isFinite(p)||p<0||p>1))throw new Error('invalid information decision inputs');
  const value=(ps:Record<string,number>)=>{if(!actionSampling)return 0.9*Math.max(...Object.values(ps))+0.1*Object.values(ps).reduce((a,b)=>a+b,0)/scopes.length;const best=scopes.reduce((a,b)=>ps[b]>ps[a]?b:a),law=fileActionDistribution(scopes,best).probabilities;return scopes.reduce((n,s)=>n+ps[s]*law[s],0);};
  if(priorPolicy&&(Object.keys(priorPolicy).join('\0')!==scopes.join('\0')||Object.values(priorPolicy).some(p=>!Number.isFinite(p)||p<0||p>1)||Math.abs(Object.values(priorPolicy).reduce((a,b)=>a+b,0)-1)>1e-12))throw new Error('invalid original no-query policy');
  const predictions:Record<string,number>={none:actionSampling&&priorPolicy?scopes.reduce((n,s)=>n+prior[s]*priorPolicy[s],0):value(prior)},predictedGain:Record<string,number>={none:0};
  for(const scope of scopes){
    const key=`inspect:${scope}`,p=prior[scope];
    predictions[key]=p*value(conditionFileInspection(prior,scope,true,joint))+(1-p)*value(conditionFileInspection(prior,scope,false,joint));
    predictedGain[key]=10.5*(predictions[key]-predictions.none)-cost;
  }
  const best=scopes.map(s=>`inspect:${s}`).reduce((a,b)=>predictedGain[b]>predictedGain[a]?b:a);
  // Only this declared lottery gives support for a query/no-query contrast.
  // The best query is fixed BEFORE the lottery; other queries have zero support.
  const selected=mode==='randomized'?(draw!<.5?'none':best):mode==='none'||mode==='value'&&predictedGain[best]<=0?'none':best;
  const probabilities=Object.fromEntries(Object.keys(predictions).map(a=>[a,mode==='randomized'?(a==='none'||a===best?.5:0):a===selected?1:0]));
  return {selected,predictions,predictedGain,probabilities};
}
