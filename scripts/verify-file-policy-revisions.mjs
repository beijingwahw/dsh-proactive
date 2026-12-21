// node --import tsx scripts/verify-file-policy-revisions.mjs
import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
const {FileChangeDomain}=await import(process.argv.includes('--dist')?'../dist/index.mjs':'../src/runtime/file-change-domain.ts');
const results=[];async function check(name,fn){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.message});}}
async function fixture(fn){const root=fs.mkdtempSync(path.join(os.tmpdir(),'file-policy-revision-'));let now=10000;try{fs.mkdirSync(path.join(root,'input'));for(const s of ['s0','s1'])fs.writeFileSync(path.join(root,'input',s+'.txt'),JSON.stringify({schema:'config.v1',revision:0,value:1,unit:'ms'}));const config={root,scopes:['s0','s1'],tenantId:'revision-test',seed:5931,mode:'full',objective:'valid-config',forecast:'task-window',information:'none',now:()=>now};const d=new FileChangeDomain(config);await fn({root,config,d,time:t=>now=t,async task(id,start){now=start;await d.plan({id,phase:'eval',windowStart:start,windowEnd:start+1000,deadlineAt:start+2000});for(const s of config.scopes)fs.writeFileSync(path.join(root,'input',s+'.txt'),JSON.stringify({schema:'config.v1',revision:start,value:42,unit:'ms'}));now=start+1000;await d.execute(id);return d.settle(id);}});}finally{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true});}}
await check('activation and rollback change actual queries while original receipts retain their executed versions',()=>fixture(async f=>{
  assert.equal(typeof f.d.activateInformationPolicy,'function');const initial=f.d.currentInformationPolicy(),first=await f.task('a',10000);
  f.d.activateInformationPolicy({id:'candidate-query',information:'always',expectedPreviousId:initial.id});const second=await f.task('b',13000);
  assert.equal(second.decision.policyVersion,'candidate-query');assert.equal(second.information.attempts,1);assert.equal(first.information.attempts,0);
  f.d.activateInformationPolicy({id:initial.id,information:initial.information,expectedPreviousId:'candidate-query'});const third=await f.task('c',16000);
  assert.equal(third.decision.policyVersion,initial.id);assert.equal(third.information.attempts,0);assert.deepEqual(f.d.records()[0],first);assert.deepEqual(new FileChangeDomain(f.config).snapshot(),f.d.snapshot());
}));
await check('a prepared or unknown task blocks policy changes without rewriting its selection',()=>fixture(async f=>{
  assert.equal(typeof f.d.activateInformationPolicy,'function');const initial=f.d.currentInformationPolicy(),r=await f.d.plan({id:'pending',phase:'eval',windowStart:10000,windowEnd:11000,deadlineAt:12000});
  assert.throws(()=>f.d.activateInformationPolicy({id:'candidate',information:'always',expectedPreviousId:initial.id}));assert.deepEqual(f.d.records()[0],r);assert.equal(f.d.currentInformationPolicy().id,initial.id);
}));
await check('version identity conflicts and stale activation requests cannot silently change behavior',()=>fixture(async f=>{
  assert.equal(typeof f.d.activateInformationPolicy,'function');const initial=f.d.currentInformationPolicy();f.d.activateInformationPolicy({id:'candidate',information:'always',expectedPreviousId:initial.id});const saved=f.d.snapshot();
  assert.throws(()=>f.d.activateInformationPolicy({id:'candidate',information:'none',expectedPreviousId:'candidate'}));assert.throws(()=>f.d.activateInformationPolicy({id:'other',information:'value',expectedPreviousId:initial.id}));assert.deepEqual(f.d.snapshot(),saved);
}));
await check('lost persistence acknowledgment blocks admission and retries the same revision without an extra transition',()=>fixture(async f=>{
  assert.equal(typeof f.d.activateInformationPolicy,'function');const initial=f.d.currentInformationPolicy(),flush=f.d.flush.bind(f.d);let fail=true;f.d.flush=()=>{if(fail)throw new Error('policy disk');flush();};
  const request={id:'candidate',information:'always',expectedPreviousId:initial.id};assert.throws(()=>f.d.activateInformationPolicy(request));assert.equal(f.d.currentInformationPolicy().status,'persistence-pending');
  await assert.rejects(f.d.plan({id:'blocked',phase:'eval',windowStart:10000,windowEnd:11000,deadlineAt:12000}));fail=false;f.d.activateInformationPolicy(request);assert.equal(f.d.snapshot().policyRevisions.length,1);assert.equal(f.d.currentInformationPolicy().status,'active');assert.deepEqual(new FileChangeDomain(f.config).snapshot(),f.d.snapshot());
}));
await check('recovery rejects a revision moved across the task boundary or altered definition',()=>fixture(async f=>{
  assert.equal(typeof f.d.activateInformationPolicy,'function');const initial=f.d.currentInformationPolicy();await f.task('first',10000);f.d.activateInformationPolicy({id:'candidate',information:'always',expectedPreviousId:initial.id});await f.task('second',13000);const saved=f.d.snapshot();
  for(const change of [s=>s.policyRevisions[0].firstRecord=0,s=>s.policyRevisions[0].information='none',s=>s.policyRevisions[0].activatedAt=15000]){const bad=structuredClone(saved);change(bad);fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(bad));assert.throws(()=>new FileChangeDomain(f.config));}
}));
const report={suite:'file-policy-revisions',results},i=process.argv.indexOf('--report');if(i>=0){fs.mkdirSync(path.dirname(process.argv[i+1]),{recursive:true});fs.writeFileSync(process.argv[i+1],JSON.stringify(report,null,2));}console.log(JSON.stringify(report,null,2));if(results.some(r=>!r.passed))process.exitCode=1;
