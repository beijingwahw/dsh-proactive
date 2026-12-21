// Run: node --import tsx scripts/verify-file-finite-process-cost.mjs
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {auditFileFiniteControlState as auditFileFiniteControls} from './lib/file-finite-control-audit.mjs';
const api=await import(process.argv.includes('--dist')?'../dist/index.mjs':'../src/index.ts');
const arg=k=>{const i=process.argv.indexOf(k);return i<0?undefined:process.argv[i+1];};
const root=path.resolve(arg('--fixtures')??'.verifier-tmp/finite-process-cost-'+Date.now());assert.ok(!fs.existsSync(root));fs.mkdirSync(root,{recursive:true});const results=[];
const close=(a,b)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<1e-9,`${a} != ${b}`);
const world=()=>({version:'file-finite-evidence-world.v1',scopes:['s0','s1'],assumptions:['independent-pairs-given-model-and-context','all-scopes-revised','on-time-valid-manifest','query-does-not-alter-target','selection-uses-only-recorded-history-and-acquired-query'],models:[{id:'m',prior:1,contexts:Object.fromEntries(['c','later'].map(c=>[c,[{query:[false,true],goal:[false,true],probability:.5},{query:[true,false],goal:[true,false],probability:.5}]]))}]});
const profile=(queryCPU=0)=>({version:'file-finite-process-cost.v1',id:'runtime-profile',revision:1,tenantId:'cost-fixture',fittedAt:1000,validUntil:200000,
  source:{kind:'host-estimate',evidenceIds:['synthetic-cost-contract']},scope:'pair-processing-excluding-domain-tariff',rates:{cpuMs:.001,wallMs:.0001},
  contexts:Object.fromEntries(['c','later'].map(c=>[c,Object.fromEntries(['none','inspect:s0','inspect:s1'].map(k=>[k,{cpuMs:k==='none'||c==='later'?0:queryCPU,wallMs:0}]))]))});
const pairs=(n=2)=>Array.from({length:n},(_,i)=>{const at=10000+i*6000,target={id:'g'+i,windowStart:at+3000,windowEnd:at+4000,deadlineAt:at+5000};return {query:{id:'q'+i,phase:'train',purpose:'observation-only',windowStart:at,windowEnd:at+1000,deadlineAt:at+2000,evidencePlan:{context:i?'later':'c',target}},goal:{...target,phase:'train',informationAccess:'unavailable',evidenceFrom:{context:i?'later':'c',taskId:'q'+i}}};});
function fixture(root,{cost=0,legacy=false,count=2,patch=()=>{}}={}){
 fs.mkdirSync(path.join(root,'input'));let now=10000;const write=(revision,good)=>{for(let i=0;i<2;i++)fs.writeFileSync(path.join(root,'input',`s${i}.txt`),JSON.stringify({schema:'config.v1',revision,value:i===good?42:-1,unit:'ms'}));};write(0,0);
 const options={root,tenantId:'cost-fixture',scopes:['s0','s1'],seed:17,mode:'full',objective:'valid-config',forecast:'task-window',information:'value',informationBudget:2,trainingInformation:'value',
 observationLearning:'verified-query-closure.v1',evidencePersistence:{version:'acquired-transition.v1',maxLagMs:3000,minimumPairs:1},actionSampling:'epsilon-uniform-48.v1',
 actionEntropy:{method:'host-uniform-48.v1',sourceId:'synthetic-process-cost-fixture',draw:()=>2**47},now:()=>now,
 finiteEvidence:{version:legacy?'file-finite-policy.v5':'file-finite-policy.v6',world:world(),queryControl:'value',forecastGuard:{version:'conditional-goal-claim.v1',alpha:.05,bet:.5},diagnostic:{version:'bounded-value-probe.v1',maxQueries:0,maxCost:0},pairs:pairs(count),horizon:count===1?1:2,tariffBudget:20,maxNodes:50000,...(legacy?{}:{processCostProfile:profile(cost)})}};
 patch(options);let d=new api.FileChangeDomain(options);return {root,options,write,get d(){return d;},setNow:n=>now=n,reopen(){d=new api.FileChangeDomain(options);return d;},async run(i){const p=options.finiteEvidence.pairs[i];now=p.query.windowStart;await d.plan(p.query);write(i*2+1,1);now=p.query.windowEnd;await d.acquireInformation(p.query.id);d.closeUnexecuted(p.query.id,'observation only');now=p.goal.windowStart;await d.plan(p.goal);write(i*2+2,1);now=p.goal.windowEnd;await d.execute(p.goal.id);d.settle(p.goal.id);return d.snapshot();}};
}
async function test(name,fn){if(arg('--filter')&&!name.includes(arg('--filter')))return;const dir=path.join(root,String(results.length));fs.mkdirSync(dir);try{results.push({name,passed:true,...await fn(dir)});}catch(e){results.push({name,passed:false,error:e.stack?.slice(0,1800)});}}
const planInput=(costs,contexts=['c'])=>({contexts,queryBudget:1,creditBudget:10,additionalCostPerPair:0,maxNodes:50000,...(costs?{processCosts:costs}:{})});
await test('query-specific cost reverses the same model decision with exact numerical values',async root=>{
 const f=fixture(root,{legacy:true}),model=f.d.finiteEvidence.model;
 const old=model.plan(planInput()),cost=model.plan(planInput([{none:0,'inspect:s0':6,'inspect:s1':6}]));
 assert.equal(old.selected,'inspect:s0');close(old.choices['inspect:s0'].increment,4.325);assert.equal(cost.selected,'none');close(cost.choices['inspect:s0'].increment,-1.675);
 close(cost.choices['inspect:s0'].expectedProcessCost,6);close(cost.choices['inspect:s0'].expectedCost,2.825);close(cost.choices['inspect:s0'].expectedCostWithProcessForecast,8.825);
 assert.equal(cost.actualProcessCostsIncluded,false);return {oldIncrement:old.choices['inspect:s0'].increment,newIncrement:cost.choices['inspect:s0'].increment};
});
await test('future cost and remaining query budget use the same observable continuation',async root=>{
 const f=fixture(root,{legacy:true}),model=f.d.finiteEvidence.model;
 const p=model.plan(planInput([{none:0,'inspect:s0':6,'inspect:s1':6},{none:0,'inspect:s0':0,'inspect:s1':0}],['c','later']));
 assert.equal(p.selected,'none');close(p.choices.none.value,9.025);close(p.choices['inspect:s0'].value,3.025);close(p.choices['inspect:s0'].increment,-6);
 close(p.choices.none.expectedQueries,1);close(p.choices.none.expectedProcessCost,0);close(p.choices['inspect:s0'].expectedProcessCost,6);
});
await test('process forecasts do not silently become spent tariff or a hard cost bound',async root=>{
 const f=fixture(root,{legacy:true}),model=f.d.finiteEvidence.model;
 const input=planInput([{none:100,'inspect:s0':100,'inspect:s1':100}]);input.creditBudget=3.3;
 const p=model.plan(input);assert.equal(p.status,'model-conditional');assert.equal(p.selected,'inspect:s0');close(p.choices['inspect:s0'].value,-93.325);
 close(p.choices['inspect:s0'].worstCaseCost,3.3);close(p.choices['inspect:s0'].expectedCostWithProcessForecast,102.825);assert.equal(p.returnBoundClaimed,false);
});
await test('missing nonfinite negative or foreign branch estimates are never filled with zero',async root=>{
 const f=fixture(root,{legacy:true}),model=f.d.finiteEvidence.model;
 for(const costs of [[],[{none:0,'inspect:s0':1}],[{none:0,'inspect:s0':1,'inspect:s1':null}],[{none:0,'inspect:s0':-1,'inspect:s1':0}],[{none:0,'inspect:s0':NaN,'inspect:s1':0}],[{none:0,'inspect:s0':0,'inspect:s1':0,foreign:0}]])assert.throws(()=>model.plan(planInput(costs)),/process|cost|branch/);
});
await test('declared cost changes actual acquisition and original decision is frozen through settlement',async root=>{
 const lowRoot=path.join(root,'low'),highRoot=path.join(root,'high');fs.mkdirSync(lowRoot);fs.mkdirSync(highRoot);
 const low=fixture(lowRoot,{count:1}),high=fixture(highRoot,{count:1,cost:6000});
 const a=await low.run(0),b=await high.run(0);assert.equal(a.records[0].information.decision.chosenModel,'inspect:s0');assert.equal(b.records[0].information.decision.chosenModel,'none');
 const receipt=b.records[0].decision.context.finiteEvidence;assert.equal(receipt.version,'file-finite-policy-receipt.v6');assert.deepEqual(receipt.processCostProfile,profile(6000));
 assert.equal(receipt.actualProcessCostsIncluded,false);assert.equal(receipt.planInput.processCosts[0]['inspect:s0'],6);
 const before=structuredClone(b);high.options.finiteEvidence.processCostProfile.contexts.c.none.cpuMs=999;
 assert.deepEqual(high.d.snapshot(),before);high.options.finiteEvidence.processCostProfile=profile(6000);assert.deepEqual(high.reopen().snapshot(),before);
 assert.equal(b.finiteEvidence.tariffSpent,b.records.reduce((n,r)=>n+r.verdict.costs.total,0));assert.ok(b.finiteEvidence.tariffSpent<6);
 const scores=[auditFileFiniteControls(a),auditFileFiniteControls(b)];assert.equal(scores[0].queries,1);assert.equal(scores[1].queries,0);
 return {queries:scores.map(s=>s.queries),goals:scores.map(s=>s.goals),tariffs:scores.map(s=>s.tariffCost),performanceClaimed:false};
});
await test('cost provenance tenant validity and scope are enforced before decisions',async root=>{
 let i=0;for(const change of [o=>o.finiteEvidence.processCostProfile.tenantId='other',o=>o.finiteEvidence.processCostProfile.fittedAt=11000,o=>o.finiteEvidence.processCostProfile.validUntil=14000,o=>o.finiteEvidence.processCostProfile.source.evidenceIds=[],o=>delete o.finiteEvidence.processCostProfile.contexts.c['inspect:s1'],o=>o.finiteEvidence.processCostProfile.rates.cpuMs=.1,o=>o.finiteEvidence.processCostProfile.scope='full-system',o=>o.finiteEvidence.processCostProfile.revision=0]){
  const dir=path.join(root,String(i++));fs.mkdirSync(dir);assert.throws(()=>fixture(dir,{count:1,patch:change}),/cost|profile|tenant|forecast/);
 }
});
await test('independent scorer reconstructs two-stage costs for all learning controls',async root=>{
 const rows=[];for(const mode of ['full','frozen','reset','shuffled','static']){
  const dir=path.join(root,mode);fs.mkdirSync(dir);const f=fixture(dir,{cost:250,patch:o=>{
   o.mode=mode;if(mode==='shuffled'){o.feedbackAblation='observed-scope-permutation.v1';o.finiteFeedbackEntropy={method:'host-uniform-48.v1',sourceId:'cost-feedback-fixture',draw:()=>0};}for(const pair of o.finiteEvidence.pairs)pair.query.phase=pair.goal.phase='eval';
   const model=o.finiteEvidence.world.models[0];model.prior=.5;const second=structuredClone(model);second.id='reverse';for(const context of Object.values(second.contexts))for(const row of context)row.goal=row.goal.map(x=>!x);o.finiteEvidence.world.models.push(second);
   for(const row of Object.values(o.finiteEvidence.processCostProfile.contexts))row.none.cpuMs=300;
  }});await f.run(0);const s=await f.run(1),score=auditFileFiniteControls(s);assert.deepEqual(f.reopen().snapshot(),s);rows.push({mode,queries:score.queries,goals:score.goals});
 }return {rows};
});
await test('independent scorer rejects a self-consistent false tariff and process total',async root=>{
 const f=fixture(root,{count:1,cost:6000}),s=await f.run(0);auditFileFiniteControls(s);
 for(const change of [r=>{r.plan.choices.none.expectedCost+=1;r.plan.choices.none.expectedCostWithProcessForecast+=1;},r=>{r.plan.choices.none.expectedProcessCost+=1;r.plan.choices.none.expectedCostWithProcessForecast+=1;},r=>{r.planInput.processCosts[0]['inspect:s0']=0;},r=>{r.processCostProfile.source.evidenceIds=[];}]){const forged=structuredClone(s);change(forged.records[0].decision.context.finiteEvidence);assert.throws(()=>auditFileFiniteControls(forged));}
});
await test('recovery rejects rewritten receipt and changed cost configuration',async root=>{
 const f=fixture(root,{count:1,cost:6000}),s=await f.run(0),file=path.join(root,'state.json'),bytes=fs.readFileSync(file);
 const modified=structuredClone(s);modified.records[0].decision.context.finiteEvidence.planInput.processCosts[0]['inspect:s0']=0;
 fs.writeFileSync(file,JSON.stringify(modified));assert.throws(()=>f.reopen());fs.writeFileSync(file,bytes);assert.deepEqual(f.reopen().snapshot(),s);
 const changed=JSON.parse(JSON.stringify(f.options));
 changed.finiteEvidence.processCostProfile.contexts.c['inspect:s0'].cpuMs=0;
 assert.throws(()=>new api.FileChangeDomain({...changed,root,now:()=>20000,actionEntropy:{...changed.actionEntropy,draw:()=>2**47}}));
});
await test('expired forecasts block new decisions while original facts remain recoverable',async root=>{
 const f=fixture(root),s=await f.run(0);f.setNow(profile().validUntil+1);assert.deepEqual(f.reopen().snapshot(),s);
 await f.d.plan(f.options.finiteEvidence.pairs[0].query);assert.deepEqual(f.d.snapshot(),s);
 await assert.rejects(f.d.plan(f.options.finiteEvidence.pairs[1].query),/cost|profile|forecast/);assert.deepEqual(f.d.snapshot(),s);
});
await test('versioned source can compile and reserve a release without changing its cost forecast',async root=>{
 const f=fixture(root,{count:1});await f.run(0);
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
 });auditFileFiniteControls(result);const reopened=new api.FileFiniteReleaseController(releaseOptions);await reopened.withRun('cost-run',d=>assert.deepEqual(d.snapshot(),result));
 fs.writeFileSync(path.join(root,'release-recovery-options.json'),JSON.stringify({programs:[program],initialPolicyId:policy.id,limits:c.snapshot().limits}));
});
const report={version:'finite-process-cost-verifier.v1',passed:results.every(r=>r.passed),results,kind:'synthetic-cost-and-task-mechanisms-with-real-files',nativePerformanceClaimed:false};
if(arg('--report'))fs.writeFileSync(arg('--report'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({checks:results.length,passed:report.passed,failures:results.filter(r=>!r.passed).map(r=>({name:r.name,error:r.error.slice(0,150)}))}));if(!report.passed)process.exitCode=1;
