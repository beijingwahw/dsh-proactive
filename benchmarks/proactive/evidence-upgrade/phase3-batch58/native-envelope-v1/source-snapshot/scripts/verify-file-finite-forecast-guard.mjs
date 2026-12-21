// Run: node --import tsx scripts/verify-file-finite-forecast-guard.mjs
// Real local file operations with deterministic time and draws. Mechanism and
// fault tests, not a randomized performance or population-advantage experiment.
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import assert from 'node:assert/strict';
import {auditFileFiniteControlState} from './lib/file-finite-control-audit.mjs';
const {FileChangeDomain}=await import(process.argv.includes('--dist')?'../dist/index.mjs':'../src/index.ts');
const legacy=process.argv.includes('--legacy'),results=[],readouts=[];
const world={version:'file-finite-evidence-world.v1',scopes:['s0','s1'],assumptions:['independent-pairs-given-model-and-context','all-scopes-revised','on-time-valid-manifest','query-does-not-alter-target','selection-uses-only-recorded-history-and-acquired-query'],models:[{id:'noisy-copy',prior:1,contexts:{c:[
 {query:[true,false],goal:[true,false],probability:.45},{query:[true,false],goal:[false,true],probability:.05},
 {query:[false,true],goal:[false,true],probability:.45},{query:[false,true],goal:[true,false],probability:.05}]}}]};
const schedule=n=>Array.from({length:n},(_,i)=>{const at=10000+6000*i,target={id:'g'+i,windowStart:at+3000,windowEnd:at+4000,deadlineAt:at+5000};return {
 query:{id:'q'+i,phase:'eval',purpose:'observation-only',windowStart:at,windowEnd:at+1000,deadlineAt:at+2000,evidencePlan:{context:'c',target}},
 goal:{...target,phase:'eval',informationAccess:'unavailable',evidenceFrom:{context:'c',taskId:'q'+i}}};});
async function test(name,fn){const only=process.argv.indexOf('--only');if(only>=0&&!name.includes(process.argv[only+1]))return;try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.stack?.slice(0,2400)});}}
async function fixture(fn,{count=24,version=legacy?'file-finite-policy.v2':'file-finite-policy.v3',mode='full',draw=()=>2**47}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'finite-forecast-guard-'));let now=10000;fs.mkdirSync(path.join(root,'input'));
 const write=(revision,good)=>{for(let i=0;i<2;i++)fs.writeFileSync(path.join(root,'input',`s${i}.txt`),JSON.stringify({schema:'config.v1',revision,value:i===good?42:-1,unit:'ms'}));};write(0,0);
 const options={root,tenantId:'finite-forecast-guard',scopes:['s0','s1'],seed:17,mode,objective:'valid-config',forecast:'task-window',information:'value',trainingInformation:'value',informationBudget:count,
  observationLearning:'verified-query-closure.v1',evidencePersistence:{version:'acquired-transition.v1',maxLagMs:3000,minimumPairs:1},actionSampling:'epsilon-uniform-48.v1',
  actionEntropy:{method:'host-uniform-48.v1',sourceId:'deterministic-guard-regression',draw},...(mode==='shuffled'?{feedbackAblation:'observed-scope-permutation.v1',finiteFeedbackEntropy:{method:'host-uniform-48.v1',sourceId:'independent-feedback-fixture',draw:()=>2**47}}:{}),
  finiteEvidence:{version,world,pairs:schedule(count),horizon:1,tariffBudget:count*3.3,maxNodes:40000,queryControl:'value',...(version==='file-finite-policy.v3'?{forecastGuard:{version:'conditional-goal-claim.v1',alpha:.05,bet:.5}}:{})},now:()=>now};
 let d;try{d=new FileChangeDomain(options);const f={root,options,write,get d(){return d;},setNow(n){now=n;},reopen(){d=new FileChangeDomain({...options,actionEntropy:{...options.actionEntropy,draw:()=>{throw Error('recovery consumed fresh entropy');}}});return d;},
  async query(i){const t=options.finiteEvidence.pairs[i].query;now=t.windowStart;await d.plan(t);write(2*i+1,i%2);now=t.windowEnd;await d.acquireInformation(t.id);d.closeUnexecuted(t.id,'guard mechanism observation closure');return d.records().at(-1);},
  async goal(i,{good=-1,apply=true}={}){const t=options.finiteEvidence.pairs[i].goal;now=t.windowStart;await d.plan(t);write(2*i+2,good);now=t.windowEnd;await d.execute(t.id);return d.settle(t.id,{apply});},
  save(name){const j=process.argv.indexOf('--archive');if(j<0)return;const dest=path.resolve(process.argv[j+1],name);assert.ok(!fs.existsSync(dest));fs.cpSync(root,dest,{recursive:true});}};await fn(f);
 }finally{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true});}
}
await test('nonzero-likelihood repeated optimism stops paid acquisition after nine actual failures',()=>fixture(async f=>{
 for(let i=0;i<24;i++){await f.query(i);await f.goal(i);}
 const s=f.d.snapshot(),queries=s.records.filter(r=>r.task.evidencePlan&&r.information.attempts).length;
 const goals=s.records.filter(r=>r.task.evidenceFrom);assert.equal(goals.filter(r=>r.verdict.goalAchieved).length,0);assert.equal(s.finiteEvidence.model.status,'ready');assert.deepEqual(s.finiteEvidence.model.weights,[1]);
 readouts.push({case:'persistent-optimism',queries,goals:0,modelStatus:s.finiteEvidence.model.status,originalPredictions:goals.map(r=>r.decision.predictions[r.decision.chosenModel]),tariffCost:s.finiteEvidence.tariffSpent});
 assert.equal(queries,9,'a ready posterior is not evidence that its forecasts remain adequate');
 assert.equal(s.finiteClaims.summary.status,'rejected');assert.equal(s.finiteClaims.summary.rejectedAt,9);
 assert.ok(Math.abs(s.finiteClaims.summary.logEValue-(9*Math.log(1.45)+15*Math.log(1.25)))<1e-10);
 assert.equal(s.finiteClaims.entries.length,24);assert.equal(s.finiteEvidence.model.events.length,24);
 for(const r of s.records.slice(18).filter(r=>r.task.evidencePlan)){assert.equal(r.decision.context.finiteEvidence.status,'forecast-claim-rejected');assert.equal(r.information.decision.chosenModel,'none');}
 for(const r of goals){assert.equal(f.d.operations.get(r.operationId).attempts.length,1);assert.equal(r.verdict.goalAchieved,false);}
 const score=auditFileFiniteControlState(s);assert.equal(score.queries,9);assert.ok(Math.abs(score.originalGoalBrier-.46)<1e-10);assert.equal(score.forecastGuard.rejectedAt,9);
 assert.deepEqual(f.reopen().snapshot(),s);f.save('persistent-optimism');
}));
await test('correct original predictions retain active acquisition and the guard does not invent policy value',()=>fixture(async f=>{
 for(let i=0;i<24;i++){await f.query(i);await f.goal(i,{good:i%2});}
 const s=f.d.snapshot();assert.equal(s.records.filter(r=>r.task.evidencePlan&&r.information.attempts).length,24);assert.equal(s.records.filter(r=>r.verdict.goalAchieved).length,24);
 assert.equal(s.finiteClaims.summary.status,'not-rejected');assert.equal(s.finiteClaims.summary.policyAdvantageIdentifiable,false);assert.equal(s.finiteClaims.summary.sourceClaimSupported,null);
 assert.ok(Math.abs(s.finiteClaims.summary.logEValue-24*Math.log(.95))<1e-10);assert.deepEqual(f.reopen().snapshot(),s);f.save('supported-mechanism');
}));
if(!legacy){
await test('only the actual final action prediction is enrolled, including epsilon exploration',()=>fixture(async f=>{
 await f.query(0);const r=await f.goal(0,{good:0});assert.equal(r.priorDecision.chosenModel,'s0');assert.equal(r.decision.chosenModel,'s1');assert.equal(r.decision.predictions.s1,.1);
 const s=f.d.snapshot(),e=s.finiteClaims.entries[0];assert.equal(e.receipt.decisionId,r.decision.id);assert.equal(e.receipt.forecast,.1);assert.equal(e.result.outcome,false);assert.equal(s.finiteClaims.entries.length,1);
 assert.ok(Math.abs(s.finiteClaims.summary.eValue-1.05)<1e-12);assert.deepEqual(f.reopen().snapshot(),s);
},{count:1,draw:(_id,stage)=>stage==='action'?2**48-1:2**47}));
await test('a learning rollback cannot erase original outcome evidence or repeat a monitor update',()=>fixture(async f=>{
 await f.query(0);await f.goal(0,{apply:false});const raw=f.d.snapshot(),before=raw.finiteEvidence;assert.equal(raw.finiteClaims.summary.resolved,1);assert.equal(raw.finiteEvidence.model.events.length,0);
 f.d.goals.recordSubtaskOutcome=()=>{throw Error('injected goal application failure');};assert.throws(()=>f.d.settle('g0'),/injected/);
 assert.deepEqual(f.d.snapshot().finiteEvidence,before);assert.deepEqual(f.d.snapshot().finiteClaims,raw.finiteClaims);assert.equal(f.d.operations.get(raw.records[1].operationId).attempts.length,1);
 f.reopen();f.d.settle('g0');const s=f.d.snapshot();assert.equal(s.finiteEvidence.model.events.length,1);assert.deepEqual(s.finiteClaims,raw.finiteClaims);f.d.settle('g0');assert.deepEqual(f.d.snapshot(),s);assert.deepEqual(f.reopen().snapshot(),s);f.save('learning-retry');
},{count:1}));
await test('raw-result persistence failure retains the monitor fact and retries storage, not the action',()=>fixture(async f=>{
 await f.query(0);let fail=true;f.d.options.persist=s=>{if(fail&&s.finiteClaims.summary.resolved){fail=false;throw Error('injected raw result persistence failure');}fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(s));};
 await assert.rejects(f.goal(0,{apply:false}),/injected/);const raw=f.d.snapshot();assert.equal(raw.finiteClaims.summary.resolved,1);assert.equal(raw.records[1].applied,false);
 f.d.settle('g0',{apply:false});assert.deepEqual(f.reopen().snapshot(),raw);f.d.settle('g0');assert.equal(f.d.snapshot().finiteClaims.summary.resolved,1);assert.equal(f.d.operations.get(raw.records[1].operationId).attempts.length,1);
},{count:1}));
await test('missing result is pending evidence, unaffected by human confirmation and preserved across restart',()=>fixture(async f=>{
 await f.query(0);const t=f.options.finiteEvidence.pairs[0].goal;f.setNow(t.windowStart);await f.d.plan(t);f.write(2,-1);f.setNow(t.windowEnd);await f.d.execute(t.id);
 const r=f.d.records().at(-1);fs.unlinkSync(f.d.artifactPath(r.operationId));f.d.settle(t.id);const s=f.d.snapshot();assert.equal(s.finiteClaims.summary.status,'unidentifiable');assert.equal(s.finiteClaims.summary.resolved,0);assert.equal(s.finiteClaims.summary.eValue,1);
 f.d.recordHumanConfirmation(t.id,{id:'human-only',tenantId:f.options.tenantId,decisionId:r.decision.id,actorId:'host-reviewer',claim:'achieved',evidence:'Assertion without the missing manifest'});assert.deepEqual(f.d.snapshot().finiteClaims,s.finiteClaims);
 assert.throws(()=>f.d.closeUnexecuted(t.id,'hide missing result'));f.setNow(f.options.finiteEvidence.pairs[1].query.windowStart);await assert.rejects(f.d.plan(f.options.finiteEvidence.pairs[1].query),/previous result/);
 assert.deepEqual(f.reopen().snapshot(),f.d.snapshot());f.save('missing-result');
},{count:2}));
await test('prepared but unexecuted work is excluded neutrally and a failed reservation flush cannot dispatch',()=>fixture(async f=>{
 await f.query(0);const t=f.options.finiteEvidence.pairs[0].goal;f.setNow(t.windowStart);await f.d.plan(t);f.write(2,-1);f.setNow(t.windowEnd);let fail=true;
 f.d.options.persist=s=>{if(fail&&s.finiteClaims.summary.pending){fail=false;throw Error('injected reservation persistence failure');}fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(s));};
 await assert.rejects(f.d.prepareAction(t.id),/injected/);const r=f.d.records().at(-1);assert.equal(f.d.operations.get(r.operationId),undefined);assert.equal(f.d.snapshot().finiteClaims.summary.pending,1);
 f.d.closeUnexecuted(t.id,'host proved no attempt');const s=f.d.snapshot();assert.equal(s.finiteClaims.summary.excluded,1);assert.equal(s.finiteClaims.summary.resolved,0);assert.equal(s.finiteClaims.summary.eValue,1);assert.deepEqual(f.reopen().snapshot(),s);f.save('unexecuted');
},{count:1}));
await test('recovery and independent scoring reject edited predictions, alpha, thresholds and dropped history',()=>fixture(async f=>{
 for(let i=0;i<10;i++){await f.query(i);await f.goal(i);}const s=f.d.snapshot(),score=auditFileFiniteControlState(s);assert.equal(score.forecastGuard.rejectedAt,9);
 for(const change of [x=>x.finiteClaims.entries.pop(),x=>x.finiteClaims.summary.rejectedAt=null,x=>x.finiteClaims.summary.logEValue=0,x=>x.finiteClaims.config.alpha=.5,x=>x.finiteClaims.entries[0].receipt.forecast=.1,
  x=>x.finiteClaims.entries[0].result.outcome=true,x=>x.records[18].decision.context.finiteEvidence.forecastGuard.status='not-rejected',x=>delete x.finiteClaims]){
  const bad=structuredClone(s);change(bad);assert.throws(()=>auditFileFiniteControlState(bad));fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(bad));assert.throws(f.reopen);
 }fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(s));assert.deepEqual(f.reopen().snapshot(),s);
},{count:10}));
await test('initial correct results do not hide a later stream of incompatible predictions',()=>fixture(async f=>{
 for(let i=0;i<24;i++){await f.query(i);await f.goal(i,{good:i<4?i%2:-1});}
 const s=f.d.snapshot(),score=auditFileFiniteControlState(s);assert.equal(score.forecastGuard.rejectedAt,13);assert.equal(score.queries,13);assert.equal(score.goals,4);assert.equal(s.finiteEvidence.model.status,'ready');assert.deepEqual(f.reopen().snapshot(),s);f.save('delayed-shift');
}));
await test('legacy v2 preserves its original behavior and has no fabricated retrospective guard',()=>fixture(async f=>{
 for(let i=0;i<24;i++){await f.query(i);await f.goal(i);}const s=f.d.snapshot(),score=auditFileFiniteControlState(s);assert.equal(score.queries,24);assert.equal(score.goals,0);assert.equal(s.finiteClaims,undefined);assert.deepEqual(f.reopen().snapshot(),s);f.save('legacy-optimism');
},{version:'file-finite-policy.v2'}));
await test('later real successes do not reset the original rejection or automatically restore paid queries',()=>fixture(async f=>{
 for(let i=0;i<24;i++){await f.query(i);await f.goal(i,{good:i<9?-1:0});}
 const s=f.d.snapshot(),score=auditFileFiniteControlState(s);assert.equal(score.queries,9);assert.equal(score.goals,15);assert.equal(score.forecastGuard.rejectedAt,9);assert.ok(score.forecastGuard.eValue<20);assert.equal(score.forecastGuard.status,'rejected');assert.deepEqual(f.reopen().snapshot(),s);f.save('recovery-without-reset');
}));
await test('shuffled learning labels cannot replace the factual results used to challenge predictions',()=>fixture(async f=>{
 await f.query(0);await f.goal(0,{good:0});await f.query(1);await f.goal(1);const s=f.d.snapshot();
 assert.equal(s.finiteEvidence.model.feedback[1].label,true);assert.equal(s.finiteEvidence.model.events[1].goal.outcome,false);assert.equal(s.finiteClaims.entries[1].result.outcome,false);
 assert.ok(Math.abs(s.finiteClaims.summary.eValue-.95*1.45)<1e-12);auditFileFiniteControlState(s);assert.deepEqual(f.reopen().snapshot(),s);
},{count:2,mode:'shuffled'}));
await test('invalid or retrospectively added guard definitions cannot change a declared family',()=>fixture(async f=>{
 for(const value of [{alpha:0},{alpha:1},{bet:0},{bet:1},{version:'unknown'},{extra:true}])assert.throws(()=>new FileChangeDomain({...f.options,finiteEvidence:{...f.options.finiteEvidence,forecastGuard:{...f.options.finiteEvidence.forecastGuard,...value}}}),/forecast guard/);
 const v2={...f.options.finiteEvidence,version:'file-finite-policy.v2'};assert.throws(()=>new FileChangeDomain({...f.options,finiteEvidence:v2}),/invalid definition/);
 await f.query(0);await f.goal(0);const before=f.d.snapshot();assert.throws(()=>new FileChangeDomain({...f.options,finiteEvidence:{...f.options.finiteEvidence,forecastGuard:{version:'conditional-goal-claim.v1',alpha:.1,bet:.5}}}),/incompatible file domain checkpoint/);assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.root,'state.json'))),before);
},{count:1}));
}
const report={suite:'file-finite-forecast-guard',runtime:process.version,legacy,classification:'deterministic semantic/fault cases; not native-budget performance evidence',readouts,results};
const ri=process.argv.indexOf('--report');if(!results.length)throw Error('no guard checks selected');if(ri>=0)fs.writeFileSync(process.argv[ri+1],JSON.stringify(report,null,2),{flag:'wx'});console.log(JSON.stringify(report,null,2));if(results.some(r=>!r.passed))process.exitCode=1;
