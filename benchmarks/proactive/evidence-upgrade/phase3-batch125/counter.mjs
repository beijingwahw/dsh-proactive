import { strict as assert } from 'node:assert';
import { mkdtempSync,mkdirSync,writeFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,dirname,resolve } from 'node:path';
import { FileChangeDomain } from '../../../../src/runtime/file-change-domain.ts';
import { planPairRead } from '../../../../src/runtime/file-pair-transfer.ts';

const cfg={tenantId:'a',series:'trial',contract:'fixed-equal-or-opposite.v1',firstAt:10000,scopes:['s0','s1']};
export async function sample(i,values,scopes=cfg.scopes,enabled=true,draw=2**47,tenantId='a',series='trial'){
 const root=mkdtempSync(join(tmpdir(),'b125-counter-'));
 try{
  let now=10000+3000*i;
  mkdirSync(join(root,'input'));
  function write(revision,v){for(let j=0;j<2;j++)writeFileSync(join(root,'input','s'+j+'.txt'),JSON.stringify({schema:'config.v1',revision,value:v[j],unit:'ms'}))}
  write(0,[1,1]);
  const options={root,tenantId,scopes,seed:17,mode:'full',objective:'valid-config',forecast:'task-window',
    information:'value',trainingInformation:'none',informationBudget:1,conditionalMemory:{version:'tracking-task-evidence.v1',halfLifeTasks:8},
    acquisitionRule:'margin-response.v1',actionSampling:'epsilon-uniform-48.v1',
    actionEntropy:{method:'host-uniform-48.v1',sourceId:'paired-stream',draw:()=>draw},now:()=>now};
  const d=new FileChangeDomain(options);
  if(!enabled)d.activateInformationPolicy({id:'stream.no-read.v1',information:'none',expectedPreviousId:d.currentInformationPolicy().id});
  const id=series+'-'+i;
  await d.plan({id,phase:'eval',windowStart:now,windowEnd:now+1000,deadlineAt:now+2000,remainingTasks:1});
  now+=1000;write(1,values);
  await d.execute(id);d.settle(id);
  const copy=new FileChangeDomain({...options,actionEntropy:{...options.actionEntropy,draw:()=>{throw Error('resampled');}}});
  assert.deepEqual(copy.snapshot(),d.snapshot());
  return copy;
 }finally{
  assert.equal(dirname(resolve(root)),resolve(tmpdir()));rmSync(root,{recursive:true,force:true});
 }
}
export async function oldCase(){
 const both=await sample(0,[1500,1500]);
 const old=planPairRead(cfg,[both],13000);
 assert.equal(old.relation,'equal');assert.equal(old.enable,false);
 const next=await sample(1,[1500,500],cfg.scopes,old.enable);
 const probe=await sample(1,[1500,500],cfg.scopes,true,2**47,'a','probe');
 const value=d=>d.records()[0].verdict.netValue;
 assert.ok(Math.abs(value(next)+2.2)<1e-12&&Math.abs(value(probe)-7.9)<1e-12);
 return {relation:old.relation,closed:value(next),paid:value(probe)};
}
