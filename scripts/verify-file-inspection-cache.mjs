// Run: node --import tsx scripts/verify-file-inspection-cache.mjs
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
const api=await import(process.argv.includes('--dist')?'../dist/index.mjs':'../src/index.ts');
const arg=k=>{const i=process.argv.indexOf(k);return i<0?undefined:process.argv[i+1];},root=path.resolve(arg('--fixtures')??'.verifier-tmp/inspection-cache-'+Date.now());
assert.ok(!fs.existsSync(root));fs.mkdirSync(root,{recursive:true});const results=[];
const config=(patch={})=>({version:'file-inspection-cache.v1',mode:'reuse',maxEntries:4,maxAgeMs:30000,...patch});
const payload=(revision,value)=>JSON.stringify({schema:'config.v1',revision,value,unit:'ms'});
function fixture(root,patch={}){
 fs.mkdirSync(path.join(root,'input'));let now=10000;const write=(revision,value)=>{fs.writeFileSync(path.join(root,'input/s0.txt'),payload(revision,value));fs.writeFileSync(path.join(root,'input/s1.txt'),payload(revision,value>=0?-2:42));};write(0,-2);
 const options={root,tenantId:'cache-tenant',scopes:['s0','s1'],seed:17,mode:'frozen',objective:'valid-config',forecast:'task-window',information:'always',actionSampling:'epsilon-uniform-48.v1',actionEntropy:{method:'host-uniform-48.v1',sourceId:'cache-fixture',draw:()=>2**47},inspectionCache:config(),now:()=>now,...patch};
 let d=new api.FileChangeDomain(options);const task=i=>({id:'t'+i,phase:'eval',windowStart:10000+i*3000,windowEnd:11000+i*3000,deadlineAt:12000+i*3000});
 return {root,options,write,task,get d(){return d;},setNow:n=>now=n,reopen(){d=new api.FileChangeDomain(options);return d;},async prepare(i,revision,value){const t=task(i);now=t.windowStart;await d.plan(t);write(revision,value);now=t.windowEnd;return t;},async finish(i){await d.acquireInformation('t'+i);await d.execute('t'+i);d.settle('t'+i);return d.snapshot().records.at(-1);},async run(i,revision,value){await this.prepare(i,revision,value);return this.finish(i);}};
}
const world=()=>({version:'file-finite-evidence-world.v1',scopes:['s0','s1'],assumptions:['independent-pairs-given-model-and-context','all-scopes-revised','on-time-valid-manifest','query-does-not-alter-target','selection-uses-only-recorded-history-and-acquired-query'],models:[{id:'m',prior:1,contexts:Object.fromEntries(['c','later'].map(c=>[c,[{query:[false,true],goal:[false,true],probability:.5},{query:[true,false],goal:[true,false],probability:.5}]]))}]});
const profile=(queryCPU=0)=>({version:'file-finite-process-cost.v1',id:'runtime-profile',revision:1,tenantId:'cost-fixture',fittedAt:1000,validUntil:200000,
  source:{kind:'host-estimate',evidenceIds:['synthetic-cost-contract']},scope:'pair-processing-excluding-domain-tariff',rates:{cpuMs:.001,wallMs:.0001},
  contexts:Object.fromEntries(['c','later'].map(c=>[c,Object.fromEntries(['none','inspect:s0','inspect:s1'].map(k=>[k,{cpuMs:k==='none'||c==='later'?0:queryCPU,wallMs:0}]))]))});
const pairs=(n=2)=>Array.from({length:n},(_,i)=>{const at=10000+i*6000,target={id:'g'+i,windowStart:at+3000,windowEnd:at+4000,deadlineAt:at+5000};return {query:{id:'q'+i,phase:'train',purpose:'observation-only',windowStart:at,windowEnd:at+1000,deadlineAt:at+2000,evidencePlan:{context:i?'later':'c',target}},goal:{...target,phase:'train',informationAccess:'unavailable',evidenceFrom:{context:i?'later':'c',taskId:'q'+i}}};});
function finiteFixture(root,{cost=0,legacy=false,count=2,patch=()=>{}}={}){
 fs.mkdirSync(path.join(root,'input'));let now=10000;const write=(revision,good)=>{for(let i=0;i<2;i++)fs.writeFileSync(path.join(root,'input',`s${i}.txt`),JSON.stringify({schema:'config.v1',revision,value:i===good?42:-1,unit:'ms'}));};write(0,0);
 const options={root,inspectionCache:config(),tenantId:'cost-fixture',scopes:['s0','s1'],seed:17,mode:'full',objective:'valid-config',forecast:'task-window',information:'value',informationBudget:2,trainingInformation:'value',
 observationLearning:'verified-query-closure.v1',evidencePersistence:{version:'acquired-transition.v1',maxLagMs:3000,minimumPairs:1},actionSampling:'epsilon-uniform-48.v1',
 actionEntropy:{method:'host-uniform-48.v1',sourceId:'synthetic-process-cost-fixture',draw:()=>2**47},now:()=>now,
 finiteEvidence:{version:legacy?'file-finite-policy.v5':'file-finite-policy.v6',world:world(),queryControl:'value',forecastGuard:{version:'conditional-goal-claim.v1',alpha:.05,bet:.5},diagnostic:{version:'bounded-value-probe.v1',maxQueries:0,maxCost:0},pairs:pairs(count),horizon:count===1?1:2,tariffBudget:20,maxNodes:50000,...(legacy?{}:{processCostProfile:profile(cost)})}};
 patch(options);let d=new api.FileChangeDomain(options);return {root,options,write,get d(){return d;},setNow:n=>now=n,reopen(){d=new api.FileChangeDomain(options);return d;},async run(i){const p=options.finiteEvidence.pairs[i];now=p.query.windowStart;await d.plan(p.query);write(1,1);now=p.query.windowEnd;await d.acquireInformation(p.query.id);d.closeUnexecuted(p.query.id,'observation only');now=p.goal.windowStart;await d.plan(p.goal);write(i*2+2,1);now=p.goal.windowEnd;await d.execute(p.goal.id);d.settle(p.goal.id);return d.snapshot();}};
}
async function test(name,fn){if(arg('--filter')&&!name.includes(arg('--filter')))return;const dir=path.join(root,String(results.length));fs.mkdirSync(dir);try{results.push({name,passed:true,...await fn(dir)});}catch(e){results.push({name,passed:false,error:e.stack?.slice(0,1800)});}}
const receipt=r=>{assert.ok(r.information?.observation?.cache,'missing original cache receipt');return r.information.observation.cache;};
const audit=async s=>(await import('../src/runtime/finite-evidence-audit/file-inspection-cache-audit.mjs')).auditFileInspectionCache(s);
await test('exact repeat reuses a fact with a fresh operation and unchanged query charge',async dir=>{
 const f=fixture(dir),rows=[await f.run(0,1,42),await f.run(1,2,-2),await f.run(2,1,42)];
 assert.deepEqual(rows.map(r=>receipt(r).disposition),['miss','miss','hit']);assert.equal(receipt(rows[2]).source.operationId,rows[0].information.operationId);assert.notEqual(rows[2].information.operationId,rows[0].information.operationId);
 assert.ok(rows.every(r=>r.information.attempts===1&&r.verdict.costs.information===.4));const score=await audit(f.d.snapshot());assert.equal(score.hits,1);assert.equal(score.misses,2);assert.equal(score.guardReads,3);assert.deepEqual(f.reopen().snapshot().inspectionCache,f.d.snapshot().inspectionCache);return {score,goalResults:rows.map(r=>r.verdict.goalAchieved)};
});
await test('cached schema validity is not a cached goal or changed-file fact',async dir=>{
 const f=fixture(dir),a=await f.run(0,1,42),b=await f.run(1,1,42);assert.equal(receipt(a).accepted,true);assert.equal(receipt(b).disposition,'hit');assert.equal(receipt(b).accepted,true);assert.equal(b.information.observation.qualifies,false);assert.equal(b.verdict.goalAchieved,false);assert.notEqual(a.decision.id,b.decision.id);await audit(f.d.snapshot());
});
await test('same name size timestamp and declared revision do not prove unchanged bytes',async dir=>{
 const f=fixture(dir);await f.run(0,1,42);const file=path.join(dir,'input/s0.txt'),old=fs.statSync(file);await f.prepare(1,1,-2);fs.utimesSync(file,old.atime,old.mtime);const b=await f.finish(1);assert.equal(fs.statSync(file).size,old.size);assert.equal(receipt(b).disposition,'miss');assert.equal(receipt(b).accepted,false);await audit(f.d.snapshot());
});
await test('cache hits never renew original evidence expiry',async dir=>{
 const f=fixture(dir,{inspectionCache:config({maxAgeMs:5000})}),a=await f.run(0,1,42),b=await f.run(1,1,42),c=await f.run(2,1,42);
 assert.deepEqual([a,b,c].map(r=>receipt(r).disposition),['miss','hit','miss']);assert.equal(receipt(b).source.expiresAt,16000);assert.equal(receipt(c).source.acquiredAt,17000);await audit(f.d.snapshot());
});
await test('bounded eviction retains executed evidence and requires fresh validation',async dir=>{
 const f=fixture(dir,{inspectionCache:config({maxEntries:1})}),rows=[await f.run(0,1,42),await f.run(1,2,-2),await f.run(2,1,42)];assert.deepEqual(rows.map(r=>receipt(r).disposition),['miss','miss','miss']);assert.equal(f.d.snapshot().inspectionCache.entries.length,1);assert.equal(f.d.snapshot().operations.records.filter(o=>o.identity.occurrence==='inspect-config-v1').length,3);await audit(f.d.snapshot());
});
await test('bypass control observes the same bytes and keeps zero reusable entries',async dir=>{
 const f=fixture(dir,{inspectionCache:config({mode:'bypass'})}),rows=[await f.run(0,1,42),await f.run(1,1,42)];assert.deepEqual(rows.map(r=>receipt(r).disposition),['miss','miss']);assert.equal(f.d.snapshot().inspectionCache.entries.length,0);assert.equal((await audit(f.d.snapshot())).hits,0);
});
async function crashAtArtifact(dir,hit){
 const f=fixture(dir);if(hit)await f.run(0,1,42);const i=hit?1:0;await f.prepare(i,1,42);const op=f.d.snapshot().records.at(-1).information.operationId,artifact=f.d.artifactPath(op),rename=fs.renameSync;
 fs.renameSync=(from,to)=>{if(path.resolve(String(to))===path.join(dir,'state.json')&&fs.existsSync(artifact)){const e=Error('injected cache artifact checkpoint loss');e.code='EACCES';throw e;}return rename(from,to);};
 try{await assert.rejects(f.d.acquireInformation('t'+i));}finally{fs.renameSync=rename;}
 assert.ok(fs.existsSync(artifact));f.reopen();await f.d.acquireInformation('t'+i);await f.d.execute('t'+i);f.d.settle('t'+i);const s=f.d.snapshot(),r=s.records.at(-1);assert.equal(r.information.attempts,1);assert.equal(receipt(r).disposition,hit?'hit':'miss');assert.equal(s.inspectionCache.appliedOperationIds.length,i+1);await audit(s);assert.deepEqual(f.reopen().snapshot(),s);
}
await test('cold validation survives artifact checkpoint loss without repeating the attempt',dir=>crashAtArtifact(dir,false));
await test('cache hit survives artifact checkpoint loss with the original source identity',dir=>crashAtArtifact(dir,true));
await test('restore and independent scoring reject altered values lineage and cache state',async dir=>{
 const f=fixture(dir);await f.run(0,1,42);await f.run(1,1,42);const s=f.d.snapshot(),file=path.join(dir,'state.json'),bytes=fs.readFileSync(file);receipt(s.records[1]);await audit(s);
 for(const change of [x=>x.records[1].information.observation.cache.accepted=false,x=>x.records[1].information.observation.cache.source.operationId=x.records[1].information.operationId,x=>x.records[1].information.observation.cache.source.expiresAt++,x=>x.inspectionCache.entries[0].accepted=false,x=>x.inspectionCache.hits++]){
  const forged=structuredClone(s);change(forged);try{fs.writeFileSync(file,JSON.stringify(forged));assert.throws(()=>f.reopen());await assert.rejects(audit(forged));}finally{fs.writeFileSync(file,bytes);}
 }assert.deepEqual(f.reopen().snapshot(),s);const changed={...f.options,tenantId:'another-tenant'};assert.throws(()=>new api.FileChangeDomain(changed));
});
await test('cache configuration is validated and frozen before the first decision',async dir=>{
 let i=0;for(const bad of [config({maxEntries:0}),config({maxAgeMs:-1}),config({mode:'free-query'}),config({extra:true}),{version:'file-inspection-cache.v1'}]){const sub=path.join(dir,String(i++));fs.mkdirSync(sub);assert.throws(()=>fixture(sub,{inspectionCache:bad}),/cache/);}
 const sub=path.join(dir,'valid');fs.mkdirSync(sub);const f=fixture(sub),before=f.d.snapshot().config;f.options.inspectionCache.maxAgeMs=1;assert.deepEqual(f.d.snapshot().config,before);assert.deepEqual(before.inspectionCache,config());
});
await test('expired cache retains original facts and no-query tasks create no cache reward',async dir=>{
 const f=fixture(dir);await f.run(0,1,42);const s=f.d.snapshot();f.setNow(200000);assert.deepEqual(f.reopen().snapshot(),s);await f.d.acquireInformation('t0');assert.deepEqual(f.d.snapshot(),s);
 const sub=path.join(dir,'none');fs.mkdirSync(sub);const no=fixture(sub,{information:'none'});await no.run(0,1,42);const ns=no.d.snapshot();assert.equal(ns.records[0].information.observation,undefined);assert.equal(ns.inspectionCache.appliedOperationIds.length,0);assert.equal((await audit(ns)).guardReads,0);
});

await test('v6 learning controls preserve decisions and goals with cache reuse or bypass',async dir=>{
 const rows=[];for(const mode of ['full','frozen','reset','shuffled','static']){
  const scores=[];for(const cacheMode of ['reuse','bypass']){
   const sub=path.join(dir,mode+'-'+cacheMode);fs.mkdirSync(sub);const f=finiteFixture(sub,{patch:o=>{o.mode=mode;o.inspectionCache.mode=cacheMode;if(mode==='shuffled'){o.feedbackAblation='observed-scope-permutation.v1';o.finiteFeedbackEntropy={method:'host-uniform-48.v1',sourceId:'cache-feedback-fixture',draw:()=>0};}for(const p of o.finiteEvidence.pairs)p.query.phase=p.goal.phase='eval';}});
   await f.run(0);const state=await f.run(1),score=(await import('../src/runtime/finite-evidence-audit/file-finite-control-audit.mjs')).auditFileFiniteControlState(state);
   assert.deepEqual(f.reopen().snapshot(),state);assert.deepEqual(state.records[0].decision.context.inspectionCache,config({mode:cacheMode}));scores.push({cacheMode,queries:score.queries,goals:score.goals,tariffCost:score.tariffCost,hits:score.inspectionCache.hits,choices:state.records.map(r=>r.decision.chosenModel),model:JSON.parse(JSON.stringify(state.finiteEvidence.model,(k,v)=>['id','sourceDecisionId','targetDecisionId','sourceEventId'].includes(k)?undefined:v))});
  }
  const strip=x=>{const {cacheMode,hits,...rest}=x;return rest;};assert.deepEqual(strip(scores[0]),strip(scores[1]));assert.equal(scores[1].hits,0);if(scores[0].queries===2)assert.equal(scores[0].hits,1);rows.push({mode,scores});
 }return {rows};
});
await test('versioned release binds the inspection cache contract to its actual execution',async root=>{
 const f=finiteFixture(root,{count:1});await f.run(0);
 const original=JSON.parse(fs.readFileSync('benchmarks/proactive/evidence-upgrade/phase3-batch42/fixtures-source/deployment-rollback/programs.json'))[0];
 const policy={...structuredClone(original.policy),id:'cost-profile-candidate'};
 const program=api.compileFileFiniteProgram({sourceRoot:root,policy,mode:'full',createdAt:16000,validUntil:100000,newPriors:[1],perRun:{pairs:1,queries:1,tariff:4,forecastAlpha:.05}});
 assert.equal(program.template.finiteEvidence.version,'file-finite-policy.v6');assert.deepEqual(program.template.finiteEvidence.processCostProfile,profile());
 fs.mkdirSync(path.join(root,'release'));
 let now=20000;const releaseOptions={root:path.join(root,'release'),programs:[program],initialPolicyId:policy.id,limits:{runs:2,queries:2,tariff:8,forecastAlpha:.1},now:()=>now,actionDraw:()=>2**47};const c=new api.FileFiniteReleaseController(releaseOptions);
 const pair=pairs(1)[0];pair.query.id='eval-q';pair.goal.id='eval-g';pair.goal.evidenceFrom.taskId=pair.query.id;pair.query.phase=pair.goal.phase='eval';for(const t of [pair.query,pair.goal])for(const key of ['windowStart','windowEnd','deadlineAt'])t[key]+=20000;Object.assign(pair.query.evidencePlan.target,{id:pair.goal.id,windowStart:pair.goal.windowStart,windowEnd:pair.goal.windowEnd,deadlineAt:pair.goal.deadlineAt});
 c.reserveRun({id:'cost-run',pairs:[pair],initial:f.d.snapshot().initial});
 const result=await c.withRun('cost-run',async d=>{
  assert.deepEqual(d.snapshot().config.finiteEvidence.processCostProfile,profile());
  const dir=path.join(root,'release',fs.readdirSync(path.join(root,'release')).find(x=>x.startsWith('run-')));
  const write=revision=>{for(const scope of ['s0','s1'])fs.writeFileSync(path.join(dir,'input',scope+'.txt'),JSON.stringify({schema:'config.v1',revision,value:scope==='s1'?42:-1,unit:'ms'}));};
  now=pair.query.windowStart;await d.plan(pair.query);write(3);now=pair.query.windowEnd;await d.acquireInformation(pair.query.id);d.closeUnexecuted(pair.query.id,'observation only');
  now=pair.goal.windowStart;await d.plan(pair.goal);write(4);now=pair.goal.windowEnd;await d.execute(pair.goal.id);d.settle(pair.goal.id);return d.snapshot();
 });assert.deepEqual(program.template.inspectionCache,config());await audit(result);(await import('../src/runtime/finite-evidence-audit/file-finite-control-audit.mjs')).auditFileFiniteControlState(result);const reopened=new api.FileFiniteReleaseController(releaseOptions);await reopened.withRun('cost-run',d=>assert.deepEqual(d.snapshot(),result));
 fs.writeFileSync(path.join(root,'release-recovery-options.json'),JSON.stringify({programs:[program],initialPolicyId:policy.id,limits:c.snapshot().limits}));
});
const report={version:'file-inspection-cache-checks.v1',passed:results.every(r=>r.passed),results,realFiles:true,syntheticTaskClocks:true,queryCostDiscounted:false,nativeCostImprovementClaimed:false};
if(arg('--report'))fs.writeFileSync(arg('--report'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({checks:results.length,passed:report.passed,failures:results.filter(r=>!r.passed).map(r=>({name:r.name,error:r.error.slice(0,130)}))}));if(!report.passed)process.exitCode=1;
