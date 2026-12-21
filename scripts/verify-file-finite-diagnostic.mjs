// Run: node --import tsx scripts/verify-file-finite-diagnostic.mjs
// Real file entry, deliberately fixed mechanism and draws; not population evidence.
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import assert from 'node:assert/strict';
import {auditFileFiniteControlState} from './lib/file-finite-control-audit.mjs';
const {FileChangeDomain}=await import(process.argv.includes('--dist')?'../dist/index.mjs':'../src/index.ts');
const before=process.argv.includes('--before'),results=[],readouts=[];
const schedule=n=>Array.from({length:n},(_,i)=>{const at=10000+i*6000,g={id:'g'+i,windowStart:at+3000,windowEnd:at+4000,deadlineAt:at+5000};return {query:{id:'q'+i,phase:'eval',purpose:'observation-only',windowStart:at,windowEnd:at+1000,deadlineAt:at+2000,evidencePlan:{context:'c',target:g}},goal:{...g,phase:'eval',informationAccess:'unavailable',evidenceFrom:{context:'c',taskId:'q'+i}}};});
const law=(copy)=>[{query:[true,false],goal:[true,false],probability:copy/2},{query:[true,false],goal:[false,true],probability:(1-copy)/2},{query:[false,true],goal:[false,true],probability:copy/2},{query:[false,true],goal:[true,false],probability:(1-copy)/2}];
const world={version:'file-finite-evidence-world.v1',scopes:['s0','s1'],assumptions:['independent-pairs-given-model-and-context','all-scopes-revised','on-time-valid-manifest','query-does-not-alter-target','selection-uses-only-recorded-history-and-acquired-query'],models:[{id:'copy',prior:1-1e-10,contexts:{c:law(.9)}},{id:'reverse',prior:1e-10,contexts:{c:law(.1)}}]};
async function fixture(fn,{count=18,mode='full',limit=6,maxCost=2.4,globalLimit=count,horizon=1,version=before?'file-finite-policy.v3':'file-finite-policy.v4',draw=()=>2**47}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'finite-diagnostic-'));let now=10000;fs.mkdirSync(path.join(root,'input'));
 const write=(revision,good)=>{for(let i=0;i<2;i++)fs.writeFileSync(path.join(root,'input',`s${i}.txt`),JSON.stringify({schema:'config.v1',revision,value:i===good?42:-1,unit:'ms'}));};write(0,0);
 const options={root,tenantId:'diagnostic-study',scopes:['s0','s1'],seed:17,mode,objective:'valid-config',forecast:'task-window',information:'value',trainingInformation:'value',informationBudget:globalLimit,
  observationLearning:'verified-query-closure.v1',evidencePersistence:{version:'acquired-transition.v1',maxLagMs:3000,minimumPairs:1},actionSampling:'epsilon-uniform-48.v1',actionEntropy:{method:'host-uniform-48.v1',sourceId:'diagnostic-fixture',draw},
  finiteEvidence:{version,world,pairs:schedule(count),horizon,tariffBudget:count*3.3,maxNodes:40000,queryControl:'value',forecastGuard:{version:'conditional-goal-claim.v1',alpha:.05,bet:.5},...(version==='file-finite-policy.v4'?{diagnostic:{version:'bounded-value-probe.v1',maxQueries:limit,maxCost}}:{})},now:()=>now};
 let d=new FileChangeDomain(options);const f={root,options,write,get d(){return d;},setNow(n){now=n;},reopen(){d=new FileChangeDomain({...options,actionEntropy:{...options.actionEntropy,draw:()=>{throw Error('recovery consumed entropy');}}});d.options.actionEntropy.draw=draw;return d;},
  async query(i){const t=options.finiteEvidence.pairs[i].query;now=t.windowStart;await d.plan(t);write(2*i+1,i%2);now=t.windowEnd;await d.acquireInformation(t.id);d.closeUnexecuted(t.id,'observation only');return d.records().at(-1);},
  async goal(i,{apply=true}={}){const t=options.finiteEvidence.pairs[i].goal;now=t.windowStart;await d.plan(t);write(2*i+2,1-i%2);now=t.windowEnd;await d.execute(t.id,i%2?'ordinary':'prospective');return d.settle(t.id,{apply});},
  save(name){const j=process.argv.indexOf('--archive');if(j<0)return;const dest=path.resolve(process.argv[j+1],name);assert.ok(!fs.existsSync(dest));fs.cpSync(root,dest,{recursive:true});}};
 try{await fn(f);}finally{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true});}
}
async function test(name,fn){const j=process.argv.indexOf('--only');if(j>=0&&!name.includes(process.argv[j+1]))return;try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.stack?.slice(0,2400)});}}
await test('bounded observations after rejection recover the inverse decision and retain the rejected family',()=>fixture(async f=>{
 for(let i=0;i<18;i++){await f.query(i);await f.goal(i);}const s=f.d.snapshot(),qs=s.records.filter(r=>r.task.evidencePlan),goals=s.records.filter(r=>r.task.evidenceFrom),count=qs.filter(r=>r.information.attempts).length,won=goals.filter(r=>r.verdict.goalAchieved).length;
 readouts.push({mode:'full',queries:count,goals:won,weights:s.finiteEvidence.model.weights,forecastGuard:s.finiteClaims.summary});
 assert.equal(count,15,'rejected forecasts do not prove every observation lacks value');assert.equal(won,6);assert.equal(s.finiteClaims.summary.rejectedAt,9);assert.equal(s.finiteClaims.summary.status,'rejected');
 assert.ok(s.finiteEvidence.model.weights[1]>.99);assert.equal(qs[9].decision.context.finiteEvidence.status,'diagnostic-model-conditional');assert.equal(qs[15].information.decision.chosenModel,'none');
 const allowance=f.d.finiteDiagnosticAllowance();assert.equal(allowance.spentQueries,6);assert.equal(allowance.remainingQueries,0);assert.equal(new Set(allowance.operationIds).size,6);
 const scored=auditFileFiniteControlState(s);assert.equal(scored.diagnosticQueries,6);assert.equal(scored.goals,6);assert.deepEqual(f.reopen().snapshot(),s);f.save('full');
}));
if(!before){
await test('frozen model gets identical diagnostic allowance but does not learn the inverse rule',()=>fixture(async f=>{
 for(let i=0;i<18;i++){await f.query(i);await f.goal(i);}const s=f.d.snapshot(),a=auditFileFiniteControlState(s);assert.equal(a.queries,15);assert.equal(a.diagnosticQueries,6);assert.equal(a.goals,2);assert.deepEqual(s.finiteEvidence.model.weights,world.models.map(m=>m.prior));assert.deepEqual(f.reopen().snapshot(),s);f.save('frozen');
},{mode:'frozen'}));
await test('legacy v3 stops after rejection and preserves its previous state contract',()=>fixture(async f=>{
 for(let i=0;i<18;i++){await f.query(i);await f.goal(i);}const s=f.d.snapshot(),a=auditFileFiniteControlState(s);assert.equal(a.queries,9);assert.equal(a.goals,5);assert.equal(f.d.finiteDiagnosticAllowance(),undefined);assert.equal(s.records[0].decision.context.finiteEvidence.diagnostic,undefined);assert.deepEqual(f.reopen().snapshot(),s);f.save('legacy');
},{version:'file-finite-policy.v3'}));
await test('cost cap independently limits attempts and diagnostic facts survive learning rollback',()=>fixture(async f=>{
 for(let i=0;i<10;i++){await f.query(i);await f.goal(i);}await f.query(10);const fact=f.d.finiteDiagnosticAllowance();assert.equal(fact.spentQueries,2);
 const original=f.d.goals.recordSubtaskOutcome.bind(f.d.goals);let fail=true;f.d.goals.recordSubtaskOutcome=(...args)=>{if(fail){fail=false;throw Error('injected learning failure');}return original(...args);};
 await assert.rejects(f.goal(10),/injected learning/);assert.deepEqual(f.d.finiteDiagnosticAllowance(),fact);const s=f.d.snapshot();assert.equal(s.records.at(-1).applied,false);assert.equal(s.finiteClaims.entries.length,11);assert.deepEqual(f.reopen().snapshot(),s);f.d.settle('g10');
 await f.query(11);await f.goal(11);assert.equal(f.d.records().at(-2).information.attempts,0);assert.equal(f.d.finiteDiagnosticAllowance().spentQueries,2);assert.deepEqual(f.reopen().snapshot(),f.d.snapshot());f.save('learning-retry');
},{count:12,limit:6,maxCost:.8}));
await test('known diagnostic result survives persistence failure and reconciles without a second attempt',()=>fixture(async f=>{
 for(let i=0;i<9;i++){await f.query(i);await f.goal(i);}const t=f.options.finiteEvidence.pairs[9].query;f.setNow(t.windowStart);await f.d.plan(t);f.write(19,1);f.setNow(t.windowEnd);
 let fail=true;f.d.options.persist=s=>{if(fail&&s.records.at(-1).information?.observation){fail=false;throw Error('injected diagnostic result persistence');}fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(s));};
 await assert.rejects(f.d.acquireInformation(t.id),/injected diagnostic/);const q=f.d.records().at(-1),raw=fs.readFileSync(f.d.artifactPath(q.information.operationId));assert.equal(q.information.attempts,1);assert.ok(q.information.observation);assert.equal(f.d.finiteDiagnosticAllowance().spentQueries,1);
 f.reopen();assert.equal(f.d.finiteDiagnosticAllowance().spentQueries,1);await f.d.acquireInformation(t.id);f.d.closeUnexecuted(t.id,'query recovered');await f.goal(9);assert.deepEqual(fs.readFileSync(f.d.artifactPath(q.information.operationId)),raw);assert.equal(f.d.operations.get(q.information.operationId).attempts.length,1);assert.deepEqual(f.reopen().snapshot(),f.d.snapshot());f.save('query-reconcile');
},{count:10}));
await test('unknown diagnostic result remains charged, blocks continuation, and never auto retries',()=>fixture(async f=>{
 for(let i=0;i<9;i++){await f.query(i);await f.goal(i);}const t=f.options.finiteEvidence.pairs[9].query;f.setNow(t.windowStart);await f.d.plan(t);f.write(19,1);f.setNow(t.windowEnd);
 const read=f.d.readArtifact.bind(f.d);f.d.readArtifact=()=>null;await assert.rejects(f.d.acquireInformation(t.id),/result unknown/);f.d.readArtifact=read;
 const q=f.d.records().at(-1);fs.unlinkSync(f.d.artifactPath(q.information.operationId));assert.equal(f.d.finiteDiagnosticAllowance().spentQueries,1);
 const s=f.d.snapshot();assert.deepEqual(f.reopen().snapshot(),s);await assert.rejects(f.d.acquireInformation(t.id),/result unknown/);assert.equal(f.d.operations.get(q.information.operationId).attempts.length,1);
 f.d.closeUnexecuted(t.id,'cancel requested with query result unknown');const closed=f.d.snapshot();assert.equal(closed.records.at(-1).observationApplied,undefined);f.setNow(f.options.finiteEvidence.pairs[9].goal.windowStart);await assert.rejects(f.d.plan(f.options.finiteEvidence.pairs[9].goal),/previous observation/);assert.deepEqual(f.reopen().snapshot(),closed);assert.equal(f.d.finiteDiagnosticAllowance().spentQueries,1);f.save('unknown-query');
},{count:10}));
await test('zero diagnostic budget retains the original gate without hidden reward or model reset',()=>fixture(async f=>{
 for(let i=0;i<12;i++){await f.query(i);await f.goal(i);}const s=f.d.snapshot(),a=auditFileFiniteControlState(s);assert.equal(a.queries,9);assert.equal(a.diagnosticQueries,0);assert.equal(f.d.finiteDiagnosticAllowance().spentQueries,0);assert.equal(s.records[18].decision.context.finiteEvidence.diagnostic.reason,'diagnostic-budget-exhausted');assert.deepEqual(f.reopen().snapshot(),s);f.save('zero-budget');
},{count:12,limit:0,maxCost:0}));
await test('recovery and independent scoring reject rewritten diagnostic evidence and budgets',()=>fixture(async f=>{
 for(let i=0;i<11;i++){await f.query(i);await f.goal(i);}const s=f.d.snapshot();auditFileFiniteControlState(s);
 for(const mutate of [x=>x.records[20].decision.context.finiteEvidence.diagnostic.allowance.spentQueries=0,x=>x.records[20].decision.context.finiteEvidence.diagnostic.allowance.operationIds=[],x=>x.records[18].decision.context.finiteEvidence.diagnostic.conditionalValue=100,x=>x.config.finiteEvidence.diagnostic.maxQueries=64,x=>x.records[18].information.attempts=0]){
  const bad=structuredClone(s);mutate(bad);assert.throws(()=>auditFileFiniteControlState(bad));fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(bad));assert.throws(f.reopen);}
 fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(s));assert.deepEqual(f.reopen().snapshot(),s);f.save('tamper-base');
},{count:11}));
await test('invalid budgets and retroactive authorization are rejected',()=>fixture(async f=>{
 for(const patch of [{maxQueries:-1},{maxQueries:65},{maxQueries:.5},{maxCost:-1},{maxCost:Infinity},{version:'other'},{extra:true}])assert.throws(()=>new FileChangeDomain({...f.options,finiteEvidence:{...f.options.finiteEvidence,diagnostic:{...f.options.finiteEvidence.diagnostic,...patch}}}),/diagnostic budget/);
 const legacy={...f.options.finiteEvidence,version:'file-finite-policy.v3'};assert.throws(()=>new FileChangeDomain({...f.options,finiteEvidence:legacy}),/invalid definition/);
 await f.query(0);await f.goal(0);const s=f.d.snapshot();assert.throws(()=>new FileChangeDomain({...f.options,finiteEvidence:{...f.options.finiteEvidence,diagnostic:{...f.options.finiteEvidence.diagnostic,maxQueries:5}}}),/incompatible file domain checkpoint/);assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.root,'state.json'))),s);
},{count:1}));
await test('two-pair planning respects the outer budget even when diagnostic allowance remains',()=>fixture(async f=>{
 for(let i=0;i<12;i++){await f.query(i);await f.goal(i);}const s=f.d.snapshot(),a=auditFileFiniteControlState(s);assert.equal(a.queries,10);assert.equal(a.diagnosticQueries,1);assert.equal(f.d.informationAllowance().remaining,0);assert.equal(f.d.finiteDiagnosticAllowance().remainingQueries,5);
 const diagnostics=s.records.filter(r=>r.task.evidencePlan&&r.decision.context.finiteEvidence.diagnostic.mode==='diagnostic');assert.equal(diagnostics.length,1);assert.equal(diagnostics[0].decision.context.finiteEvidence.planInput.queryBudget,1);assert.deepEqual(f.reopen().snapshot(),s);
},{count:12,globalLimit:10,horizon:2}));
await test('a prepared diagnostic never executed does not consume its attempt allowance',()=>fixture(async f=>{
 for(let i=0;i<9;i++){await f.query(i);await f.goal(i);}const t=f.options.finiteEvidence.pairs[9].query;f.setNow(t.windowStart);await f.d.plan(t);const q=f.d.records().at(-1);assert.equal(q.decision.context.finiteEvidence.diagnostic.mode,'diagnostic');assert.equal(f.d.finiteDiagnosticAllowance().spentQueries,0);
 f.write(19,1);f.setNow(t.windowEnd);f.d.closeUnexecuted(t.id,'host proves no diagnostic attempt');assert.equal(f.d.operations.get(q.information.operationId),undefined);assert.equal(f.d.finiteDiagnosticAllowance().spentQueries,0);const s=f.d.snapshot();assert.deepEqual(f.reopen().snapshot(),s);
},{count:10}));
}
if(!results.length)throw Error('no checks selected');const report={suite:'file-finite-diagnostic',node:process.version,before,classification:'deterministic actual-file semantic cases; not native-budget performance',results,readouts};const ri=process.argv.indexOf('--report');if(ri>=0)fs.writeFileSync(process.argv[ri+1],JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(report,null,2));if(results.some(r=>!r.passed))process.exitCode=1;
