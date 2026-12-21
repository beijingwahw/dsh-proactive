// Run: node scripts/verify-file-finite-native-score.mjs
import fs from 'node:fs';import assert from 'node:assert/strict';
import {makeFileFiniteNativePlan} from './lib/file-finite-native-tasks.mjs';import {auditFileFiniteNativePlan,finiteNativeNet,finiteQuerySupport} from './lib/file-finite-native-audit.mjs';
const p=JSON.parse(fs.readFileSync('benchmarks/proactive/evidence-upgrade/phase3-batch33/protocol-v1.json')),plan={protocol:p,...makeFileFiniteNativePlan(p)},results=[];
function test(name,fn){try{fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.stack?.slice(0,1800)});}}
test('registered hidden draws reproduce the selected mechanism while all policies receive the same unresolved model family',()=>{const r=auditFileFiniteNativePlan(plan);assert.equal(r.targetMechanismInitiallyUnresolved,true);assert.notEqual(r.trainingContext,r.evaluationContext);});
test('hidden-label aliases, changed priors, duplicated world rows and false outcomes are rejected',()=>{
 for(const mutate of [x=>x.world.actualModel=x.hidden.modelId,x=>x.world.models[0].prior=.9,x=>x.world.models[0].contexts[x.contexts[0]][1]=x.world.models[0].contexts[x.contexts[0]][0],x=>x.tasks[0].y=!x.tasks[0].y,x=>x.tasks[4].context=x.contexts[0],x=>x.tasks[0].answer=x.hidden.modelId]){
  const bad=structuredClone(plan);mutate(bad);assert.throws(()=>auditFileFiniteNativePlan(bad));
 }
});
test('full-process costs replace fixed reasoning and waiting proxies exactly once',()=>{
 const r=finiteNativeNet({goals:1,pairs:2,tariffCost:5.3,cpuMs:1000,wallMs:12000});assert.ok(Math.abs(r.executionCost-4.1)<1e-12);assert.equal(r.processCost,2.2);assert.ok(Math.abs(r.net-3.7)<1e-12);
 assert.throws(()=>finiteNativeNet({goals:1,pairs:2,tariffCost:0,cpuMs:0,wallMs:0}));
});
test('query overlap keeps original contexts and propensities and never grants a trajectory advantage estimate',()=>{
 const record=(i,chosen,mu)=>({task:{phase:'eval',evidencePlan:{context:'c'+i}},information:{decision:{id:'d'+i,chosenModel:chosen,behaviorProbabilities:mu}}});
 const r=finiteQuerySupport([record(0,'none',{none:1,'inspect:s0':0,'inspect:s1':0}),record(1,'inspect:s0',{none:0,'inspect:s0':1,'inspect:s1':0})]);
 assert.equal(r.supportGaps,1);assert.equal(r.effectiveSampleSize,1);assert.equal(r.estimate,null);assert.equal(r.rows[0].context,'c0');assert.equal(r.trajectoryValueIdentifiable,false);
 assert.throws(()=>finiteQuerySupport([record(0,'none',null)]));
});
const report={suite:'file-finite-native-score',classification:'independent protocol/cost/support counterexamples; not native trial evidence',results},i=process.argv.indexOf('--report');if(i>=0)fs.writeFileSync(process.argv[i+1],JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));if(results.some(r=>!r.passed))process.exitCode=1;
