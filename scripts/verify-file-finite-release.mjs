// Run: node --import tsx scripts/verify-file-finite-release.mjs
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import assert from 'node:assert/strict';import crypto from 'node:crypto';import {spawnSync} from 'node:child_process';
import {createBaselinePolicy} from '../src/policy/policy-types.ts';
import {auditFileFiniteControlState} from './lib/file-finite-control-audit.mjs';
const api=await import(process.argv.includes('--dist')?'../dist/index.mjs':'../src/index.ts');
const results=[],arg=k=>{const i=process.argv.indexOf(k);return i<0?undefined:process.argv[i+1];};
const sourceRoot=path.resolve('benchmarks/proactive/evidence-upgrade/phase3-batch40/fixtures-source-v2/full');
const schedule=(prefix,start,count=2)=>Array.from({length:count},(_,i)=>{const at=start+6000*i,target={id:prefix+'-g'+i,windowStart:at+3000,windowEnd:at+4000,deadlineAt:at+5000};return {query:{id:prefix+'-q'+i,phase:'eval',purpose:'observation-only',windowStart:at,windowEnd:at+1000,deadlineAt:at+2000,evidencePlan:{context:'c',target}},goal:{...target,phase:'eval',informationAccess:'unavailable',evidenceFrom:{context:'c',taskId:prefix+'-q'+i}}};});
const inventory=()=>Object.fromEntries([0,1].map(i=>['s'+i,Buffer.from(JSON.stringify({schema:'config.v1',revision:0,value:42,unit:'ms'})).toString('base64')]));
async function fixture(fn){const root=fs.mkdtempSync(path.join(os.tmpdir(),'finite-release-'));let now=200000;try{
 const programs=['static','full'].map((mode,i)=>api.compileFileFiniteProgram({sourceRoot,policy:createBaselinePolicy(i?'candidate':'baseline',i+1),mode,createdAt:180000,validUntil:900000,newPriors:[.5,.5],perRun:{pairs:2,queries:2,tariff:6.6,forecastAlpha:.005}}));
 const options={root,programs,initialPolicyId:'baseline',limits:{runs:8,queries:16,tariff:52.8,forecastAlpha:.04},now:()=>now,actionDraw:()=>2**47};let c=new api.FileFiniteReleaseController(options);
 const f={root,options,programs,get c(){return c;},setNow:t=>now=t,clock:()=>now,reopen(){c=new api.FileFiniteReleaseController(options);return c;},save(name){const target=arg('--archive');if(!target)return;const dir=path.resolve(target,name);assert.ok(!fs.existsSync(dir));fs.cpSync(root,dir,{recursive:true});fs.writeFileSync(path.join(dir,'programs.json'),JSON.stringify(programs));},
  reserve(id,trial){return c.reserveRun({id,pairs:schedule(id,now),initial:inventory(),...(trial?{trial:{policyId:trial,suiteId:'independent-mechanism-test'}}:{})});},
  async execute(id){return c.withRun(id,async d=>{const pairs=d.snapshot().config.finiteEvidence.pairs;for(let i=0;i<pairs.length;i++){const {query:q,goal:g}=pairs[i];now=q.windowStart;await d.plan(q);for(const [task,good,revision]of [[q,i%2,2*i+1],[g,1-i%2,2*i+2]]){for(let j=0;j<2;j++)fs.writeFileSync(path.join(d.root,'input','s'+j+'.txt'),JSON.stringify({schema:'config.v1',revision,value:j===good?42:-1,unit:'ms'}));now=task.windowEnd;if(task===q){await d.acquireInformation(q.id);d.closeUnexecuted(q.id,'observation only');now=g.windowStart;await d.plan(g);}else{await d.execute(g.id,i%2?'ordinary':'prospective');d.settle(g.id);}}}return d.snapshot();});}
 };await fn(f);
}finally{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true});}}
async function check(name,fn){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.stack?.slice(0,1800)});}}
await check('candidate deployment and rollback change actual future queries and retain executed versions',()=>fixture(async f=>{
 f.reserve('first');const a=await f.execute('first');assert.equal(a.records[1].decision.policyVersion,'baseline');assert.equal(a.records[0].information.attempts,0);
 f.c.onDeploy(f.programs[1].policy);assert.deepEqual(f.c.deploymentState(),{id:'candidate',confirmed:true});f.setNow(240000);f.reserve('second');const b=await f.execute('second');assert.equal(b.records[1].decision.policyVersion,'candidate');assert.equal(b.records[0].information.attempts,1);assert.equal(b.records[1].verdict.goalAchieved,true);auditFileFiniteControlState(b);
 f.c.onDeploy(f.programs[0].policy);f.setNow(280000);f.reserve('third');const c=await f.execute('third');assert.equal(c.records[1].decision.policyVersion,'baseline');assert.equal(c.records[0].information.attempts,0);assert.deepEqual(await f.c.withRun('second',d=>d.snapshot()),b);const saved=f.c.snapshot();assert.deepEqual(f.reopen().snapshot(),saved);f.save('deployment-rollback');
}));
await check('operation ownership cannot be reissued after rollback or restart',()=>fixture(async f=>{
 const spec={id:'one',pairs:schedule('business',200000),initial:inventory()};f.c.reserveRun(spec);await f.execute('one');f.c.onDeploy(f.programs[1].policy);f.reopen();f.setNow(240000);assert.throws(()=>f.c.reserveRun({...spec,id:'two',pairs:schedule('business',240000)}),/identity/);assert.equal(f.c.snapshot().runs.length,1);
 const pairs=schedule('source',240000);pairs.forEach((p,i)=>{p.query.id='q'+i;p.goal.id='g'+i;p.query.evidencePlan.target.id=p.goal.id;p.goal.evidenceFrom.taskId=p.query.id;});assert.throws(()=>f.c.reserveRun({id:'source-replay',pairs,initial:inventory()}),/identity/);f.save('ownership');
}));
await check('trial execution is labelled and cannot change the active deployment',()=>fixture(async f=>{
 f.reserve('trial','candidate');const s=await f.execute('trial');assert.equal(s.records[1].decision.policyVersion,'candidate');assert.equal(s.config.finiteBinding.purpose,'trial');assert.equal(f.c.deploymentState().id,'baseline');assert.equal(s.operations.records.filter(o=>o.identity.occurrence==='verify-valid-config-v1').length,2);f.save('trial');
}));
await check('lost deployment acknowledgment blocks new work and same-version retry preserves one transition',()=>fixture(async f=>{
 let fail=true;f.options.persist=s=>{fs.writeFileSync(path.join(f.root,'release.json'),JSON.stringify(s));if(fail)throw Error('lost ack');};
 assert.throws(()=>f.c.onDeploy(f.programs[1].policy),/lost ack/);assert.deepEqual(f.c.deploymentState(),{id:'candidate',confirmed:false});assert.throws(()=>f.reserve('blocked'),/pending/);fail=false;f.c.onDeploy(f.programs[1].policy);assert.equal(f.c.snapshot().revisions.length,1);assert.equal(f.c.deploymentState().confirmed,true);f.reopen();assert.equal(f.c.deploymentState().id,'candidate');
}));
await check('lost reservation acknowledgment does not refund budgets or create a second reservation',()=>fixture(async f=>{
 const req={id:'reserved',pairs:schedule('reserved',200000),initial:inventory()};let fail=true;f.options.persist=s=>{fs.writeFileSync(path.join(f.root,'release.json'),JSON.stringify(s));if(fail)throw Error('reservation ack');};assert.throws(()=>f.c.reserveRun(req));await assert.rejects(f.c.withRun('reserved',()=>{}),/pending/);fail=false;f.c.reserveRun(req);assert.equal(f.c.snapshot().runs.length,1);f.reopen();assert.equal(f.c.reserveRun(req).id,'reserved');assert.equal(f.c.snapshot().runs.length,1);
}));
await check('rollback does not refund shared run query tariff or forecast-error reservations',()=>fixture(async f=>{
 for(let i=0;i<8;i++){f.setNow(200000+i*30000);f.c.onDeploy(f.programs[i%2].policy);f.reserve('reserved'+i);}f.setNow(500000);assert.throws(()=>f.reserve('ninth'),/checkpoint|budget/);assert.equal(f.c.snapshot().runs.length,8);f.reopen();assert.throws(()=>f.reserve('ninth'),/checkpoint|budget/);
}));
await check('whole callback lease prevents two owners from executing the same run',()=>fixture(async f=>{
 f.reserve('exclusive');await f.c.withRun('exclusive',async()=>{assert.throws(()=>f.reopen(),/lease/);await assert.rejects(f.c.withRun('exclusive',()=>{}),/lease/);assert.throws(()=>api.recoverAbandonedFileFiniteLease(f.root),/alive/);});f.reopen();assert.equal(f.c.deploymentState().confirmed,true);
}));
await check('dead process lease recovery preserves effects and permits read-only restoration',()=>fixture(async f=>{
 f.reserve('finished');const saved=await f.execute('finished');const child=spawnSync(process.execPath,['-e',"require('fs').writeFileSync(process.argv[1],JSON.stringify({pid:process.pid,owner:'crashed-child'}))",path.join(f.root,'release.lock')]);assert.equal(child.status,0);assert.throws(()=>f.reopen(),/lease/);api.recoverAbandonedFileFiniteLease(f.root);f.reopen();assert.deepEqual(await f.c.withRun('finished',d=>d.snapshot()),saved);
}));
await check('program semantic tampering fails even after its digest is recomputed',()=>fixture(async f=>{
 const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,x])=>[k,canonical(x)])):v;
 for(const mutate of [p=>p.fit.weights.reverse(),p=>p.source.eventIds.push(p.source.eventIds[0]),p=>p.source.tariffCost=0,p=>p.template.seed++,p=>p.template.finiteEvidence.world.models[0].prior=0,p=>p.template.finiteEvidence.tariffBudget=0,p=>p.template.finiteEvidence.forecastGuard.alpha=2]){const p=structuredClone(f.programs[1]);mutate(p);const {digest,...body}=p;p.digest=crypto.createHash('sha256').update(JSON.stringify(canonical(body))).digest('hex');assert.throws(()=>api.validateFileFiniteProgram(p));}
}));
await check('expired programs reject new tasks while completed facts remain recoverable',()=>fixture(async f=>{
 f.reserve('finished');const saved=await f.execute('finished');f.setNow(900001);assert.throws(()=>f.reserve('expired'),/validity/);assert.throws(()=>f.c.onDeploy(f.programs[1].policy),/validity/);f.reopen();assert.deepEqual(await f.c.withRun('finished',d=>d.snapshot()),saved);
}));
await check('missing initialized checkpoint cannot be converted into a new run even without an artifact',()=>fixture(async f=>{
 f.reserve('lost');let file;await f.c.withRun('lost',d=>{file=path.join(d.root,'state.json');assert.equal(d.snapshot().records.length,0);});assert.equal(f.c.snapshot().runs[0].initialized,true);fs.unlinkSync(file);f.reopen();let entered=false;await assert.rejects(f.c.withRun('lost',()=>{entered=true;}),/possible effects/);assert.equal(entered,false);assert.equal(f.c.snapshot().runs.length,1);
}));
await check('initialization persistence failure never enters the execution callback',()=>fixture(async f=>{
 f.reserve('initializing');let fail=true,entered=0;f.options.persist=s=>{if(fail&&s.runs[0]?.initialized)throw Error('initialization disk');fs.writeFileSync(path.join(f.root,'release.json'),JSON.stringify(s));};await assert.rejects(f.c.withRun('initializing',()=>entered++),/initialization disk/);assert.equal(entered,0);fail=false;f.reopen();await f.c.withRun('initializing',d=>{entered++;assert.equal(d.snapshot().operations.records.length,0);});assert.equal(entered,1);assert.equal(f.c.snapshot().runs.length,1);
}));
await check('query effect survives failed bookkeeping across controller restart and rollback',()=>fixture(async f=>{
 f.c.onDeploy(f.programs[1].policy);f.reserve('reconcile');let artifact,operationId,query;
 await assert.rejects(f.c.withRun('reconcile',async d=>{query=d.snapshot().config.finiteEvidence.pairs[0].query;await d.plan(query);for(let j=0;j<2;j++)fs.writeFileSync(path.join(d.root,'input','s'+j+'.txt'),JSON.stringify({schema:'config.v1',revision:1,value:j===0?42:-1,unit:'ms'}));f.setNow(query.windowEnd);let fail=true;d.options.persist=s=>{if(fail&&s.records[0]?.information?.observation){fail=false;throw Error('query result disk');}fs.writeFileSync(path.join(d.root,'state.json'),JSON.stringify(s));};try{await d.acquireInformation(query.id);}finally{operationId=d.records()[0].information.operationId;artifact=fs.readFileSync(d.artifactPath(operationId));}}),/query result disk/);
 f.reopen();f.c.onDeploy(f.programs[0].policy);await f.c.withRun('reconcile',async d=>{await d.acquireInformation(query.id);assert.equal(d.operations.get(operationId).attempts.length,1);assert.deepEqual(fs.readFileSync(d.artifactPath(operationId)),artifact);assert.equal(d.records()[0].decision.policyVersion,'candidate');});assert.equal(f.c.deploymentState().id,'baseline');f.save('effect-reconciliation');
}));
await check('recovery rejects a run moved across a deployment boundary',()=>fixture(async f=>{
 f.reserve('baseline-owned');f.c.onDeploy(f.programs[1].policy);const file=path.join(f.root,'release.json'),s=JSON.parse(fs.readFileSync(file));s.runs[0].releaseSequence=1;fs.writeFileSync(file,JSON.stringify(s));assert.throws(f.reopen,/deployed version/);
}));
await check('unknown query stays owned and charged after cancellation restart and policy rollback',()=>fixture(async f=>{
 f.c.onDeploy(f.programs[1].policy);f.reserve('unknown');let q,g,operationId;
 await f.c.withRun('unknown',async d=>{({query:q,goal:g}=d.snapshot().config.finiteEvidence.pairs[0]);await d.plan(q);for(let j=0;j<2;j++)fs.writeFileSync(path.join(d.root,'input','s'+j+'.txt'),JSON.stringify({schema:'config.v1',revision:1,value:j===0?42:-1,unit:'ms'}));f.setNow(q.windowEnd);const read=d.readArtifact.bind(d);d.readArtifact=()=>null;await assert.rejects(d.acquireInformation(q.id),/result unknown/);d.readArtifact=read;operationId=d.records()[0].information.operationId;fs.unlinkSync(d.artifactPath(operationId));d.closeUnexecuted(q.id,'cancel requested');});
 f.reopen();f.c.onDeploy(f.programs[0].policy);await f.c.withRun('unknown',async d=>{await assert.rejects(d.acquireInformation(q.id),/result unknown/);assert.equal(d.operations.get(operationId).attempts.length,1);f.setNow(g.windowStart);await assert.rejects(d.plan(g),/previous observation/);assert.equal(d.records()[0].decision.policyVersion,'candidate');});assert.equal(f.c.snapshot().runs.length,1);f.save('unknown-query');
}));
await check('PolicyEvolver independent gate drives the actual finite actuator and original versions',()=>fixture(async f=>{
 const realNow=Date.now;Date.now=f.clock;try{let evidence=null;const metric={id:'test-finite-tariff-mechanism.v1',unit:'test-tariff-credit',aggregation:'sum-per-fixed-suite',negativeValue:'verified goals minus declared tariff only; test does not claim process advantage'};
 const provider={metric,evaluate(candidate,baseline,phase){const comparison=evidence?{candidate:evidence.c.tariffNet,baseline:evidence.b.tariffNet,difference:evidence.c.tariffNet-evidence.b.tariffNet,minimum:0}:undefined;return {evidenceId:'test-finite-'+phase,phase,status:comparison?'accepted':'unidentifiable',candidateFingerprint:api.goalPolicyFingerprint(candidate),baselineFingerprint:api.goalPolicyFingerprint(baseline),metric,scope:'fixed-task-suite',evidenceDigest:'a'.repeat(64),reason:'test-only actuator integration from independently scored fixed local outcomes',window:{start:evidence?.start??0,end:evidence?.end??0},decisionIds:evidence?.ids??[],budgetVerified:!!evidence,...(comparison?{comparison}:{})};},revalidate(v,c,b){return JSON.stringify(v)===JSON.stringify(this.evaluate(c,b,v.phase));}};
 const e=new api.PolicyEvolver({goalEvidence:provider,...f.c.deploymentPorts()},f.programs[0].policy);await assert.rejects(e.deployPolicy(f.programs[1].policy),/unidentifiable/);assert.equal(f.c.deploymentState().id,'baseline');
 f.reserve('gate-base','baseline');const b=await f.execute('gate-base');f.setNow(240000);f.reserve('gate-candidate','candidate');const c=await f.execute('gate-candidate');evidence={b:auditFileFiniteControlState(b),c:auditFileFiniteControlState(c),start:b.records[0].decision.at,end:c.records.at(-1).observation.at,ids:[...b.records,...c.records].map(r=>r.decision.id)};
 await e.deployPolicy(f.programs[1].policy);assert.equal(e.getStatus().canary.status,'active');assert.deepEqual(f.c.deploymentState(),{id:'candidate',confirmed:true});f.setNow(280000);f.reserve('live');const live=await f.execute('live');assert.equal(live.records[1].decision.policyVersion,e.getCurrentPolicy().id);assert.equal(live.config.finiteBinding.purpose,'live');assert.equal(live.records[1].verdict.goalAchieved,true);f.save('evolver-actuator');
 }finally{Date.now=realNow;}
}));
const report={suite:'file-finite-release',results};if(arg('--report'))fs.writeFileSync(arg('--report'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(report,null,2));if(results.some(r=>!r.passed))process.exitCode=1;
