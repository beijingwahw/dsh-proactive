// Run: node --import tsx scripts/verify-file-information.mjs
import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
const {FileChangeDomain}=await import(process.argv.includes('--dist')?'../dist/index.mjs':'../src/runtime/file-change-domain.ts');
const policy=await import('../src/runtime/file-information-policy.ts').catch(()=>({})),results=[];
async function check(name,fn){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.message});}}
await check('information value integrates actual epsilon-greedy downstream choices',()=>{
  assert.equal(typeof policy.chooseFileInformation,'function');
  const v=policy.chooseFileInformation({s0:.5,s1:.5},'value',.4);
  assert.equal(v.selected,'inspect:s0');assert.ok(Math.abs(v.predictedGain['inspect:s0']-1.9625)<1e-12);
  assert.deepEqual(v.probabilities,{none:0,'inspect:s0':1,'inspect:s1':0});
});
await check('low-value information is declined and arbitrary unknown probabilities are not invented',()=>{
  assert.equal(policy.chooseFileInformation({s0:.99,s1:.99},'value',.4).selected,'none');
  assert.throws(()=>policy.chooseFileInformation({s0:null,s1:.5},'value',.4));
});
async function fixture(work,information='value'){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'file-information-'));let now=10000;
  fs.mkdirSync(path.join(root,'input'));for(const s of ['s0','s1'])fs.writeFileSync(path.join(root,'input',s+'.txt'),JSON.stringify({schema:'config.v1',revision:0,value:1,unit:'ms'}));
  const config={root,scopes:['s0','s1'],tenantId:'information-test',seed:17,mode:'full',objective:'valid-config',information,now:()=>now};
  try{await work({root,config,domain:new FileChangeDomain(config),setNow:t=>{now=t;},write:(s,valid)=>fs.writeFileSync(path.join(root,'input',s+'.txt'),JSON.stringify({schema:'config.v1',revision:1,value:valid?42:-1,unit:'ms'}))});}
  finally{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true});}
}
await check('paid evidence changes the action but preserves all original pre-observation forecasts',()=>fixture(async f=>{
  const r=await f.domain.plan({id:'task',phase:'eval',windowStart:10000,windowEnd:11000,deadlineAt:12000});
  assert.equal(r.information.decision.chosenModel,'inspect:s0');const prior=structuredClone(r.decision);
  f.write('s0',false);f.write('s1',true);f.setNow(11000);await f.domain.execute('task');const result=f.domain.settle('task');
  assert.deepEqual(result.priorDecision,prior);assert.equal(result.decision.chosenModel,'s1');assert.equal(result.decision.context.informationDecisionId,r.information.decision.id);
  assert.equal(result.information.observation.qualifies,false);assert.equal(result.verdict.goalAchieved,true);assert.equal(result.verdict.costs.information,.4);
  assert.equal(f.domain.operations.list().length,2);assert.equal(f.domain.learner.events().length,2);
}));
await check('information alone never creates a goal dividend and actual query evidence survives restart',()=>fixture(async f=>{
  const r=await f.domain.plan({id:'task',phase:'eval',windowStart:10000,windowEnd:11000,deadlineAt:12000});
  f.write('s0',true);f.write('s1',false);f.setNow(11000);await f.domain.acquireInformation('task');
  assert.equal(f.domain.records()[0].verdict,undefined);assert.equal(f.domain.learner.events().length,0);
  const restored=new FileChangeDomain(f.config);await restored.acquireInformation('task');assert.equal(restored.operations.list().length,1);
  await restored.execute('task');assert.equal(restored.settle('task').verdict.goalAchieved,true);
}));
await check('verification uses completion time, not an earlier timestamp before reading evidence',()=>fixture(async f=>{
  const r=await f.domain.plan({id:'timed',phase:'eval',windowStart:10000,windowEnd:11000,deadlineAt:11100});f.write(r.decision.chosenModel,true);f.setNow(11000);await f.domain.execute('timed');
  const original=f.domain.readInventory.bind(f.domain);f.domain.readInventory=()=>{const files=original();f.setNow(11101);return files;};
  const v=f.domain.settle('timed').verdict;assert.equal(v.goalAchieved,false);assert.equal(v.reason,'verification-expired');
},'none'));
await check('query effect survives post-effect checkpoint failure and is recovered without reading the changed source again',()=>fixture(async f=>{
  const r=await f.domain.plan({id:'query-crash',phase:'train',windowStart:10000,windowEnd:11000,deadlineAt:12000});
  f.write('s0',true);f.setNow(11000);const flush=f.domain.flush.bind(f.domain);let fail=true;
  f.domain.flush=()=>{if(fail&&fs.existsSync(f.domain.artifactPath(r.information.operationId)))throw new Error('disk after query effect');flush();};
  await assert.rejects(f.domain.acquireInformation(r.task.id));
  const saved=JSON.parse(fs.readFileSync(path.join(f.root,'state.json')));assert.equal(saved.operations.records[0].state,'in-flight');
  fail=false;f.write('s0',false);const restored=new FileChangeDomain(f.config);await restored.acquireInformation(r.task.id);
  const record=restored.records()[0];assert.equal(record.information.observation.qualifies,true);assert.equal(restored.operations.list()[0].attempts.length,1);
  assert.equal(restored.operations.list()[0].state,'effect-confirmed');assert.equal(restored.learner.events().length,0);
  await restored.execute(r.task.id);restored.settle(r.task.id);const final=new FileChangeDomain(f.config);
  assert.deepEqual(final.learner.snapshot(),restored.learner.snapshot());assert.equal(final.records()[0].verdict.goalAchieved,false);
}));
await check('missing query result stays unknown and never triggers a second automatic query',()=>fixture(async f=>{
  const r=await f.domain.plan({id:'lost-query',phase:'train',windowStart:10000,windowEnd:11000,deadlineAt:12000});f.setNow(11000);
  const read=f.domain.readFile.bind(f.domain);f.domain.readFile=()=>{throw new Error('read response lost');};
  await assert.rejects(f.domain.acquireInformation(r.task.id));f.domain.readFile=read;
  await assert.rejects(f.domain.acquireInformation(r.task.id),/unknown/);assert.equal(f.domain.operations.list()[0].attempts.length,1);
  const restored=new FileChangeDomain(f.config);await assert.rejects(restored.execute(r.task.id),/unknown/);
  assert.equal(restored.operations.list().length,1);assert.equal(restored.operations.list()[0].state,'outcome-unknown');
}));
await check('query cancellation is orthogonal to the durable evidence fact',()=>fixture(async f=>{
  const r=await f.domain.plan({id:'cancel-query',phase:'train',windowStart:10000,windowEnd:11000,deadlineAt:12000});f.write('s0',true);f.setNow(11000);
  await f.domain.acquireInformation(r.task.id);f.domain.operations.requestCancellation(r.information.operationId);
  const restored=new FileChangeDomain(f.config);await restored.acquireInformation(r.task.id);
  const op=restored.operations.get(r.information.operationId);assert.equal(op.cancelRequested,true);assert.equal(op.state,'effect-confirmed');assert.equal(op.attempts.length,1);
}));
await check('a query and a selected goal on the same revision train once from the original forecast',()=>fixture(async f=>{
  const r=await f.domain.plan({id:'same-revision',phase:'train',windowStart:10000,windowEnd:11000,deadlineAt:12000});f.write('s0',true);f.setNow(11000);
  await f.domain.execute(r.task.id,'prospective');const result=f.domain.settle(r.task.id),events=f.domain.learner.events();
  assert.equal(result.decision.chosenModel,'s0');assert.equal(result.decision.predictions.s0,1);assert.equal(events.length,1);assert.equal(events[0].forecastP,.5);assert.equal(events[0].evidenceKind,'verified-goal');
  const restored=new FileChangeDomain(f.config);restored.resumeLearning();assert.deepEqual(restored.learner.snapshot(),f.domain.learner.snapshot());
}));
await check('unselected inspection evidence is not labelled verified-goal or assigned a behavior probability',()=>fixture(async f=>{
  const r=await f.domain.plan({id:'two-labels',phase:'train',windowStart:10000,windowEnd:11000,deadlineAt:12000});f.write('s0',false);f.write('s1',true);f.setNow(11000);
  await f.domain.execute(r.task.id);f.domain.settle(r.task.id);const events=f.domain.learner.events(),snapshot=f.domain.learner.snapshot();
  const queried=events.find(e=>e.contributors[0].agentId==='model:s0');assert.equal(queried.evidenceKind,'verified-observation');assert.equal(queried.success,false);
  const receipt=snapshot.plasticity.decisions.find(d=>d.id===queried.decisionId);assert.equal(receipt.behaviorProbabilities,null);
  assert.equal(events.length,2);const restored=new FileChangeDomain(f.config);assert.deepEqual(restored.learner.snapshot(),snapshot);
}));
await check('no-query policy has the same available budget and a fresh final action receipt without a query charge',()=>fixture(async f=>{
  const r=await f.domain.plan({id:'no-query',phase:'eval',windowStart:10000,windowEnd:11000,deadlineAt:12000});assert.equal(r.information.decision.chosenModel,'none');
  assert.equal(r.decision.context.resourceBudget.informationAttempts,1);f.write('s0',true);f.write('s1',true);f.setNow(11000);
  await f.domain.execute(r.task.id);const out=f.domain.settle(r.task.id);assert.notEqual(out.priorDecision.id,out.decision.id);
  assert.equal(out.verdict.costs.information,0);assert.equal(f.domain.operations.list().length,1);new FileChangeDomain(f.config);
},'none'));
await check('restart rejects a substituted information forecast or a forged observation label',()=>fixture(async f=>{
  const r=await f.domain.plan({id:'tamper',phase:'train',windowStart:10000,windowEnd:11000,deadlineAt:12000});f.write('s0',true);f.setNow(11000);await f.domain.acquireInformation(r.task.id);
  const saved=f.domain.snapshot();for(const mutate of [s=>s.records[0].information.observation.qualifies=false,s=>s.records[0].information.decision.context.predictedGain['inspect:s0']=100]){
    const s=structuredClone(saved);mutate(s);fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(s));assert.throws(()=>new FileChangeDomain(f.config));
  }
}));
await check('declining inspection preserves the static policy distribution and uses an independent second draw',()=>fixture(async f=>{
  const domain=new FileChangeDomain({...f.config,mode:'static'});
  const r=await domain.plan({id:'static',phase:'eval',windowStart:10000,windowEnd:11000,deadlineAt:12000});f.write('s0',true);f.write('s1',true);f.setNow(11000);
  const prepared=await domain.prepareAction(r.task.id);assert.deepEqual(prepared.decision.behaviorProbabilities,r.decision.behaviorProbabilities);
  await domain.execute(r.task.id);domain.settle(r.task.id);new FileChangeDomain({...f.config,mode:'static'});
},'none'));
await check('concurrent ordinary and prospective callers cannot dispatch two actions after a no-query preparation',()=>fixture(async f=>{
  const r=await f.domain.plan({id:'racing',phase:'eval',windowStart:10000,windowEnd:11000,deadlineAt:12000});f.write('s0',true);f.write('s1',true);f.setNow(11000);
  await Promise.allSettled([f.domain.execute(r.task.id,'ordinary'),f.domain.execute(r.task.id,'prospective')]);
  assert.equal(f.domain.operations.get(r.operationId).attempts.length,1);assert.equal(f.domain.settle(r.task.id).verdict.goalAchieved,true);new FileChangeDomain(f.config);
},'none'));
await check('bounded learning logs retain both query and goal updates through restart and duplicate settlement',()=>fixture(async f=>{
  for(let step=0;step<16;step++){
    const start=10000+step*2000;f.setNow(start);const r=await f.domain.plan({id:'retained-'+step,phase:'train',windowStart:start,windowEnd:start+1000,deadlineAt:start+2000});
    for(const [i,s] of ['s0','s1'].entries())fs.writeFileSync(path.join(f.root,'input',s+'.txt'),JSON.stringify({schema:'config.v1',revision:step+1,value:(step+i)%2?42:-1,unit:'ms'}));
    f.setNow(start+1000);await f.domain.execute(r.task.id,step%2?'prospective':'ordinary');f.domain.settle(r.task.id);
  }
  const expected=f.domain.learner.snapshot();assert.ok(f.domain.learner.events().length<=10);
  const restored=new FileChangeDomain(f.config);assert.deepEqual(restored.learner.snapshot(),expected);restored.resumeLearning();restored.settle('retained-15');assert.deepEqual(restored.learner.snapshot(),expected);
}));
for(const r of results)console.log(`${r.passed?'PASS':'FAIL'} ${r.name}${r.error?`: ${r.error}`:''}`);
const i=process.argv.indexOf('--report');if(i>=0)fs.writeFileSync(process.argv[i+1],JSON.stringify({suite:'file-information',results},null,2));if(results.some(r=>!r.passed))process.exitCode=1;
