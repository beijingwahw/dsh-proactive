// Run: node scripts/score-acquisition-alternatives-study.mjs <input.json> <new-report.json>
// Independent scorer: no runtime, planner, claim monitor or producer imports.
// Exhaustively enumerates observable policy maps, not hidden-state oracle actions.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const [input,output]=process.argv.slice(2);if(!input||!output)throw Error('input and new output paths required');
const bytes=fs.readFileSync(input),data=JSON.parse(bytes),close=(a,b)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<=1e-10*Math.max(1,Math.abs(b)),`${a} != ${b}`);
assert.equal(data.version,'acquisition-alternatives-input.v1');assert.equal(data.productionPolicyChanged,false);assert.equal(data.totalProcessNetAdvantage,null);
const expectedIds=['irrelevant-common-offset','noisy-information-is-not-perfect-information','independent-parameters-have-complementary-value','xor-requires-two-observations','useful-information-despite-optimistic-forecast','one-policy-must-work-without-hidden-model-id'];
assert.deepEqual(data.cases.map(x=>x.id),expectedIds);
function actionLaw(n,preferred,law){
 if(law==='deterministic')return Array.from({length:n},(_,a)=>Number(a===preferred));
 assert.equal(law,'epsilon-uniform-48.v1');const grid=2n**48n,den=10n*BigInt(n);let previous=0n,cumulative=0n;
 return Array.from({length:n},(_,a)=>{cumulative+=a===preferred?9n*BigInt(n)+1n:1n;const end=cumulative*grid/den,p=Number(end-previous)/Number(grid);previous=end;return p;});
}
const dot=(a,b)=>a.reduce((n,x,i)=>n+x*b[i],0);
function scoreCase(c){
 const n=c.actions.length;assert.ok(n>=2&&n<=4);assert.equal(new Set(c.actions).size,n);assert.equal(c.baselinePreferred,0);
 const law=Array.from({length:n},(_,a)=>actionLaw(n,a,c.law));
 for(const m of c.models){assert.ok(m.rows.length>0);close(m.rows.reduce((n,r)=>n+r.probability,0),1);
  for(const r of m.rows){assert.ok(r.probability>0&&r.probability<=1);assert.equal(r.rewards.length,n);assert.ok(r.rewards.every(Number.isFinite));}}
 const baseline=c.models.map(m=>m.rows.reduce((v,r)=>v+r.probability*dot(law[c.baselinePreferred],r.rewards),0));
 return {id:c.id,baseline,queries:c.queries.map(q=>{
  assert.ok(Number.isFinite(q.cost)&&q.cost>=0);assert.equal(new Set(q.signals).size,q.signals.length);
  const signal=r=>JSON.stringify(q.signals.map(k=>{assert.equal(typeof r.signals[k],'string');return r.signals[k];}));
  const observations=[...new Set(c.models.flatMap(m=>m.rows.map(signal)))].sort(),count=n**observations.length;assert.ok(count<=65536);
  let best=-Infinity,bestPolicy=null;const bestPerModel=c.models.map(()=>-Infinity);
  for(let code=0;code<count;code++){
   let rest=code;const policy=observations.map(()=>{const a=rest%n;rest=Math.floor(rest/n);return a;});
   const gains=c.models.map((m,mi)=>m.rows.reduce((v,r)=>v+r.probability*dot(law[policy[observations.indexOf(signal(r))]],r.rewards),0)-baseline[mi]-q.cost);
   gains.forEach((v,i)=>bestPerModel[i]=Math.max(bestPerModel[i],v));const worst=Math.min(...gains);
   if(worst>best){best=worst;bestPolicy=Object.fromEntries(observations.map((o,i)=>[o,c.actions[policy[i]]]));}
  }
  return {id:q.id,policiesEnumerated:count,cost:q.cost,robustGain:best,chosenObservablePolicy:bestPolicy,perModelOracleUpperBound:Math.min(...bestPerModel),assurance:'conditional on exactly the declared finite worlds, response channels and policy class; not empirical identification'};
 })};
}
const scores=data.cases.map(scoreCase),gain=(i,q)=>scores[i].queries.find(x=>x.id===q).robustGain,checks=[];
close(gain(0,'offset'),-.1);checks.push('irrelevant uncertainty has negative paid value');
close(gain(1,'noisy'),-.5);close(gain(1,'perfect'),4);checks.push('actual noisy information differs from perfect information');
close(scores[2].baseline[0],2.5);close(gain(2,'x'),1.5);close(gain(2,'both'),5.5);
const complementaryMarginals={firstGross:gain(2,'y')+1,afterFirstGross:(gain(2,'both')+2)-(gain(2,'x')+1)};
close(complementaryMarginals.firstGross,2.5);close(complementaryMarginals.afterFirstGross,5);assert.ok(complementaryMarginals.afterFirstGross>complementaryMarginals.firstGross);checks.push('independent parameter values need not be submodular');
close(gain(3,'x'),-1);close(gain(3,'y'),-1);close(gain(3,'both'),3);checks.push('myopic acquisition misses complementary observations');
assert.deepEqual(data.cases[4].goalTariff,{benefit:10,failedGoal:.5});assert.deepEqual(data.cases[4].goalProbabilities,[[.6,.2],[.2,.6]]);
data.cases[4].models[0].rows.forEach((r,i)=>r.rewards.forEach((v,j)=>{const p=data.cases[4].goalProbabilities[i][j];close(v,10*p-.5*(1-p));}));
close(gain(4,'inspect'),1.49);checks.push('epsilon randomized action and goal failure tariff retain positive information value');
close(gain(5,'inspect'),-.4);close(scores[5].queries[0].perModelOracleUpperBound,4.6);checks.push('one observable policy must work across model ambiguity');

// Recompute every actual monitor value and first threshold crossing from receipts.
function auditTrace(trace){
 let log=0,first=null,mixtureActive=0,mixtureFirst=null;const threshold=20,records=[];
 for(const [i,x]of trace.entries()){
  assert.deepEqual(x.receipt,{decisionId:'d'+i,operationId:'o'+i,policyVersion:'fixed-original.v1',forecast:.9,at:2*i,deadlineAt:2*i+1});
  assert.equal(typeof x.result.outcome,'boolean');assert.deepEqual(x.result,{decisionId:'d'+i,outcome:x.result.outcome,at:2*i+1,evidenceId:'e'+i});
  const factor=1+.5*(.9-Number(x.result.outcome));log+=Math.log(factor);
  if(first===null&&log>=Math.log(threshold))first=i+1;close(x.logEValue,log);assert.equal(x.rejectedAt,first);assert.equal(x.status,first===null?'not-rejected':'rejected');
  // Predeclared infinite start-time mixture. w_s=1/(s(s+1)), unused mass=1/(t+1).
  // This is a separate research construction, NOT the paper's ARL e-detector.
  const t=i+1;mixtureActive=(mixtureActive+1/(t*(t+1)))*factor;const e=mixtureActive+1/(t+1);
  if(mixtureFirst===null&&e>=threshold)mixtureFirst=t;records.push(e);
 }
 return {first,mixtureFirst,finalLogEValue:log,mixtureFinal:records.at(-1)};
}
const gate=data.gate;assert.equal(gate.config.version,'file-finite-policy.v3');assert.deepEqual(gate.config.forecastGuard,{version:'conditional-goal-claim.v1',alpha:.05,bet:.5});
assert.equal(gate.originalClaims.length,9);assert.ok(gate.originalClaims.every(x=>!x.result.outcome));assert.equal(auditTrace(gate.originalClaims).first,9);
assert.equal(gate.before.status,'model-conditional');assert.equal(gate.before.selected,'inspect:s0');assert.equal(gate.after.status,'forecast-claim-rejected');assert.equal(gate.after.selected,'none');
assert.deepEqual(gate.before.plan,gate.after.plan);assert.deepEqual(gate.before.conditionals,gate.after.conditionals);
assert.equal(gate.before.forecastGuard.resolved,0);assert.equal(gate.after.forecastGuard.resolved,9);assert.equal(gate.after.forecastGuard.rejectedAt,9);
close(gate.after.forecastGuard.logEValue,9*Math.log(1.45));
const declaredModel=scoreCase({id:'original-finite-plan',actions:['s0','s1'],law:'epsilon-uniform-48.v1',baselinePreferred:0,
 models:gate.config.world.models.map(m=>({id:m.id,rows:m.contexts.c.map(r=>({probability:r.probability,rewards:r.goal.map(y=>y?10:-.5),signals:{s0:String(r.query[0]),s1:String(r.query[1])}}))})),
 queries:[{id:'inspect:s0',signals:['s0'],cost:.4},{id:'inspect:s1',signals:['s1'],cost:.4}]});
for(const q of declaredModel.queries){close(q.robustGain,3.38);close(gate.before.plan.choices[q.id].increment,q.robustGain);}
checks.push('actual v3 query gate blocks despite an unchanged positive model plan');
const monitorComparisons=data.monitors.map(m=>{
 assert.equal(m.trace.length,m.prefix+80);assert.ok(m.trace.every((x,i)=>x.result.outcome===(i<m.prefix)));
 const a=auditTrace(m.trace);assert.ok(a.first>m.prefix&&a.mixtureFirst>m.prefix);
 checks.push('original forecast and outcome trace, success prefix '+m.prefix);
 return {successPrefix:m.prefix,productFailureDelay:a.first-m.prefix,mixtureFailureDelay:a.mixtureFirst-m.prefix,
  bothCrossWithinCurrent64PairLimit:a.first<=64&&a.mixtureFirst<=64};
});
assert.deepEqual(monitorComparisons.map(x=>x.successPrefix),[0,4,32,48,256,500]);
assert.ok(monitorComparisons[0].mixtureFailureDelay>monitorComparisons[0].productFailureDelay);
assert.ok(monitorComparisons.at(-1).mixtureFailureDelay<monitorComparisons.at(-1).productFailureDelay);
// A finite-horizon null-law enumeration is a numerical check, not a theorem proof.
let nullCrossingProduct=0,nullCrossingMixture=0;
function nullTree(t,mass,product,active,crossP,crossM){
 if(t===16){if(crossP)nullCrossingProduct+=mass;if(crossM)nullCrossingMixture+=mass;return;}
 for(const [y,p]of [[0,.1],[1,.9]]){const n=t+1,f=1+.5*(.9-y),prod=product*f,next=(active+1/(n*(n+1)))*f;
  nullTree(n,mass*p,prod,next,crossP||prod>=20,crossM||next+1/(n+1)>=20);}
}
nullTree(0,1,1,0,false,false);assert.ok(nullCrossingProduct<=.05&&nullCrossingMixture<=.05);
checks.push('finite 16-step null-law crossing probability');
const report={version:'acquisition-alternatives-score.v1',classification:data.classification,inputSha256:createHash('sha256').update(bytes).digest('hex'),
 scorerSha256:createHash('sha256').update(fs.readFileSync(new URL(import.meta.url))).digest('hex'),node:process.version,
 finiteCases:scores,complementaryMarginals,actualV3Boundary:{before:gate.before.selected,after:gate.after.selected,rejectedAt:9,
  conditionalSyntheticValueOfBlockedQuery:gain(4,'inspect'),scope:gate.scope},monitorComparisons,
 finiteNullCheck:{horizon:16,p:.9,alpha:.05,nullCrossingProduct,nullCrossingMixture},
 checks:checks.map(name=>({name,passed:true})),checksPassed:checks.length,unit:data.unit,totalProcessNetAdvantage:null,empiricalPopulationAdvantage:null,productionPromotion:false};
fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({output,checksPassed:report.checksPassed,monitorComparisons,blockedQuerySyntheticGain:gain(4,'inspect')}));
