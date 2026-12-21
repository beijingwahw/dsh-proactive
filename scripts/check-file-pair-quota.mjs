import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {FileChangeDomain} from '../dist/index.mjs';

for(const override of ['always','randomized']){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'paired-quota-'));
  try{
    const input=path.join(root,'input');
    fs.mkdirSync(input);
    for(const scope of ['root','secondary'])fs.writeFileSync(path.join(input,scope+'.txt'),'baseline');
    let now=10000;
    const options={root,now:()=>now,mode:'full',scopes:['root','secondary'],seed:1,tenantId:'paired-budget',
      objective:'change',forecast:'task-window',byteChangeModel:'joint-pair.v1',information:'value',trainingInformation:'none',
      acquisitionRule:'paired-first.v1',dispatchPolicy:'observed-value',actionSampling:'epsilon-uniform-48.v1',
      actionEntropy:{method:'host-uniform-48.v1',sourceId:'quota-check',draw:()=>0},informationBudget:2};
    let d=new FileChangeDomain(options);
    const task=i=>({id:'week-'+i,phase:'eval',windowStart:now,windowEnd:now+1000,deadlineAt:now+2000});
    const first=await d.plan(task(1));
    now+=1000;await d.execute(first.task.id);d.settle(first.task.id);
    assert.equal(d.operations.get(first.information.operationId).attempts.length,1);
    now+=1000;
    d.activateInformationPolicy({id:'revision-'+override,information:override,expectedPreviousId:d.currentInformationPolicy().id});
    d=new FileChangeDomain(options);
    const second=await d.plan(task(2));
    assert.deepEqual(second.information.decision.behaviorProbabilities,{none:1,'inspect:root':0,'inspect:secondary':0});
    assert.equal(second.information.decision.chosenModel,'none');
    now+=1000;await d.execute(second.task.id,'prospective');d.settle(second.task.id);
    assert.equal(d.operations.get(second.information.operationId),undefined);
    assert.deepEqual(d.informationAllowance(),{version:'file-information-budget.v1',limit:2,spent:1,remaining:1});
    assert.deepEqual(new FileChangeDomain(options).snapshot(),d.snapshot());
    d.activateInformationPolicy({id:'back-to-value',information:'value',expectedPreviousId:d.currentInformationPolicy().id});
    now+=1000;
    const third=await d.plan(task(3));
    assert.equal(third.information.decision.context.pairedRead.slot,1);
    assert.equal(third.information.decision.context.pairedRead.alreadySpent,false);
    now+=1000;await d.execute(third.task.id);d.settle(third.task.id);
    assert.equal(d.operations.get(third.information.operationId).attempts.length,1);
    assert.equal(new FileChangeDomain(options).informationAllowance().spent,2);
    const stateFile=path.join(root,'state.json');
    const state=JSON.parse(fs.readFileSync(stateFile,'utf8'));
    state.records[0].information.decision.context.pairedRead.alreadySpent=true;
    fs.writeFileSync(stateFile,JSON.stringify(state));
    assert.throws(()=>new FileChangeDomain(options),/recovery contradicts original evidence/);
  }finally{fs.rmSync(root,{recursive:true,force:true});}
}
console.log('A paid attempt stays charged across revision and restart, the next pair can spend, and contradictory receipts fail recovery.');
