import { FileChangeDomain } from '../../../../src/runtime/file-change-domain.ts';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';

export const scopes=['s0','s1'];
export const grid=2**48;
const lo=Number(BigInt(grid)/20n),hi=Number(19n*BigInt(grid)/20n);
export const cells=[[0,lo],[lo,hi],[hi,grid]];

export async function instance(tenantId,series,index,enable,draw,files,receive){
  const root=mkdtempSync(join(tmpdir(),'b124-'));
  try {
    let now=10000+3000*index;
    mkdirSync(join(root,'input'));
    function write(revision,values){
      scopes.forEach((s,i)=>writeFileSync(join(root,'input',s+'.txt'),
        JSON.stringify({schema:'config.v1',revision,value:values[i],unit:'ms'})));
    }
    write(0,[1,1]);
    const options={root,tenantId,scopes,seed:17,mode:'full',objective:'valid-config',
      forecast:'task-window',information:'value',trainingInformation:'none',informationBudget:1,
      conditionalMemory:{version:'tracking-task-evidence.v1',halfLifeTasks:8},
      acquisitionRule:'margin-response.v1', actionSampling:'epsilon-uniform-48.v1',
      actionEntropy:{method:'host-uniform-48.v1',sourceId:'exact-quadrature',
        draw:(_,stage)=>stage==='prior'?grid/2:draw},now:()=>now};
    let domain=new FileChangeDomain(options);
    const id=series+'-'+index;
    if(!enable)domain.activateInformationPolicy({id:'relation.abstain.v1',information:'none',
      expectedPreviousId:domain.currentInformationPolicy().id});
    const admitted=await domain.plan({id,phase:'eval',windowStart:now,windowEnd:now+1000,
      deadlineAt:now+2000,remainingTasks:1});
    const before=JSON.stringify([admitted.decision,admitted.information.decision]);
    now+=1000;
    write(1,files);
    const ready=await domain.prepareAction(id);
    const action=JSON.stringify(ready.decision);
    await domain.execute(id,index%2?'prospective':'ordinary');
    const row=domain.settle(id);
    assert.deepEqual(JSON.parse(before),[row.priorDecision,row.information.decision]);
    assert.deepEqual(JSON.parse(action),row.decision);
    const saved=domain.snapshot();
    domain=new FileChangeDomain({...options,actionEntropy:{...options.actionEntropy,draw:()=>{throw Error('redraw');}}});
    assert.deepEqual(domain.snapshot(),saved);
    const result=receive(domain);
    return {row,result};
  }finally{
    assert.equal(dirname(resolve(root)),resolve(tmpdir()));
    rmSync(root,{recursive:true,force:true});
  }
}
