// Run: node --import tsx scripts/verify-file-finite-evidence-domain.mjs
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import assert from 'node:assert/strict';
import {createFileFiniteEvidenceStudy} from '../src/runtime/file-finite-evidence-study.ts';
const {FileChangeDomain}=await import(process.argv.includes('--dist')?'../dist/index.mjs':'../src/index.ts'),results=[];
const world=()=>({version:'file-finite-evidence-world.v1',scopes:['s0','s1'],assumptions:['independent-pairs-given-model-and-context','all-scopes-revised','on-time-valid-manifest','query-does-not-alter-target','selection-uses-only-recorded-history-and-acquired-query'],models:[
 {id:'m0',prior:.5,contexts:{c:[{query:[false,true],goal:[false,true],probability:.5},{query:[true,false],goal:[true,false],probability:.5}]}},
 {id:'m1',prior:.5,contexts:{c:[{query:[false,true],goal:[true,false],probability:.5},{query:[true,false],goal:[false,true],probability:.5}]}}]});
async function test(name,fn){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.stack?.slice(0,1800)??e.message});}}
async function fixture(work,patch={}){const root=fs.mkdtempSync(path.join(os.tmpdir(),'finite-domain-'));let now=10000;fs.mkdirSync(path.join(root,'input'));
 const write=(revision,good)=>{for(let i=0;i<2;i++)fs.writeFileSync(path.join(root,'input','s'+i+'.txt'),JSON.stringify({schema:'config.v1',revision,value:i===good?42:-1,unit:'ms'}));};write(0,0);
 const options={root,tenantId:'finite-domain-fixture',scopes:['s0','s1'],seed:17,mode:'full',objective:'valid-config',forecast:'task-window',information:'always',trainingInformation:'always',conditionalMemory:{version:'discounted-task-evidence.v1',halfLifeTasks:4},observationLearning:'verified-query-closure.v1',evidencePersistence:{version:'acquired-transition.v1',maxLagMs:3000,minimumPairs:1},evidenceTraining:'query-matched-preference.v1',evidenceMarginal:'query-goal-joint.v1',actionSampling:'epsilon-uniform-48.v1',actionEntropy:{method:'host-uniform-48.v1',sourceId:'finite-mechanism-fixture',draw:()=>0},now:()=>now,...patch},d=new FileChangeDomain(options);
 async function pair(i,inverse=false){now=10000+i*6000;const target={id:'g'+i,windowStart:now+3000,windowEnd:now+4000,deadlineAt:now+5000};await d.plan({id:'q'+i,phase:'eval',purpose:'observation-only',windowStart:now,windowEnd:now+1000,deadlineAt:now+2000,evidencePlan:{context:'c',target}});write(i*2+1,i%2);now+=1000;await d.acquireInformation('q'+i);d.closeUnexecuted('q'+i,'finite evidence fixture');now=target.windowStart;await d.plan({...target,phase:'eval',informationAccess:'unavailable',evidenceFrom:{context:'c',taskId:'q'+i}});write(i*2+2,inverse?1-i%2:i%2);now=target.windowEnd;await d.execute(target.id);d.settle(target.id);}
 try{await work({root,d,pair,options});}finally{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true});}
}
await test('the domain study consumes only verified actual paired records and preserves original state and disk',()=>fixture(async f=>{
 for(let i=0;i<4;i++)await f.pair(i);const before=f.d.snapshot(),disk=fs.readFileSync(path.join(f.root,'state.json'));
 assert.equal(typeof f.d.evidenceModelStudy,'function','finite world has no verified file-domain entry');const study=f.d.evidenceModelStudy(world());
 assert.equal(study.kind,'model-study-not-execution');assert.deepEqual(study.snapshot.weights,[1,0]);assert.equal(study.snapshot.events.length,4);assert.equal(study.provenance.originalDecisionProbabilities,true);
 const value=study.plan({contexts:['c'],queryBudget:1,creditBudget:3.3,additionalCostPerPair:0,maxNodes:20000});assert.ok(value.choices['inspect:s0'].increment>4);
 assert.deepEqual(f.d.snapshot(),before);assert.deepEqual(fs.readFileSync(path.join(f.root,'state.json')),disk);assert.deepEqual(new FileChangeDomain(f.options).snapshot(),before);
}));
await test('a frozen study cannot be changed by caller mutation or later contradictory real feedback',()=>fixture(async f=>{
 await f.pair(0);assert.equal(typeof f.d.evidenceModelStudy,'function');const config=world(),study=f.d.evidenceModelStudy(config),input={contexts:['c','c'],queryBudget:2,creditBudget:6.6,additionalCostPerPair:0,maxNodes:20000},expected=study.plan(input);
 config.models[0].prior=0;study.snapshot.weights[0]=0;study.snapshot.events.length=0;await f.pair(1,true);
 assert.deepEqual(study.plan(input),expected);const updated=f.d.evidenceModelStudy(world());assert.equal(updated.snapshot.status,'contradicted');assert.equal(updated.plan(input).selected,null);
}));
await test('source model definition and future-context absence remain explicit and are never inferred from stored outcomes',()=>fixture(async f=>{
 await f.pair(0);assert.equal(typeof f.d.evidenceModelStudy,'function');const study=f.d.evidenceModelStudy(world());
 assert.equal(study.plan({contexts:['unseen'],queryBudget:1,creditBudget:3.3,additionalCostPerPair:0,maxNodes:1000}).status,'unidentified-context');
 const bad=world();bad.scopes=['x','y'];assert.throws(()=>f.d.evidenceModelStudy(bad));assert.throws(()=>f.d.evidenceModelStudy());
}));
await test('unqueried and unselected configuration labels cannot enter the finite model evidence',()=>fixture(async f=>{
 await f.pair(0);const source=f.d.snapshot(),expected=createFileFiniteEvidenceStudy(source,world()),changed=structuredClone(source),[q,g]=changed.records;
 const flip=x=>{const v=JSON.parse(Buffer.from(x,'base64'));v.value=v.value<0?42:-1;return Buffer.from(JSON.stringify(v)).toString('base64');};
 const otherQ=['s0','s1'].find(s=>s!==q.information.observation.scope),otherY=['s0','s1'].find(s=>s!==g.decision.chosenModel);
 q.observation.files[otherQ]=flip(q.observation.files[otherQ]);q.verdict.accepted[otherQ]=!q.verdict.accepted[otherQ];g.baseline[otherQ]=q.observation.files[otherQ];
 g.observation.files[otherY]=flip(g.observation.files[otherY]);g.verdict.accepted[otherY]=!g.verdict.accepted[otherY];
 const actual=createFileFiniteEvidenceStudy(changed,world());assert.deepEqual(actual.snapshot,expected.snapshot);assert.deepEqual(actual.forecast('c'),expected.forecast('c'));
}));
await test('unknown original probabilities, unconfirmed operations, forged results and violated world assumptions cannot be reclassified as learning',()=>fixture(async f=>{
 await f.pair(0);const source=f.d.snapshot();for(const mutate of [s=>s.records[0].information.decision.behaviorProbabilities=null,
  s=>s.operations.records.find(o=>o.id===s.records[1].operationId).state='executing',s=>s.records[1].verdict.goalAchieved=false,
  s=>s.records[1].execution=undefined,s=>s.records[0].information.attempts=0,s=>s.records[1].task.evidenceFrom.context='foreign']){
  const bad=structuredClone(source);mutate(bad);assert.throws(()=>createFileFiniteEvidenceStudy(bad,world()));
 }
 const outside=structuredClone(source),q=outside.records[0];q.baseline=structuredClone(q.observation.files);q.verdict.changed={s0:false,s1:false};q.information.observation.qualifies=false;
 assert.throws(()=>createFileFiniteEvidenceStudy(outside,world()),/all-revised/);
 assert.deepEqual(f.d.snapshot(),source);
}));
await test('unqueried target results do not invent a query-goal relationship even when hidden host bytes contain it',()=>fixture(async f=>{
 for(let i=0;i<4;i++)await f.pair(i);const study=f.d.evidenceModelStudy(world());assert.deepEqual(study.snapshot.weights,[.5,.5]);assert.ok(study.snapshot.events.every(e=>e.query.scope===null&&e.query.label===null));
},{information:'none'}));
const report={suite:'file-finite-evidence-domain',classification:'actual bounded file execution feeding an isolated model study; no deployed policy or benefit claim',results},i=process.argv.indexOf('--report');if(i>=0)fs.writeFileSync(process.argv[i+1],JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));if(results.some(r=>!r.passed))process.exitCode=1;
