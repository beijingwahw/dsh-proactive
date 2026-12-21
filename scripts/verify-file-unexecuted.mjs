// Run: node --import tsx scripts/verify-file-unexecuted.mjs
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';
const {FileChangeDomain}=await import(process.argv.includes('--dist')?'../dist/index.mjs':'../src/runtime/file-change-domain.ts');
const results=[];async function check(name,fn){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.message});}}
async function fixture(fn){const root=fs.mkdtempSync(path.join(os.tmpdir(),'unexecuted-'));let now=10000;fs.mkdirSync(path.join(root,'input'));for(const s of ['s0','s1'])fs.writeFileSync(path.join(root,'input',s+'.txt'),JSON.stringify({schema:'config.v1',revision:0,value:1,unit:'ms'}));const config={root,scopes:['s0','s1'],tenantId:'noexec',seed:17,mode:'full',objective:'valid-config',forecast:'task-window',information:'value',now:()=>now};
  try{await fn({root,config,domain:new FileChangeDomain(config),clock:t=>{now=t;}});}finally{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true});}}
for (const entry of ['ordinary', 'prospective']) {
  await check(entry + ' cannot dispatch a prepared action after all window labels were observed', () => fixture(async f => {
    const r = await f.domain.plan({id:'sealed', phase:'eval', windowStart:10000, windowEnd:11000, deadlineAt:12000});
    f.clock(11000);
    const prepared = await f.domain.prepareAction(r.task.id);
    const query = f.domain.operations.get(r.information.operationId);
    assert.equal(query.attempts.length, 1);
    const seen = f.domain.settle(r.task.id);
    assert.equal(seen.verdict.status, 'not-executed');
    const d = new FileChangeDomain(f.config);
    await assert.rejects(d.execute(r.task.id, entry), /window already verified/);
    assert.equal(d.operations.get(r.operationId), undefined);
    assert.equal(fs.existsSync(d.artifactPath(r.operationId)), false);
    assert.deepEqual(d.records()[0].decision, prepared.decision);
    assert.deepEqual(d.operations.get(r.information.operationId), query);
    const closed = d.closeUnexecuted(r.task.id, 'verification preceded dispatch');
    assert.equal(closed.verdict.goalAchieved, null);
    assert.equal(closed.verdict.costs.information, 0.4);
    assert.deepEqual(new FileChangeDomain(f.config).records()[0], closed);
  }));
}
await check('a full-window observation seals a pending paid query without an attempt or a new action draw', () => fixture(async f => {
  const r = await f.domain.plan({id:'pre-query', phase:'eval', windowStart:10000, windowEnd:11000, deadlineAt:12000});
  assert.notEqual(r.information.decision.chosenModel, 'none');
  f.clock(11000);
  const observed = f.domain.settle(r.task.id);
  const d = new FileChangeDomain(f.config);
  await assert.rejects(d.acquireInformation(r.task.id), /window already verified/);
  await assert.rejects(d.prepareAction(r.task.id), /window already verified/);
  assert.equal(d.operations.get(r.information.operationId), undefined);
  assert.equal(d.operations.get(r.operationId), undefined);
  assert.deepEqual(d.records()[0], observed);
}));
await check('full-window settlement can win the asynchronous prepare race before the action draw', () => fixture(async f => {
  const config = {...f.config, information:'none'};
  const d = new FileChangeDomain(config);
  const r = await d.plan({id:'race', phase:'eval', windowStart:10000, windowEnd:11000, deadlineAt:12000});
  f.clock(11000);
  const preparing = d.prepareAction(r.task.id);
  const observed = d.settle(r.task.id);
  await assert.rejects(preparing, /window already verified/);
  assert.deepEqual(d.records()[0], observed);
  assert.equal(d.operations.get(r.operationId), undefined);
  assert.deepEqual(new FileChangeDomain(config).records()[0], observed);
}));
for (const entry of ['ordinary', 'prospective']) {
  await check(entry + ' checks the deadline again after asynchronous action preparation', () => fixture(async f => {
    const config = {...f.config, information:'none'};
    const d = new FileChangeDomain(config);
    const r = await d.plan({id:'dispatch-deadline', phase:'eval', windowStart:10000, windowEnd:11000, deadlineAt:12000});
    f.clock(11000);
    const executing = d.execute(r.task.id, entry);
    queueMicrotask(() => f.clock(12001));
    await assert.rejects(executing, /outside verification window/);
    assert.equal(d.operations.get(r.operationId), undefined);
    assert.equal(fs.existsSync(d.artifactPath(r.operationId)), false);
    const closed = d.closeUnexecuted(r.task.id, 'dispatch deadline passed');
    assert.equal(closed.verdict.goalAchieved, null);
    assert.equal(closed.verdict.costs.information, 0);
    assert.deepEqual(new FileChangeDomain(config).records()[0], closed);
  }));
}
await check('expired query-only task closes without invented attempt, capability failure or verified reward',()=>fixture(async f=>{
  const t={id:'query-only',phase:'eval',windowStart:10000,windowEnd:11000,deadlineAt:12000};const r=await f.domain.plan(t);f.clock(11000);await f.domain.acquireInformation(t.id);f.clock(12001);
  await assert.rejects(f.domain.execute(t.id));assert.equal(f.domain.settle(t.id).verdict.status,'not-executed');
  const closed=f.domain.closeUnexecuted(t.id,'deadline-after-information');assert.equal(closed.verdict.goalAchieved,null);assert.equal(closed.applied,false);assert.equal(closed.closure.kind,'not-executed');assert.ok(closed.verdict.netValue<0);
  assert.equal(f.domain.operations.get(r.operationId),undefined);assert.equal(f.domain.operations.get(r.information.operationId).state,'effect-confirmed');assert.equal(f.domain.learner.events().length,0);
  const goal=f.domain.snapshot().goals.find(g=>g.id===r.goalId);assert.equal(goal.status,'abandoned');assert.equal(goal.subtasks[0].attempts,0);assert.deepEqual(goal.outcomes,{successes:0,failures:0});
  const restored=new FileChangeDomain(f.config);assert.deepEqual(restored.closeUnexecuted(t.id,'deadline-after-information'),closed);assert.equal(restored.learner.events().length,0);
  f.clock(13000);await restored.plan({id:'next',phase:'eval',windowStart:13000,windowEnd:14000,deadlineAt:15000});
}));
await check('unknown execution cannot be relabelled unexecuted to unblock or retry a business operation',()=>fixture(async f=>{
  assert.equal(typeof f.domain.closeUnexecuted,'function');
  const r=await f.domain.plan({id:'unknown',phase:'eval',windowStart:10000,windowEnd:11000,deadlineAt:12000});f.clock(11000);await f.domain.prepareAction(r.task.id);
  f.domain.invoke=async()=>{const {operationBinding}=await import('../src/runtime/operation-ledger.ts');const lease=f.domain.operations.begin({tenantId:'noexec',instanceId:r.task.id,occurrence:'verify-valid-config-v1'},operationBinding('file_change_manifest',f.domain.args(f.domain.find(r.task.id))));f.domain.operations.finish(lease.operationId,lease.attemptId,'outcome-unknown','lost response');throw new Error('lost response');};
  await f.domain.execute(r.task.id);assert.equal(f.domain.settle(r.task.id).verdict.status,'result-missing');assert.throws(()=>f.domain.closeUnexecuted(r.task.id,'host-budget'));
  const before=f.domain.snapshot();await f.domain.execute(r.task.id);assert.equal(f.domain.operations.get(r.operationId).attempts.length,1);assert.deepEqual(f.domain.snapshot(),before);
}));
await check('closing before the observation window ends cannot read future labels or alter goal state',()=>fixture(async f=>{
  assert.equal(typeof f.domain.closeUnexecuted,'function');
  await f.domain.plan({id:'early',phase:'eval',windowStart:10000,windowEnd:11000,deadlineAt:12000});const before=f.domain.snapshot();assert.throws(()=>f.domain.closeUnexecuted('early','budget'));assert.deepEqual(f.domain.snapshot(),before);
}));
await check('closure persistence failure retains closure and raw evidence without a synthetic learning event',()=>fixture(async f=>{
  const r=await f.domain.plan({id:'persist',phase:'eval',windowStart:10000,windowEnd:11000,deadlineAt:12000});f.clock(12001);f.domain.settle(r.task.id);const flush=f.domain.flush.bind(f.domain);let fail=true;
  f.domain.flush=()=>{if(fail)throw new Error('closure disk failure');flush();};assert.throws(()=>f.domain.closeUnexecuted(r.task.id,'deadline'));assert.equal(f.domain.records()[0].closure.kind,'not-executed');
  fail=false;f.domain.closeUnexecuted(r.task.id,'deadline');const restored=new FileChangeDomain(f.config);assert.equal(restored.records()[0].closure.kind,'not-executed');assert.equal(restored.learner.events().length,0);
}));
await check('known effects and valid artifacts cannot be erased by a non-execution closure',()=>fixture(async f=>{
  const r=await f.domain.plan({id:'effect',phase:'eval',windowStart:10000,windowEnd:11000,deadlineAt:12000});for(const s of ['s0','s1'])fs.writeFileSync(path.join(f.root,'input',s+'.txt'),JSON.stringify({schema:'config.v1',revision:1,value:42,unit:'ms'}));
  f.clock(11000);await f.domain.execute(r.task.id);const before=f.domain.snapshot();assert.throws(()=>f.domain.closeUnexecuted(r.task.id,'cancel'));assert.deepEqual(f.domain.snapshot(),before);
  assert.equal(f.domain.settle(r.task.id).verdict.goalAchieved,true);assert.equal(f.domain.operations.get(r.operationId).state,'goal-verified');
}));
await check('closure recovery rejects invented dispatch and contradictory zero-effect claims',()=>fixture(async f=>{
  const r=await f.domain.plan({id:'tamper',phase:'eval',windowStart:10000,windowEnd:11000,deadlineAt:12000});f.clock(12001);f.domain.closeUnexecuted(r.task.id,'deadline');const saved=f.domain.snapshot();
  for(const edit of [s=>s.goals[0].subtasks[0].attempts=1,s=>s.goals[0].outcomes.failures=1,s=>s.records[0].closure.at=10999,s=>s.records[0].verdict.netValue=1]){
    const s=structuredClone(saved);edit(s);fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(s));assert.throws(()=>new FileChangeDomain(f.config));
  }
}));
await check('closed GoalEngine admission does not revive through later decomposition or callback',()=>fixture(async f=>{
  const r=await f.domain.plan({id:'closed',phase:'eval',windowStart:10000,windowEnd:11000,deadlineAt:12000});f.clock(12001);f.domain.closeUnexecuted(r.task.id,'deadline');const before=f.domain.snapshot();
  const g=f.domain.goals;assert.deepEqual(await g.decompose(r.goalId),[]);g.markDispatched(r.goalId,r.subtaskId,'late');g.recordSubtaskOutcome(r.goalId,r.subtaskId,true,'late',{verifiedChangedFile:1});g.recordGoalKpis(r.goalId,{verifiedChangedFile:1});
  assert.deepEqual(f.domain.snapshot(),before);await assert.rejects(f.domain.execute(r.task.id));assert.throws(()=>f.domain.closeUnexecuted(r.task.id,'new reason'));
}));
for(const r of results)console.log(`${r.passed?'PASS':'FAIL'} ${r.name}${r.error?`: ${r.error}`:''}`);const arg=process.argv.indexOf('--report');if(arg>=0)fs.writeFileSync(process.argv[arg+1],JSON.stringify({suite:'file-unexecuted',results},null,2));if(results.some(r=>!r.passed))process.exitCode=1;
