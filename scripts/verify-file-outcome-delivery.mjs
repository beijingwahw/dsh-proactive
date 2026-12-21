// Run: node --import tsx scripts/verify-file-outcome-delivery.mjs
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {finiteGoalFixture} from './lib/finite-goal-fixture.mjs';
import {digest} from './lib/finite-continuing-fixture.mjs';
const api=await import(process.argv.includes('--dist')?'../dist/index.mjs':'../src/index.ts');
const arg=k=>{const i=process.argv.indexOf(k);return i<0?undefined:process.argv[i+1];};
const root=path.resolve(arg('--fixtures')??'.verifier-tmp/file-delivery-'+Date.now());assert.ok(!fs.existsSync(root));fs.mkdirSync(root,{recursive:true});const results=[];
async function check(name,fn){if(arg('--filter')&&!name.includes(arg('--filter')))return;const dir=path.join(root,String(results.length));fs.mkdirSync(dir);try{await fn(dir);results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.stack?.slice(0,1800)});}}
function fixture(root,extra={}){let now=10000;fs.mkdirSync(path.join(root,'input'));for(const s of ['s0','s1'])fs.writeFileSync(path.join(root,'input',s+'.txt'),'before');const options={root,scopes:['s0','s1'],tenantId:'delivery-tenant',seed:17,mode:'full',now:()=>now,...extra};return {options,d:new api.FileChangeDomain(options),setNow:n=>now=n};}
async function task(f,i,{changed=true,settle=true}={}){const start=10000+2000*i;f.setNow(start);const r=await f.d.plan({id:'task-'+i,phase:'train',windowStart:start,windowEnd:start+1000,deadlineAt:start+1100});if(changed)fs.writeFileSync(path.join(f.options.root,'input',r.decision.chosenModel+'.txt'),'after-'+i);f.setNow(start+1000);await f.d.execute(r.task.id,i%2?'prospective':'ordinary');return settle?f.d.settle(r.task.id):r;}
await check('twelve original outcomes survive a ten-entry audit tail and restart',async root=>{
 const f=fixture(root);f.d.enableOutcomeDelivery?.();for(let i=0;i<12;i++)await task(f,i);
 const s=f.d.snapshot();assert.equal(s.decisions.sequence,12);assert.equal(s.decisions.records.length,10);assert.equal(s.decisions.policyOutbox.length,12,'trimmed audit records must not discard undelivered results');
 const reopened=new api.FileChangeDomain(f.options);assert.deepEqual(reopened.snapshot(),s);const events=reopened.pendingOutcomeDeliveries(99);assert.equal(events.length,12);assert.deepEqual(events.map(e=>e.sequence),Array.from({length:12},(_,i)=>i+1));
 assert.deepEqual(events.map(e=>e.decision),s.records.map(r=>r.decision));assert.ok(events.every(e=>e.evidenceKind==='tool-completed'));
 for(const e of events)reopened.acknowledgeOutcomeDelivery(e);assert.equal(reopened.pendingOutcomeDeliveries().length,0);assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),reopened.snapshot());
});
await check('legacy recovery remains byte-stable and opt-in never invents trimmed history',async root=>{
 const f=fixture(root);for(let i=0;i<12;i++)await task(f,i);const file=path.join(root,'state.json'),bytes=fs.readFileSync(file),old=f.d.snapshot();
 assert.equal(old.outcomeDelivery,undefined);assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),old);assert.deepEqual(fs.readFileSync(file),bytes);
 assert.throws(()=>f.d.pendingOutcomeDeliveries(),/not enabled/);f.d.enableOutcomeDelivery();assert.equal(f.d.snapshot().outcomeDelivery.fromSequence,12);assert.equal(f.d.pendingOutcomeDeliveries().length,0);
 await task(f,12);assert.deepEqual(f.d.pendingOutcomeDeliveries().map(r=>r.sequence),[13]);assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),f.d.snapshot());
});
await check('tool completion with a failed goal stays operational evidence',async root=>{
 const f=fixture(root);f.d.enableOutcomeDelivery();const r=await task(f,0,{changed:false}),[event]=f.d.pendingOutcomeDeliveries();
 assert.equal(r.verdict.goalAchieved,false);assert.ok(r.verdict.netValue<0);assert.equal(event.evidenceKind,'tool-completed');assert.equal(event.outcome,1);assert.equal(event.decision.predictions[event.chosenModel],r.decision.predictions[r.decision.chosenModel]);
 assert.equal(f.d.learner.events()[0].success,false);assert.equal(f.d.operations.get(r.operationId).state,'tool-completed');
});
await check('acknowledgement binds the complete original event and ordered cursor',async root=>{
 const f=fixture(root);f.d.enableOutcomeDelivery();await task(f,0);await task(f,1);const events=f.d.pendingOutcomeDeliveries();
 assert.throws(()=>f.d.acknowledgeOutcomeDelivery(events[1]),/first pending/);const forged=structuredClone(events[0]);forged.decision.policyVersion='current-policy';assert.throws(()=>f.d.acknowledgeOutcomeDelivery(forged),/original outcome/);
 f.d.acknowledgeOutcomeDelivery(events[0]);const once=f.d.snapshot();f.d.acknowledgeOutcomeDelivery(events[0]);assert.deepEqual(f.d.snapshot(),once);assert.throws(()=>f.d.acknowledgeOutcomeDelivery(forged),/identity conflict/);
 f.d.acknowledgeOutcomeDelivery(events[1]);assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),f.d.snapshot());
});
await check('pre-write and post-write acknowledgement failures preserve recoverable delivery',async root=>{
 let mode='ok';const file=path.join(root,'state.json'),f=fixture(root,{persist:s=>{const ack=s.outcomeDelivery?.acknowledged.length??0;if(mode==='before'&&ack)throw Error('before commit');fs.writeFileSync(file,JSON.stringify(s));if(mode==='after'&&ack)throw Error('after commit');}});
 f.d.enableOutcomeDelivery();await task(f,0);const event=f.d.pendingOutcomeDeliveries()[0];mode='before';assert.throws(()=>f.d.acknowledgeOutcomeDelivery(event),/before commit/);
 assert.equal(f.d.snapshot().decisions.policyOutbox.length,1);assert.equal(JSON.parse(fs.readFileSync(file)).decisions.policyOutbox.length,1);mode='ok';f.d=new api.FileChangeDomain(f.options);
 mode='after';assert.throws(()=>f.d.acknowledgeOutcomeDelivery(event),/after commit/);assert.equal(f.d.snapshot().decisions.policyOutbox.length,1);assert.equal(JSON.parse(fs.readFileSync(file)).decisions.policyOutbox.length,0);
 mode='ok';f.d=new api.FileChangeDomain(f.options);assert.equal(f.d.pendingOutcomeDeliveries().length,0);f.d.acknowledgeOutcomeDelivery(event);assert.equal(f.d.snapshot().outcomeDelivery.acknowledged.length,1);
});
await check('recovery rejects missing queue events and changed original predictions',async root=>{
 const f=fixture(root);f.d.enableOutcomeDelivery();await task(f,0);const file=path.join(root,'state.json'),original=f.d.snapshot();
 const variants=[s=>s.decisions.policyOutbox.pop(),s=>s.outcomeDelivery.fromSequence++,s=>{s.decisions.policyOutbox[0].decision.predictions.s0=.123;},s=>{s.decisions.policyOutbox[0].evidenceKind='capability-failure';s.decisions.policyOutbox[0].outcome=0;},s=>{s.decisions.policyOutbox[0].costs.actionMs+=123;s.decisions.records[0].costs.actionMs+=123;}];
 for(const change of variants){const s=structuredClone(original);change(s);fs.writeFileSync(file,JSON.stringify(s));assert.throws(()=>new api.FileChangeDomain(f.options));}fs.writeFileSync(file,JSON.stringify(original));assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),original);
});
await check('unknown result later resolves under the same decision without replaying the action',async root=>{
 const f=fixture(root,{objective:'valid-config',forecast:'task-window',resultQueryLimit:2});f.d.enableOutcomeDelivery();const r=await f.d.plan({id:'late',phase:'eval',windowStart:10000,windowEnd:11000,deadlineAt:12000});
 for(const s of ['s0','s1'])fs.writeFileSync(path.join(root,'input',s+'.txt'),JSON.stringify({schema:'config.v1',revision:1,value:42,unit:'ms'}));
 const originalInvoke=f.d.gateway.invoke.bind(f.d.gateway);f.d.gateway.invoke=(req,fn)=>originalInvoke(req,async()=>{await fn();throw Error('lost tool reply');});f.setNow(11000);await f.d.execute('late');
 const file=f.d.artifactPath(r.operationId),artifact=fs.readFileSync(file);fs.unlinkSync(file);f.d.settle('late');const first=f.d.pendingOutcomeDeliveries()[0];assert.equal(first.evidenceKind,'outcome-unknown');assert.equal(first.outcome,null);f.d.acknowledgeOutcomeDelivery(first);
 fs.writeFileSync(file,artifact);f.d=new api.FileChangeDomain(f.options);f.setNow(11500);const resolved=f.d.reconcileResult('late','query-1');assert.equal(resolved.verdict.goalAchieved,true);
 const [event]=f.d.pendingOutcomeDeliveries();assert.equal(event.sequence,first.sequence+1);assert.equal(event.evidenceKind,'tool-completed');assert.deepEqual(event.decision,first.decision);assert.equal(f.d.operations.get(r.operationId).attempts.length,1);
 f.d.acknowledgeOutcomeDelivery(event);f.d.reconcileResult('late','query-1');assert.equal(f.d.pendingOutcomeDeliveries().length,0);assert.deepEqual(new api.FileChangeDomain(f.options).snapshot(),f.d.snapshot());
});
function releaseOptions(f,extra={}){return {root:path.join(f.root,'release'),programs:Object.values(f.programs),initialPolicyId:'baseline',limits:f.c.snapshot().limits,now:()=>260000,outcomeDelivery:'policy-outbox.v1',...extra};}
async function liveRun(f,onReady){
 let now=260000;const options=releaseOptions(f,{now:()=>now,actionDraw:()=>2**47}),c=new api.FileFiniteReleaseController(options);if(onReady)await onReady(c);else c.onDeploy(f.programs.candidate.policy);
 const spec=structuredClone(f.plan.runs[0]);spec.id='delivery-live';delete spec.role;delete spec.expected;
 for(const [i,p]of spec.pairs.entries()){const at=280000+6000*i;p.query.id='live-q'+i;p.goal.id='live-g'+i;Object.assign(p.query,{windowStart:at,windowEnd:at+1000,deadlineAt:at+2000});Object.assign(p.goal,{windowStart:at+3000,windowEnd:at+4000,deadlineAt:at+5000});p.query.evidencePlan.target={id:p.goal.id,windowStart:p.goal.windowStart,windowEnd:p.goal.windowEnd,deadlineAt:p.goal.deadlineAt};p.goal.evidenceFrom.taskId=p.query.id;}
 c.reserveRun(spec);await c.withRun(spec.id,async d=>{for(const [i,p]of spec.pairs.entries())for(const [stage,t]of [p.query,p.goal].entries()){now=t.windowStart;await d.plan(t);for(let j=0;j<2;j++)fs.writeFileSync(path.join(d.root,'input','s'+j+'.txt'),JSON.stringify({schema:'config.v1',revision:2*i+stage+1,value:j===i?42:-1,unit:'ms'}));now=t.windowEnd;if(stage){await d.execute(t.id);d.settle(t.id);}else{await d.acquireInformation(t.id);d.closeUnexecuted(t.id,'observation only');}}});return {c,options,spec,setNow:n=>now=n};
}
await check('release consumer can change deployment and late events retain the executed version',async root=>{
 const f=await finiteGoalFixture(api,root),live=await liveRun(f),events=await live.c.withRun(live.spec.id,d=>d.pendingOutcomeDeliveries()),seen=new Map(),consumerFile=path.join(root,'consumer.json');
 assert.equal(events.length,8);let fail=true;
 const consumer=(event,binding)=>{assert.equal(binding.purpose,'live');assert.equal(binding.policyId,'candidate');assert.equal(event.decision.policyVersion,event.taskType==='file-observation-choice'?'candidate/finite-query.v1':'candidate');
  const id=binding.runId+'/'+event.sequence;seen.set(id,event);fs.writeFileSync(consumerFile,JSON.stringify([...seen]));if(fail){fail=false;throw Error('consumer committed then lost acknowledgement');}live.c.onDeploy(f.programs.baseline.policy);};
 await assert.rejects(()=>live.c.drainRunOutcomes(live.spec.id,consumer),/consumer committed/);assert.equal((await live.c.withRun(live.spec.id,d=>d.pendingOutcomeDeliveries())).length,8);
 live.c=new api.FileFiniteReleaseController(live.options);assert.equal(await live.c.drainRunOutcomes(live.spec.id,consumer,3),3);assert.equal(live.c.deploymentState().id,'baseline');
 assert.equal(await live.c.drainRunOutcomes(live.spec.id,consumer,99),5);assert.equal(seen.size,8);assert.equal(await live.c.drainRunOutcomes(live.spec.id,consumer),0);
 assert.equal(JSON.parse(fs.readFileSync(consumerFile)).length,8);assert.equal(new api.FileFiniteReleaseController(live.options).snapshot().activeId,'baseline');
 fs.writeFileSync(path.join(root,'delivery-recovery-options.json'),JSON.stringify({options:live.options,runId:live.spec.id}));
});
await check('successor compilation waits for durable delivery and keeps its source anchor valid',async root=>{
 const f=await finiteGoalFixture(api,root),live=await liveRun(f),sourceRoot=path.join(root,'release','run-'+digest(live.spec.id));
 const input={sourceRoot,sourceRun:{releaseRoot:path.join(root,'release'),program:f.programs.candidate},policy:{...f.programs.candidate.policy,id:'delivery-successor'},mode:'full',createdAt:310000,validUntil:800000,newPriors:f.programs.candidate.fit.weights,perRun:{pairs:2,queries:2,tariff:6.6,forecastAlpha:.005}};
 assert.throws(()=>api.compileFileFiniteProgram(input),/deliveries must be acknowledged/);
 const journal=path.join(root,'delivered.json'),seen=[];await live.c.drainRunOutcomes(live.spec.id,(event,binding)=>{seen.push({event,binding});fs.writeFileSync(journal,JSON.stringify(seen));});
 const p=api.compileFileFiniteProgram(input);live.setNow(310000);live.c.appendProgram(p);const bytes=fs.readFileSync(path.join(sourceRoot,'state.json'));assert.equal(await live.c.drainRunOutcomes(live.spec.id,()=>{throw Error('unexpected replay');}),0);assert.deepEqual(fs.readFileSync(path.join(sourceRoot,'state.json')),bytes);api.validateFileFiniteProgram(p);
 assert.equal(live.c.snapshot().additions.length,1);assert.equal(new api.FileFiniteReleaseController(live.options).snapshot().additions.length,1);
 fs.writeFileSync(path.join(root,'delivery-recovery-options.json'),JSON.stringify({options:live.options,runId:live.spec.id}));
});
await check('async consumer cannot acknowledge queued operational results',async root=>{
 const f=await finiteGoalFixture(api,root),live=await liveRun(f);await assert.rejects(()=>live.c.drainRunOutcomes(live.spec.id,async()=>{}),/synchronously/);assert.equal((await live.c.withRun(live.spec.id,d=>d.pendingOutcomeDeliveries())).length,8);
 fs.writeFileSync(path.join(root,'delivery-recovery-options.json'),JSON.stringify({options:live.options,runId:live.spec.id}));
});
await check('actual goal-gated canary receives only the executed business version and survives consumer replay',async root=>{
 const f=await finiteGoalFixture(api,root),clock=Date.now;let now=260000,e,config;Date.now=()=>now;
 try{
  const live=await liveRun(f,async c=>{config={requireOutcomeProvenance:true,goalEvidence:f.provider,...c.deploymentPorts(),persistPath:path.join(root,'evolver.json'),canaryMinSamples:1,canaryPromoteSamples:1};e=new api.PolicyEvolver(config,f.programs.baseline.policy);await e.deployPolicy(f.programs.candidate.policy);});now=310000;
  let fail=true;const delivered=[];const consumer=(event,binding)=>{assert.equal(binding.purpose,'live');e.reportDecisionOutcome(event);delivered.push(event);if(fail&&event.taskType==='verified-file-change'&&event.outcome===1){fail=false;throw Error('consumer commit acknowledgement lost');}};
  await assert.rejects(()=>live.c.drainRunOutcomes(live.spec.id,consumer),/acknowledgement lost/);assert.equal(e.getStatus().canary.samples,1);
  e=new api.PolicyEvolver(config,f.programs.baseline.policy);assert.equal(e.getStatus().canary.samples,1);assert.equal(await live.c.drainRunOutcomes(live.spec.id,consumer),5);
  assert.equal(e.getStatus().canary.samples,2);assert.equal(e.getStatus().canary.status,'active');assert.equal(e.getStatus().stablePolicy.id,'baseline');assert.equal(live.c.deploymentState().id,'candidate');
  assert.equal(delivered.filter(r=>r.taskType==='file-observation-choice').length,2);assert.equal(delivered.filter(r=>r.evidenceKind==='not-executed').length,4);
  fs.writeFileSync(path.join(root,'delivery-recovery-options.json'),JSON.stringify({options:live.options,runId:live.spec.id}));
 }finally{Date.now=clock;}
});
const report={results,passed:results.every(r=>r.passed)};if(arg('--report'))fs.writeFileSync(arg('--report'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(report));if(!report.passed)process.exitCode=1;
