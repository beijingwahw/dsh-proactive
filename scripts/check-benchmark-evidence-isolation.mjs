import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {BenchmarkEngine,LongTermMemory,CryptoEngine} from '../dist/index.mjs';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'bench-evidence-test-'));
const memoryFile=path.join(root,'host.json'),host=new LongTermMemory(memoryFile);
const listeners=()=>process.listenerCount('beforeExit');
const original=LongTermMemory.prototype.recordDecisionFeedback,writes=[];
const create=(adapter)=>{
  const e=new BenchmarkEngine(path.join(root,'reports'));
  e.registerBuiltinScenarios({memory:host,models:[{id:'local'}],modelAdapter:adapter,
    cryptoEngine:new CryptoEngine({enabled:false,masterKey:'test',algorithm:'aes-256-gcm',sensitiveFields:[],fullFileEncryption:false})});
  return e;
};
const run=(engine,name,totalRequests,onProgress,timeout=1000)=>engine.runScenario(
  {...engine.scenarios.get(name),totalRequests,warmupRequests:0,concurrency:1,timeout},onProgress);
try{
  host.recordDecisionFeedback({signalType:'user',signalDescription:'real receipt',decision:'execute',outcome:'good',outcomeReason:'verified host result'});
  const baseline=host.snapshotState(),priorListeners=listeners();
  LongTermMemory.prototype.recordDecisionFeedback=function(value){
    original.call(this,value);
    if(value.signalType.startsWith('benchmark'))writes.push({memory:this,kind:value.signalType,stored:this.getAllDecisionFeedback().at(-1).signalType});
  };
  const engine=create({id:'local',version:'1',call:async()=>({content:'ok',model:'local',tokensUsed:0})});
  const registering=listeners()-priorListeners;
  const results=await Promise.all([
    run(engine,'memory-write-read',4),run(engine,'full-pipeline-e2e',2),run(engine,'full-pipeline-e2e',2),
    run(engine,'sync-batch-roundtrip',3),
  ]);
  assert.deepEqual(results.map(r=>r.stats.successCount),[4,2,2,3]);
  const beforeLate=host.snapshotState().decisionFeedback.length-baseline.decisionFeedback.length;
  let resolve;
  const delayed=create({id:'local',version:'1',call:()=>new Promise(done=>{resolve=done;})});
  assert.equal((await run(delayed,'full-pipeline-e2e',1,undefined,10)).stats.failCount,1);
  resolve({content:'late',model:'local',tokensUsed:0});
  await new Promise(done=>setImmediate(done));
  const lateWrites=host.snapshotState().decisionFeedback.length-baseline.decisionFeedback.length-beforeLate;
  await assert.rejects(run(engine,'memory-write-read',2,()=>{throw Error('observer failed');}),/observer failed/);
  console.log(JSON.stringify({registering,syntheticInHost:beforeLate,lateSyntheticInHost:lateWrites,retainedListeners:listeners()-priorListeners}));
  assert.equal(registering,0);
  assert.equal(beforeLate,0);
  assert.equal(lateWrites,0);
  assert.equal(listeners(),priorListeners);
  assert.equal(writes.length,6);
  assert.ok(writes.every(w=>w.memory!==host&&w.kind===w.stored));
  assert.equal(new Set(writes.map(w=>w.memory)).size,3);
  for(const {memory} of writes)assert.equal(fs.existsSync(path.dirname(memory.persistPath)),false);
  assert.deepEqual(host.snapshotState(),baseline);
  for(let i=1;i<500;i++)host.recordDecisionFeedback({signalType:'user',signalDescription:'verified-'+i,
    decision:'execute',outcome:'good',outcomeReason:'verified host result'});
  const atCapacity=host.getAllDecisionFeedback();
  assert.equal(atCapacity.length,500);
  await run(engine,'memory-write-read',4);
  assert.deepEqual(host.getAllDecisionFeedback(),atCapacity);
  host.dispose();
  const reopened=new LongTermMemory(memoryFile);
  try{assert.deepEqual(reopened.getAllDecisionFeedback(),atCapacity);}finally{reopened.dispose();}
}finally{
  LongTermMemory.prototype.recordDecisionFeedback=original;
  host.dispose();
  fs.rmSync(root,{recursive:true,force:true});
}

const legacyRoot=fs.mkdtempSync(path.join(os.tmpdir(),'bench-legacy-feedback-'));
try{
  const file=path.join(legacyRoot,'memory.json'),seed=new LongTermMemory(file);
  const historical={decision:'execute',outcome:'good',outcomeReason:'benchmark synthetic'};
  const genuine={...historical,signalType:'benchmark',signalDescription:'bench-42',outcomeReason:'verified by real user'};
  seed.recordDecisionFeedback(genuine);
  for(const [signalType,prefix] of [['benchmark','bench-'],['benchmark-pipeline','e2e-'],['benchmark-sync','sync-']])
    seed.recordDecisionFeedback({...historical,signalType,signalDescription:prefix+'42'});
  seed.dispose();
  const reopened=new LongTermMemory(file);
  try{
    assert.equal(reopened.getAllDecisionFeedback().length,4);
    assert.equal(reopened.getRecentFeedback(10).length,1,'synthetic archive rows entered the normal feedback view');
    assert.equal(reopened.getRecentFeedback(1)[0].outcomeReason,genuine.outcomeReason);
    assert.equal(reopened.getDecisionSuccessRate('benchmark').total,1);
    assert.equal(reopened.getDecisionSuccessRate('benchmark-sync').total,0);
    assert.equal(reopened.getDecisionSuccessRate('benchmark-pipeline').total,0);
  }finally{reopened.dispose();}
}finally{fs.rmSync(legacyRoot,{recursive:true,force:true});}

const faultRoot=fs.mkdtempSync(path.join(os.tmpdir(),'bench-flush-fault-'));
try{
  for(const both of [false,true]){
    const count=listeners(),m=new LongTermMemory(path.join(faultRoot,String(both)+'.json'));
    const close=m.backend.close.bind(m.backend),writeError=Error('injected write failure'),closeError=Error('injected close failure');
    let closes=0;
    m.recordDecisionFeedback({signalType:'user',signalDescription:'retained',decision:'execute',outcome:'good',outcomeReason:'verified'});
    m.backend.save=()=>{throw writeError;};
    m.backend.close=()=>{closes++;close();if(both)throw closeError;};
    assert.throws(()=>m.dispose(),error=>both?error instanceof AggregateError&&error.errors[0]===writeError&&error.errors[1]===closeError:error===writeError);
    assert.equal(listeners(),count);
    assert.equal(m.getAllDecisionFeedback()[0].signalDescription,'retained');
    m.dispose();assert.equal(closes,1);
  }
}finally{fs.rmSync(faultRoot,{recursive:true,force:true});}

const encryptedRoot=fs.mkdtempSync(path.join(os.tmpdir(),'bench-encrypted-store-'));
const codec=new CryptoEngine({enabled:true,masterKey:'test-only-key',algorithm:'aes-256-gcm',sensitiveFields:[],fullFileEncryption:true});
const encryptedHost=new LongTermMemory(path.join(encryptedRoot,'host.json'),codec);
try{
  const engine=new BenchmarkEngine(path.join(encryptedRoot,'reports'));
  engine.registerBuiltinScenarios({memory:encryptedHost,models:[],cryptoEngine:codec});
  let measured;
  LongTermMemory.prototype.recordDecisionFeedback=function(value){
    original.call(this,value);this.flushSync();
    measured={backend:this.backendKind,data:fs.readFileSync(this.persistPath,'utf8'),separate:this!==encryptedHost};
  };
  assert.equal((await run(engine,'memory-write-read',2)).stats.successCount,2);
  assert.equal(measured.backend,encryptedHost.backendKind);
  assert.equal(measured.separate,true);
  assert.ok(!measured.data.includes('benchmark synthetic'));
  assert.deepEqual(encryptedHost.getAllDecisionFeedback(),[]);
}finally{
  LongTermMemory.prototype.recordDecisionFeedback=original;
  encryptedHost.dispose();fs.rmSync(encryptedRoot,{recursive:true,force:true});
}
