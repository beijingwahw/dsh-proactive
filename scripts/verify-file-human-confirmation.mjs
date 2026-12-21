// Run: node --import tsx scripts/verify-file-human-confirmation.mjs
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import assert from 'node:assert/strict';
const {FileChangeDomain}=await import(process.argv.includes('--dist')?'../dist/index.mjs':'../src/runtime/file-change-domain.ts');
const results=[];
async function test(name,fn){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.stack?.slice(0,1700)});}}
async function fixture(fn,overrides={}){const root=fs.mkdtempSync(path.join(os.tmpdir(),'human-confirmation-'));let now=10000,fail=false;
 try{fs.mkdirSync(path.join(root,'input'));const write=(revision,value)=>{for(const s of ['a','b'])fs.writeFileSync(path.join(root,'input',s+'.txt'),JSON.stringify({schema:'config.v1',revision,value,unit:'ms'}));};write(0,1);
  const options={root,tenantId:'tenant-A',scopes:['a','b'],mode:'full',seed:7,objective:'valid-config',forecast:'task-window',...overrides,now:()=>now,persist:s=>{if(fail)throw Error('injected persistence failure');fs.writeFileSync(path.join(root,'state.json'),JSON.stringify(s));}};
  const d=new FileChangeDomain(options),r=await d.plan({id:'task-A',phase:'eval',windowStart:10000,windowEnd:11000,deadlineAt:12000});
  const input={id:'human-event-A',tenantId:'tenant-A',decisionId:r.decision.id,actorId:'host-authenticated-user-A',claim:'achieved',evidence:'Reviewer assertion; no independent file verification'};
  await fn({d,r,input,options,root,write,time:t=>now=t,fail:v=>fail=v,reopen:()=>new FileChangeDomain(options)});
 }finally{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true});}}
const withoutHuman=s=>{const c=structuredClone(s);delete c.humanConfirmations;return c;};
await test('human confirmation binds tenant, original decision and goal, with independent cursor and duplicate identity',()=>fixture(async f=>{
 assert.equal(typeof f.d.recordHumanConfirmation,'function');const before=f.d.snapshot(),e=f.d.recordHumanConfirmation('task-A',f.input);
 assert.equal(e.evidenceKind,'human-confirmed');assert.equal(e.decisionId,f.r.decision.id);assert.equal(e.goalId,f.r.goalId);assert.equal(e.operationId,f.r.operationId);assert.equal(e.sequence,1);assert.equal(e.verifiedGoalValue,null);
 assert.deepEqual(withoutHuman(f.d.snapshot()),before);f.time(11000);assert.deepEqual(f.d.recordHumanConfirmation('task-A',f.input),e);assert.equal(f.d.humanConfirmationsAfter(0).events.length,1);
 assert.throws(()=>f.d.recordHumanConfirmation('task-A',{...f.input,claim:'not-achieved'}));e.claim='not-achieved';assert.equal(f.d.humanConfirmationsAfter(0).events[0].claim,'achieved');
}));
await test('positive human claim never overwrites verified failure, model, cost, original forecasts or known operation',()=>fixture(async f=>{
 f.time(11000);f.write(1,-1);await f.d.execute('task-A');f.d.settle('task-A');const before=f.d.snapshot();assert.equal(before.records[0].verdict.goalAchieved,false);
 f.d.recordHumanConfirmation('task-A',f.input);assert.deepEqual(withoutHuman(f.d.snapshot()),before);assert.deepEqual(f.reopen().snapshot(),f.d.snapshot());
}));
await test('confirmation before dispatch does not execute, close, settle or create positive policy feedback',()=>fixture(async f=>{
 const before=f.d.snapshot();f.d.recordHumanConfirmation('task-A',f.input);assert.equal(f.d.operations.list().length,0);assert.deepEqual(withoutHuman(f.d.snapshot()),before);
 f.time(11000);f.d.closeUnexecuted('task-A','host deferred task');assert.equal(f.d.records()[0].verdict.status,'not-executed');assert.equal(f.d.humanConfirmationsAfter(0).events.length,1);assert.deepEqual(f.reopen().snapshot(),f.d.snapshot());
}));
await test('host must supply actor, tenant and original decision; arbitrary reward or forged receipt is rejected',()=>fixture(async f=>{
 assert.equal(typeof f.d.recordHumanConfirmation,'function');
 for(const change of [{actorId:''},{tenantId:'tenant-B'},{decisionId:'made-up'},{claim:'success'},{reward:10},{evidence:''}])assert.throws(()=>f.d.recordHumanConfirmation('task-A',{...f.input,...change}));
 assert.throws(()=>f.d.recordHumanConfirmation('absent',f.input));assert.equal(f.d.snapshot().humanConfirmations,undefined);
}));
await test('post-receipt storage failure retains the received fact and retries only persistence',()=>fixture(async f=>{
 const before=f.d.snapshot();f.fail(true);assert.throws(()=>f.d.recordHumanConfirmation('task-A',f.input),/persistence failure/);assert.equal(f.d.humanConfirmationsAfter(0).events.length,1);assert.deepEqual(withoutHuman(f.d.snapshot()),before);
 f.fail(false);const retry=f.d.recordHumanConfirmation('task-A',f.input);assert.equal(retry.sequence,1);assert.deepEqual(f.reopen().snapshot(),f.d.snapshot());
}));
await test('recovery validates actual bindings and cursor semantics, including tampered self-consistent-looking fields',()=>fixture(async f=>{
 f.d.recordHumanConfirmation('task-A',f.input);const saved=f.d.snapshot();
 for(const mutate of [s=>s.humanConfirmations.events[0].goalId='wrong',s=>s.humanConfirmations.events[0].tenantId='wrong',s=>s.humanConfirmations.events[0].policyVersion='wrong',s=>s.humanConfirmations.events[0].verifiedGoalValue=10,s=>s.humanConfirmations.events[0].sequence=2,s=>s.humanConfirmations.sequence=2,s=>s.humanConfirmations.events[0].at=9999,s=>s.humanConfirmations.events.push(s.humanConfirmations.events[0])]){
  const s=structuredClone(saved);mutate(s);fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(s));assert.throws(f.reopen);
 }fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(saved));assert.deepEqual(f.reopen().snapshot(),saved);
}));
await test('same-millisecond and late human events preserve sequence through restart without training',()=>fixture(async f=>{
 const before=f.d.snapshot();for(let i=0;i<300;i++)f.d.recordHumanConfirmation('task-A',{...f.input,id:'h'+i,claim:i%2?'not-achieved':'unknown'});
 const d=f.reopen(),seen=[];let cursor=0;for(;;){const page=d.humanConfirmationsAfter(cursor,37);assert.equal(page.gap,false);if(!page.events.length)break;seen.push(...page.events);cursor=page.events.at(-1).sequence;}
 assert.equal(seen.length,300);assert.equal(cursor,300);assert.equal(new Set(seen.map(x=>x.id)).size,300);assert.deepEqual(withoutHuman(d.snapshot()),before);
 assert.throws(()=>d.humanConfirmationsAfter(-1));assert.throws(()=>d.humanConfirmationsAfter(0,0));
}));
await test('a human assertion on the original prior survives a later information-conditioned action receipt',()=>fixture(async f=>{
 const e=f.d.recordHumanConfirmation('task-A',f.input);f.time(11000);f.write(1,42);await f.d.execute('task-A');f.d.settle('task-A');
 assert.notEqual(f.d.records()[0].decision.id,e.decisionId);assert.equal(f.d.records()[0].priorDecision.id,e.decisionId);assert.deepEqual(f.reopen().snapshot(),f.d.snapshot());
},{information:'value'}));
await test('positive human assertion leaves missing result unknown and cannot authorize another execution',()=>fixture(async f=>{
 f.time(11000);f.write(1,42);await f.d.execute('task-A');fs.unlinkSync(path.join(f.root,'artifacts',f.r.operationId+'.json'));f.d.settle('task-A');const before=f.d.snapshot();
 assert.equal(before.records[0].verdict.status,'result-missing');assert.equal(before.records[0].verdict.goalAchieved,null);f.d.recordHumanConfirmation('task-A',f.input);
 assert.deepEqual(withoutHuman(f.d.snapshot()),before);assert.equal(f.d.operations.get(f.r.operationId).attempts.length,1);assert.deepEqual(f.reopen().snapshot(),f.d.snapshot());
}));
await test('the completed native finite-model loop retains its exact learned state with a separately restored human disagreement',async()=>{
 const saved=JSON.parse(fs.readFileSync('benchmarks/proactive/evidence-upgrade/phase3-batch33/experiment-v1/full/state.json'));
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'finite-human-'));
 try{fs.mkdirSync(path.join(root,'input'));for(const s of saved.config.scopes)fs.writeFileSync(path.join(root,'input',s+'.txt'),Buffer.from(saved.records.at(-1).observation.files[s],'base64'));
  fs.writeFileSync(path.join(root,'state.json'),JSON.stringify(saved));const noDraw=()=>{throw Error('fresh entropy during human confirmation');},options={root,...saved.config,actionEntropy:{...saved.config.actionEntropy,draw:noDraw}};
  const d=new FileChangeDomain(options),r=saved.records.at(-1);d.recordHumanConfirmation(r.task.id,{id:'native-human-review',tenantId:saved.config.tenantId,decisionId:r.decision.id,actorId:'host-reviewer',claim:'not-achieved',evidence:'Human disagreement preserved separately from file verification'});
  assert.deepEqual(withoutHuman(d.snapshot()),saved);const restored=new FileChangeDomain(options).snapshot();assert.deepEqual(restored,d.snapshot());
  const {auditFileFiniteControlState}=await import('./lib/file-finite-control-audit.mjs');const a=auditFileFiniteControlState(restored);assert.equal(a.goals,18);assert.equal(a.evaluation.filter(x=>x.goal).length,14);
 }finally{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true});}
});
const report={suite:'file-human-confirmation',classification:'human attestation recording is distinct from independently verified goal value',results},i=process.argv.indexOf('--report');if(i>=0)fs.writeFileSync(process.argv[i+1],JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));if(results.some(x=>!x.passed))process.exitCode=1;
