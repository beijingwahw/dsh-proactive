// One-step effects at the logged histories, NOT a trajectory-policy value.
// No model/runtime imports. Outcome labels and costs must be independently verified.
export function estimateInformationEffect(rows,{minESS=16,maxNormalizedWeight=.2,delta=.05}={}){
  if(!Array.isArray(rows)||!rows.length||!(delta>0&&delta<1)||!(minESS>0)||!(maxNormalizedWeight>0&&maxNormalizedWeight<=1))throw new Error('invalid information evaluation request');
  const reasons=[],ids=new Set(),weights={query:[],none:[]},terms=[],costTerms=[],predicted=[],widths=[];
  for(const r of rows){
    if(!r.id||ids.has(r.id))throw new Error('duplicate or missing original information decision');ids.add(r.id);
    if(!r.context||typeof r.context!=='object'||Array.isArray(r.context)||!Object.keys(r.context).length)throw new Error('missing original context');
    if(!r.behavior){reasons.push('unknown-behavior-probability');continue;}
    const keys=Object.keys(r.behavior),ps=Object.values(r.behavior);
    if(!keys.includes('none')||!keys.includes(r.queryAction)||!keys.includes(r.chosen)||ps.some(p=>!Number.isFinite(p)||p<0||p>1)||Math.abs(ps.reduce((a,b)=>a+b,0)-1)>1e-12)throw new Error('invalid behavior distribution');
    if(!(r.behavior.none>0&&r.behavior[r.queryAction]>0)){reasons.push('target-outside-behavior-support');continue;}
    if(r.chosen!=='none'&&r.chosen!==r.queryAction)throw new Error('unsupported experimental action');
    if(typeof r.goal!=='boolean'||!Number.isFinite(r.resourceCost)||r.resourceCost<0){reasons.push('missing-verified-result-or-measured-cost');continue;}
    if(!Number.isFinite(r.queryCost)||r.queryCost<0||!Number.isFinite(r.predictedGain))throw new Error('invalid original quotation or forecast');
    const q=r.chosen===r.queryAction,wq=q?1/r.behavior[r.chosen]:0,wn=q?0:1/r.behavior.none;
    weights.query.push(wq);weights.none.push(wn);
    // Known query tariff is subtracted exactly. Common fixed action fees cancel
    // in the estimand; only incremental measured CPU/wall cost is reweighted.
    terms.push((wq-wn)*10.5*Number(r.goal)-r.queryCost);costTerms.push((wq-wn)*r.resourceCost);predicted.push(r.predictedGain);
    // Conditional Hoeffding/Azuma range from population utility [0,10.5] and
    // declared behavior probabilities, NEVER the empirical reward range.
    widths.push(10.5/r.behavior[r.queryAction]+10.5/r.behavior.none);
  }
  const diagnostics=Object.fromEntries(Object.entries(weights).map(([key,ws])=>{const sum=ws.reduce((a,b)=>a+b,0),squares=ws.reduce((a,b)=>a+b*b,0);return [key,{positiveSamples:ws.filter(w=>w>0).length,ess:squares?sum*sum/squares:0,maxWeight:Math.max(0,...ws),maxNormalizedWeight:sum?Math.max(...ws)/sum:1}];}));
  if(reasons.length)return {identified:false,reasons:[...new Set(reasons)],count:rows.length,diagnostics,estimate:null,totalNetConfidence:null,promotionEligible:false};
  for(const [key,d] of Object.entries(diagnostics)){if(d.ess<minESS)reasons.push(`${key}-insufficient-effective-samples`);if(d.maxNormalizedWeight>maxNormalizedWeight)reasons.push(`${key}-weight-concentration`);if(d.maxWeight>10)reasons.push(`${key}-excessive-importance-weight`);}
  if(reasons.length)return {identified:false,reasons,count:rows.length,diagnostics,estimate:null,totalNetConfidence:null,promotionEligible:false};
  const n=rows.length,mean=xs=>xs.reduce((a,b)=>a+b,0)/n,value=mean(terms),resource=mean(costTerms),forecast=mean(predicted),radius=Math.sqrt(Math.log(2/delta)*widths.reduce((a,b)=>a+b*b,0)/(2*n*n));
  return {identified:true,reasons:[],count:n,diagnostics,estimate:{boundedUtilityIncrement:value,interval:[value-radius,value+radius],delta,
    originalPredictedIncrement:forecast,predictionError:value-forecast,predictionErrorInterval:[value-forecast-radius,value-forecast+radius],
    measuredResourceIncrement:resource,totalNetIncrement:value-resource},
    estimand:'mean one-step query versus none at these logged histories with the same downstream controller; no changed-future-learning/trajectory claim',
    confidenceAssumptions:'sequential randomization independent of current potential outcomes, complete verified results, utility in [0,10.5]; fixed declared query fee',
    totalNetConfidence:null,totalNetConfidenceReason:'CPU and elapsed cost have no enforced population upper bound; a measured budget pass is not such a bound',promotionEligible:false};
}
