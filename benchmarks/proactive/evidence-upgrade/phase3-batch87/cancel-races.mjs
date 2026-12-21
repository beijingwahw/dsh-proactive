import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const {OperationLedger}=await import(process.argv.includes('--dist')?'../../../../dist/index.mjs':'../../../../src/runtime/operation-ledger.ts');

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'operation-readback-'));
const tests=[];
const binding=createHash('sha256').update(JSON.stringify(['write-review',{document:'approval'}])).digest('hex');
const sha=raw=>createHash('sha256').update(raw).digest('hex');
async function check(name,fn){
  try{await fn();tests.push({name,passed:true});}
  catch(e){tests.push({name,passed:false,error:e.message});}
}
function fixture(name,persist){
  const ledger=new OperationLedger({now:()=>123,persist});
  const identity={tenantId:'fixture',instanceId:name,occurrence:'once'};
  const lease=ledger.begin(identity,binding);
  const target=path.join(dir,name+'.json');
  function commit(){
    fs.writeFileSync(target,JSON.stringify({operation:lease.operationId,value:17}),{flag:'wx'});
  }
  function readback(state='effect-confirmed'){
    const bytes=fs.readFileSync(target);
    assert.deepEqual(JSON.parse(bytes),{operation:lease.operationId,value:17});
    return {state,evidence:sha(bytes),receiptId:'effect/'+name};
  }
  return {ledger,lease,identity,id:lease.operationId,target,commit,readback};
}
for(const state of ['tool-completed','effect-confirmed','goal-verified']){
  await check('authoritative '+state+' on cancellation survives timeout and process restore',async()=>{
    let durable;
    const f=fixture(state,s=>{durable=structuredClone(s);});f.commit();
    const result=await f.ledger.cancelRemote(f.id,{binding,cancel:async()=>f.readback(state)});
    assert.equal(result.state,state);
    assert.equal(result.cancelRequested,true);
    assert.deepEqual(result.reconciled,{...f.readback(state),at:123});
    assert.equal(result.attempts[0].state,'in-flight');
    const crashed=new OperationLedger();crashed.restore(durable);
    assert.equal(crashed.get(f.id).state,state);
    assert.equal(crashed.get(f.id).attempts[0].state,'outcome-unknown');
    const after=f.ledger.finish(f.id,f.lease.attemptId,'outcome-unknown','response-timed-out');
    assert.equal(after.state,state);
    assert.equal(after.attempts[0].state,'outcome-unknown');
    assert.throws(()=>f.ledger.begin(f.identity,binding));
    let retries=0;
    await f.ledger.recover(f.id,{binding,retry:async()=>{retries++;return f.readback(state);}},{retry:true});
    assert.equal(retries,0);
    assert.deepEqual(f.readback(state),{state,evidence:result.reconciled.evidence,receiptId:result.reconciled.receiptId});
  });
}
await check('query begun earlier can return authoritative evidence while another attempt owns execution',async()=>{
  const f=fixture('late-query');
  f.ledger.finish(f.id,f.lease.attemptId,'outcome-unknown','first-transport-lost');
  let release, queried;
  const ready=new Promise(resolve=>{queried=resolve;});
  const response=new Promise(resolve=>{release=resolve;});
  const recovered=f.ledger.recover(f.id,{binding,query:async()=>{queried();return response;}});
  await ready;
  f.ledger.reconcile(f.id,{state:'not-executed',evidence:'server-terminal-refusal-of-first'});
  const second=f.ledger.begin(f.identity,binding);
  f.commit();release(f.readback());
  const r=await recovered;
  assert.equal(r.state,'effect-confirmed');
  assert.equal(r.attempts[1].state,'in-flight');
  assert.equal(f.ledger.finish(f.id,second.attemptId,'outcome-unknown','late-timeout').state,'effect-confirmed');
  assert.deepEqual(r.attempts.map(a=>a.id),[f.lease.attemptId,second.attemptId]);
});
await check('equal-strength status polling preserves original receipted evidence',async()=>{
  const f=fixture('equal-rank');f.commit();
  f.ledger.finish(f.id,f.lease.attemptId,'outcome-unknown','transport-lost');
  const first=f.ledger.reconcile(f.id,f.readback());
  const later=f.ledger.reconcile(f.id,{state:'effect-confirmed',evidence:'status-summary'});
  assert.deepEqual(later.reconciled,first.reconciled);
});
await check('cancellation acknowledgement and negative reply cannot settle a live execution',async()=>{
  for (const [i,reply] of [{state:'outcome-unknown',evidence:'cancel-accepted'},
    {state:'not-executed',evidence:'not-visible'},{state:'not-executed',terminal:true,evidence:'observed-before-completion'}].entries()){
    const f=fixture('ack'+i);
    const r=await f.ledger.cancelRemote(f.id,{binding,cancel:async()=>reply});
    assert.equal(r.state,'in-flight');assert.equal(r.reconciled,undefined);assert.equal(r.cancelRequested,true);
    f.commit();
    assert.equal(f.ledger.finish(f.id,f.lease.attemptId,'effect-confirmed',f.readback().evidence).state,'effect-confirmed');
  }
});
await check('post-confirmation persistence fault keeps known fact and rejects duplicate dispatch',async()=>{
  let fail=false;
  const f=fixture('persist',()=>{if(fail)throw Error('full');});f.commit();
  await assert.rejects(f.ledger.cancelRemote(f.id,{binding,cancel:async()=>{fail=true;return f.readback();}}),
    e=>e.effectCommitted===true && e.record.state==='effect-confirmed');
  assert.equal(f.ledger.get(f.id).state,'effect-confirmed');
  assert.throws(()=>f.ledger.begin(f.identity,binding));
  assert.equal(fs.existsSync(f.target),true);
});
fs.rmSync(dir,{recursive:true,force:true});
const report={passed:tests.filter(x=>x.passed).length,total:tests.length,tests};
const flag=process.argv.indexOf('--out');
if(flag>=0)fs.writeFileSync(process.argv[flag+1],JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(report));
if(report.passed!==report.total)process.exitCode=1;
