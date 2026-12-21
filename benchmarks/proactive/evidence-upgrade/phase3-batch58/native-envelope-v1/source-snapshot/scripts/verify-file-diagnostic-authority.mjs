// Run: node --import tsx scripts/verify-file-diagnostic-authority.mjs
// Real file entry. Fixed adverse trajectories test semantics, not population value.
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import assert from 'node:assert/strict';
import {auditFileFiniteControlState} from './lib/file-finite-control-audit.mjs';
const {FileChangeDomain}=await import(process.argv.includes('--dist')?'../dist/index.mjs':'../src/index.ts');
const before=process.argv.includes('--before'),results=[],readouts=[];
const arg=k=>{const i=process.argv.indexOf(k);return i<0?undefined:process.argv[i+1];};
const schedule=(n,trainingPairs)=>Array.from({length:n},(_,i)=>{const at=10000+i*6000,phase=i<trainingPairs?'train':'eval',target={id:'g'+i,windowStart:at+3000,windowEnd:at+4000,deadlineAt:at+5000};return {
 query:{id:'q'+i,phase,purpose:'observation-only',windowStart:at,windowEnd:at+1000,deadlineAt:at+2000,evidencePlan:{context:'c',target}},goal:{...target,phase,informationAccess:'unavailable',evidenceFrom:{context:'c',taskId:'q'+i}}};});
const world={version:'file-finite-evidence-world.v1',scopes:['s0','s1'],assumptions:['independent-pairs-given-model-and-context','all-scopes-revised','on-time-valid-manifest','query-does-not-alter-target','selection-uses-only-recorded-history-and-acquired-query'],models:[0,1].map(m=>({id:'m'+m,prior:m?1e-10:1-1e-10,contexts:{c:[false,true].flatMap(q=>[false,true].map(y=>({query:[q,!q],goal:[y,!y],probability:.5*((q!==!!m)===y?.9:.1)})))}}))};
async function fixture(fn,{count=18,mode='full',maxQueries=6,maxCost=2.4,horizon=1,globalLimit=count,trainingPairs=0,version=before?'file-finite-policy.v4':'file-finite-policy.v5'}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'diagnostic-authority-'));let now=10000;fs.mkdirSync(path.join(root,'input'));
 const write=(revision,good)=>{for(let i=0;i<2;i++)fs.writeFileSync(path.join(root,'input','s'+i+'.txt'),JSON.stringify({schema:'config.v1',revision,value:i===good?42:-1,unit:'ms'}));};write(0,0);
 const draw=()=>2**47,options={root,tenantId:'diagnostic-authority-study',scopes:['s0','s1'],seed:17,mode,objective:'valid-config',forecast:'task-window',information:'value',trainingInformation:'value',informationBudget:globalLimit,
  observationLearning:'verified-query-closure.v1',evidencePersistence:{version:'acquired-transition.v1',maxLagMs:3000,minimumPairs:1},actionSampling:'epsilon-uniform-48.v1',actionEntropy:{method:'host-uniform-48.v1',sourceId:'authority-fixed-tape',draw},
  finiteEvidence:{version,world,pairs:schedule(count,trainingPairs),horizon,tariffBudget:count*3.3,maxNodes:40000,queryControl:'value',forecastGuard:{version:'conditional-goal-claim.v1',alpha:.05,bet:.5},diagnostic:{version:'bounded-value-probe.v1',maxQueries,maxCost}},now:()=>now};
 let d=new FileChangeDomain(options);const f={root,options,write,get d(){return d;},setNow(n){now=n;},
  reopen(){const bytes=fs.readFileSync(path.join(root,'state.json'));d=new FileChangeDomain({...options,actionEntropy:{...options.actionEntropy,draw:()=>{throw Error('recovery consumed entropy');}}});assert.deepEqual(fs.readFileSync(path.join(root,'state.json')),bytes);d.options.actionEntropy.draw=draw;return d;},
  async query(i){const t=options.finiteEvidence.pairs[i].query;now=t.windowStart;await d.plan(t);write(2*i+1,i%2);now=t.windowEnd;await d.acquireInformation(t.id);d.closeUnexecuted(t.id,'observation only');return d.records().at(-1);},
  async goal(i){const t=options.finiteEvidence.pairs[i].goal;now=t.windowStart;await d.plan(t);write(2*i+2,1-i%2);now=t.windowEnd;await d.execute(t.id,i%2?'ordinary':'prospective');return d.settle(t.id);},
  async pairs(n){for(let i=0;i<n;i++){await this.query(i);await this.goal(i);}},
  save(name){const archive=arg('--archive');if(!archive)return;const out=path.resolve(archive,name);assert.ok(!fs.existsSync(out));fs.cpSync(root,out,{recursive:true});}};
 try{await fn(f);}finally{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true});}
}
async function test(name,fn){if(arg('--only')&&!name.includes(arg('--only')))return;try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.stack?.slice(0,2500)});}}
const evidence=r=>r.decision.context.finiteEvidence;
await test('separation keeps actual business actions on the fixed baseline after diagnostic authorization',()=>fixture(async f=>{
 await f.pairs(10);const s=f.d.snapshot(),q=s.records[18],g=s.records[19];f.save('separation-action');
 assert.equal(evidence(q).forecastGuard.status,'rejected');assert.equal(evidence(q).diagnostic.mode,'diagnostic');assert.equal(q.information.attempts,1);
 assert.equal(g.decision.context.actionDistribution.preferred,'s0');assert.equal(g.decision.chosenModel,'s0');assert.equal(g.verdict.goalAchieved,true);
 assert.deepEqual(g.decision.predictions,{s0:.5,s1:.5});assert.equal(evidence(g).businessAuthorization.rule,'fixed-first-scope-epsilon.v1');
 assert.equal(f.d.operations.get(g.operationId).attempts.length,1);assert.deepEqual(f.reopen().snapshot(),s);
},{count:10}));
await test('separation distinguishes hypothetical candidate value from executed baseline value',()=>fixture(async f=>{
 await f.pairs(10);const s=f.d.snapshot(),receipt=evidence(s.records[18]);f.save('separation-value');
 assert.equal(receipt.diagnostic.valuation?.role,'unactivated-model-continuation');
 assert.equal(receipt.diagnostic.valuation.immediateBaselineNetIncrement,-.4);assert.equal(receipt.diagnostic.valuation.futureLearningBenefit,null);assert.equal(receipt.diagnostic.valuation.executedPolicyNetAdvantage,null);
 assert.equal(receipt.diagnostic.valuation.costScope,'declared-inspection-tariff-only');assert.equal(receipt.diagnostic.valuation.conditionalOn,'same-on-time-target-and-baseline-action-law');assert.equal(receipt.actualProcessCostsIncluded,false);
 assert.ok(receipt.diagnostic.conditionalValue>0);assert.equal(receipt.businessAuthorization.candidateActivated,false);assert.equal(receipt.businessAuthorization.predictionBasis,'unvalidated-half-placeholder');
 assert.equal(s.records[18].verdict.goalAchieved,null);assert.equal(receipt.diagnostic.forecastClaimRestored,false);assert.deepEqual(f.reopen().snapshot(),s);
},{count:10}));
await test('known business effect and baseline decision survive failed result persistence',()=>fixture(async f=>{
 await f.pairs(9);await f.query(9);let fail=true;f.d.options.persist=s=>{const g=s.records.at(-1);if(fail&&g.task.id==='g9'&&g.observation){fail=false;throw Error('injected business result persistence');}fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(s));};
 await assert.rejects(f.goal(9),/injected business/);const g=f.d.records().at(-1),artifact=fs.readFileSync(f.d.artifactPath(g.operationId));assert.equal(g.decision.chosenModel,'s0');assert.equal(f.d.operations.get(g.operationId).attempts.length,1);
 f.reopen();f.d.settle('g9');const s=f.d.snapshot();assert.equal(s.records.at(-1).verdict.goalAchieved,true);assert.equal(f.d.operations.get(g.operationId).attempts.length,1);assert.deepEqual(fs.readFileSync(f.d.artifactPath(g.operationId)),artifact);assert.deepEqual(f.reopen().snapshot(),s);f.save('business-reconcile');
},{count:10}));
await test('common training and static evaluation keep distinct declared business laws',()=>fixture(async f=>{
 await f.pairs(4);const s=f.d.snapshot(),a=auditFileFiniteControlState(s);assert.equal(a.queries,2);
 assert.equal(evidence(s.records[0]).businessAuthorization.rule,'model-epsilon.v1');assert.equal(evidence(s.records[4]).businessAuthorization.rule,'fixed-first-scope-epsilon.v1');assert.equal(evidence(s.records[4]).businessAuthorization.reason,'static-control');
 assert.equal(evidence(s.records[4]).businessAuthorization.predictionBasis,'original-frozen-model');assert.deepEqual(f.reopen().snapshot(),s);f.save('static-training');
},{count:4,mode:'static',trainingPairs:2}));
await test('factual learning continues but neither posterior recovery nor a baseline success activates the candidate',()=>fixture(async f=>{
 await f.pairs(18);const s=f.d.snapshot(),a=auditFileFiniteControlState(s);assert.equal(a.diagnosticQueries,6);assert.equal(a.goals,5);assert.equal(a.queries,15);assert.ok(s.finiteEvidence.model.weights[1]>.99);
 for(const g of s.records.filter((_,i)=>i>=18&&i%2)){assert.equal(g.decision.context.actionDistribution.preferred,'s0');assert.deepEqual(g.decision.predictions,{s0:.5,s1:.5});assert.equal(evidence(g).businessAuthorization.candidateActivated,false);}
 assert.equal(s.finiteClaims.summary.status,'rejected');assert.equal(s.finiteClaims.summary.rejectedAt,9);assert.equal(s.finiteEvidence.model.events.length,18);assert.deepEqual(f.reopen().snapshot(),s);
 readouts.push({name:'full',...a});f.save('full');
}));
await test('frozen learning has the same diagnostic business authority and retains its original posterior',()=>fixture(async f=>{
 await f.pairs(18);const s=f.d.snapshot(),a=auditFileFiniteControlState(s);assert.equal(a.diagnosticQueries,6);assert.equal(a.goals,5);assert.deepEqual(s.finiteEvidence.model.weights,world.models.map(m=>m.prior));assert.deepEqual(f.reopen().snapshot(),s);readouts.push({name:'frozen',...a});f.save('frozen');
},{mode:'frozen'}));
await test('diagnostic spending survives learning rollback and an independent cost cap',()=>fixture(async f=>{
 await f.pairs(10);await f.query(10);const spent=f.d.finiteDiagnosticAllowance(),original=f.d.goals.recordSubtaskOutcome.bind(f.d.goals);let fail=true;
 f.d.goals.recordSubtaskOutcome=(...args)=>{if(fail){fail=false;throw Error('injected learning failure');}return original(...args);};await assert.rejects(f.goal(10),/injected learning/);
 assert.equal(spent.spentQueries,2);assert.deepEqual(f.d.finiteDiagnosticAllowance(),spent);const failed=f.d.snapshot();assert.equal(failed.records.at(-1).applied,false);assert.equal(failed.finiteClaims.entries.length,11);
 assert.deepEqual(f.reopen().snapshot(),failed);f.d.settle('g10');await f.query(11);await f.goal(11);const s=f.d.snapshot();assert.equal(s.records[22].information.attempts,0);assert.equal(f.d.finiteDiagnosticAllowance().spentQueries,2);auditFileFiniteControlState(s);assert.deepEqual(f.reopen().snapshot(),s);f.save('learning-retry');
},{count:12,maxCost:.8}));
await test('known diagnostic effects reconcile after result persistence failure without another attempt',()=>fixture(async f=>{
 await f.pairs(9);const t=f.options.finiteEvidence.pairs[9].query;f.setNow(t.windowStart);await f.d.plan(t);f.write(19,1);f.setNow(t.windowEnd);
 let fail=true;f.d.options.persist=s=>{if(fail&&s.records.at(-1).information?.observation){fail=false;throw Error('injected diagnostic result persistence');}fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(s));};
 await assert.rejects(f.d.acquireInformation(t.id),/injected diagnostic/);const q=f.d.records().at(-1),bytes=fs.readFileSync(f.d.artifactPath(q.information.operationId));assert.equal(f.d.finiteDiagnosticAllowance().spentQueries,1);
 f.reopen();await f.d.acquireInformation(t.id);f.d.closeUnexecuted(t.id,'reconciled');await f.goal(9);assert.equal(f.d.records().at(-1).decision.chosenModel,'s0');assert.equal(f.d.operations.get(q.information.operationId).attempts.length,1);assert.deepEqual(fs.readFileSync(f.d.artifactPath(q.information.operationId)),bytes);assert.deepEqual(f.reopen().snapshot(),f.d.snapshot());f.save('query-reconcile');
},{count:10}));
await test('unknown diagnostic result remains charged and cancellation never authorizes a business continuation',()=>fixture(async f=>{
 await f.pairs(9);const t=f.options.finiteEvidence.pairs[9].query;f.setNow(t.windowStart);await f.d.plan(t);f.write(19,1);f.setNow(t.windowEnd);
 const read=f.d.readArtifact.bind(f.d);f.d.readArtifact=()=>null;await assert.rejects(f.d.acquireInformation(t.id),/result unknown/);f.d.readArtifact=read;const q=f.d.records().at(-1);fs.unlinkSync(f.d.artifactPath(q.information.operationId));
 const s=f.d.snapshot();assert.deepEqual(f.reopen().snapshot(),s);await assert.rejects(f.d.acquireInformation(t.id),/result unknown/);assert.equal(f.d.operations.get(q.information.operationId).attempts.length,1);
 f.d.closeUnexecuted(t.id,'cancel requested');assert.equal(f.d.records().at(-1).observationApplied,undefined);const goal=f.options.finiteEvidence.pairs[9].goal;f.setNow(goal.windowStart);await assert.rejects(f.d.plan(goal),/previous observation/);
 assert.equal(f.d.finiteDiagnosticAllowance().spentQueries,1);assert.deepEqual(f.reopen().snapshot(),f.d.snapshot());f.save('unknown-query');
},{count:10}));
await test('recovery and independent scorer reject forged authority, forecasts and hypothetical value',()=>fixture(async f=>{
 await f.pairs(10);const s=f.d.snapshot();for(const mutate of [
 x=>evidence(x.records[18]).businessAuthorization.rule='model-epsilon.v1',
 x=>evidence(x.records[18]).businessAuthorization.candidateActivated=true,
 x=>evidence(x.records[18]).diagnostic.valuation.immediateBaselineNetIncrement=5,
 x=>evidence(x.records[18]).diagnostic.valuation.executedPolicyNetAdvantage=1,
 x=>x.records[19].decision.predictions.s0=.9,
 x=>evidence(x.records[18]).diagnostic.allowance.spentQueries=6
 ]){const bad=structuredClone(s);mutate(bad);assert.throws(()=>auditFileFiniteControlState(bad));fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(bad));assert.throws(f.reopen);}
 fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(s));assert.deepEqual(f.reopen().snapshot(),s);f.save('tamper-base');
},{count:10}));
await test('v4 states retain v4 decisions and cannot be relabelled as v5',()=>fixture(async f=>{
 await f.pairs(10);const s=f.d.snapshot();assert.equal(evidence(s.records[18]).businessAuthorization,undefined);assert.equal(s.records[19].decision.context.actionDistribution.preferred,'s1');
 assert.throws(()=>new FileChangeDomain({...f.options,finiteEvidence:{...f.options.finiteEvidence,version:'file-finite-policy.v5'}}),/incompatible file domain checkpoint/);assert.deepEqual(f.reopen().snapshot(),s);auditFileFiniteControlState(s);f.save('legacy-v4');
},{count:10,version:'file-finite-policy.v4'}));
await test('two-pair planning respects a smaller global query budget under separated authority',()=>fixture(async f=>{
 await f.pairs(12);const s=f.d.snapshot(),a=auditFileFiniteControlState(s);assert.equal(a.queries,10);assert.equal(a.diagnosticQueries,1);assert.equal(f.d.informationAllowance().remaining,0);
 for(const g of s.records.filter((_,i)=>i>=18&&i%2))assert.equal(g.decision.context.actionDistribution.preferred,'s0');assert.deepEqual(f.reopen().snapshot(),s);f.save('horizon-two');
},{count:12,horizon:2,globalLimit:10}));
await test('zero diagnostic budget cannot create a query, a reward, or a new forecast family',()=>fixture(async f=>{
 await f.pairs(12);const s=f.d.snapshot(),a=auditFileFiniteControlState(s);assert.equal(a.queries,9);assert.equal(a.diagnosticQueries,0);assert.equal(evidence(s.records[18]).diagnostic.reason,'diagnostic-budget-exhausted');assert.equal(s.finiteClaims.summary.rejectedAt,9);assert.deepEqual(f.reopen().snapshot(),s);f.save('zero-budget');
},{count:12,maxQueries:0,maxCost:0}));
const report={version:'file-diagnostic-authority-regression.v1',node:process.version,built:process.argv.includes('--dist'),before,results,readouts,passed:results.length>0&&results.every(r=>r.passed)};
if(arg('--report'))fs.writeFileSync(arg('--report'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({node:report.node,built:report.built,before,checks:results.length,passed:report.passed,failures:results.filter(r=>!r.passed)},null,2));if(!report.passed)process.exitCode=1;
