// Run: node --import tsx scripts/verify-learning-provenance.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PlasticityLoop, attachPlasticity } from '../src/plasticity/loop.ts';
import { SymbiosisBridge } from '../src/symbiosis/bridge.ts';
import { ForgettingProbeSet } from '../src/plasticity/probes.ts';
const results=[];const at=1700000000000;
function check(name,fn){try{fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.message});}}
const event=(id,success=true)=>({taskId:id,success,contributors:[{agentId:'model:a',tokens:10}],forecastP:0.3,at});
const receipt=id=>({id,at,nodeId:'n',taskType:'fs',chosenModel:'a',candidates:['a'],policyVersion:'v1',context:{},predictions:{a:0.2},behaviorProbabilities:{a:1},budget:{tokens:10,cost:1,wallClockMs:100}});
check('same learning event is applied once, including after bounded log trimming and restart',()=>{
  const loop=new PlasticityLoop({eventLimit:10});loop.observeTask(event('first'));
  for(let i=0;i<30;i++)loop.observeTask(event(`other-${i}`));
  const restored=new PlasticityLoop({eventLimit:10});restored.restoreState(loop.snapshotState());
  const before=restored.snapshotState();restored.observeTask(event('first'));assert.deepEqual(restored.snapshotState(),before);
});
check('same learning identity cannot carry a conflicting result',()=>{
  const loop=new PlasticityLoop();loop.observeTask(event('same'));assert.throws(()=>loop.observeTask(event('same',false)));
});
check('rejected batch cannot be reapplied by redelivering the same events',()=>{
  const loop=new PlasticityLoop({eventLimit:10});for(let i=0;i<40;i++)loop.observeTask(event(`good-${i}`));
  const probes=new ForgettingProbeSet([{agentId:'model:a',truth:1,frozenAt:at}]);loop.beginBatch(probes,at);
  for(let i=0;i<15;i++)loop.observeTask(event(`bad-${i}`,false));assert.equal(loop.endBatch(probes,at).committed,false);
  const before=loop.snapshotState();for(let i=0;i<15;i++)loop.observeTask(event(`bad-${i}`,false));assert.deepEqual(loop.snapshotState(),before);
});
check('legacy settlement wrapper does not invent an action-before prediction',()=>{
  const loop=new PlasticityLoop(),host={settleTaskOutcome:()=>7};const detach=attachPlasticity(host,loop,()=>at);
  assert.equal(host.settleTaskOutcome(true,[{agentId:'model:a'}]),7);assert.equal(loop.eventLog().length,0);detach();
});
check('bridge without original receipt does not postdict a learning forecast',()=>{
  const loop=new PlasticityLoop(),bridge=new SymbiosisBridge();bridge.registerModel('a');bridge.attachPlasticity(loop);
  bridge.settleTask({success:true,nodeResults:[{modelId:'a',success:true,quality:1,tokensUsed:10}]});assert.equal(loop.eventLog().length,0);
});
check('bridge consumes frozen prediction after posterior changes and does not retrain a duplicate',()=>{
  const loop=new PlasticityLoop(),bridge=new SymbiosisBridge();bridge.registerModel('a');bridge.attachPlasticity(loop);
  loop.captureDecision(receipt('original'));for(let i=0;i<10;i++)loop.observeTask(event(`intermediate-${i}`));
  const result={success:true,nodeResults:[{nodeId:'n',modelId:'a',decisionReceiptId:'original',attempts:1,success:true,quality:1,tokensUsed:10}]};
  bridge.settleTask(result);const learned=loop.eventLog().at(-1);assert.equal(learned.forecastP,0.2);assert.equal(learned.decisionId,'original');
  const before=loop.snapshotState();bridge.settleTask(result);assert.deepEqual(loop.snapshotState(),before);
});
check('restart restores unsettled decision and exact raw probability endpoints',()=>{
  for(const p of [0,1]){const loop=new PlasticityLoop(),d=receipt(`endpoint-${p}`);d.predictions.a=p;loop.captureDecision(d);
    const restored=new PlasticityLoop();restored.restoreState(loop.snapshotState());restored.observeDecisionOutcome(d.id,{modelId:'a',nodeId:'n',success:true,at,tokens:10});
    assert.equal(restored.eventLog()[0].forecastP,p);assert.equal(restored.verifyLearningChain(),true);}
});
check('invalid snapshot counters and event provenance fail before changing live learning state',()=>{
  const loop=new PlasticityLoop();loop.captureDecision(receipt('fixed'));loop.observeDecisionOutcome('fixed',{modelId:'a',nodeId:'n',success:true,at});
  const before=loop.snapshotState();for(const change of [s=>{s.randomState=-1;},s=>{s.events[0].decisionId='forged';},s=>{s.events[0].success=false;},s=>{s.decisions[0].predictions.a=0.9;}]){
    const bad=structuredClone(before);change(bad);assert.throws(()=>loop.restoreState(bad));assert.deepEqual(loop.snapshotState(),before);
  }
});
check('capture persistence failure prevents a new learning receipt and corrupt restart does not silently reset',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'learning-fault-'));try{
    const file=path.join(dir,'state.json'),loop=new PlasticityLoop({persistPath:file});loop.captureDecision(receipt('valid'));
    fs.mkdirSync(`${file}.tmp`);assert.throws(()=>loop.captureDecision(receipt('not-durable')));assert.equal(loop.snapshotState().decisions.length,1);
    fs.writeFileSync(file,'{broken');assert.throws(()=>new PlasticityLoop({persistPath:file}));assert.equal(fs.readFileSync(file,'utf8'),'{broken');
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
check('settlement wrapper learns only from its explicit previously captured decision',()=>{
  const loop=new PlasticityLoop(),host={settleTaskOutcome:()=>7};loop.captureDecision(receipt('wrapped'));
  const detach=attachPlasticity(host,loop,()=>at);
  assert.equal(host.settleTaskOutcome(true,[{agentId:'model:a'}],{decisionId:'wrapped',nodeId:'n',modelId:'a'}),7);
  assert.equal(loop.eventLog()[0].forecastP,0.2);assert.equal(loop.eventLog()[0].decisionId,'wrapped');detach();
});
check('multi-attempt aggregate cannot charge all historical tokens to the final model',()=>{
  const loop=new PlasticityLoop(),bridge=new SymbiosisBridge();bridge.registerModel('a');bridge.attachPlasticity(loop);loop.captureDecision(receipt('aggregate'));
  bridge.settleTask({success:true,nodeResults:[{nodeId:'n',modelId:'a',decisionReceiptId:'aggregate',attempts:2,success:true,quality:1,tokensUsed:1000}]});
  assert.equal(loop.eventLog().length,0);assert.equal(loop.armProfile('model:a',at).tokensMean,0);
});
for(const r of results)console.log(`${r.passed?'PASS':'FAIL'} ${r.name}${r.error?`: ${r.error}`:''}`);
const i=process.argv.indexOf('--report');if(i>=0)fs.writeFileSync(process.argv[i+1],JSON.stringify({suite:'learning-provenance',results},null,2));if(results.some(r=>!r.passed))process.exitCode=1;
