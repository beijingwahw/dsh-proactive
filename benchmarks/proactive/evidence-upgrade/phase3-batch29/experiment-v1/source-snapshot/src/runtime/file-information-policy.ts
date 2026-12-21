export type FileInformationPolicy = 'none' | 'value' | 'always' | 'randomized';
import {fileActionDistribution,type FileActionSampling} from './file-action-sampling.js';
/** Value of one exact observation under the declared independent Bernoulli
 * approximation. This is a prediction to test, not a guaranteed benefit. The
 * downstream policy still explores with probability 0.1 after seeing evidence. */
export function chooseFileInformation(prior:Record<string,number>,mode:FileInformationPolicy,cost:number,draw?:number,actionSampling?:FileActionSampling,priorPolicy?:Record<string,number>){
  const scopes=Object.keys(prior);
  if(scopes.length<2||actionSampling!==undefined&&actionSampling!=='epsilon-uniform-48.v1'||!['none','value','always','randomized'].includes(mode)||!Number.isFinite(cost)||cost<0
    ||mode==='randomized'&&(typeof draw!=='number'||!Number.isFinite(draw)||draw<0||draw>=1)
    ||Object.values(prior).some(p=>typeof p!=='number'||!Number.isFinite(p)||p<0||p>1))throw new Error('invalid information decision inputs');
  const value=(ps:Record<string,number>)=>{if(!actionSampling)return 0.9*Math.max(...Object.values(ps))+0.1*Object.values(ps).reduce((a,b)=>a+b,0)/scopes.length;const best=scopes.reduce((a,b)=>ps[b]>ps[a]?b:a),law=fileActionDistribution(scopes,best).probabilities;return scopes.reduce((n,s)=>n+ps[s]*law[s],0);};
  if(priorPolicy&&(Object.keys(priorPolicy).join('\0')!==scopes.join('\0')||Object.values(priorPolicy).some(p=>!Number.isFinite(p)||p<0||p>1)||Math.abs(Object.values(priorPolicy).reduce((a,b)=>a+b,0)-1)>1e-12))throw new Error('invalid original no-query policy');
  const predictions:Record<string,number>={none:actionSampling&&priorPolicy?scopes.reduce((n,s)=>n+prior[s]*priorPolicy[s],0):value(prior)},predictedGain:Record<string,number>={none:0};
  for(const scope of scopes){
    const key=`inspect:${scope}`,p=prior[scope];
    predictions[key]=p*value({...prior,[scope]:1})+(1-p)*value({...prior,[scope]:0});
    predictedGain[key]=10.5*(predictions[key]-predictions.none)-cost;
  }
  const best=scopes.map(s=>`inspect:${s}`).reduce((a,b)=>predictedGain[b]>predictedGain[a]?b:a);
  // Only this declared lottery gives support for a query/no-query contrast.
  // The best query is fixed BEFORE the lottery; other queries have zero support.
  const selected=mode==='randomized'?(draw!<.5?'none':best):mode==='none'||mode==='value'&&predictedGain[best]<=0?'none':best;
  const probabilities=Object.fromEntries(Object.keys(predictions).map(a=>[a,mode==='randomized'?(a==='none'||a===best?.5:0):a===selected?1:0]));
  return {selected,predictions,predictedGain,probabilities};
}
