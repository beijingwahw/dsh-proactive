// Run: node --import tsx scripts/verify-file-failed-collection.mjs
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import assert from 'node:assert/strict';
import {budgetedContinuingFixture} from './lib/budgeted-continuing-fixture.mjs';
const api=await import(process.argv.includes('--dist')?'../dist/index.mjs':'../src/index.ts'),results=[];
const arg=n=>{const i=process.argv.indexOf(n);return i<0?null:process.argv[i+1];},keep=arg('--fixtures');if(keep){assert.ok(!fs.existsSync(keep));fs.mkdirSync(keep,{recursive:true});}
const read=p=>JSON.parse(fs.readFileSync(p)),verdict=f=>f.provider.evaluate(f.programs.candidate.policy,f.programs.baseline.policy,'admission');
function fail(f){const file=path.join(f.root,'costs','coordinator','report.json'),r=read(file);r.measurement.rootExitCode=7;fs.writeFileSync(file,JSON.stringify(r));}
const walk=p=>fs.readdirSync(p,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(p,e.name)):[path.join(p,e.name)]);
const effectBytes=f=>Object.fromEntries(walk(f.root).filter(p=>/state\.json$|artifacts[\\/].*\.json$/.test(p)).map(p=>[p,fs.readFileSync(p).toString('base64')]));
async function check(name,fn){if(arg('--filter')&&!name.includes(arg('--filter')))return;const root=keep?path.resolve(keep,String(results.length)):fs.mkdtempSync(path.join(os.tmpdir(),'failed-collection-'));if(keep)fs.mkdirSync(root);try{const f=await budgetedContinuingFixture(api,root);await fn(f);results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.stack?.slice(0,1800)});}finally{if(!keep){assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true});}}}
await check('complete nonzero collector settles actual costs and retains all effects without admitting policy',f=>{
 fail(f);const effects=effectBytes(f),v=verdict(f);assert.equal(v.status,'rejected');assert.match(v.reason,/collector.*failed/);assert.equal(f.ledger().entries[0].status,'settled');
 const b=f.budget(),a=b.snapshot().attempts[0];assert.equal(a.state,'closed');assert.equal(a.process.success,false);assert.equal(a.reconciliation.kind,'complete-suite-after-collector-failure');assert.equal(a.reconciliation.suiteId,f.plan.id);
 assert.equal(a.business.actions,22);assert.equal(b.liability().cpuMs,700);assert.ok(b.liability().credits<150);assert.deepEqual(effectBytes(f),effects);
 assert.deepEqual(verdict(f),v);assert.deepEqual(api.FileCollectionBudget.open(f.budgetRoot).snapshot(),b.snapshot());assert.throws(()=>b.claimLaunch(a.id));
 assert.throws(()=>b.reserve({id:'renamed-retry',operationId:a.operationId,occurrence:a.occurrence,outputRoot:path.join(f.root,'new-output'),request:a.request,toolBudget:a.toolBudget}),/occurrence/);assert.equal(f.c.deploymentState().id,'baseline');
});
await check('complete failed collection costs survive expiry without becoming fresh goal evidence',f=>{
 fail(f);f.setNow(f.plan.validUntil+1000);const v=verdict(f);assert.equal(v.status,'rejected');assert.equal(f.budget().snapshot().attempts[0].state,'closed');
});
await check('missing final completion cannot release the business reservation',f=>{
 fail(f);fs.unlinkSync(path.join(f.root,'costs','coordinator','completion.json'));const effects=effectBytes(f);assert.equal(verdict(f).status,'unidentifiable');const a=f.budget().snapshot().attempts[0];assert.equal(a.state,'observed');assert.equal(a.process.success,false);assert.equal(a.business,null);assert.equal(f.ledger().entries[0].status,'reserved');assert.deepEqual(effectBytes(f),effects);
});
await check('failed child is not inferred complete from coordinator and artifacts',f=>{
 fail(f);const file=path.join(f.root,'costs',f.plan.runs[0].id,'report.json');const r=read(file);r.measurement.rootExitCode=7;fs.writeFileSync(file,JSON.stringify(r));assert.equal(verdict(f).status,'unidentifiable');assert.equal(f.budget().snapshot().attempts[0].business,null);
});
await check('missing outer lifetime stays unknown and cannot use business-only settlement',f=>{
 fs.unlinkSync(path.join(f.root,'costs','coordinator','report.json'));assert.equal(verdict(f).status,'unidentifiable');const a=f.budget().snapshot().attempts[0];assert.equal(a.state,'unknown');assert.equal(a.business,null);assert.throws(()=>f.budget().settleReconciled(a.id,{tariff:0,queries:0,actions:0,evidenceDigest:'a'.repeat(64)},f.plan.id));
});
await check('cross-ledger failure reconciles exact failed costs once',f=>{
 fail(f);const rename=fs.renameSync;let failOnce=true;fs.renameSync=(a,b)=>{if(failOnce&&b===path.join(f.root,'series','costs.json')){failOnce=false;throw Error('injected series save failure');}return rename(a,b);};try{assert.equal(verdict(f).status,'unidentifiable');}finally{fs.renameSync=rename;}
 const collected=f.budget().snapshot();assert.equal(collected.attempts[0].state,'closed');assert.equal(f.ledger().entries[0].status,'reserved');assert.equal(verdict(f).status,'rejected');assert.deepEqual(f.budget().snapshot(),collected);
});
await check('postcommit acknowledgment loss retains closure and prevents second launch',f=>{
 fail(f);const rename=fs.renameSync;let failOnce=true;fs.renameSync=(a,b)=>{const value=b===path.join(f.budgetRoot,'budget.json')?read(a):null;const out=rename(a,b);if(failOnce&&value?.attempts[0].state==='closed'){failOnce=false;throw Error('injected acknowledgment loss');}return out;};try{assert.equal(verdict(f).status,'unidentifiable');}finally{fs.renameSync=rename;}
 const before=f.budget().snapshot();assert.equal(before.attempts[0].state,'closed');assert.equal(verdict(f).status,'rejected');assert.deepEqual(f.budget().snapshot(),before);
});
await check('failure reconciliation marker cannot be removed to reinterpret closed facts',f=>{
 fail(f);assert.equal(verdict(f).status,'rejected');const file=path.join(f.budgetRoot,'budget.json'),bytes=fs.readFileSync(file),s=read(file);delete s.attempts[0].reconciliation;fs.writeFileSync(file,JSON.stringify(s));try{assert.throws(()=>f.budget());}finally{fs.writeFileSync(file,bytes);}assert.equal(verdict(f).status,'rejected');
});
await check('actual evolver rejects failed collection even with positive task comparison',async f=>{
 fail(f);const v=verdict(f);assert.ok(v.comparison.difference>0);let deployments=0;
 const e=new api.PolicyEvolver({goalEvidence:f.provider,onDeploy:()=>{deployments++;},persistPath:path.join(f.root,'failed-policy.json')},f.programs.baseline.policy);
 await assert.rejects(e.deployPolicy(f.programs.candidate.policy));assert.equal(deployments,0);assert.equal(e.getStatus().stablePolicy.id,'baseline');
});
await check('reconciliation releases only the unused reserve for a distinct legal operation',f=>{
 fail(f);assert.equal(verdict(f).status,'rejected');const b=f.budget(),first=b.snapshot().attempts[0],actual=b.liability();
 const next=b.reserve({id:'distinct',operationId:'new-business-collection',occurrence:'once',outputRoot:path.join(f.root,'distinct'),request:first.request,toolBudget:{tariff:1,queries:0,actions:0}});
 assert.equal(next.state,'reserved');assert.equal(b.snapshot().attempts.length,2);assert.deepEqual(b.snapshot().attempts[0],first);assert.equal(b.liability().cpuMs,actual.cpuMs+first.request.budget.cpuMs);
});
if(arg('--report'))fs.writeFileSync(arg('--report'),JSON.stringify({results},null,2),{flag:'wx'});console.log(JSON.stringify({results}));if(results.some(r=>!r.passed))process.exitCode=1;
