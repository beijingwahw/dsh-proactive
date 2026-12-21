// Run: node --import tsx scripts/verify-attempt-learning-delivery.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import { Reflector } from '../src/reflector.ts';
import { CounterfactualDecisionLedger } from '../src/runtime/counterfactual-decision-ledger.ts';
import { PlasticityLoop } from '../src/plasticity/loop.ts';
import { TaskExecutor, VirtualClock } from '../src/task-executor.ts';
const results=[];async function check(name,fn){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.message.slice(0,1000)});}}
const input=()=>({nodeId:'n',taskType:'fs',chosenModel:'a',candidates:['a','b'],policyVersion:'v1',context:{},predictions:{a:0.2},behaviorProbabilities:{a:0.5,b:0.5},budget:{tokens:1000,cost:1,wallClockMs:1000}});
const costs=tokens=>({tokens,money:null,actionMs:7,waitingMs:3,reasoningMs:2});
const outcome=(tokens=10)=>({nodeId:'n',modelId:'a',success:true,quality:1,costs:costs(tokens)});
if(process.argv[2]==='--interrupt-checkpoint'){
 const ledger=new CounterfactualDecisionLedger({clock:()=>10,policyDeliveryEnabled:true,persistPath:process.argv[3]});
 const append=()=>ledger.settle('fs',outcome(),ledger.capture(input()).id);
 append();
 ledger.acknowledgePolicyBatch(ledger.snapshot().policyOutbox,()=>{append();process.exit(87);});
 throw Error('expected an abrupt exit inside the unconfirmed checkpoint');
}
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
await check('a planned switch blocked by retry budget keeps the model that actually ran',async()=>{
 const r=new Reflector({memory:{},reflection:{}});r.attachCounterfactualLedger({clock:()=>10});
 const f=executorFixture(e=>r.recordDecisionOutcome(e.taskType,e,e.decisionId)),feedback=[];
 f.executor.attachDecisionRecorder(d=>r.captureCounterfactualDecision(d).id);
 f.executor.config.planRetryBudget=0;
 f.executor.modelScheduler.reportHedgeOutcome=(model,quality)=>feedback.push([model,quality]);
 const result=await f.executor.executePlan(signal,plan),node=result.nodeResults[0];
 assert.equal(f.calls(),1);assert.equal(node.attempts,1);assert.equal(node.success,false);
 assert.deepEqual(result.retryBudget,{limit:0,used:0,exhausted:true});
 const before=r.counterfactualSnapshot(),record=before.records[0];
 assert.equal(node.decisionReceiptId,record.decision.id);assert.equal(record.chosenModel,'a');
 assert.equal(record.evidenceKind,'capability-failure');assert.equal(record.costs.tokens,100);
 assert.equal(node.modelId,'a');assert.deepEqual(feedback,[['a',0]]);
 r.noteCounterfactualOutcome('fs',node,node.decisionReceiptId);
 assert.deepEqual(r.counterfactualSnapshot(),before);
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
 const feedback=[];
 f.executor.modelScheduler.reportHedgeOutcome=(model,quality)=>feedback.push([model,quality]);
 f.executor.ttcPlanner={note:(type,success)=>feedback.push([type,success])};
 f.executor.attachDecisionRecorder(d=>r.captureCounterfactualDecision(d).id);f.executor.attachClock(clock);f.executor.config.timeoutCancellationGraceMs=0;
 f.executor.nodeRunner=()=>{clock.advance(1001);return new Promise(()=>{});};
 const result=await f.executor.executePlan(signal,plan);assert.equal(result.success,false);
 const n=result.nodeResults[0];r.noteCounterfactualOutcome('fs',n,n.decisionReceiptId);
 assert.equal(r.counterfactualRecords().length,1);assert.equal(r.counterfactualRecords()[0].outcome,null);
 assert.equal(f.executor.getAndClearDecisionInsights().length,0);
 assert.deepEqual(feedback,[]);
});
await check('after trimming and restart only an explicit late attempt settles a timeout',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-late-outcome-'));
 try{
  const file=path.join(dir,'outcomes.json');
  const open=()=>{
   const r=new Reflector({memory:{},reflection:{}});
   r.attachCounterfactualLedger({clock:()=>10,persistPath:file,maxEntries:1,policyDeliveryEnabled:true});
   r.attachDecisionOutcomeConsumer(()=>{});r.attachPolicyOutcomeConsumer(()=>{});
   return r;
  };
  const initial=open(),id=initial.captureCounterfactualDecision(input()).id;
  initial.recordDecisionOutcome('fs',{...outcome(null),success:false,quality:0,evidenceKind:'outcome-unknown'},id);
  initial.recordDecisionOutcome('fs',outcome(17),initial.captureCounterfactualDecision(input()).id);
  const r=open(),before=r.counterfactualSnapshot();
  assert.equal(before.sequence,2);assert.equal(before.records.length,1);assert.deepEqual(before.unknownReported,[id]);
  assert.deepEqual(before.pending.map(x=>x.id),[id]);assert.deepEqual(before.outbox,[]);assert.deepEqual(before.policyOutbox,[]);
  for(const [task,node] of [['other',outcome()],['fs',{...outcome(),nodeId:'wrong'}],['fs',{...outcome(),modelId:'wrong'}]]){
   assert.throws(()=>r.noteCounterfactualOutcome(task,node,id),/match/);
   assert.throws(()=>r.recordDecisionOutcome(task,node,id),/match/);
  }
  r.noteCounterfactualOutcome('fs',{...outcome(),success:false,quality:0},id);
  r.noteCounterfactualOutcome('fs',outcome(),id);
  assert.deepEqual(r.counterfactualSnapshot(),before);assert.deepEqual(open().counterfactualSnapshot(),before);
  const events=[],policies=[];
  r.attachDecisionOutcomeConsumer(e=>events.push(e));r.attachPolicyOutcomeConsumer(e=>policies.push(e));
  r.recordDecisionOutcome('fs',outcome(31),id);r.recordDecisionOutcome('fs',outcome(99),id);
  assert.deepEqual(events,policies);assert.equal(events.length,1);
  assert.equal(events[0].decision.id,id);assert.equal(events[0].decision.predictions.a,0.2);
  assert.equal(events[0].sequence,3);assert.equal(events[0].outcome,1);assert.equal(events[0].costs.tokens,31);
  const after=open().counterfactualSnapshot();
  assert.deepEqual(after.pending,[]);assert.deepEqual(after.records,events);assert.deepEqual(after.policyOutbox,[]);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
await check('the public reflection path cannot train failure on an unknown or superseded result',()=>{
 const learned=[];
 const r=new Reflector({memory:{
  recordFailure:()=>learned.push('failure'),getAllTaskPatterns:()=>[],
  recordStrategyOutcome:()=>learned.push('strategy'),
 },reflection:{
  recordExecution:()=>learned.push('execution'),extractLesson:async()=>learned.push('lesson'),
 }});
 r.attachCounterfactualLedger({clock:()=>10});
 const id=r.captureCounterfactualDecision(input()).id;
 r.recordDecisionOutcome('fs',{...outcome(null),success:false,quality:0,evidenceKind:'outcome-unknown'},id);
 const node={nodeId:'n',modelId:'a',decisionReceiptId:id,attempts:1,success:false,quality:0,tokensUsed:0,latency:1001};
 const reflect=n=>r.reflectOnOutcome({signal,plan,appliedStrategies:['s'],result:{
  planId:'p',success:false,nodeResults:[n],totalTime:1001,successCount:0,totalTokens:0,avgQuality:0,
 }});
 assert.throws(()=>reflect({...node,modelId:'b'}),/match/);
 reflect(node);
 assert.deepEqual(learned,[]);assert.equal(r.counterfactualRecords()[0].outcome,null);
 r.recordDecisionOutcome('fs',outcome(31),id);
 reflect(node);
 assert.deepEqual(learned,[]);assert.equal(r.counterfactualRecords()[0].outcome,1);
 const known=r.captureCounterfactualDecision(input()).id;
 r.recordDecisionOutcome('fs',outcome(32),known);
 reflect({...node,decisionReceiptId:known});
 assert.deepEqual(learned,[]);assert.equal(r.counterfactualRecords()[0].outcome,1);
 const infra=r.captureCounterfactualDecision(input()).id;
 r.recordDecisionOutcome('fs',{...outcome(null),success:false,quality:0,evidenceKind:'infrastructure-failure'},infra);
 reflect({...node,decisionReceiptId:infra});
 assert.deepEqual(learned,[]);assert.equal(r.counterfactualRecords()[0].evidenceKind,'infrastructure-failure');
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
await check('failed owner checkpoint retains the original and concurrently appended facts on disk',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'outcome-owner-'));
 try{
  const options={clock:()=>10,policyDeliveryEnabled:true,persistPath:path.join(dir,'ledger.json')};
  const ledger=new CounterfactualDecisionLedger(options);
  const append=()=>ledger.settle('fs',outcome(),ledger.capture(input()).id);
  append();const [first]=ledger.snapshot().policyOutbox;
  assert.throws(()=>ledger.acknowledgePolicyBatch([first],()=>{
   assert.equal(ledger.snapshot().policyOutbox.length,0);
   append();throw Error('host checkpoint failed');
  }),/host checkpoint failed/);
  const restarted=new CounterfactualDecisionLedger(options);
  assert.deepEqual(restarted.snapshot().policyOutbox.map(r=>r.sequence),[1,2]);
  assert.deepEqual(restarted.snapshot().outbox.map(r=>r.sequence),[1,2]);
  assert.equal(restarted.drainPolicy(()=>{}),2);
  assert.deepEqual(new CounterfactualDecisionLedger(options).snapshot().policyOutbox,[]);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
await check('async acknowledgement after synchronous delivery remains replayable after restart',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'outcome-late-'));
 try{
  const options={clock:()=>10,policyDeliveryEnabled:true,persistPath:path.join(dir,'ledger.json')};
  const ledger=new CounterfactualDecisionLedger(options);ledger.settle('fs',outcome(),ledger.capture(input()).id);
  let checkpoints=0,deliveries=0;
  assert.throws(()=>ledger.drainPolicy(()=>{deliveries++;},1,()=>++checkpoints===2?Promise.resolve():undefined),/synchronous/);
  assert.equal(deliveries,1);
  assert.deepEqual(new CounterfactualDecisionLedger(options).snapshot().policyOutbox.map(r=>r.sequence),[1]);
  const callable=Object.assign(()=>{}, {then(resolve){resolve();}});
  assert.throws(()=>ledger.drainPolicy(()=>callable),/synchronous/);
  assert.equal(ledger.snapshot().policyOutbox.length,1);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
await check('owner preflight cannot reenter a live result delivery',()=>{
 const ledger=new CounterfactualDecisionLedger({clock:()=>10,policyDeliveryEnabled:true});
 ledger.settle('fs',outcome(),ledger.capture(input()).id);
 let received=0;
 assert.equal(ledger.drainPolicy(()=>{received++;},1,()=>{
  assert.throws(()=>ledger.drainPolicy(()=>{received++;}),/already active/);
 }),1);
 assert.equal(received,1);
});
await check('an unconfirmed persistence callback cannot acknowledge or release a result',()=>{
 let asyncWrite=false;
 const ledger=new CounterfactualDecisionLedger({clock:()=>10,policyDeliveryEnabled:true,persist:()=>asyncWrite?Promise.resolve():undefined});
 ledger.settle('fs',outcome(),ledger.capture(input()).id);
 const pending=ledger.snapshot().policyOutbox;
 asyncWrite=true;
 assert.throws(()=>ledger.acknowledgePolicyBatch(pending),/persistence must be synchronous/);
 assert.deepEqual(ledger.snapshot().policyOutbox,pending);
 asyncWrite=false;
 assert.equal(ledger.acknowledgePolicyBatch(pending),1);
});
await check('process exit during the owner checkpoint leaves both original receipts deliverable',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'outcome-crash-'));
 try{
  const persistPath=path.join(dir,'ledger.json');
  const child=spawnSync(process.execPath,['--import',import.meta.resolve('tsx'),fileURLToPath(import.meta.url),'--interrupt-checkpoint',persistPath],
    {encoding:'utf8',timeout:30000,windowsHide:true});
  assert.equal(child.status,87,child.stderr);
  const ledger=new CounterfactualDecisionLedger({clock:()=>10,policyDeliveryEnabled:true,persistPath});
  const receipts=ledger.snapshot().consumed;
  const delivered=[];
  assert.equal(ledger.drainPolicy(r=>delivered.push(r.decision.id)),2);
  assert.deepEqual(delivered,receipts);
  assert.deepEqual(ledger.snapshot().outbox.map(r=>r.decision.id),receipts);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
for(const r of results)console.log(`${r.passed?'PASS':'FAIL'} ${r.name}${r.error?`: ${r.error}`:''}`);
const i=process.argv.indexOf('--report');if(i>=0)fs.writeFileSync(process.argv[i+1],JSON.stringify({suite:'attempt-learning-delivery',results},null,2));if(results.some(r=>!r.passed))process.exitCode=1;
