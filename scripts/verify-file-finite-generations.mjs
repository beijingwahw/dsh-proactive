// Run: node --import tsx scripts/verify-file-finite-generations.mjs
// Synthetic clock/OS-cost fixtures; actual local operations and original receipts.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {finiteGoalFixture} from './lib/finite-goal-fixture.mjs';
import {continuingFixture,digest} from './lib/finite-continuing-fixture.mjs';
import {referenceGeneration,relativeClose} from './lib/finite-generation-reference.mjs';
const api=await import(process.argv.includes('--dist')?'../dist/index.mjs':'../src/index.ts');
const arg=k=>{const i=process.argv.indexOf(k);return i<0?undefined:process.argv[i+1];};
const root=path.resolve(arg('--fixtures')??'.verifier-tmp/finite-generations-'+Date.now());assert.ok(!fs.existsSync(root));fs.mkdirSync(root,{recursive:true});
const results=[];let count=0;
async function check(name,fn){if(arg('--filter')&&!name.includes(arg('--filter')))return;const dir=path.join(root,String(count++));fs.mkdirSync(dir);try{const f=await finiteGoalFixture(api,dir);await fn(f);results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.stack?.slice(0,2200)});}}
const compile=(f,extra={})=>api.compileFileFiniteProgram({sourceRoot:f.runRoot('candidate-trial'),sourceRun:{releaseRoot:path.join(f.root,'release'),program:f.programs.candidate},
  policy:{...structuredClone(f.programs.candidate.policy),id:'generation-1'},mode:'full',createdAt:260000,validUntil:800000,newPriors:f.programs.candidate.fit.weights,
  perRun:{pairs:2,queries:2,tariff:6.6,forecastAlpha:.005},...extra});
const options=(f,extra={})=>({root:path.join(f.root,'release'),programs:Object.values(f.programs),initialPolicyId:'baseline',limits:f.c.snapshot().limits,now:()=>260000,...extra});
const request=(f,id,policyId,start=280000)=>{const spec=structuredClone(f.plan.runs[0]);for(const [i,pair]of spec.pairs.entries()){const at=start+6000*i;pair.query.id=id+'-q'+i;pair.goal.id=id+'-g'+i;Object.assign(pair.query,{windowStart:at,windowEnd:at+1000,deadlineAt:at+2000});Object.assign(pair.goal,{windowStart:at+3000,windowEnd:at+4000,deadlineAt:at+5000});pair.query.evidencePlan.target={id:pair.goal.id,windowStart:pair.goal.windowStart,windowEnd:pair.goal.windowEnd,deadlineAt:pair.goal.deadlineAt};pair.goal.evidenceFrom.taskId=pair.query.id;}return {id,pairs:spec.pairs,initial:spec.initial,trial:{policyId,suiteId:'generations-mechanism'}};};
async function execute(f,spec,copy=false,pairs=spec.pairs.length){f.setNow(spec.pairs[0].query.windowStart);f.c.reserveRun(spec);return f.c.withRun(spec.id,async d=>{const before=[];for(const [i,{query:q,goal:g}]of spec.pairs.slice(0,pairs).entries())for(const [stage,t]of [q,g].entries()){
  f.setNow(t.windowStart);before.push(await d.plan(t));for(let j=0;j<2;j++)fs.writeFileSync(path.join(d.root,'input','s'+j+'.txt'),JSON.stringify({schema:'config.v1',revision:2*i+stage+1,value:j===(stage&&!copy?1-i:i)?42:-1,unit:'ms'}));
  f.setNow(t.windowEnd);if(!stage){await d.acquireInformation(t.id);d.closeUnexecuted(t.id,'observation only');}else{await d.prepareAction(t.id);await d.execute(t.id,i%2?'ordinary':'prospective');d.settle(t.id);}
 }return {state:d.snapshot(),before};});}
await check('closed actual-version results compile a verified successor without rewriting original decisions',async f=>{
  const file=path.join(f.runRoot('candidate-trial'),'state.json'),before=fs.readFileSync(file),p=compile(f);api.validateFileFiniteProgram(p);
  assert.deepEqual(fs.readFileSync(file),before);assert.equal(p.sourceRun.program.digest,f.programs.candidate.digest);
  const state=JSON.parse(before);assert.deepEqual(p.source.eventIds,state.finiteEvidence.model.events.map(e=>e.id));
  assert.deepEqual(p.fit.weights,state.finiteEvidence.model.weights);
  const independent=referenceGeneration(state,p.fit.newPriors);assert.deepEqual(independent.events,state.finiteEvidence.model.events);
  p.fit.weights.forEach((w,i)=>relativeClose(w,independent.weights[i]));
  const resetPrior=compile(f,{newPriors:[.5,.5]});relativeClose(resetPrior.fit.weights[0],1/82);relativeClose(resetPrior.fit.weights[1],81/82);
  // A tiny posterior cannot pass just because an absolute epsilon exceeds it.
  assert.throws(()=>relativeClose(0,p.fit.weights[0]));
  fs.writeFileSync(path.join(f.root,'independent-posterior.json'),JSON.stringify({independent,resetPriorWeights:resetPrior.fit.weights},null,2));
  fs.writeFileSync(path.join(f.root,'descendant.json'),JSON.stringify(p));
});
await check('append-only program registration survives restart without activating the candidate',async f=>{
  const p=api.compileFileFiniteProgram({sourceRoot:f.programs.candidate.source.root,policy:{...f.programs.candidate.policy,id:'new-original-candidate'},mode:'full',createdAt:260000,validUntil:800000,newPriors:[.5,.5],perRun:{pairs:2,queries:2,tariff:6.6,forecastAlpha:.005}}),before=f.c.snapshot();f.c.appendProgram(p);assert.equal(f.c.deploymentState().id,before.activeId);
  assert.equal(f.c.snapshot().registry.length,before.registry.length+1);assert.deepEqual(f.c.snapshot().runs,before.runs);
  const reopened=new api.FileFiniteReleaseController({root:path.join(f.root,'release'),programs:Object.values(f.programs),initialPolicyId:'baseline',limits:before.limits,now:()=>260000});
  assert.deepEqual(reopened.snapshot(),f.c.snapshot());api.validateFileFiniteProgram(p);
});
await check('successor runs use the learned original-event weights and preserve actual parent attribution',async f=>{
 const p=compile(f,{newPriors:[.5,.5]});f.c.appendProgram(p);const {state}=await execute(f,request(f,'successor-trial',p.policy.id));
 assert.equal(state.config.finiteBinding.programDigest,p.digest);assert.equal(state.config.finiteBinding.policyId,p.policy.id);
 assert.deepEqual(state.config.finiteEvidence.world.models.map(m=>m.prior),p.fit.weights);
 assert.notDeepEqual(p.fit.weights,f.programs.candidate.fit.weights);assert.ok(state.records.every(r=>r.decision.policyVersion===p.policy.id));
 const independent=referenceGeneration(state);p.fit.weights.forEach((w,i)=>relativeClose(w,independent.forecasts[0].weights[i]));
 independent.forecasts.forEach(forecast=>{const receipt=state.records.find(r=>r.task.id===forecast.taskId).decision;for(const scope of state.config.scopes)relativeClose(receipt.predictions[scope],forecast.predictions[scope]);});
 assert.equal(f.c.deploymentState().id,'baseline');assert.deepEqual(f.c.snapshot().runs.slice(0,2).map(r=>r.policyId),['baseline','candidate']);
 const next=api.compileFileFiniteProgram({sourceRoot:path.join(f.root,'release','run-'+digest('successor-trial')),sourceRun:{releaseRoot:path.join(f.root,'release'),program:p},policy:{...p.policy,id:'generation-2'},mode:'full',createdAt:310000,validUntil:800000,newPriors:p.fit.weights,perRun:{pairs:2,queries:2,tariff:6.6,forecastAlpha:.005}});
 f.setNow(310000);f.c.appendProgram(next);assert.deepEqual(next.fit.weights,state.finiteEvidence.model.weights);
 next.fit.weights.forEach((w,i)=>relativeClose(w,independent.weights[i]));relativeClose(next.fit.weights[0],1/6562);
 const recovered=new api.FileFiniteReleaseController(options(f,{now:()=>310000}));assert.deepEqual(recovered.snapshot(),f.c.snapshot());
 fs.writeFileSync(path.join(f.root,'lineage.json'),JSON.stringify({p,next,state},null,2));
});
await check('contrary verified evidence changes the successor action with its explicit prior',async f=>{
 const source=request(f,'contrary-source','candidate');await execute(f,source,true);const sourceRoot=f.runRoot(source.id);
 const p=compile(f,{sourceRoot,createdAt:310000,newPriors:[.5,.5]});relativeClose(p.fit.weights[0],81/82);
 f.setNow(310000);f.c.appendProgram(p);const {state}=await execute(f,request(f,'contrary-successor',p.policy.id,330000),true);
 const independent=referenceGeneration(state);independent.forecasts.forEach(v=>{const r=state.records.find(r=>r.task.id===v.taskId);for(const s of state.config.scopes)relativeClose(r.decision.predictions[s],v.predictions[s]);});
 assert.deepEqual(state.records.filter(r=>!r.task.purpose).map(r=>r.decision.chosenModel),['s0','s1']);
 assert.deepEqual(JSON.parse(fs.readFileSync(path.join(sourceRoot,'state.json'))).records.filter(r=>!r.task.purpose).map(r=>r.decision.chosenModel),['s1','s0']);
 assert.equal(f.c.deploymentState().id,'baseline');
});
await check('a closed prefix of an unfinished parent run cannot become a successor',async f=>{
 const source=request(f,'partial-source','candidate');await execute(f,source,false,1);
 assert.throws(()=>compile(f,{sourceRoot:f.runRoot(source.id),createdAt:310000}),/complete run/);
 assert.equal(f.c.snapshot().additions,undefined);
});
await check('a bound source cannot be detached from its actual parent or moved to a foreign owner',async f=>{
 const p=compile(f),bad=structuredClone(p);bad.sourceRun.program=f.programs.baseline;const {digest:_,...body}=bad;bad.digest=digest(body);assert.throws(()=>api.validateFileFiniteProgram(bad),/parent/);
 assert.throws(()=>api.compileFileFiniteProgram({sourceRoot:p.source.root,policy:p.policy,mode:'full',createdAt:p.createdAt,validUntil:p.validUntil,newPriors:p.fit.newPriors,perRun:{pairs:2,queries:2,tariff:6.6,forecastAlpha:.005}}),/original executable parent/);
 const file=path.join(f.root,'release','release.json'),bytes=fs.readFileSync(file),saved=JSON.parse(bytes);saved.runs.find(r=>r.id==='candidate-trial').releaseSequence=999;fs.writeFileSync(file,JSON.stringify(saved));assert.throws(()=>api.validateFileFiniteProgram(p),/cursor/);fs.writeFileSync(file,bytes);
});
await check('numerical tampering remains invalid after updating every supplied program hash',async f=>{
 const p=compile(f);p.fit.weights=[.9,.1];p.template.finiteEvidence.world.models.forEach((m,i)=>m.prior=p.fit.weights[i]);const {digest:_,...body}=p;p.digest=digest(body);assert.throws(()=>api.validateFileFiniteProgram(p),/refit/);
});
await check('duplicate registration is idempotent and conflicting versions cannot replace history',async f=>{
 const p=compile(f);f.c.appendProgram(p);const before=f.c.snapshot();f.c.appendProgram(structuredClone(p));assert.deepEqual(f.c.snapshot(),before);
 const other=compile(f);other.fit.wallMs+=1;const {digest:_,...body}=other;other.digest=digest(body);assert.throws(()=>f.c.appendProgram(other),/identity conflict/);assert.deepEqual(f.c.snapshot(),before);
});
await check('unacknowledged registration blocks work and exact retry commits one addition',async f=>{
 const p=compile(f);let fail=true;const opts=options(f,{persist:s=>{fs.writeFileSync(path.join(f.root,'release','release.json'),JSON.stringify(s));if(fail)throw Error('registration ack lost');}}),c=new api.FileFiniteReleaseController(opts);
 assert.throws(()=>c.appendProgram(p),/ack lost/);assert.equal(c.deploymentState().confirmed,false);assert.throws(()=>c.reserveRun(request(f,'too-early',p.policy.id)),/pending/);
 fail=false;c.appendProgram(p);assert.equal(c.snapshot().additions.length,1);assert.equal(c.deploymentState().id,'baseline');assert.deepEqual(new api.FileFiniteReleaseController(options(f)).snapshot(),c.snapshot());
});
await check('prewrite registration failure retains historical deployment and can retry',async f=>{
 const p=compile(f),before=fs.readFileSync(path.join(f.root,'release','release.json'));let fail=true;
 const c=new api.FileFiniteReleaseController(options(f,{persist:s=>{if(fail)throw Error('registration disk failed');fs.writeFileSync(path.join(f.root,'release','release.json'),JSON.stringify(s));}}));
 assert.throws(()=>c.appendProgram(p),/disk failed/);assert.deepEqual(fs.readFileSync(path.join(f.root,'release','release.json')),before);
 fail=false;c.appendProgram(p);assert.equal(c.snapshot().additions.length,1);assert.equal(c.deploymentState().id,'baseline');
});
await check('registration does not refund existing run or operation reservations',async f=>{
 const p=compile(f);f.c.appendProgram(p);for(let i=0;i<6;i++)f.c.reserveRun(request(f,'reserved-'+i,p.policy.id));const before=f.c.snapshot();
 assert.throws(()=>f.c.reserveRun(request(f,'over-budget',p.policy.id)),/checkpoint|budget/);assert.deepEqual(f.c.snapshot(),before);
});
await check('ancestor operations cannot be replayed under a different run identity',async f=>{
 const p=compile(f);f.c.appendProgram(p);const spec=request(f,'renamed',p.policy.id);spec.pairs=structuredClone(f.plan.runs[1].pairs);assert.throws(()=>f.c.reserveRun(spec),/identity|validity|binding/);
 assert.equal(f.c.snapshot().runs.length,2);
});
await check('recovery rejects a fabricated addition cursor and dropped program definition',async f=>{
 const p=compile(f);f.c.appendProgram(p);const file=path.join(f.root,'release','release.json'),bytes=fs.readFileSync(file),s=JSON.parse(bytes);s.additions[0].runCursor=0;fs.writeFileSync(file,JSON.stringify(s));assert.throws(()=>new api.FileFiniteReleaseController(options(f)),/precede/);
 fs.writeFileSync(file,bytes);delete s.additions;fs.writeFileSync(file,JSON.stringify(s));assert.throws(()=>new api.FileFiniteReleaseController(options(f)),/registry/);fs.writeFileSync(file,bytes);
});
await check('fixed cost-owned candidate series cannot be expanded by registration',async f=>{
 const dir=path.join(f.root,'cost-owned');fs.mkdirSync(dir);const owned=await continuingFixture(api,dir),p=compile(owned),before=fs.readFileSync(path.join(dir,'release','release.json'));
 assert.throws(()=>owned.c.appendProgram(p),/fixed cost series/);assert.deepEqual(fs.readFileSync(path.join(dir,'release','release.json')),before);
});
if(arg('--report'))fs.writeFileSync(arg('--report'),JSON.stringify({results},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({results}));if(results.some(r=>!r.passed))process.exitCode=1;
