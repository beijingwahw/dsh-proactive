import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const {FileChangeDomain}=await import(process.argv.includes('--dist')?'../dist/index.mjs':'../src/runtime/file-change-domain.ts');

const root=fs.mkdtempSync(path.join(os.tmpdir(),'optional-file-dispatch-'));
try{
  fs.mkdirSync(path.join(root,'input'));
  const put=(s,value)=>fs.writeFileSync(path.join(root,'input',s+'.txt'),value);
  put('root','base');put('secondary','base');
  let now=10000;
  const options={root,scopes:['root','secondary'],tenantId:'optional-regression',seed:1,mode:'full',
    objective:'change',forecast:'task-window',byteChangeModel:'joint-pair.v1',information:'none',
    dispatchPolicy:'skip',actionSampling:'epsilon-uniform-48.v1',now:()=>now,
    actionEntropy:{method:'host-uniform-48.v1',sourceId:'regression',draw:()=>0}};
  let d=new FileChangeDomain(options);
  for(const [i,entry] of ['ordinary','prospective'].entries()){
    now=10000+i*3000;
    const task={id:'t'+i,phase:'eval',windowStart:now,windowEnd:now+1000,deadlineAt:now+2000};
    const prior=await d.plan(task);now=task.windowEnd;
    if(i===0)put('secondary','new');
    const prepared=await d.prepareAction(task.id);
    assert.deepEqual(prepared.decision.context.dispatch?.probabilities,{'execute:root':0,'execute:secondary':0,skip:1});
    d=new FileChangeDomain(options);
    await d.execute(task.id,entry);
    const record=d.settle(task.id);
    assert.equal(d.operations.get(prior.operationId),undefined);
    assert.equal(fs.existsSync(d.artifactPath(prior.operationId)),false);
    assert.equal(record.verdict.status,'not-executed');assert.equal(record.verdict.goalAchieved,null);
    assert.ok(Math.abs(record.verdict.netValue-(i===0?-2.7:-.7))<1e-10);assert.equal(record.observationApplied,true);
    assert.equal(record.applied,false);
    if(i===1)assert.deepEqual(prior.decision.context.windowForecast.joint.counts,[0,1,0,0]);
    await d.execute(task.id,entry);
    const saved=d.snapshot();d=new FileChangeDomain(options);assert.deepEqual(d.snapshot(),saved);
  }
}finally{fs.rmSync(root,{recursive:true,force:true});}
console.log('Optional dispatch retains measured costs, factual world updates and zero action attempts across restart and both execution routes.');

for (const changed of [true, false]) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'file-observed-choice-'));
  try {
    fs.mkdirSync(path.join(directory, 'input'));
    const put = (scope, value) => fs.writeFileSync(path.join(directory, 'input', scope + '.txt'), value);
    for (const scope of ['root','secondary']) put(scope, 'old');
    let clock = 10000;
    const options = {root:directory, scopes:['root','secondary'], tenantId:'observation-response', seed:3,
      mode:'full', objective:'change', forecast:'task-window', byteChangeModel:'joint-pair.v1', information:'value',
      dispatchPolicy:'observed-value', actionSampling:'epsilon-uniform-48.v1', now:() => clock,
      actionEntropy:{method:'host-uniform-48.v1', sourceId:'counterexample', draw:(_id, stage) =>
        stage === 'action' && changed ? 2 ** 48 - 1 : 0}};
    let d = new FileChangeDomain(options);
    const r = await d.plan({id:'decision', phase:'eval', windowStart:10000, windowEnd:11000, deadlineAt:12000});
    const q = r.information.decision;
    assert.equal(q.chosenModel, 'inspect:root');
    assert.equal(q.predictions['inspect:root'], .75);
    assert.ok(Math.abs(q.context.predictedGain['inspect:root'] - 2.725) < 1e-12);
    const target = changed ? 'root' : 'secondary';
    put(target, 'new');
    clock = 11000;
    const prepared = await d.prepareAction(r.task.id);
    const final = prepared.decision;
    assert.equal(final.chosenModel, target);
    assert.deepEqual(final.behaviorProbabilities, {root:Number(changed), secondary:Number(!changed)});
    assert.equal(final.context.actionDistribution.version, 'observed-best-48.v1');
    assert.equal(final.context.actionSampling, 'observed-best-48.v1');
    assert.equal(final.context.dispatch.selected, 'execute:' + target);
    d = new FileChangeDomain(options);
    await d.execute(r.task.id, changed ? 'ordinary' : 'prospective');
    const result = d.settle(r.task.id);
    assert.equal(result.verdict.goalAchieved, true);
    assert.equal(result.verdict.netValue, 7.9);
    assert.equal(result.decision.id, final.id);
    assert.equal(d.operations.get(r.operationId).attempts.length, 1);
    assert.deepEqual(new FileChangeDomain(options).snapshot(), d.snapshot());
    if (changed) {
      clock = 13000;
      const next = await d.plan({id:'tied-reads', phase:'eval', windowStart:13000, windowEnd:14000, deadlineAt:15000});
      const read = next.information.decision;
      assert.deepEqual(next.decision.context.windowForecast.joint.counts, [0,0,1,0]);
      // Both terminal rules capture any changed file, even though the individual marginals differ.
      assert.equal(read.chosenModel, 'inspect:root');
      assert.equal(read.context.predictedGain['inspect:root'], read.context.predictedGain['inspect:secondary']);
      assert.equal(read.predictions['inspect:root'], 5/6);
    }
  } finally {
    fs.rmSync(directory, {recursive:true, force:true});
  }
}
console.log('Both binary inspection outcomes drive the frozen action law, exact query value, verified result and restart.');

const priceBoundaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'file-read-price-boundary-'));
try {
  const scopes = ['root','secondary'];
  const input = path.join(priceBoundaryRoot, 'input');
  fs.mkdirSync(input);
  const writeBoth = bytes => scopes.forEach(s => fs.writeFileSync(path.join(input,s+'.txt'),bytes));
  writeBoth('baseline');
  let now = 10000;
  const options = {root:priceBoundaryRoot, scopes, tenantId:'read-price-boundary', seed:3,
    mode:'full', objective:'change', forecast:'task-window', byteChangeModel:'joint-pair.v1',
    information:'value', trainingInformation:'none', dispatchPolicy:'observed-value',
    actionSampling:'epsilon-uniform-48.v1', now:()=>now,
    actionEntropy:{method:'host-uniform-48.v1',sourceId:'boundary-example', draw:()=>0}};
  let domain = new FileChangeDomain(options);
  for (let i=0; i<=28; i++) {
    now = 10000 + 3000*i;
    const evalTask = i===28;
    const task = {id:'window-'+i, phase:evalTask?'eval':'train', windowStart:now, windowEnd:now+1000, deadlineAt:now+2000};
    const planned = await domain.plan(task);
    if (evalTask) {
      assert.deepEqual(planned.decision.context.windowForecast.joint.counts,[7,0,0,21]);
      const q = planned.information.decision;
      assert.deepEqual(q.context.predictedGain,{none:0,'inspect:root':0,'inspect:secondary':0});
      assert.equal(q.chosenModel,'none');
      assert.deepEqual(q.behaviorProbabilities,{none:1,'inspect:root':0,'inspect:secondary':0});
      domain = new FileChangeDomain(options);
    }
    if (i>=7) writeBoth('revision-'+i);
    now = task.windowEnd;
    await domain.execute(task.id,i%2?'ordinary':'prospective');
    const verified = domain.settle(task.id);
    if (evalTask) {
      assert.equal(verified.verdict.goalAchieved,true);
      assert.equal(verified.verdict.costs.information,0);
      assert.equal(verified.verdict.netValue,8.3);
      assert.equal(domain.operations.get(planned.information.operationId),undefined);
      assert.equal(domain.operations.get(planned.operationId).attempts.length,1);
      assert.deepEqual(new FileChangeDomain(options).snapshot(),domain.snapshot());
    }
  }
} finally {
  fs.rmSync(priceBoundaryRoot,{recursive:true,force:true});
}
console.log('Zero marginal read value survives restart and incurs zero paid attempts in the file gateway.');
