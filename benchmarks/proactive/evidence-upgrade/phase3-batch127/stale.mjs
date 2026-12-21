// A successful business action can coexist with an invalid audit symbol.
import {strict as assert} from 'node:assert';
import {sample} from '../phase3-batch125/counter.mjs';
import {PairedFileStream} from '../../../../src/runtime/file-paired-stream.ts';
import {FileChangeDomain} from '../../../../src/runtime/file-change-domain.ts';
import {mkdirSync,mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
const protocol=JSON.parse(readFileSync(new URL('./protocol.json',import.meta.url)));
const input=JSON.parse(readFileSync(new URL('../phase3-batch126/inputs.json',import.meta.url)));
const c=input.cases.find(x=>x.key==='62b390013879a963');
const cfg={tenantId:'paired',series:randomUUID(),firstAt:10000,mode:'target',scopes:['s0','s1'],
  rule:'paired-probe.v1',draws:protocol.tapes[c.key]};
const stream=new PairedFileStream(cfg);
for(let i=0;i<80;i++){
  const a=stream.plan(10000+3000*i);
  stream.settle(a,await sample(i,c.values[i],a.ordered,a.enable,c.draws[i][1],cfg.tenantId,cfg.series));
}
const root=mkdtempSync(join(tmpdir(),'b127-stale-'));
try{
  let now=250000;
  const a=stream.plan(now);
  assert.ok(a.probe.read&&a.probe.disagreement);
  mkdirSync(join(root,'input'));
  const write=(revision,values)=>cfg.scopes.forEach((s,j)=>writeFileSync(join(root,'input',s+'.txt'),
    JSON.stringify({schema:'config.v1',revision,value:values[j],unit:'ms'})));
  write(0,[1,1]);
  const d=new FileChangeDomain({root,tenantId:cfg.tenantId,scopes:a.ordered,seed:17,mode:'full',
    objective:'valid-config',forecast:'task-window',information:'value',trainingInformation:'none',
    informationBudget:1,conditionalMemory:{version:'tracking-task-evidence.v1',halfLifeTasks:8},
    acquisitionRule:'margin-response.v1',actionSampling:'epsilon-uniform-48.v1',
    actionEntropy:{method:'host-uniform-48.v1',sourceId:'paired-stream',draw:()=>2**47},now:()=>now});
  await d.plan({id:a.id,phase:'eval',windowStart:now,windowEnd:now+1000,deadlineAt:now+2000,remainingTasks:1});
  now+=1000;
  write(1,[500,500]);
  const plan=await d.prepareAction(a.id);
  assert.equal(plan.information.observation.qualifies,true);
  assert.equal(plan.decision.chosenModel,a.ordered[0]);
  write(2,[600,600]);
  await d.execute(a.id,'prospective');
  const row=d.settle(a.id);
  assert.equal(row.verdict.goalAchieved,true);
  const out=stream.settle(a,d);
  assert.equal(out.labels[a.probe.first],true);
  assert.equal(out.attempts,1);
  assert.equal(stream.snapshot().spent,1);
  assert.equal(out.probeEvidence,null);
  console.log('revision mismatch excludes symbol without erasing verified action');
}finally{
  assert.equal(dirname(resolve(root)),resolve(tmpdir()));
  rmSync(root,{recursive:true,force:true});
}
