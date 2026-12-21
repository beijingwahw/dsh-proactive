// Run: node --import tsx scripts/verify-file-finite-policy.mjs
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import assert from 'node:assert/strict';
import {auditFileFinitePolicyFixture} from './lib/file-finite-policy-audit.mjs';
const {FileChangeDomain}=await import(process.argv.includes('--dist')?'../dist/index.mjs':'../src/index.ts'),results=[];
const archiveIndex=process.argv.indexOf('--archive'),archive=archiveIndex<0?null:process.argv[archiveIndex+1];
const world=()=>({version:'file-finite-evidence-world.v1',scopes:['s0','s1'],assumptions:['independent-pairs-given-model-and-context','all-scopes-revised','on-time-valid-manifest','query-does-not-alter-target','selection-uses-only-recorded-history-and-acquired-query'],models:[
 {id:'m0',prior:.5,contexts:{c:[{query:[false,true],goal:[false,true],probability:.5},{query:[true,false],goal:[true,false],probability:.5}]}},
 {id:'m1',prior:.5,contexts:{c:[{query:[false,true],goal:[true,false],probability:.5},{query:[true,false],goal:[false,true],probability:.5}]}}]});
const pairs=(count=2)=>Array.from({length:count},(_,i)=>{const n=10000+6000*i,target={id:'g'+i,windowStart:n+3000,windowEnd:n+4000,deadlineAt:n+5000};return {
 query:{id:'q'+i,phase:'eval',purpose:'observation-only',windowStart:n,windowEnd:n+1000,deadlineAt:n+2000,evidencePlan:{context:'c',target}},
 goal:{...target,phase:'eval',informationAccess:'unavailable',evidenceFrom:{context:'c',taskId:'q'+i}}};});
async function test(name,fn){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.stack?.slice(0,2000)??e.message});}}
async function fixture(work,patch={}){const root=fs.mkdtempSync(path.join(os.tmpdir(),'finite-policy-'));let now=10000;fs.mkdirSync(path.join(root,'input'));
 const write=(revision,good)=>{for(let i=0;i<2;i++)fs.writeFileSync(path.join(root,'input','s'+i+'.txt'),JSON.stringify({schema:'config.v1',revision,value:i===good?42:-1,unit:'ms'}));};write(0,0);
 const options={root,tenantId:'finite-policy-fixture',scopes:['s0','s1'],seed:17,mode:'full',objective:'valid-config',forecast:'task-window',information:'value',informationBudget:2,
  observationLearning:'verified-query-closure.v1',evidencePersistence:{version:'acquired-transition.v1',maxLagMs:3000,minimumPairs:1},actionSampling:'epsilon-uniform-48.v1',
  actionEntropy:{method:'host-uniform-48.v1',sourceId:'deterministic-regression-not-performance',draw:()=>2**47},now:()=>now,
  finiteEvidence:{version:'file-finite-policy.v1',world:world(),pairs:pairs(),horizon:2,tariffBudget:6.6,maxNodes:20000},...patch};
 let d=new FileChangeDomain(options);const f={root,options,write,get d(){return d;},reopen(){d=new FileChangeDomain(options);return d;},setNow(n){now=n;},
 save(name){if(archive){const dir=path.resolve(archive,name);assert.ok(!fs.existsSync(dir),'immutable fixture archive already exists');fs.cpSync(root,dir,{recursive:true});}},
 async query(i,{unchanged=false}={}){const p=options.finiteEvidence.pairs[i];now=p.query.windowStart;await d.plan(p.query);if(!unchanged)write(i*2+1,i%2);now=p.query.windowEnd;await d.acquireInformation(p.query.id);d.closeUnexecuted(p.query.id,'finite policy fixture');return d.snapshot().records.at(-1);},
 async goal(i,{unchanged=false,inverse=false}={}){const p=options.finiteEvidence.pairs[i];now=p.goal.windowStart;await d.plan(p.goal);if(!unchanged)write(i*2+2,inverse?1-i%2:i%2);now=p.goal.windowEnd;await d.execute(p.goal.id);d.settle(p.goal.id);return d.snapshot().records.at(-1);}};
 try{await work(f);}finally{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true});}
}
await test('two-pair learned query value changes actual acquisition and verified goal bytes',()=>fixture(async f=>{
 const q=await f.query(0);assert.equal(q.information.decision.chosenModel,'inspect:s0','long-horizon policy was not executed');
 const receipt=q.decision.context.finiteEvidence;assert.equal(receipt.version,'file-finite-policy-receipt.v1');assert.equal(receipt.modelCursor.events,0);
 assert.ok(Math.abs(receipt.plan.choices['inspect:s0'].increment-3.925)<1e-10);assert.deepEqual(receipt.goalUnconditional.goal,{s0:.5,s1:.5});
 const g=await f.goal(0);assert.equal(g.verdict.goalAchieved,true);assert.deepEqual(g.decision.predictions,{s0:.5,s1:.5});
 assert.deepEqual(f.d.snapshot().finiteEvidence.model.weights,[1,0]);assert.deepEqual(f.d.snapshot().records[0],q);
 await f.query(1);const next=await f.goal(1);assert.deepEqual(next.decision.predictions,{s0:0,s1:1});assert.equal(next.decision.chosenModel,'s1');assert.equal(next.verdict.goalAchieved,true);
 assert.equal(f.d.snapshot().finiteEvidence.model.events.length,2);assert.equal(f.d.informationAllowance().spent,2);
 assert.ok(Math.abs(f.d.snapshot().finiteEvidence.tariffSpent-5.6)<1e-12);
 f.save('full');
}));
await test('frozen/reset/static and one-pair controls cannot book the full policy learning value',async()=>{
 for(const mode of ['frozen','reset','static'])await fixture(async f=>{for(let i=0;i<2;i++){const q=await f.query(i);assert.equal(q.information.decision.chosenModel,'none');await f.goal(i);}
  const s=f.d.snapshot();assert.equal(s.records.filter(r=>r.verdict.goalAchieved).length,1);assert.equal(s.finiteEvidence.model.events.length,2);assert.equal(f.d.informationAllowance().spent,0);assert.deepEqual(f.reopen().snapshot(),s);f.save(mode);
 },{mode});
 await fixture(async f=>{const q=await f.query(0);assert.equal(q.information.decision.chosenModel,'none');assert.ok(Math.abs(q.decision.context.finiteEvidence.plan.choices['inspect:s0'].increment+.4)<1e-10);},{finiteEvidence:{version:'file-finite-policy.v1',world:world(),pairs:pairs(),horizon:1,tariffBudget:6.6,maxNodes:20000}});
});
await test('query closure, final receipt and applied model survive restart and duplicate settlement',()=>fixture(async f=>{
 await f.query(0);const q=f.d.snapshot();assert.ok(q.finiteEvidence);assert.equal(q.finiteEvidence.model.events.length,0);assert.deepEqual(f.reopen().snapshot(),q);
 await f.goal(0);const s=f.d.snapshot();assert.deepEqual(f.reopen().snapshot(),s);f.d.settle('g0');assert.deepEqual(f.d.snapshot(),s);
 const event=s.finiteEvidence.model.events[0];assert.equal(event.sourceDecisionId,s.records[0].information.decision.id);assert.equal(event.targetDecisionId,s.records[1].decision.id);assert.equal(event.goal.behaviorProbability,s.records[1].decision.behaviorProbabilities.s0);
 for(const mutate of [x=>x.finiteEvidence.model.weights=[.5,.5],x=>x.finiteEvidence.tariffSpent=0,x=>x.records[0].decision.context.finiteEvidence.goalUnconditional.goal.s0=.8,x=>x.records[1].decision.predictions.s0=.8]){
  const bad=structuredClone(s);mutate(bad);fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(bad));assert.throws(()=>f.reopen());
 }fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(s));assert.deepEqual(f.reopen().snapshot(),s);
}));
await test('goal bookkeeping failure rolls back model state but retains the confirmed effect',()=>fixture(async f=>{
 await f.query(0);const before=f.d.snapshot().finiteEvidence;assert.ok(before);const original=f.d.goals.recordSubtaskOutcome.bind(f.d.goals);f.d.goals.recordSubtaskOutcome=()=>{throw Error('injected goal bookkeeping failure');};
 await assert.rejects(f.goal(0),/injected/);assert.deepEqual(f.d.snapshot().finiteEvidence,before);const r=f.d.snapshot().records.at(-1);assert.equal(r.applied,false);assert.equal(r.verdict.goalAchieved,true);assert.equal(f.d.operations.get(r.operationId).attempts.length,1);
 f.d.goals.recordSubtaskOutcome=original;f.d.settle('g0');assert.equal(f.d.snapshot().finiteEvidence.model.events.length,1);assert.equal(f.d.operations.get(r.operationId).attempts.length,1);assert.deepEqual(f.reopen().snapshot(),f.d.snapshot());
}));
await test('checkpoint write failure retains live facts and replays exactly once from the last durable result',()=>fixture(async f=>{
 await f.query(0);assert.ok(f.d.snapshot().finiteEvidence);let failed=false;
 f.d.options.persist=s=>{if(s.finiteEvidence.model.events.length&&!failed){failed=true;throw Error('injected finite checkpoint failure');}fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(s));};
 await assert.rejects(f.goal(0),/injected/);const live=f.d.snapshot();assert.equal(live.records[1].applied,true);assert.equal(live.finiteEvidence.model.events.length,1);
 const recovered=f.reopen();assert.equal(recovered.snapshot().finiteEvidence.model.events.length,0);recovered.settle('g0');const after=recovered.snapshot();
 // Only the timestamps of the retried goal bookkeeping can change. Model,
 // audit, costs, decisions and actual execution facts must be byte-for-byte equal.
 const goal=after.goals.find(g=>g.id===live.records[1].goalId),prior=live.goals.find(g=>g.id===goal.id);
 for(const key of ['lastProgressAt','updatedAt']){assert.ok(goal[key]>=prior[key]);goal[key]=prior[key];}
 assert.deepEqual(after,live);assert.equal(recovered.operations.get(live.records[1].operationId).attempts.length,1);
}));
await test('violated all-revised assumptions exclude model feedback without erasing the real failed goal',()=>fixture(async f=>{
 await f.query(0);const g=await f.goal(0,{unchanged:true});assert.equal(g.verdict.goalAchieved,false);const s=f.d.snapshot();assert.ok(s.finiteEvidence);assert.equal(s.finiteEvidence.model.events.length,0);
 assert.equal(s.finiteEvidence.completed.length,1);assert.match(s.finiteEvidence.unavailable,/all-revised/);assert.equal(s.operations.records.find(o=>o.id===g.operationId).attempts.length,1);
 assert.deepEqual(f.reopen().snapshot(),s);const next=await f.query(1);assert.equal(next.information.decision.chosenModel,'none');assert.equal(next.decision.context.finiteEvidence.status,'unavailable');
}));
await test('future task bindings, exhausted query allowance and compute-limit fallback are explicit',async()=>{
 await fixture(async f=>{const task=structuredClone(f.options.finiteEvidence.pairs[0].query);task.evidencePlan.context='other';await assert.rejects(f.d.plan(task),/finite/);assert.equal(f.d.snapshot().records.length,0);});
 await fixture(async f=>{const q=await f.query(0);assert.equal(q.information.decision.chosenModel,'none');assert.equal(q.decision.context.finiteEvidence.plan.status,'computation-limit');},{finiteEvidence:{version:'file-finite-policy.v1',world:world(),pairs:pairs(),horizon:2,tariffBudget:6.6,maxNodes:1}});
 await fixture(async f=>{const q=await f.query(0);assert.equal(q.information.decision.chosenModel,'none');assert.equal(q.decision.context.finiteEvidence.planInput.queryBudget,0);},{informationBudget:0});
});
await test('an unchanged acquired query cannot condition the target even after the relation was learned',()=>fixture(async f=>{
 await f.query(0);await f.goal(0);await f.query(1,{unchanged:true});const g=await f.goal(1);
 assert.deepEqual(g.decision.predictions,{s0:.5,s1:.5});assert.equal(g.decision.context.finiteSource.forecastStatus,'outside-query-assumptions');
 const s=f.d.snapshot();assert.equal(s.finiteEvidence.model.events.length,1);assert.match(s.finiteEvidence.unavailable,/all-revised/);assert.deepEqual(f.reopen().snapshot(),s);
}));
await test('unsupported activation, old projection and shuffled combinations fail explicitly',()=>fixture(async f=>{
 assert.throws(()=>f.d.evidenceReplayProjector(),/finite/);assert.throws(()=>f.d.describeInformationPolicy('always'),/finite/);
 assert.throws(()=>f.d.activateInformationPolicy({id:'changed',information:'always',expectedPreviousId:f.d.currentInformationPolicy().id}),/finite/);
 const original=f.d.currentInformationPolicy();for(const patch of [{mode:'frozen'},{informationBudget:0}]){
  const changed=new FileChangeDomain({...f.options,...patch}).currentInformationPolicy();assert.notEqual(changed.id,original.id);assert.notEqual(changed.definitionHash,original.definitionHash);
 }
 for(const patch of [{mode:'shuffled',feedbackAblation:'observed-scope-permutation.v1'},{trainingInformation:'always'},{resultQueryLimit:1},{information:'always'}])assert.throws(()=>new FileChangeDomain({...f.options,...patch}),/finite/);
}));
await test('independent scoring rejects altered forecasts, model values, result claims, costs and propensities',()=>fixture(async f=>{
 for(let i=0;i<2;i++){await f.query(i);await f.goal(i);}const source=f.d.snapshot(),score=auditFileFinitePolicyFixture(source);assert.equal(score.goals,2);assert.equal(score.originalGoalBrier,.125);
 for(const mutate of [s=>s.records[0].decision.context.finiteEvidence.plan.choices.none.value++,s=>s.records[0].information.decision.predictions['inspect:s0']=.9,
  s=>s.records[1].decision.predictions.s0=.9,s=>s.records[1].decision.behaviorProbabilities=null,s=>s.records[1].verdict.goalAchieved=false,
  s=>s.records[1].verdict.netValue=100,s=>s.records[1].verdict.costs.total=0,s=>s.finiteEvidence.model.weights=[.5,.5],s=>s.finiteEvidence.model.events[0].goal.outcome=false]){
  const changed=structuredClone(source);mutate(changed);assert.throws(()=>auditFileFinitePolicyFixture(changed));
 }
}));
await test('a clipped legacy learning log and the finite event cursor both recover after 32 real pairs',()=>fixture(async f=>{
 for(let i=0;i<32;i++){await f.query(i);await f.goal(i);}
 const s=f.d.snapshot();assert.equal(s.records.length,64);assert.equal(s.finiteEvidence.model.events.length,32);assert.equal(s.finiteEvidence.completed.length,32);
 assert.equal(s.records.filter(r=>r.verdict.goalAchieved).length,16);assert.deepEqual(s.finiteEvidence.model.weights,[.5,.5]);
 assert.deepEqual(f.reopen().snapshot(),s);f.save('bounded-log');
},{informationBudget:0,finiteEvidence:{version:'file-finite-policy.v1',world:world(),pairs:pairs(32),horizon:1,tariffBudget:105.6,maxNodes:20000}}));
const report={suite:'file-finite-policy',classification:'deterministic fault and mechanism regressions, not independently randomized performance evidence',results},i=process.argv.indexOf('--report');if(i>=0)fs.writeFileSync(process.argv[i+1],JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));if(results.some(r=>!r.passed))process.exitCode=1;
