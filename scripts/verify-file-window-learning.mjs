// Run: node --import tsx scripts/verify-file-window-learning.mjs
import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {FileChangeLearner} from '../src/runtime/file-change-learner.ts';
const {WorldModel}=await import(process.argv.includes('--dist')?'../dist/index.mjs':'../src/world-model.ts');
const {FileChangeDomain}=await import(process.argv.includes('--dist')?'../dist/index.mjs':'../src/runtime/file-change-domain.ts');
const meter=await import('../src/runtime/task-resource-meter.ts').catch(()=>({})),results=[];
async function check(name,fn){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.message});}}
const exposure=(id,start,changed=true)=>({id,context:'file-task/1000',windowStart:start,windowEnd:start+1000,observedAt:start+1001,changes:{s0:changed,s1:!changed}});
await check('observed task windows include negative exposures and do not depend on idle calendar gaps',()=>{
  const short=new WorldModel(),long=new WorldModel();
  for(let i=0;i<8;i++){short.observeScopeWindow(exposure('e'+i,2000*i));long.observeScopeWindow(exposure('e'+i,12000*i));}
  const a=short.forecastScopeWindow('file-task/1000',['s0','s1'],1000,200000),b=long.forecastScopeWindow('file-task/1000',['s0','s1'],1000,200000);
  assert.deepEqual(a.predictions,b.predictions);assert.equal(a.predictions.s0,.9);assert.equal(a.predictions.s1,.1);assert.deepEqual(a.samples,{s0:8,s1:8});
});
await check('future-known, mismatched-duration and unknown exposures cannot become negative training labels',()=>{
  const world=new WorldModel();world.observeScopeWindow(exposure('past',10000));world.observeScopeWindow(exposure('future',20000));
  const a=world.forecastScopeWindow('file-task/1000',['s0','s1','s2'],1000,15000);assert.equal(a.predictions.s0,2/3);assert.equal(a.predictions.s1,1/3);assert.equal(a.predictions.s2,.5);assert.equal(a.samples.s2,0);
  assert.equal(world.forecastScopeWindow('file-task/1000',['s0'],2000,50000).samples.s0,0);
  assert.throws(()=>world.observeScopeWindow({...exposure('unknown',30000),changes:{s0:null}}));
});
await check('stable exposure identity survives recent-window trimming and restart',()=>{
  const world=new WorldModel();for(let i=0;i<40;i++)world.observeScopeWindow(exposure('e'+i,i*2000,i>=8));
  const before=world.forecastScopeWindow('file-task/1000',['s0','s1'],1000,100000),restored=new WorldModel();restored.deserialize(world.serialize());
  restored.observeScopeWindow(exposure('e0',0,false));assert.deepEqual(restored.forecastScopeWindow('file-task/1000',['s0','s1'],1000,100000),before);
  assert.equal(before.samples.s0,32);assert.equal(before.predictions.s0,33/34);assert.throws(()=>restored.observeScopeWindow(exposure('e0',0,true)));
});
await check('new learner forecasts expose their actual task-window target',()=>{
  const l=new FileChangeLearner(['s0','s1'],'full',17,'valid-config','task-window');const choice=l.choose(10000,'train');
  assert.equal(choice.rawPredictions.s0,.5);assert.equal(choice.windowForecast.context,'file-task/1000');assert.equal(choice.windowForecast.samples.s0,0);
});
await check('whole-task meter includes CPU outside named phases and reports exhaustion before dispatch',async()=>{
  assert.equal(typeof meter.TaskResourceMeter,'function');let cpu=0,wall=0;
  const m=new meter.TaskResourceMeter({cpuMs:10,wallMs:100},{cpu:()=>({user:cpu,system:0}),wall:()=>wall});
  await m.phase('plan',()=>{cpu+=1000;wall+=1;});cpu+=11000;wall+=20;
  assert.equal(m.withinBudget(),false);const r=m.finish();assert.equal(r.cpuMs,12);assert.equal(r.phaseCpuMs,1);assert.equal(r.outsidePhaseCpuMs,11);assert.equal(r.elapsedMs,21);
});
async function fixture(fn){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'window-learning-'));let now=10000;fs.mkdirSync(path.join(root,'input'));
  for(const s of ['s0','s1'])fs.writeFileSync(path.join(root,'input',s+'.txt'),JSON.stringify({schema:'config.v1',revision:0,value:1,unit:'ms'}));
  const config={root,scopes:['s0','s1'],tenantId:'window-test',seed:17,mode:'full',objective:'valid-config',forecast:'task-window',information:'value',trainingInformation:'value',now:()=>now};
  try{await fn({root,config,domain:new FileChangeDomain(config),setTime:n=>{now=n;}});}finally{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true});}
}
await check('common training branches preserve original receipts, operation facts and identical learned state',()=>fixture(async f=>{
  const r=await f.domain.plan({id:'train',phase:'train',windowStart:10000,windowEnd:11000,deadlineAt:12000});
  for(const s of ['s0','s1'])fs.writeFileSync(path.join(f.root,'input',s+'.txt'),JSON.stringify({schema:'config.v1',revision:1,value:s==='s0'?42:-1,unit:'ms'}));
  f.setTime(11000);await f.domain.execute(r.task.id);f.domain.settle(r.task.id);
  const original=f.domain.snapshot(),branches=[];
  const frozen=new FileChangeLearner(['s0','s1'],'frozen',17,'valid-config','task-window');frozen.restore(original.learner);
  assert.deepEqual(frozen.choose(20000,'eval').conditionalPredictions,frozen.choose(2000000,'eval').conditionalPredictions);
  for(const mode of ['full','frozen','reset','shuffled','static']){
    const state=f.domain.trainingBranch({mode,information:'none'});assert.deepEqual(state.records,original.records);assert.deepEqual(state.operations,original.operations);assert.deepEqual(state.learner,original.learner);
    fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(state));const branch=new FileChangeDomain({...f.config,mode,information:'none'});assert.deepEqual(branch.learner.snapshot(),original.learner);branches.push(branch);
  }
  f.setTime(13000);const a=await branches[0].plan({id:'full-eval',phase:'eval',windowStart:13000,windowEnd:14000,deadlineAt:15000});
  assert.equal(a.decision.context.worldForecastTarget,'baseline-change-given-file-task');assert.equal(a.decision.context.windowForecast.samples.s0,1);assert.equal(a.information.policy,'none');
  assert.throws(()=>branches[0].trainingBranch({mode:'frozen',information:'value'}));
}));
await check('invalid world evidence restore is atomic and cannot smuggle future or duplicate labels',()=>{
  const world=new WorldModel();world.observeScopeWindow(exposure('past',10000));const original=world.serialize();
  for(const mutate of [s=>s.scopeWindows.records[0].changes.s0=null,s=>s.scopeWindows.records.push(s.scopeWindows.records[0]),s=>s.scopeWindows.records[0].observedAt=10000]){
    const s=structuredClone(original);mutate(s);assert.throws(()=>world.deserialize(s));assert.deepEqual(world.serialize(),original);
  }
});
await check('resource failures remain charged and finishing does not extend or erase the task envelope',async()=>{
  let cpu=0,wall=0;const m=new meter.TaskResourceMeter({cpuMs:10,wallMs:100},{cpu:()=>({user:cpu,system:0}),wall:()=>wall});
  await assert.rejects(m.phase('action',()=>{cpu=6000;wall=30;throw new Error('effect response lost');}));const before=m.finish();
  assert.equal(before.cpuMs,6);assert.equal(before.phases[0].error,'effect response lost');cpu=15000;wall=200;assert.deepEqual(m.finish(),before);await assert.rejects(m.phase('retry',()=>{}));
});
await check('resource budget is frozen at task entry rather than retained by mutable reference',()=>{
  let cpu=0;const budget={cpuMs:10,wallMs:100},m=new meter.TaskResourceMeter(budget,{cpu:()=>({user:cpu,system:0}),wall:()=>1});
  budget.cpuMs=1000;cpu=11000;assert.equal(m.withinBudget(),false);assert.equal(m.finish().budget.cpuMs,10);
});
await check('cached history remains isolated while new operation facts and negative exposures reach disk',()=>fixture(async f=>{
  const r=await f.domain.plan({id:'sealed',phase:'train',windowStart:10000,windowEnd:11000,deadlineAt:12000});
  assert.throws(()=>f.domain.trainingBranch({mode:'frozen',information:'none'}));
  for(const s of ['s0','s1'])fs.writeFileSync(path.join(f.root,'input',s+'.txt'),JSON.stringify({schema:'config.v1',revision:1,value:42,unit:'ms'}));
  f.setTime(11000);await f.domain.execute(r.task.id);f.domain.settle(r.task.id);const first=f.domain.records()[0];
  const exposed=f.domain.snapshot();exposed.records[0].verdict.goalAchieved=false;exposed.learner.world.scopeWindows.records[0].changes.s0=false;
  f.domain.operations.requestCancellation(r.information.operationId);let disk=JSON.parse(fs.readFileSync(path.join(f.root,'state.json')));
  assert.deepEqual(disk,f.domain.snapshot());assert.deepEqual(disk.records[0],first);assert.equal(disk.operations.records.find(o=>o.id===r.information.operationId).cancelRequested,true);
  f.setTime(13000);const next=await f.domain.plan({id:'negative',phase:'train',windowStart:13000,windowEnd:14000,deadlineAt:15000});
  f.setTime(14000);await f.domain.execute(next.task.id);assert.equal(f.domain.settle(next.task.id).verdict.goalAchieved,false);
  disk=JSON.parse(fs.readFileSync(path.join(f.root,'state.json')));assert.deepEqual(disk,f.domain.snapshot());const restored=new FileChangeDomain(f.config);assert.deepEqual(restored.learner.snapshot(),disk.learner);
  const prediction=restored.learner.choose(16000,'train');assert.equal(prediction.rawPredictions.s0,.5);assert.equal(prediction.windowForecast.samples.s0,2);
}));
for(const r of results)console.log(`${r.passed?'PASS':'FAIL'} ${r.name}${r.error?`: ${r.error}`:''}`);
const arg=process.argv.indexOf('--report');if(arg>=0)fs.writeFileSync(process.argv[arg+1],JSON.stringify({suite:'file-window-learning',results},null,2));if(results.some(r=>!r.passed))process.exitCode=1;
