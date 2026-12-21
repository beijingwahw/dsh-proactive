// Run: node --import tsx scripts/verify-file-goal-value.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {FileChangeLearner} from '../src/runtime/file-change-learner.ts';
const {FileChangeDomain}=await import(process.argv.includes('--dist')?'../dist/index.mjs':'../src/runtime/file-change-domain.ts');
const results=[];
async function check(name,fn){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.message});}}
function learningRecord(learner,{success=true,changed=true,id='original',at=10000,phase='train'}={}){
  const choice=learner.choose(at,phase);
  const decision={id,at,nodeId:id,taskType:'verified-file-change',chosenModel:choice.chosen,candidates:['s0','s1'],policyVersion:'valid-config-change.v1/full',
    context:{metric:'valid-config-change.v1',conditionalPredictions:choice.conditionalPredictions},predictions:choice.predictions,behaviorProbabilities:choice.probabilities,budget:{tokens:0,cost:null,wallClockMs:1100}};
  learner.capture(decision);
  return {task:{id,phase,windowStart:at,windowEnd:at+1000,deadlineAt:at+1100},decision,observation:{at:at+1000,files:{},artifact:'{}'},
    verdict:{status:success?'goal-achieved':'goal-not-achieved',goalAchieved:changed&&success,changed:{s0:changed,s1:true},conditionalEligible:changed,accepted:{s0:success,s1:!success},
      netValue:success?8.3:-2.2,costs:{reasoning:.2,waiting:.1,action:1,verification:.4,failure:success?0:.5,total:success?1.7:2.2}}};
}
await check('identical change trajectories with different verified goals change the actual next distribution',()=>{
  const good=new FileChangeLearner(['s0','s1'],'full',17,'valid-config'),bad=new FileChangeLearner(['s0','s1'],'full',17,'valid-config');
  good.learn(learningRecord(good,{success:true}));bad.learn(learningRecord(bad,{success:false}));
  assert.deepEqual(good.snapshot().world,bad.snapshot().world);
  const a=good.choose(11000,'eval'),b=bad.choose(11000,'eval');
  assert.equal(a.conditionalPredictions.s0,.625);assert.equal(b.conditionalPredictions.s0,.375);
  assert.ok(Math.abs(a.probabilities.s0-.95)<1e-12);assert.ok(Math.abs(b.probabilities.s1-.95)<1e-12);assert.notEqual(a.chosen,b.chosen);
});
await check('conditional calibration uses the frozen conditional forecast rather than joint forecast or posterior',()=>{
  const learner=new FileChangeLearner(['s0','s1'],'full',17,'valid-config'),r=learningRecord(learner,{success:false});
  learner.learn(r);const e=learner.events().at(-1);
  assert.equal(r.decision.predictions.s0,.125);assert.equal(e.forecastP,.5);assert.equal(e.decisionId,'original/conditional-goal');
  assert.equal(e.taskContext,'file-goal-given-change');assert.equal(e.success,false);
});
await check('unchanged source is not a negative conditional goal label',()=>{
  const learner=new FileChangeLearner(['s0','s1'],'full',17,'valid-config'),r=learningRecord(learner,{success:true,changed:false});
  learner.learn(r);assert.equal(learner.events().length,0);assert.equal(learner.choose(11000,'eval').conditionalPredictions.s0,.5);
});
await check('value-frozen keeps updating the same world while withholding goal learning',()=>{
  const learner=new FileChangeLearner(['s0','s1'],'value-frozen',17,'valid-config'),r=learningRecord(learner,{success:false,phase:'eval'});
  learner.learn(r);assert.ok(learner.snapshot().world.scopeHazard.events.length>0);assert.equal(learner.events().length,0);
  assert.equal(learner.choose(11000,'eval').conditionalPredictions.s0,.5);
});
await check('predicted net value uses signed benefits and all fixed tariff components',()=>{
  const learner=new FileChangeLearner(['s0','s1'],'full',17,'valid-config'),p=learner.choose(10000,'train');
  assert.equal(p.predictions.s0,.125);assert.ok(Math.abs(p.expectedNetValue.s0-(10*.125-.2-.1-1-.4-.5*(1-.125)))<1e-12);
  assert.ok(p.expectedNetValue.s0<0);
});
async function domainFixture(work){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'file-value-'));let clock=10000;
  fs.mkdirSync(path.join(root,'input'));for(const scope of ['s0','s1'])fs.writeFileSync(path.join(root,'input',scope+'.txt'),JSON.stringify({schema:'config.v1',revision:0,value:1,unit:'ms'}));
  const config={root,scopes:['s0','s1'],tenantId:'value-test',seed:17,mode:'full',objective:'valid-config',now:()=>clock};
  try{await work({root,config,domain:new FileChangeDomain(config),setClock:t=>{clock=t;},write:(s,object)=>fs.writeFileSync(path.join(root,'input',s+'.txt'),JSON.stringify(object))});}
  finally{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true});}
}
await check('real changed invalid configuration with matching manifest fails independent business acceptance',()=>domainFixture(async f=>{
  const r=await f.domain.plan({id:'bad-config',phase:'train',windowStart:10000,windowEnd:11000,deadlineAt:11100});
  f.write(r.decision.chosenModel,{schema:'config.v1',revision:1,value:-1,unit:'ms'});f.setClock(11000);await f.domain.execute(r.task.id);
  const settled=f.domain.settle(r.task.id);assert.equal(settled.verdict.goalAchieved,false);assert.equal(settled.verdict.reason,'configuration-schema-invalid');
  assert.equal(f.domain.operations.get(r.operationId).state,'tool-completed');assert.ok(settled.verdict.netValue<0);
}));
await check('conditional prediction and semantic learning survive actual domain restart',()=>domainFixture(async f=>{
  const r=await f.domain.plan({id:'valid-config',phase:'train',windowStart:10000,windowEnd:11000,deadlineAt:11100});
  assert.equal(r.decision.context.conditionalPredictions.s0,.5);
  f.write(r.decision.chosenModel,{schema:'config.v1',revision:1,value:10,unit:'ms'});f.setClock(11000);await f.domain.execute(r.task.id,'prospective');f.domain.settle(r.task.id);
  const restored=new FileChangeDomain(f.config);assert.deepEqual(restored.learner.snapshot(),f.domain.learner.snapshot());assert.equal(restored.learner.events().at(-1).forecastP,.5);
  assert.equal(restored.settle(r.task.id).verdict.goalAchieved,true);
}));
await check('late verification and invalid artifacts do not teach conditional acceptance',async()=>{
  for(const late of [false,true])await domainFixture(async f=>{
    const r=await f.domain.plan({id:'censored-config',phase:'train',windowStart:10000,windowEnd:11000,deadlineAt:11100});
    f.write(r.decision.chosenModel,{schema:'config.v1',revision:1,value:10,unit:'ms'});f.setClock(11000);await f.domain.execute(r.task.id);
    if(late)f.setClock(11101);else{const file=f.domain.artifactPath(r.operationId),a=JSON.parse(fs.readFileSync(file));a.digest='0'.repeat(64);fs.writeFileSync(file,JSON.stringify(a));}
    const out=f.domain.settle(r.task.id);assert.equal(out.verdict.goalAchieved,false);assert.equal(out.verdict.conditionalEligible,false);assert.equal(f.domain.learner.events().length,0);
  });
});
await check('unknown objective fails before any write or business operation',()=>domainFixture(async f=>{
  assert.throws(()=>new FileChangeDomain({...f.config,objective:'made-up'}));assert.equal(fs.existsSync(path.join(f.root,'state.json')),false);
}));
await check('shuffled feedback changes neither true goal evidence nor world trajectories',()=>{
  const actual=new FileChangeLearner(['s0','s1'],'full',17,'valid-config'),shuffled=new FileChangeLearner(['s0','s1'],'shuffled',17,'valid-config');
  const a=learningRecord(actual,{success:true,phase:'eval'}),b=learningRecord(shuffled,{success:true,phase:'eval'}),frozen=structuredClone(b.verdict);
  actual.learn(a);shuffled.learn(b);assert.deepEqual(actual.snapshot().world,shuffled.snapshot().world);assert.deepEqual(b.verdict,frozen);
  assert.equal(actual.events().at(-1).success,true);assert.equal(shuffled.events().at(-1).success,false);assert.equal(shuffled.events().at(-1).evidenceKind,'synthetic-feedback');
});
await check('original conditional forecast cannot be reconstructed from an amended snapshot context',()=>domainFixture(async f=>{
  const r=await f.domain.plan({id:'immutable-component',phase:'train',windowStart:10000,windowEnd:11000,deadlineAt:11100});
  f.write(r.decision.chosenModel,{schema:'config.v1',revision:1,value:10,unit:'ms'});f.setClock(11000);await f.domain.execute(r.task.id);f.domain.settle(r.task.id);
  const s=f.domain.snapshot();s.records[0].decision.context.conditionalPredictions.s0=.9;fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(s));
  assert.throws(()=>new FileChangeDomain(f.config));
}));
await check('real hosts may persist a decision before a future window without forging its timestamp',()=>domainFixture(async f=>{
  const r=await f.domain.plan({id:'future-window',phase:'train',windowStart:10100,windowEnd:11100,deadlineAt:11200});
  assert.equal(r.decision.at,10000);assert.equal(r.decision.context.windowStart,10100);
  const restored=new FileChangeDomain(f.config);assert.equal(restored.records()[0].decision.at,10000);
  f.write(r.decision.chosenModel,{schema:'config.v1',revision:1,value:10,unit:'ms'});f.setClock(11100);await restored.execute(r.task.id);
  assert.equal(restored.settle(r.task.id).verdict.goalAchieved,true);
}));
await check('planning that crosses the window start rolls back all preparation before any effect',()=>domainFixture(async f=>{
  const before=f.domain.snapshot(),original=f.domain.goals.decompose.bind(f.domain.goals);
  f.domain.goals.decompose=async id=>{const steps=await original(id);f.setClock(10001);return steps;};
  await assert.rejects(f.domain.plan({id:'late-plan',phase:'train',windowStart:10000,windowEnd:11000,deadlineAt:11100}));
  assert.deepEqual(f.domain.snapshot(),before);assert.equal(fs.existsSync(path.join(f.root,'state.json')),false);
}));
await check('clock regression cannot consume results that were observed in the future',()=>domainFixture(async f=>{
  const r=await f.domain.plan({id:'first',phase:'train',windowStart:10000,windowEnd:11000,deadlineAt:11100});
  f.write(r.decision.chosenModel,{schema:'config.v1',revision:1,value:10,unit:'ms'});f.setClock(11000);await f.domain.execute(r.task.id);f.domain.settle(r.task.id);
  f.setClock(10900);await assert.rejects(f.domain.plan({id:'future-feedback',phase:'eval',windowStart:11100,windowEnd:12100,deadlineAt:12200}),/observed|backwards/);
}));
for(const r of results)console.log(`${r.passed?'PASS':'FAIL'} ${r.name}${r.error?`: ${r.error}`:''}`);
const i=process.argv.indexOf('--report');if(i>=0)fs.writeFileSync(process.argv[i+1],JSON.stringify({suite:'file-goal-value',results},null,2));if(results.some(r=>!r.passed))process.exitCode=1;
