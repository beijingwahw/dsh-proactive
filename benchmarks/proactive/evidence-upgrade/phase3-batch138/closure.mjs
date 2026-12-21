// A missing result can exhaust budget without creating a failure label.
import {strict as assert} from 'node:assert';
import {sample} from '../phase3-batch125/counter.mjs';
import {PairedFileStream} from '../../../../src/runtime/file-paired-stream.ts';
import {FileChangeDomain} from '../../../../src/runtime/file-change-domain.ts';
import {mkdirSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
const cfg={rule:'paired-transfer-price.v1',mode:'transfer',phase:0,scopes:['s0','s1'],tenantId:'paired',series:randomUUID(),
  firstAt:10000,coins:Array.from({length:16},(_,i)=>i%2*2**47)};
const stream=new PairedFileStream(cfg);
let i=0,a;
for(;i<96;i++){
  a=stream.plan(10000+3000*i);
  if(a.reserve?.accept)break;
  stream.settle(a,await sample(i,i<32?[300,1500]:[1500,300],a.ordered,a.enable,2**47,cfg.tenantId,cfg.series));
}
assert.ok(i<95&&a.reserve.accept&&!a.enable);
const root=mkdtempSync(join(tmpdir(),'b138-closure-'));
try{
  let now=a.at;
  mkdirSync(join(root,'input'));
  const write=(revision,values)=>cfg.scopes.forEach((s,j)=>writeFileSync(join(root,'input',s+'.txt'),
    JSON.stringify({schema:'config.v1',revision,value:values[j],unit:'ms'})));
  write(0,[1,1]);
  const d=new FileChangeDomain({root,tenantId:cfg.tenantId,scopes:a.ordered,seed:17,mode:'full',
    objective:'valid-config',forecast:'task-window',information:'value',trainingInformation:'none',
    informationBudget:1,conditionalMemory:{version:'tracking-task-evidence.v1',halfLifeTasks:8},
    acquisitionRule:'margin-response.v1',actionSampling:'epsilon-uniform-48.v1',
    actionEntropy:{method:'host-uniform-48.v1',sourceId:'paired-stream',draw:()=>2**47},now:()=>now});
  d.activateInformationPolicy({id:'stream.no-read.v1',information:'none',expectedPreviousId:d.currentInformationPolicy().id});
  await d.plan({id:a.id,phase:'eval',windowStart:now,windowEnd:now+1000,deadlineAt:now+2000,remainingTasks:1});
  now+=1000;
  write(1,[1500,300]);
  const plan=await d.prepareAction(a.id);
  assert.equal(plan.decision.chosenModel,a.ordered[0]);
  const closed=d.closeUnexecuted(a.id,'deliberate non-execution after admission');
  assert.equal(closed.verdict.goalAchieved,null);
  const out=stream.settle(a,d);
  assert.equal(out.attempts,0);
  assert.equal(out.debit.charge,1);
  assert.equal(out.debit.after.remaining,3);
  assert.deepEqual(out.sources,[]);
  assert.deepEqual(out.labels,[null,null]);
  assert.equal(out.retained.predictive,1);
  assert.deepEqual(out.retained.probabilities,a.retention.probabilities);
  assert.deepEqual(d.snapshot().records[0].verdict,closed.verdict);
  assert.throws(()=>stream.settle(a,d));
  assert.equal(stream.snapshot().reserve.remaining,3);
  console.log('Unexecuted deviation charged once, no invented failure label');
}finally{
  assert.equal(dirname(resolve(root)),resolve(tmpdir()));
  rmSync(root,{recursive:true,force:true});
}
