// Run: node --import tsx scripts/verify-attempt-learning-delivery.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Reflector } from '../src/reflector.ts';
import { CounterfactualDecisionLedger } from '../src/runtime/counterfactual-decision-ledger.ts';
import { PlasticityLoop } from '../src/plasticity/loop.ts';
import { TaskExecutor, VirtualClock } from '../src/task-executor.ts';
const results=[];async function check(name,fn){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.message.slice(0,1000)});}}
const input=()=>({nodeId:'n',taskType:'fs',chosenModel:'a',candidates:['a','b'],policyVersion:'v1',context:{},predictions:{a:0.2},behaviorProbabilities:{a:0.5,b:0.5},budget:{tokens:1000,cost:1,wallClockMs:1000}});
const costs=tokens=>({tokens,money:null,actionMs:7,waitingMs:3,reasoningMs:2});
const outcome=(tokens=10)=>({nodeId:'n',modelId:'a',success:true,quality:1,costs:costs(tokens)});
function learn(loop,r){loop.consumeDecisionOutcome(r);}
await check('unacknowledged outcomes survive audit trimming and restart at high throughput',()=>{
 const ledger=new CounterfactualDecisionLedger({clock:()=>10,maxEntries:2});for(let i=0;i<300;i++)ledger.settle('fs',outcome(i),ledger.capture(input()).id);
 const restored=new CounterfactualDecisionLedger();restored.restore(ledger.snapshot());let seen=0;
 const delivered=restored.drain(r=>{assert.equal(r.sequence,++seen);assert.equal(r.costs.tokens,seen-1);},1000);
 assert.equal(delivered,300);assert.equal(seen,300);assert.equal(restored.drain(()=>assert.fail()),0);
});
await check('crash after durable learning but before acknowledgement replays without retraining',()=>{
 const ledger=new CounterfactualDecisionLedger({clock:()=>10});ledger.settle('fs',outcome(),ledger.capture(input()).id);
 const beforeAck=ledger.snapshot(),loop=new PlasticityLoop();ledger.drain(r=>learn(loop,r));const learned=loop.snapshotState();
 const restored=new CounterfactualDecisionLedger();restored.restore(beforeAck);const learner=new PlasticityLoop();learner.restoreState(learned);
 restored.drain(r=>learn(learner,r));assert.deepEqual(learner.snapshotState(),learned);
});
await check('failed acknowledgement keeps the delivery pending in memory',()=>{
 let fail=false;const ledger=new CounterfactualDecisionLedger({clock:()=>10,persist:()=>{if(fail)throw Error('disk');}});
 ledger.settle('fs',outcome(),ledger.capture(input()).id);fail=true;assert.throws(()=>ledger.drain(()=>{}));
 fail=false;assert.throws(()=>ledger.drain(()=>{fail=true;}));
 fail=false;assert.equal(ledger.drain(()=>{}),1);
});
await check('unknown attempt result does not train a false failure; later confirmation can settle it',()=>{
 const ledger=new CounterfactualDecisionLedger({clock:()=>10}),d=ledger.capture(input()),loop=new PlasticityLoop();
 ledger.settle('fs',{...outcome(),success:false,quality:0,evidenceKind:'outcome-unknown',costs:costs(null)},d.id);
 assert.equal(ledger.list()[0].outcome,null);ledger.drain(r=>learn(loop,r));assert.equal(loop.eventLog().length,0);
 ledger.settle('fs',outcome(25),d.id);ledger.drain(r=>learn(loop,r));assert.equal(loop.eventLog().length,1);assert.equal(loop.armProfile('model:a',10).tokensMean,25);
});
function executorFixture(recorder){let calls=0;
 const scheduler={computeParallelism:()=>1,updateCapacityFrontier:()=>{},assignModelWithInsight:()=>({modelId:'a',confidence:0.2,candidates:['a','b']}),modelInsight:(_type,modelId)=>({modelId,confidence:0.8}),pickFallbackModel:()=> 'b',reportHedgeOutcome:()=>{}};
 const executor=new TaskExecutor({llm:{},modelScheduler:scheduler,config:{qualityThreshold:0.7,maxRetries:1,globalTimeout:30000,nodeTimeout:1000,enableProgress:false,verbose:false,circuitFailureThreshold:0},
 nodeRunner:async({modelId})=>{calls++;return {output:'x',quality:modelId==='a'?0.1:1,tokensUsed:modelId==='a'?100:300};}});
 let seq=0;executor.attachDecisionRecorder(()=>`attempt-${++seq}`);executor.attachDecisionOutcomeRecorder?.(recorder);
 return {executor,calls:()=>calls};
}
const signal={id:'s',type:'fs',description:'work',source:'test',payload:{},receivedAt:1,occurrences:1};
const plan={objective:'work',nodes:[{id:'n',type:'fs',description:'work',dependsOn:[]}],parallelismStrategy:'layered',source:'fallback'};
await check('real retry and model switch emit separate outcomes with actual-model costs',async()=>{
 const events=[],f=executorFixture(e=>events.push(e));const result=await f.executor.executePlan(signal,plan);
 assert.equal(result.success,true);assert.equal(f.calls(),2);assert.equal(events.length,2);
 assert.deepEqual(events.map(e=>[e.modelId,e.success,e.costs.tokens]),[['a',false,100],['b',true,300]]);assert.notEqual(events[0].decisionId,events[1].decisionId);
});
await check('accounting failure cannot trigger a new model attempt or rewrite its successful result',async()=>{
 const f=executorFixture(()=>{throw Error('bookkeeping unavailable');});const result=await f.executor.executePlan(signal,plan);
 assert.equal(result.success,true);assert.equal(f.calls(),2);assert.equal(result.nodeResults[0].modelId,'b');
});
await check('hedge winner charges every flight once even when token counts differ',async()=>{
 const clock=new VirtualClock(10),events=[];let calls=0;
 const f=executorFixture(e=>events.push(e));f.executor.attachClock(clock);f.executor.attachHedging({delayMs:10,maxHedgesPerNode:1});
 f.executor.nodeRunner=async()=>{const primary=++calls===1;clock.advance(primary?100:2);return {output:'x',quality:1,tokensUsed:primary?100:30,completedAt:clock.now()};};
 const result=await f.executor.executePlan(signal,plan);assert.equal(calls,2);assert.equal(result.totalTokens,130);assert.equal(events[0].costs.tokens,130);
});
await check('actual timeout remains unknown after final aggregate and is excluded from calibration',async()=>{
 const r=new Reflector({memory:{},reflection:{}});r.attachCounterfactualLedger({clock:()=>10});
 const f=executorFixture(e=>r.recordDecisionOutcome(e.taskType,e,e.decisionId)),clock=new VirtualClock(10);
 f.executor.attachDecisionRecorder(d=>r.captureCounterfactualDecision(d).id);f.executor.attachClock(clock);f.executor.config.timeoutCancellationGraceMs=0;
 f.executor.nodeRunner=()=>{clock.advance(1001);return new Promise(()=>{});};
 const result=await f.executor.executePlan(signal,plan);assert.equal(result.success,false);
 const n=result.nodeResults[0];r.noteCounterfactualOutcome('fs',n,n.decisionReceiptId);
 assert.equal(r.counterfactualRecords().length,1);assert.equal(r.counterfactualRecords()[0].outcome,null);
 assert.equal(f.executor.getAndClearDecisionInsights().length,0);
});
await check('missing runner bill and unmetered reflection never become a zero total cost',async()=>{
 const events=[],f=executorFixture(e=>events.push(e));f.executor.nodeRunner=async()=>({output:'x',quality:1});
 await f.executor.executePlan(signal,plan);assert.equal(events[0].costs.tokens,null);
 f.executor.nodeRunner=async()=>({output:'x',quality:1,tokensUsed:123});
 f.executor.reflection={getCurrentThreshold:()=>0.7,reflect:async()=>({quality:1,passed:true,retryAdvice:'no-retry',reason:''})};
 await f.executor.executePlan(signal,plan);assert.equal(events[1].costs.tokens,null);assert.equal(events[1].costs.knownTokens,123);
});
await check('real durable learner and result files recover the unacknowledged commit once',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-delivery-'));
 try{const resultFile=path.join(dir,'results.json'),learningFile=path.join(dir,'learning.json');
 const ledger=new CounterfactualDecisionLedger({clock:()=>10,persistPath:resultFile}),loop=new PlasticityLoop({persistPath:learningFile});
 ledger.settle('fs',outcome(47),ledger.capture(input()).id);
 assert.throws(()=>ledger.drain(r=>{learn(loop,r);throw Error('crash before ack');}));
 const restored=new CounterfactualDecisionLedger({persistPath:resultFile}),learner=new PlasticityLoop({persistPath:learningFile}),before=learner.snapshotState();
 assert.equal(restored.drain(r=>learn(learner,r)),1);assert.deepEqual(learner.snapshotState(),before);
 assert.equal(learner.eventLog().length,1);assert.equal(learner.armProfile('model:a',10).tokensMean,47);assert.equal(learner.eventLog()[0].forecastP,0.2);
 assert.equal(new CounterfactualDecisionLedger({persistPath:resultFile}).drain(()=>assert.fail()),0);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
await check('corrupt unknown index and reversed audit cursor fail before restore mutates state',()=>{
 const ledger=new CounterfactualDecisionLedger({clock:()=>10});const d=ledger.capture(input());ledger.settle('fs',{...outcome(),evidenceKind:'outcome-unknown'},d.id);
 const snap=ledger.snapshot(),bad=structuredClone(snap);bad.unknownReported=[];assert.throws(()=>ledger.restore(bad));assert.deepEqual(ledger.snapshot(),snap);
 ledger.settle('fs',outcome(),d.id);const sorted=ledger.snapshot(),reverse=structuredClone(sorted);reverse.records.reverse();assert.throws(()=>ledger.restore(reverse));assert.deepEqual(ledger.snapshot(),sorted);
});
await check('a missing original forecast is excluded without blocking later usable outcomes',()=>{
 const ledger=new CounterfactualDecisionLedger({clock:()=>10}),loop=new PlasticityLoop();
 ledger.settle('fs',outcome(),ledger.capture({...input(),predictions:{}}).id);ledger.settle('fs',outcome(23),ledger.capture(input()).id);
 assert.equal(ledger.drain(r=>learn(loop,r)),2);assert.equal(loop.eventLog().length,1);assert.equal(loop.armProfile('model:a',10).tokensMean,23);
});
await check('learning disabled stops new deliveries but preserves already pending results',()=>{
 const ledger=new CounterfactualDecisionLedger({clock:()=>10}),d=ledger.capture(input());ledger.settle('fs',outcome(),d.id);
 const disabled=new CounterfactualDecisionLedger({clock:()=>10,deliveryEnabled:false});disabled.restore(ledger.snapshot());
 disabled.settle('fs',outcome(),disabled.capture(input()).id);assert.equal(disabled.snapshot().outbox.length,1);assert.equal(disabled.drain(()=>{}),1);
});
for(const r of results)console.log(`${r.passed?'PASS':'FAIL'} ${r.name}${r.error?`: ${r.error}`:''}`);
const i=process.argv.indexOf('--report');if(i>=0)fs.writeFileSync(process.argv[i+1],JSON.stringify({suite:'attempt-learning-delivery',results},null,2));if(results.some(r=>!r.passed))process.exitCode=1;
