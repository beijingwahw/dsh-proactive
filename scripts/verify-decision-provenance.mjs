// Run: node --import tsx scripts/verify-decision-provenance.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Reflector } from '../src/reflector.ts';
import { TaskExecutor } from '../src/task-executor.ts';
import { ModelScheduler } from '../src/model-scheduler.ts';
import { LLMClient } from '../src/llm-client.ts';
const results = [];
async function check(name, fn) { try { await fn(); results.push({name, passed:true}); } catch(e) { results.push({name, passed:false, error:e.message}); } }
function fixture() {
  let probability = 0.2;
  const r = new Reflector({ memory: { getAllModelProfiles: () => [{id:'a'},{id:'b'}], getBayesianEstimate: () => ({posteriorMean: probability, effectiveSamples: 4, wilsonLower: 0.1}) }, reflection: {} });
  r.attachCounterfactualLedger({clock:()=>10});
  const input = { nodeId:'n', taskType:'fs', chosenModel:'a', candidates:['a','b'], policyVersion:'policy-1',
    context:{scope:'first'}, predictions:{a:0.2,b:0.8}, behaviorProbabilities:{a:0.9,b:0.1}, budget:{tokens:100,cost:2,wallClockMs:1000} };
  const settle = receiptId => r.noteCounterfactualOutcome('fs', {nodeId:'n',modelId:'a',quality:1,success:true}, receiptId);
  return {r,input,settle,mutate:()=>{probability=0.99;}};
}
await check('missing decision does not fabricate a forecast or a uniform behavior probability', () => {
  const {r,settle}=fixture(); settle(); const record=r.counterfactualRecords()[0];
  assert.equal(record.chosenPropensity,null); assert.deepEqual(record.arms,[]);
  assert.equal(r.counterfactualOpeDataset(),undefined);
});
await check('legacy propensity callback is never sampled during outcome settlement', () => {
  const {r,settle}=fixture(); let calls=0; r.attachCounterfactualLedger({propensity:()=>{calls++; return 0.5;}}); settle(); assert.equal(calls,0);
});
await check('decision predictions context candidates policy and budget are frozen before settlement', () => {
  const {r,input,settle,mutate}=fixture(); const receipt=r.captureCounterfactualDecision(input);
  input.predictions.a=0.99; input.candidates.push('c'); input.context.scope='late'; input.budget.tokens=1; mutate(); settle(receipt.id);
  const record=r.counterfactualRecords()[0]; assert.equal(record.arms.find(x=>x.chosen).estimatedProb,0.2);
  assert.equal(record.decision.context.scope,'first'); assert.equal(record.decision.budget.tokens,100); assert.equal(record.decision.policyVersion,'policy-1');
  assert.deepEqual(record.decision.candidates,['a','b']);
});
await check('OPE retains per-decision contexts and probabilities, never empirical choice frequencies', () => {
  const {r,input,settle}=fixture(); settle(r.captureCounterfactualDecision(input).id);
  input.context.scope='second'; input.behaviorProbabilities={a:0.1,b:0.9}; settle(r.captureCounterfactualDecision(input).id);
  const d=r.counterfactualOpeDataset(); assert.equal(d.episodes.length,2);
  const a=d.armIndexByModel.a; assert.equal(d.behavior.prob(d.episodes[0].states[0],a),0.9); assert.equal(d.behavior.prob(d.episodes[1].states[0],a),0.1);
  assert.equal(d.contexts[0].scope,'first'); assert.equal(d.contexts[2].scope,'second');
});
await check('unknown behavior probability remains non-identifiable', () => {
  const {r,input,settle}=fixture(); input.behaviorProbabilities=null; settle(r.captureCounterfactualDecision(input).id);
  assert.equal(r.counterfactualRecords()[0].chosenPropensity,null); assert.equal(r.counterfactualOpeDataset(),undefined);
  assert.equal(r.counterfactualOpeStatus().identifiable,false);
});
await check('wrong node or model cannot consume a decision receipt', () => {
  const {r,input,settle}=fixture(); const receipt=r.captureCounterfactualDecision(input);
  assert.throws(()=>r.noteCounterfactualOutcome('fs',{nodeId:'other',modelId:'a',quality:1,success:true},receipt.id));
  settle(receipt.id); assert.equal(r.counterfactualRecords().length,1);
});
await check('an explicitly empty receipt ID cannot become an unbound result',()=>{
  const {r,settle}=fixture();
  assert.throws(()=>settle(''),/identifier/);
  assert.deepEqual(r.counterfactualRecords(),[]);
});
await check('duplicate outcome cannot consume the same decision twice', () => {
  const {r,input,settle}=fixture(); const receipt=r.captureCounterfactualDecision(input); settle(receipt.id); settle(receipt.id);
  assert.equal(r.counterfactualRecords().length,1);
});
await check('a duplicate summary needs a retained matching verdict even after restart',()=>{
  const {r,input,settle}=fixture();r.attachCounterfactualLedger({clock:()=>10,maxEntries:1});
  const id=r.captureCounterfactualDecision(input).id;settle(id);
  const node={nodeId:'n',modelId:'a',quality:1,success:true};
  assert.equal(settle(id),true);
  assert.throws(()=>r.recordDecisionOutcome('fs',{...node,modelId:'b'},id),/match/);
  assert.equal(r.noteCounterfactualOutcome('fs',{...node,quality:0.2},id),false);
  assert.equal(r.noteCounterfactualOutcome('fs',{...node,success:false},id),false);
  settle(r.captureCounterfactualDecision(input).id);
  const before=r.counterfactualSnapshot();
  const next=fixture();next.r.restoreCounterfactualSnapshot(before);
  assert.equal(before.outbox[0].decision.id,id);
  assert.throws(()=>next.r.recordDecisionOutcome('fs',{...node,nodeId:'other'},id),/match/);
  next.r.attachDecisionOutcomeConsumer(()=>{});
  assert.equal(next.r.drainDecisionOutcomes(),2);
  const drained=next.r.counterfactualSnapshot();
  assert.deepEqual(drained.outbox,[]);
  assert.equal(next.settle(id),false);
  assert.deepEqual(next.r.counterfactualSnapshot(),drained);
});
await check('duplicate unknown outcome cannot bypass receipt identity validation', () => {
  const {r,input}=fixture(); const receipt=r.captureCounterfactualDecision(input);
  r.noteCounterfactualOutcome('fs',{nodeId:'n',modelId:'a',quality:0,success:false,evidenceKind:'outcome-unknown'},receipt.id);
  assert.throws(()=>r.noteCounterfactualOutcome('fs',{nodeId:'other',modelId:'a',quality:0,success:false,evidenceKind:'outcome-unknown'},receipt.id), /match/);
  assert.throws(()=>r.noteCounterfactualOutcome('fs',{nodeId:'n',modelId:'b',quality:0,success:false,evidenceKind:'outcome-unknown'},receipt.id), /match/);
  assert.equal(r.counterfactualRecords().length,1);
});
await check('invalid behavior distributions are rejected before action', () => {
  assert.equal(typeof fixture().r.captureCounterfactualDecision,'function');
  for(const probabilities of [{a:0,b:1},{a:0.5},{a:0.7,b:0.7},{a:NaN,b:1}]) {
    const {r,input}=fixture(); input.behaviorProbabilities=probabilities; assert.throws(()=>r.captureCounterfactualDecision(input));
  }
});
await check('returned records cannot mutate original predictions', () => {
  const {r,input,settle}=fixture(); settle(r.captureCounterfactualDecision(input).id); const rec=r.counterfactualRecords()[0];
  rec.arms[0].estimatedProb=1; rec.decision.predictions.a=1; assert.equal(r.counterfactualRecords()[0].arms[0].estimatedProb,0.2);
});
await check('restart retains pending predictions and consumed receipts beyond result log trimming', () => {
  const {r,input,settle}=fixture(); r.attachCounterfactualLedger({clock:()=>10,maxEntries:2});
  const first=r.captureCounterfactualDecision(input); settle(first.id);
  for(let i=0;i<5;i++)settle(r.captureCounterfactualDecision(input).id);
  const pending=r.captureCounterfactualDecision(input), snapshot=r.counterfactualSnapshot();
  const next=fixture();next.r.restoreCounterfactualSnapshot(snapshot);next.settle(first.id);
  assert.equal(next.r.counterfactualRecords().length,2); assert.equal(next.r.counterfactualEventsAfter(0).gap,true);
  next.settle(pending.id);const events=next.r.counterfactualEventsAfter(6);
  assert.equal(events.events.length,1);assert.equal(events.events[0].sequence,7);assert.equal(events.events[0].decision.predictions.a,0.2);
  const bad=next.r.counterfactualSnapshot();bad.records[0].arms[0].estimatedProb=1;
  assert.throws(()=>next.r.restoreCounterfactualSnapshot(bad));assert.equal(next.r.counterfactualEventsAfter(6).events[0].decision.predictions.a,0.2);
});
await check('real TaskExecutor persists a receipt before runner entry and preserves raw prediction after result', async () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-decision-')), file=path.join(dir,'decisions.json');
  try {
    const {r}=fixture();r.attachCounterfactualLedger({persistPath:file});
    let posterior=0.2, ran=false;
    const llm=new LLMClient();llm.registerModel({id:'a',endpoint:'http://127.0.0.1:1'});
    const scheduler=new ModelScheduler({llm,memory:{getBayesianEstimate:()=>({posteriorMean:posterior,effectiveSamples:4,wilsonLower:0.1})}});
    const executor=new TaskExecutor({llm,modelScheduler:scheduler,config:{qualityThreshold:0.7,maxRetries:0,globalTimeout:30000,nodeTimeout:1000,enableProgress:false,verbose:false,maxInFlightNodes:1},
      nodeRunner:async()=>{ const disk=JSON.parse(fs.readFileSync(file,'utf8'));assert.equal(disk.pending.length,1);assert.equal(disk.pending[0].predictions.a,0.2);posterior=0.99;ran=true;return {output:'done',quality:1,tokensUsed:5}; }});
    executor.attachDecisionRecorder(input=>r.captureCounterfactualDecision({...input,policyVersion:'policy-before'}).id);
    const result=await executor.executePlan({id:'sig',type:'fs',description:'fixture',payload:{},source:'test',urgency:0.5,receivedAt:1,occurrences:1},
      {objective:'verify ordering',nodes:[{id:'n',type:'fs',description:'work',dependsOn:[]}],parallelismStrategy:'layered',source:'fallback'});
    assert.equal(ran,true);assert.equal(result.success,true);const node=result.nodeResults[0];
    r.noteCounterfactualOutcome('fs',node,node.decisionReceiptId);
    const restored=fixture();restored.r.attachCounterfactualLedger({persistPath:file});
    assert.equal(restored.r.counterfactualRecords()[0].decision.predictions.a,0.2);
    assert.deepEqual(restored.r.counterfactualRecords()[0].decision.candidates,['a']);
    assert.equal(restored.r.counterfactualRecords()[0].chosenPropensity,null);
    assert.equal(restored.r.counterfactualRecords()[0].evidenceKind,'tool-completed');
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
for(const r of results) console.log(`${r.passed?'PASS':'FAIL'} ${r.name}${r.error?`: ${r.error}`:''}`);
const i=process.argv.indexOf('--report'); if(i>=0) fs.writeFileSync(process.argv[i+1],JSON.stringify({suite:'decision-provenance',results},null,2));
if(results.some(r=>!r.passed)) process.exitCode=1;
