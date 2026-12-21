// Run: node --import tsx scripts/verify-file-result-reconciliation.mjs
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';
const {FileChangeDomain}=await import(process.argv.includes('--dist')?'../dist/index.mjs':'../src/runtime/file-change-domain.ts');
const results=[];async function check(name,fn){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.message});}}
async function fixture(fn,resultQueryLimit=3){const root=fs.mkdtempSync(path.join(os.tmpdir(),'result-reconcile-'));let now=10000;fs.mkdirSync(path.join(root,'input'));for(const s of ['s0','s1'])fs.writeFileSync(path.join(root,'input',s+'.txt'),JSON.stringify({schema:'config.v1',revision:0,value:1,unit:'ms'}));const config={root,scopes:['s0','s1'],tenantId:'reconcile',seed:17,mode:'full',objective:'valid-config',forecast:'task-window',information:'none',resultQueryLimit,now:()=>now};
  try{const domain=new FileChangeDomain(config),r=await domain.plan({id:'late',phase:'eval',windowStart:10000,windowEnd:11000,deadlineAt:12000});for(const s of ['s0','s1'])fs.writeFileSync(path.join(root,'input',s+'.txt'),JSON.stringify({schema:'config.v1',revision:1,value:42,unit:'ms'}));now=11000;await domain.execute(r.task.id);const file=domain.artifactPath(r.operationId),artifact=fs.readFileSync(file,'utf8');fs.unlinkSync(file);const missing=domain.settle(r.task.id);await fn({root,config,domain,r,missing,restoreArtifact:()=>fs.writeFileSync(file,artifact),clock:t=>{now=t;}});}
  finally{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true});}}
await check('late result query preserves original missing evidence, charges the query and learns once without another action',()=>fixture(async f=>{
  assert.equal(typeof f.domain.reconcileResult,'function');assert.equal(f.missing.verdict.goalAchieved,null);const original=f.domain.records()[0].decision;
  f.restoreArtifact();f.clock(11500);const out=f.domain.reconcileResult('late','query-1');assert.equal(out.verdict.goalAchieved,true);assert.deepEqual(out.decision,original);
  assert.equal(out.originalResult.verdict.status,'result-missing');assert.equal(out.originalResult.observation.artifact,null);assert.equal(out.verdict.costs.verification,.8);assert.equal(out.resultQueries.length,1);
  assert.equal(f.domain.operations.get(f.r.operationId).attempts.length,1);assert.equal(f.domain.learner.events().length,1);const saved=f.domain.snapshot();
  const restored=new FileChangeDomain(f.config);assert.deepEqual(restored.reconcileResult('late','query-1'),out);assert.deepEqual(restored.snapshot(),saved);
}));
await check('late verification after expiry preserves the execution fact and is not a goal or conditional failure label',()=>fixture(async f=>{
  assert.equal(typeof f.domain.reconcileResult,'function');f.restoreArtifact();f.clock(12001);const out=f.domain.reconcileResult('late','expired');
  assert.equal(out.verdict.reason,'verification-expired');assert.equal(out.verdict.goalAchieved,false);assert.equal(f.domain.operations.get(f.r.operationId).state,'effect-confirmed');assert.equal(f.domain.learner.events().length,0);assert.ok(out.verdict.netValue<0);new FileChangeDomain(f.config);
}));
await check('failed result query is retained and charged; repeated cursor cannot silently re-read or create an action',()=>fixture(async f=>{
  assert.equal(typeof f.domain.reconcileResult,'function');const original=f.domain.readInventory.bind(f.domain);f.domain.readInventory=()=>{throw new Error('query unavailable');};
  assert.throws(()=>f.domain.reconcileResult('late','failed'));f.domain.readInventory=original;f.restoreArtifact();assert.throws(()=>f.domain.reconcileResult('late','failed'));
  const failed=f.domain.records()[0];assert.equal(failed.resultQueries[0].status,'failed');assert.equal(failed.verdict.costs.verification,.8);assert.equal(failed.verdict.goalAchieved,null);assert.equal(failed.verdict.netValue,null);
  const restored=new FileChangeDomain(f.config);f.clock(11500);const out=restored.reconcileResult('late','explicit-second-query');assert.equal(out.verdict.goalAchieved,true);assert.ok(Math.abs(out.verdict.costs.verification-1.2)<1e-12);assert.equal(restored.operations.get(f.r.operationId).attempts.length,1);
}));
await check('query evidence persisted before learning survives restart and repeated cursor',()=>fixture(async f=>{
  assert.equal(typeof f.domain.reconcileResult,'function');f.restoreArtifact();f.clock(11500);const out=f.domain.reconcileResult('late','evidence-only',{apply:false});assert.equal(out.applied,false);assert.equal(f.domain.learner.events().length,0);
  const restored=new FileChangeDomain(f.config);restored.resumeLearning();assert.equal(restored.learner.events().length,1);const saved=restored.snapshot();restored.reconcileResult('late','evidence-only');assert.deepEqual(restored.snapshot(),saved);
}));
await check('recovery refuses a substituted query timestamp or missing original result',()=>fixture(async f=>{
  assert.equal(typeof f.domain.reconcileResult,'function');f.restoreArtifact();f.clock(11500);f.domain.reconcileResult('late','result');const saved=f.domain.snapshot();
  for(const change of [s=>delete s.records[0].originalResult,s=>s.records[0].resultQueries[0].observation.at=10000,s=>s.records[0].resultQueries[0].id='']){const s=structuredClone(saved);change(s);fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(s));assert.throws(()=>new FileChangeDomain(f.config));}
}));
await check('query reservation failure prevents the read and cannot be silently resumed under the same cursor',()=>fixture(async f=>{
  const flush=f.domain.flush.bind(f.domain),read=f.domain.readInventory.bind(f.domain);let fail=true,reads=0;f.domain.flush=()=>{if(fail)throw new Error('query reservation failed');flush();};f.domain.readInventory=()=>{reads++;return read();};
  assert.throws(()=>f.domain.reconcileResult('late','write-ahead'));assert.equal(reads,0);assert.equal(f.domain.records()[0].resultQueries[0].status,'pending');fail=false;
  assert.throws(()=>f.domain.reconcileResult('late','write-ahead'));f.restoreArtifact();const out=f.domain.reconcileResult('late','new-authorized-query');assert.equal(reads,1);assert.equal(out.resultQueries.length,2);assert.equal(out.verdict.goalAchieved,true);new FileChangeDomain(f.config);
}));
await check('post-query disk failure retains observed evidence; retry persists and applies it without re-reading',()=>fixture(async f=>{
  const flush=f.domain.flush.bind(f.domain),read=f.domain.readInventory.bind(f.domain);let fail=true,reads=0;f.domain.readInventory=()=>{reads++;return read();};f.domain.flush=()=>{if(fail&&f.domain.records()[0].resultQueries?.[0]?.status==='observed')throw new Error('disk after query');flush();};
  f.restoreArtifact();assert.throws(()=>f.domain.reconcileResult('late','retain'));assert.equal(reads,1);assert.equal(f.domain.records()[0].verdict.goalAchieved,true);assert.equal(f.domain.learner.events().length,0);
  fail=false;f.domain.reconcileResult('late','retain');assert.equal(reads,1);assert.equal(f.domain.learner.events().length,1);const restored=new FileChangeDomain(f.config);assert.deepEqual(restored.learner.snapshot(),f.domain.learner.snapshot());
}));
await check('bounded explicit queries do not invent missing value or another effect after exhaustion',()=>fixture(async f=>{
  assert.equal(f.domain.records()[0].decision.context.resourceBudget.resultQueries,3);
  for(let i=0;i<3;i++){f.clock(11100+i);const out=f.domain.reconcileResult('late','q'+i);assert.equal(out.verdict.goalAchieved,null);assert.equal(out.verdict.netValue,null);}
  const before=f.domain.snapshot();assert.throws(()=>f.domain.reconcileResult('late','q3'));assert.deepEqual(f.domain.snapshot(),before);assert.equal(f.domain.operations.get(f.r.operationId).attempts.length,1);new FileChangeDomain(f.config);
}));
await check('unreserved recovery cannot silently exceed the original decision budget',()=>fixture(async f=>{
  const before=f.domain.snapshot();f.restoreArtifact();assert.throws(()=>f.domain.reconcileResult('late','unbudgeted'),/budget/);assert.deepEqual(f.domain.snapshot(),before);assert.equal(f.domain.records()[0].verdict.goalAchieved,null);
},0));
for(const r of results)console.log(`${r.passed?'PASS':'FAIL'} ${r.name}${r.error?`: ${r.error}`:''}`);const arg=process.argv.indexOf('--report');if(arg>=0)fs.writeFileSync(process.argv[arg+1],JSON.stringify({suite:'file-result-reconciliation',results},null,2));if(results.some(r=>!r.passed))process.exitCode=1;
