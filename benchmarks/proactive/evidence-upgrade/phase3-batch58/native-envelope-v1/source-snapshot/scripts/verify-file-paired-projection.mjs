// Run: node --import tsx scripts/verify-file-paired-projection.mjs
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';import crypto from 'node:crypto';
import {auditFilePersistence} from './lib/file-persistence-audit.mjs';
const {FileChangeDomain}=await import(process.argv.includes('--dist')?'../dist/index.mjs':'../src/index.ts'),results=[];
async function test(name,fn){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.stack?.slice(0,1200)??e.message});}}
async function fixture(work,{policy={mode:'full',information:'always'},training=4}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'paired-projection-'));let now=10000;const write=(revision,good)=>{for(let i=0;i<2;i++)fs.writeFileSync(path.join(root,'input','s'+i+'.txt'),JSON.stringify({schema:'config.v1',revision,value:i===good?42:-1,unit:'ms'}));};fs.mkdirSync(path.join(root,'input'));write(0,0);
 const options={root,tenantId:'paired-projection-fixture',scopes:['s0','s1'],seed:17,mode:'full',objective:'valid-config',forecast:'task-window',information:'always',trainingInformation:'always',conditionalMemory:{version:'discounted-task-evidence.v1',halfLifeTasks:4},observationLearning:'verified-query-closure.v1',evidencePersistence:{version:'acquired-transition.v1',maxLagMs:3000,minimumPairs:1},evidenceTraining:'query-matched-preference.v1',evidenceMarginal:'query-goal-joint.v1',actionSampling:'epsilon-uniform-48.v1',actionEntropy:{method:'host-uniform-48.v1',sourceId:'fixed-projection-fixture',draw:()=>0},informationEntropy:{method:'host-uniform-48.v1',sourceId:'fixed-query-fixture',draw:()=>0},now:()=>now,...(training===0?policy:{})};let d=new FileChangeDomain(options);
 async function pair(i,phase='eval',goalGood=(i>>1)%2){const at=10000+i*6000,target={id:'g'+i,windowStart:at+3000,windowEnd:at+4000,deadlineAt:at+5000};now=at;await d.plan({id:'q'+i,phase,purpose:'observation-only',windowStart:at,windowEnd:at+1000,deadlineAt:at+2000,evidencePlan:{context:'opaque-context',target}});write(2*i+1,i%2);now=at+1000;await d.acquireInformation('q'+i);const q=d.closeUnexecuted('q'+i,'projection fixture');now=at+3000;await d.plan({...target,phase,informationAccess:'unavailable',evidenceFrom:{context:'opaque-context',taskId:q.task.id}});write(2*i+2,goalGood);now=at+4000;await d.execute(target.id);const g=d.settle(target.id);return {query:q,goal:g};}
 try{for(let i=0;i<training;i++)await pair(i,'train');const branch=training?d.trainingBranch({...policy,...(policy.mode==='shuffled'?{feedbackAblation:'observed-scope-permutation.v1'}:{})}):d.snapshot();fs.writeFileSync(path.join(root,'state.json'),JSON.stringify(branch));const reopened={...options,...branch.config,actionEntropy:options.actionEntropy,informationEntropy:options.informationEntropy};d=new FileChangeDomain(reopened);await work({get d(){return d;},pair,i:training,options:reopened,root});}finally{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true});}
}
const projector=d=>{assert.equal(typeof d.evidenceReplayProjector,'function','paired learner transition projection is missing');return d.evidenceReplayProjector();};
const diskImage=root=>Object.fromEntries(fs.readdirSync(root,{recursive:true}).filter(p=>fs.statSync(path.join(root,p)).isFile()).sort().map(p=>[p,crypto.createHash('sha256').update(fs.readFileSync(path.join(root,p))).digest('hex')]));
await test('a frozen projection reproduces the complete live paired learning state numerically without changing the live learner',()=>fixture(async f=>{
 const before=f.d.snapshot(),project=projector(f.d),branch=await f.pair(f.i),after=f.d.snapshot(),disk=diskImage(f.root),out=project(branch);
 assert.equal(out.version,'file-evidence-replay-projection.v1');assert.equal(out.hypothetical,true);assert.equal(out.policyValueIdentifiable,false);
 assert.deepEqual(out.checkpoint,after.learner);assert.deepEqual(f.d.snapshot(),after);assert.deepEqual(diskImage(f.root),disk);
 assert.equal(out.checkpoint.goalStage.events.length,before.learner.goalStage.events.length+1);assert.equal(out.checkpoint.queryStage.events.length,before.learner.queryStage.events.length+1);
 const e=out.checkpoint.goalStage.events.at(-1),scope=branch.goal.decision.chosenModel,mu=branch.goal.decision.behaviorProbabilities[scope],y=JSON.parse(Buffer.from(branch.goal.observation.files[scope],'base64')).value>=0;
 assert.equal(e.selectedScope,scope);assert.equal(e.behaviorProbability,mu);assert.equal(e.outcome,y);
 const prior=before.learner.goalStage.events.filter(e=>e.scope===scope),w=prior.reduce((n,e)=>n+1/e.behaviorProbability,0),wy=prior.reduce((n,e)=>n+Number(e.outcome)/e.behaviorProbability,0),forecast=f.d.learner.goalStageForecast('opaque-context','eval').scopes[scope];
 assert.equal(forecast.weight,w+1/mu);assert.equal(forecast.successWeight,wy+Number(y)/mu);assert.equal(forecast.probability,(1+wy+Number(y)/mu)/(2+w+1/mu));
 const qo=branch.query.information.observation,rows=before.learner.queryStage.events.filter(e=>e.scope===qo.scope),qy=JSON.parse(Buffer.from(qo.bytes,'base64')).value>=0;
 assert.equal(f.d.learner.queryStageForecast('opaque-context','eval').scopes[qo.scope].probability,(1+rows.filter(e=>e.label).length+Number(qy))/(3+rows.length));
 auditFilePersistence(after);assert.deepEqual(new FileChangeDomain(f.options).snapshot(),after);
}));
await test('none, frozen, reset, shuffled and static projections obey the same real update controls',async()=>{
 for(const policy of [{mode:'full',information:'none'},{mode:'frozen',information:'always'},{mode:'reset',information:'always'},{mode:'shuffled',information:'always'},{mode:'static',information:'none'}])await fixture(async f=>{const before=f.d.snapshot(),project=projector(f.d),branch=await f.pair(f.i),s=f.d.snapshot();assert.deepEqual(project(branch).checkpoint,s.learner);if(policy.mode==='frozen'||policy.mode==='static')assert.deepEqual(s.learner.goalStage,before.learner.goalStage);if(policy.information==='none')assert.deepEqual(s.learner.queryStage,before.learner.queryStage);if(policy.mode==='reset')assert.equal(s.learner.goalStage.events.length,1);if(policy.mode==='shuffled')assert.equal(s.learner.goalStage.events.at(-1).evidenceKind,'synthetic-feedback');},{policy});
});
await test('disabled query, pair, direct-use and marginal updates share the real factorial controls',async()=>{
 const base={version:'factorial-evidence.v1',acquisition:'half-uniform-two-scope.v1',directUse:true,labelUpdates:true,transitionUpdates:true,experimentalPreference:'alternating'};
 for(const changes of [{labelUpdates:false},{transitionUpdates:false},{goalMarginalUpdates:false},{directUse:false}])await fixture(async f=>{
  const before=f.d.snapshot(),project=projector(f.d),branch=await f.pair(f.i),after=f.d.snapshot();assert.deepEqual(project(branch).checkpoint,after.learner);auditFilePersistence(after);
  if(changes.labelUpdates===false)assert.deepEqual(after.learner.queryStage,before.learner.queryStage);
  if(changes.transitionUpdates===false)assert.deepEqual(after.learner.evidencePersistence,before.learner.evidencePersistence);
  if(changes.goalMarginalUpdates===false)assert.deepEqual(after.learner.goalStage,before.learner.goalStage);
  if(changes.directUse===false)assert.deepEqual(branch.goal.priorDecision.context.conditionalPredictions,branch.query.information.decision.context.evidenceValue.marginal);
 },{policy:{mode:'full',information:'value',evidenceIntervention:{...base,...changes}}});
});
await test('branch calls and returned checkpoint mutation cannot contaminate the frozen source or another branch',()=>fixture(async f=>{const project=projector(f.d),branch=await f.pair(f.i),live=f.d.snapshot(),input=structuredClone(branch),a=project(branch),expected=structuredClone(a);a.checkpoint.goalStage.events.length=0;a.checkpoint.world={};assert.deepEqual(project(branch),expected);assert.deepEqual(branch,input);assert.deepEqual(f.d.snapshot(),live);const broken=structuredClone(branch);broken.goal.decision.behaviorProbabilities=null;assert.throws(()=>project(broken));assert.deepEqual(project(branch),expected);assert.deepEqual(f.d.snapshot(),live);await f.pair(f.i+1);const advanced=f.d.snapshot();assert.deepEqual(project(branch),expected);assert.deepEqual(f.d.snapshot(),advanced);}));
await test('unacquired and unselected semantic labels cannot train projected target models',()=>fixture(async f=>{
 const project=projector(f.d),branch=await f.pair(f.i),a=project(branch),other=structuredClone(branch);
 const flip=b=>{const v=JSON.parse(Buffer.from(b,'base64'));v.value=v.value<0?42:-1;return Buffer.from(JSON.stringify(v)).toString('base64');};
 const qOther=['s0','s1'].find(s=>s!==other.query.information.observation.scope),gOther=['s0','s1'].find(s=>s!==other.goal.decision.chosenModel);
 other.query.observation.files[qOther]=flip(other.query.observation.files[qOther]);other.goal.baseline[qOther]=other.query.observation.files[qOther];other.query.verdict.accepted[qOther]=!other.query.verdict.accepted[qOther];
 other.goal.observation.files[gOther]=flip(other.goal.observation.files[gOther]);other.goal.verdict.accepted[gOther]=!other.goal.verdict.accepted[gOther];
 // A different hypothetical inventory needs its own truthful baseline receipt.
 // Audit receipts must differ; all learned model parameters and events must not.
 for(const d of [other.goal.priorDecision,other.goal.decision])d.context.baselineDigests[qOther]=crypto.createHash('sha256').update(Buffer.from(other.goal.baseline[qOther],'base64')).digest('hex');
 const b=project(other),models=x=>{const copy=structuredClone(x.checkpoint);delete copy.plasticity.decisions;return copy;};
 assert.notDeepEqual(b.checkpoint.plasticity.decisions,a.checkpoint.plasticity.decisions);assert.deepEqual(models(b),models(a));
}));
await test('foreign context, changed original forecast, false goal result, unknown attempts and altered budgets are rejected before projection',()=>fixture(async f=>{
 const project=projector(f.d),branch=await f.pair(f.i),expected=project(branch),mutations=[
  b=>b.goal.task.evidenceFrom.context='foreign',b=>b.goal.verdict.goalAchieved=!b.goal.verdict.goalAchieved,
  b=>b.query.decision.predictions.s0=.987,b=>b.query.information.attempts=2,b=>b.goal.information.observation={scope:'s0'},
  b=>b.goal.execution=undefined,b=>b.goal.priorDecision.context.actionRandomization.numerator=-1,
  b=>b.query.information.decision.behaviorProbabilities=null,b=>b.goal.decision.context.resourceBudget.total=0,
  b=>b.query.information.decision.context.evidenceValue.marginal.s0=.99,b=>b.goal.decision.context.conditionalEvidence={},
  b=>b.goal.verdict.goalAchieved=null,b=>b.query.operationId='foreign',b=>b.query.information.decision.context.quotedCost=0,
  b=>b.goal.information.decision.context.unit='currency',b=>b.query.decision.context.predictionTarget='goal-achieved',
 ];
 for(const mutate of mutations){const bad=structuredClone(branch);mutate(bad);assert.throws(()=>project(bad));assert.deepEqual(project(branch),expected);}
}));
await test('bounded-log and accumulated calibration state are projected exactly and remain restartable',()=>fixture(async f=>{const before=f.d.snapshot(),project=projector(f.d),branch=await f.pair(f.i),after=f.d.snapshot(),out=project(branch);assert.equal(before.learner.plasticity.events.length,10);assert.equal(before.learner.plasticity.learner.calibrator.platt.steps,40);assert.equal(out.checkpoint.plasticity.learner.calibrator.platt.steps,41);assert.deepEqual(out.checkpoint,after.learner);auditFilePersistence(after);assert.deepEqual(new FileChangeDomain(f.options).snapshot(),after);},{training:40}));
await test('an actually activated calibrator and trimmed audit anchor survive projection and independent restart',()=>fixture(async f=>{
 for(let i=0;i<60;i++)await f.pair(i,'eval',0);
 const before=f.d.snapshot(),cal=before.learner.plasticity.learner.calibrator;assert.equal(cal.active,true);assert.equal(cal.activatedAt,60);assert.equal(cal.platt.steps,60);assert.equal(before.learner.plasticity.events.length,10);
 const project=projector(f.d),branch=await f.pair(60,'eval',1),after=f.d.snapshot(),out=project(branch);assert.equal(branch.goal.verdict.goalAchieved,false);assert.deepEqual(out.checkpoint,after.learner);
 const next=out.checkpoint.plasticity.learner.calibrator;assert.equal(next.active,true);assert.equal(next.activatedAt,60);assert.equal(next.platt.steps,61);assert.ok(next.platt.b<cal.platt.b);
 const audit=auditFilePersistence(after);assert.equal(audit.learning.calibrationActive,true);assert.equal(audit.learning.calibrationActivatedAt,60);assert.equal(audit.learning.auditAnchorVerified,true);assert.deepEqual(new FileChangeDomain(f.options).snapshot(),after);
},{training:0,policy:{mode:'full',information:'value',evidenceIntervention:{version:'factorial-evidence.v1',acquisition:'half-uniform-two-scope.v1',directUse:false,labelUpdates:false,transitionUpdates:false,goalMarginalUpdates:false,experimentalPreference:'none'}}}));
const report={suite:'file-paired-projection',classification:'synthetic real-update projection equivalence; not a future policy value certificate',results},i=process.argv.indexOf('--report');if(i>=0)fs.writeFileSync(process.argv[i+1],JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));if(results.some(r=>!r.passed))process.exitCode=1;
