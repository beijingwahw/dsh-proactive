// Independent finite mechanisms for the literature review. No production,
// author policy, simulator, learner or scorer is imported. These are explicitly
// constructed counterexamples, not paper reproductions or efficacy estimates.
import assert from 'node:assert/strict';
import fs from 'node:fs';
const arg=k=>{const i=process.argv.indexOf(k);return i<0?undefined:process.argv[i+1];};
const near=(a,b)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<1e-12,`${a} != ${b}`);
const results=[];
function test(name,fn){try{results.push({name,passed:true,...fn()});}catch(e){results.push({name,passed:false,error:String(e.stack)});}}
const bits=[0,1];
const worlds=bits.flatMap(theta=>bits.map(y=>({theta,y,x:theta^y,p:.25})));
const laws=bits.flatMap(a=>bits.map(b=>[a,b]));
const score=(rows,law)=>rows.reduce((s,r)=>s+r.p*Number(law[r.x]===r.y),0);

test('unobserved reliability cannot be revealed by the maximization operator',()=>{
 const actionValues=laws.map(law=>score(worlds,law));
 const observableGross=Math.max(...actionValues),oracleGross=bits.reduce((n,theta)=>n+.5*Math.max(...laws.map(law=>score(worlds.filter(r=>r.theta===theta).map(r=>({...r,p:.5})),law))),0);
 const cost=.1,baseline=.5,observableIncrement=observableGross-baseline-cost,oracleIncrement=oracleGross-baseline-cost;
 near(observableIncrement,-.1);near(oracleIncrement,.4);assert.ok(oracleIncrement>0&&observableIncrement<0);
 return {cost,baseline,actionValues,observableGross,oracleGross,observableIncrement,oracleIncrement,hiddenParameterObserved:false};
});
test('an authorized calibration observation has delayed value with a coherent continuation',()=>{
 const calibrationCost=.08,taskQueryCost=.1,baseline=.5;
 // Known calibration input y=0 means its reading is theta. Each future task
 // reading x then permits y=x XOR theta. No scoring oracle enters the policy.
 const verifiedGross=worlds.reduce((s,r)=>s+r.p*Number((r.x^r.theta)===r.y),0);
 const delayedIncrement=verifiedGross-calibrationCost-taskQueryCost-baseline,myopicIncrement=-calibrationCost;
 near(verifiedGross,1);near(delayedIncrement,.32);near(myopicIncrement,-.08);
 return {calibrationCost,taskQueryCost,baseline,verifiedGross,delayedIncrement,myopicIncrement,queries:2};
});
test('correlated evidence aliases must not create a second independent observation',()=>{
 const rows=bits.flatMap(y=>bits.map(x=>({y,x,alias:x,p:.5*(x===y?.8:.2)})));
 const given=rows.filter(r=>r.x===1&&r.alias===1),posterior=given.filter(r=>r.y===1).reduce((n,r)=>n+r.p,0)/given.reduce((n,r)=>n+r.p,0);
 const falseIndependentPosterior=.8*.8/(.8*.8+.2*.2),threshold=.9;
 const utility=p=>p-9*(1-p),cost=.02;
 near(posterior,.8);near(falseIndependentPosterior,16/17);assert.ok(posterior<threshold&&falseIndependentPosterior>threshold);
 near(utility(posterior)-cost,-1.02);assert.ok(utility(falseIndependentPosterior)>0);
 return {posterior,falseIndependentPosterior,threshold,declaredActValue:utility(falseIndependentPosterior),actualActNet:utility(posterior)-cost,secondEvidenceIncrement:-cost};
});
test('acquisition and evidence consumption require separate interventions',()=>{
 const rows=bits.flatMap(y=>bits.map(nuisance=>({y,nuisance,p:.25})));
 const value=(usefulQuery,workingConsumer)=>rows.reduce((s,r)=>{const observation=usefulQuery?r.y:r.nuisance,action=workingConsumer?observation:0;return s+r.p*Number(action===r.y);},0);
 const cells={neither:value(false,false),acquisitionOnly:value(true,false),consumptionOnly:value(false,true),both:value(true,true)};
 const interaction=cells.both-cells.acquisitionOnly-cells.consumptionOnly+cells.neither;
 assert.deepEqual(cells,{neither:.5,acquisitionOnly:.5,consumptionOnly:.5,both:1});near(interaction,.5);
 return {cells,interaction,queryCountPerCell:1,kind:'synthetic acquisition-consumption intervention; not gradient theorem'};
});
test('unweighted critique accuracy does not establish useful credit direction',()=>{
 const critiques=Array.from({length:10},(_,i)=>({weight:i===9?20:1,correct:i!==9}));
 const total=critiques.reduce((n,r)=>n+r.weight,0),weightedAccuracy=critiques.reduce((n,r)=>n+(r.correct?r.weight:0),0)/total;
 const plainAccuracy=critiques.filter(r=>r.correct).length/critiques.length,directionalSum=critiques.reduce((n,r)=>n+r.weight*(r.correct?1:-1),0);
 near(plainAccuracy,.9);near(weightedAccuracy,9/29);near(directionalSum,-11);assert.ok(weightedAccuracy<.5);
 return {plainAccuracy,weightedAccuracy,directionalSum,totalWeight:total,kind:'finite weighted directional example; not an AREW training reproduction'};
});
test('failed repairs can contain a useful component and a harmful replacement',()=>{
 const initial=[10,0,0,0],saved=[...initial],loss=state=>state.reduce((n,x)=>n+x*x,0);
 const execute=(targets,delta)=>{const state=[...initial];for(const i of targets)state[i]+=delta;return {state,loss:loss(state)};};
 const outcomes={R00:execute([0,1,2,3],-2),R01:execute([0,1,2,3],-10),R10:execute([0],-2),R11:execute([0],-10)};
 const baselineLoss=loss(initial),denominator=baselineLoss-outcomes.R11.loss;assert.ok(denominator>0);
 const rates=Object.fromEntries(Object.entries(outcomes).map(([key,r])=>[key,(baselineLoss-r.loss)/denominator]));
 const updateReplacement=rates.R01-rates.R00,interaction=rates.R11-rates.R10-rates.R01+rates.R00;
 assert.deepEqual(initial,saved);near(rates.R00,.24);near(rates.R01,-2);near(rates.R10,.36);near(rates.R11,1);near(updateReplacement,-2.24);near(interaction,2.88);
 return {baselineLoss,outcomes,rates,updateReplacement,interaction,executions:4,remoteReplayAuthorized:false};
});
test('final success does not identify good initial information acquisition',()=>{
 const proactive={initialVerified:1,finalVerified:1,queryCost:.1,actionCost:.2,failureCost:0};
 const reactive={initialVerified:0,finalVerified:1,queryCost:.1,actionCost:.4,failureCost:.4};
 const net=r=>r.finalVerified-r.queryCost-r.actionCost-r.failureCost;
 near(net(proactive),.7);near(net(reactive),.1);near(net(proactive)-net(reactive),.6);
 return {proactive,reactive,proactiveNet:net(proactive),reactiveNet:net(reactive),netDifference:net(proactive)-net(reactive),kind:'fully reversible toy; not remote retry policy'};
});
test('successful hindsight with no behavior support cannot identify inquiry advantage',()=>{
 const observed=[{context:'h',action:'ask',behaviorProbability:1,evidence:'answer',goal:1,cost:.1}];
 const worldA={observed:structuredClone(observed),unobservedNoAskGoal:1},worldB={observed:structuredClone(observed),unobservedNoAskGoal:0};
 assert.deepEqual(worldA.observed,worldB.observed);
 const delta=w=>w.observed[0].goal-w.observed[0].cost-w.unobservedNoAskGoal;
 near(delta(worldA),-.1);near(delta(worldB),.9);
 return {observed,compatibleIncrementRange:[delta(worldA),delta(worldB)],alternativeBehaviorProbability:0,advantageIdentifiable:false,kind:'exact identified set under stipulated [0,1] goal reward and known query cost'};
});
const report={version:'observable-value-review.v1',passed:results.every(r=>r.passed),results,
 scope:'independent synthetic finite mechanisms; no production or author implementation imported',
 llmCalls:0,paperPerformanceReproduced:false,projectLearningGainClaimed:false,policyPromoted:false};
if(arg('--report'))fs.writeFileSync(arg('--report'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({checks:results.length,passed:report.passed,failures:results.filter(r=>!r.passed)}));
if(!report.passed)process.exitCode=1;
