// Run: node --import tsx scripts/verify-file-change-loop.mjs
// Independent contract/fault examples.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProspectiveMemoryRuntime } from '../src/runtime/prospective-memory-runtime.ts';
const module = await import(process.argv.includes('--dist')?'../dist/index.mjs':'../src/runtime/file-change-domain.ts').catch(() => ({}));
const results=[];
async function check(name, fn) { try { assert.equal(typeof module.FileChangeDomain,'function','verified file domain entry is absent'); await fn(); results.push({name,passed:true}); } catch(e) { results.push({name,passed:false,error:e.message}); } }
async function fixture(work, options={}) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'verified-file-'));let now=10000;
  fs.mkdirSync(path.join(root,'input'));for(const scope of ['s0','s1'])fs.writeFileSync(path.join(root,'input',`${scope}.txt`),'before');
  const config={root,scopes:['s0','s1'],tenantId:'tenant-a',seed:17,mode:'full',now:()=>now,...options};
  const domain=new module.FileChangeDomain(config);
  const plan=()=>domain.plan({id:'task-1',phase:'train',windowStart:10000,windowEnd:11000,deadlineAt:11100});
  try { await work({root,domain,config,plan,setNow:t=>{now=t;},change:s=>fs.writeFileSync(path.join(root,'input',`${s}.txt`),'after')}); }
  finally { assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true}); }
}
await check('unchanged file: successful tool is not a verified goal or positive reward',()=>fixture(async({domain,plan,setNow})=>{
  const d=await plan();setNow(11000);await domain.execute(d.task.id);const r=domain.settle(d.task.id);
  assert.equal(r.verdict.status,'goal-not-achieved');assert.equal(r.verdict.goalAchieved,false);assert.ok(r.verdict.netValue<0);
  assert.equal(domain.operations.get(d.operationId).state,'tool-completed');assert.equal(domain.learner.events().at(-1).success,false);
}));
await check('changed bytes plus bound artifact produce independently verified goal exactly once',()=>fixture(async({domain,plan,change,setNow})=>{
  const d=await plan();change(d.decision.chosenModel);setNow(11000);await domain.execute(d.task.id,'prospective');const r=domain.settle(d.task.id);
  assert.equal(r.verdict.goalAchieved,true);assert.equal(domain.operations.get(d.operationId).state,'goal-verified');
  const before=domain.snapshot();assert.deepEqual(domain.settle(d.task.id),r);assert.deepEqual(domain.snapshot(),before);
  await domain.execute(d.task.id,'ordinary');assert.equal(domain.operations.get(d.operationId).attempts.length,1);
}));
await check('a resolved Promise without an artifact never becomes verified value',()=>fixture(async({domain,plan,change,setNow})=>{
  const d=await plan();change(d.decision.chosenModel);setNow(11000);await domain.execute(d.task.id);fs.unlinkSync(domain.artifactPath(d.operationId));
  const r=domain.settle(d.task.id);assert.equal(r.verdict.status,'result-missing');assert.equal(r.applied,false);assert.equal(domain.learner.events().length,0);
}));
await check('wrong artifact digest and late verification cannot satisfy the goal',async()=>{
  for(const late of [false,true])await fixture(async({domain,plan,change,setNow})=>{
    const d=await plan();change(d.decision.chosenModel);setNow(11000);await domain.execute(d.task.id);
    if(late)setNow(11101);else{const p=domain.artifactPath(d.operationId),a=JSON.parse(fs.readFileSync(p,'utf8'));a.digest='0'.repeat(64);fs.writeFileSync(p,JSON.stringify(a));}
    assert.equal(domain.settle(d.task.id).verdict.goalAchieved,false);
  });
});
await check('original forecast and actual operation identity survive restart before verification',()=>fixture(async({domain,config,plan,change,setNow})=>{
  const d=await plan();change(d.decision.chosenModel);setNow(11000);await domain.execute(d.task.id);
  const resumed=new module.FileChangeDomain(config);const r=resumed.settle(d.task.id);
  assert.equal(r.verdict.goalAchieved,true);assert.equal(resumed.learner.events().at(-1).forecastP,d.decision.predictions[d.decision.chosenModel]);
  assert.equal(resumed.operations.get(d.operationId).attempts.length,1);
  const next=new module.FileChangeDomain(config);assert.deepEqual(next.learner.snapshot(),resumed.learner.snapshot());assert.deepEqual(next.settle(d.task.id),r);
}));
await check('checkpoint after verification but before learning replays evidence once',()=>fixture(async({domain,config,plan,change,setNow})=>{
  const d=await plan();change(d.decision.chosenModel);setNow(11000);await domain.execute(d.task.id);domain.settle(d.task.id,{apply:false});
  assert.equal(domain.learner.events().length,0);const restored=new module.FileChangeDomain(config);restored.resumeLearning();restored.resumeLearning();
  assert.equal(restored.learner.events().length,1);assert.equal(restored.records()[0].applied,true);
}));
await check('policy inputs do not depend on hidden current file mutations or semantic aliases',async()=>{
  let receipt;
  await fixture(async({plan})=>{receipt=(await plan()).decision;});
  await fixture(async({domain,change,plan})=>{change('s0');const d=(await plan()).decision;
    assert.deepEqual(d.context,receipt.context);assert.deepEqual(d.predictions,receipt.predictions);assert.deepEqual(d.behaviorProbabilities,receipt.behaviorProbabilities);
    assert.equal(d.chosenModel,receipt.chosenModel);assert.equal(JSON.stringify(d).includes('hotScope'),false);
  });
});
await check('recovery rejects changed learner state even when its own event hash is unchanged',()=>fixture(async({domain,config,root,plan,change,setNow})=>{
  const d=await plan();change(d.decision.chosenModel);setNow(11000);await domain.execute(d.task.id);domain.settle(d.task.id);
  const s=domain.snapshot();s.learner.world.scopeHazard.events[0].scope='s1';s.learner.plasticity.learner.arms[0][1].tokensMean=77;
  fs.writeFileSync(path.join(root,'state.json'),JSON.stringify(s));assert.throws(()=>new module.FileChangeDomain(config));
}));
await check('prospective terminal retention remains restorable after repeated real issuance',async()=>{
  let now=10000;const opts={issueTool:async()=>undefined,hasTool:()=>true},config={now:()=>now,maxTerminalIntentions:2,maxEvidence:8};
  const pm=new ProspectiveMemoryRuntime(config,opts);
  for(let i=0;i<6;i++){
    const cue={id:`cue-${i}`,source:'test',type:`ready-${i}`,payload:{},receivedAt:now++};
    pm.form({objective:`work ${i}`,occurrence:'ONCE',action:{kind:'write'},observation:{...cue,id:`form-${i}`},condition:{kind:'observation',source:'test',type:cue.type}});
    await pm.enact(cue);assert.equal(pm.executionRecords().length,i+1);
    const restored=new ProspectiveMemoryRuntime(config,opts);restored.deserialize(pm.serialize());assert.ok(restored.list().length<=2);
  }
});
await check('failed write-ahead checkpoint prevents the actual file effect',async()=>{
  let fail=false;
  await fixture(async({domain,plan,setNow})=>{
    const r=await plan();setNow(11000);fail=true;
    await assert.rejects(domain.execute(r.task.id));assert.equal(fs.existsSync(domain.artifactPath(r.operationId)),false);assert.equal(domain.operations.list().length,0);
  },{persist:()=>{if(fail)throw new Error('disk unavailable');}});
});
await check('crash after effect but before bookkeeping reconciles artifact without a second action',async()=>{
  let root,fail=false;
  await fixture(async(f)=>{
    root=f.root;const r=await f.plan();f.change(r.decision.chosenModel);f.setNow(11000);fail=true;
    await assert.rejects(f.domain.execute(r.task.id));assert.equal(fs.existsSync(f.domain.artifactPath(r.operationId)),true);
    assert.equal(f.domain.operations.get(r.operationId).state,'tool-completed');fail=false;
    const resumed=new module.FileChangeDomain(f.config);assert.equal(resumed.operations.get(r.operationId).state,'outcome-unknown');
    await resumed.execute(r.task.id);assert.equal(resumed.operations.get(r.operationId).attempts.length,1);
    assert.equal(resumed.settle(r.task.id).verdict.goalAchieved,true);assert.equal(resumed.operations.get(r.operationId).attempts.length,1);
  },{persist:s=>{if(fail&&s.operations.records.some(o=>o.state==='tool-completed'))throw new Error('lost completion checkpoint');fs.writeFileSync(path.join(root,'state.json'),JSON.stringify(s));}});
});
await check('learning commit disk failure retains raw evidence and restarts with one semantic update',async()=>{
  let root,fail=false;
  await fixture(async(f)=>{
    root=f.root;const r=await f.plan();f.change(r.decision.chosenModel);f.setNow(11000);await f.domain.execute(r.task.id);fail=true;
    assert.throws(()=>f.domain.settle(r.task.id));assert.equal(f.domain.records()[0].applied,true);
    const disk=JSON.parse(fs.readFileSync(path.join(root,'state.json')));assert.equal(disk.records[0].applied,false);assert.equal(disk.records[0].verdict.goalAchieved,true);
    fail=false;const resumed=new module.FileChangeDomain(f.config);resumed.resumeLearning();resumed.resumeLearning();
    assert.equal(resumed.learner.events().length,1);assert.deepEqual(resumed.learner.snapshot(),f.domain.learner.snapshot());
  },{persist:s=>{if(fail&&s.records.some(r=>r.applied))throw new Error('lost learning checkpoint');fs.writeFileSync(path.join(root,'state.json'),JSON.stringify(s));}});
});
for(const r of results)console.log(`${r.passed?'PASS':'FAIL'} ${r.name}${r.error?`: ${r.error}`:''}`);
const i=process.argv.indexOf('--report');if(i>=0)fs.writeFileSync(process.argv[i+1],JSON.stringify({suite:'file-change-loop',results},null,2));
if(results.some(r=>!r.passed))process.exitCode=1;
