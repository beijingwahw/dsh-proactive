// Retrospective rerun on the unchanged tasks with the expanded prior.
// Keep this output separate from the registered comparison.
import {withConsensusRegimes} from '../../../../src/runtime/file-paired-schedule-prior.ts';
// Frozen, isolated tasks. The actor receives only the host role order, read
// permission and native inputs at their respective observation times.
import { FileChangeDomain } from '../../../../src/runtime/file-change-domain.ts';
import {ScheduleHost} from '../../../../src/runtime/file-paired-schedule-host.ts';

import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createHash,randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { readFileSync, writeFileSync, mkdirSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join, dirname } from 'node:path';
import assert from 'node:assert/strict';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const raw=readFileSync(new URL('./inputs.json',import.meta.url));
const protocol=readFileSync(new URL('./protocol.json',import.meta.url));
assert.equal(hash(protocol),readFileSync(new URL('protocol.sha256',import.meta.url),'utf8').trim());
assert.equal(JSON.parse(raw).protocol,hash(protocol));
assert.deepEqual(JSON.parse(raw).arms,JSON.parse(protocol).arms);
const data={...JSON.parse(raw),arms:['adaptive','actual','free','frozen']};
const out=resolve(process.argv[2]);
const workers=6;
const shard=process.argv[3]===undefined?null:Number(process.argv[3]);
const roles=['s0','s1'];

const priorTable=withConsensusRegimes(JSON.parse(readFileSync(new URL('./prior.json',import.meta.url))));
async function run(c,mode) {
  const cfg={tenantId:'paired',series:randomUUID(),firstAt:10000,mode};
  const cpu=process.cpuUsage(),start=performance.now();
  const host=new ScheduleHost(cfg,priorTable);
  const windows=[];
  for(let i=0;i<96;i++){
    let now=10000+3000*i;
    const a=host.plan(i<32?c.swaps[i]:0);
    const receipt=JSON.stringify(a);
    const root=mkdtempSync(join(tmpdir(),'b152-'));
    try{
      mkdirSync(join(root,'input'));
      const write=(revision,values)=>roles.forEach((s,j)=>writeFileSync(join(root,'input',s+'.txt'),
        JSON.stringify({schema:'config.v1',revision,value:values[j],unit:'ms'})));
      write(0,[1,1]);
      const [prior,action]=c.draws[i];
      const options={root,tenantId:cfg.tenantId,scopes:a.ordered,seed:17,mode:'full',objective:'valid-config',
        forecast:'task-window',information:'value',trainingInformation:'none',informationBudget:1,
        conditionalMemory:{version:'tracking-task-evidence.v1',halfLifeTasks:8},
        acquisitionRule:'margin-response.v1',actionSampling:'epsilon-uniform-48.v1',
        actionEntropy:{method:'host-uniform-48.v1',sourceId:'paired-stream',draw:(_,stage)=>stage==='prior'?prior:action},now:()=>now};
      let domain=new FileChangeDomain(options);
      if(!a.enable)domain.activateInformationPolicy({id:'stream.no-read.v1',information:'none',
        expectedPreviousId:domain.currentInformationPolicy().id});
      const id=a.id;
      const admitted=await domain.plan({id,phase:'eval',windowStart:now,windowEnd:now+1000,
        deadlineAt:now+2000,remainingTasks:1});
      const before=JSON.stringify([admitted.decision,admitted.information.decision]);
      now+=1000;
      write(1,c.values[i]);
      const ready=await domain.prepareAction(id);
      const decision=JSON.stringify(ready.decision);
      const binding=host.bind(JSON.parse(receipt),domain);
      await domain.execute(id,i%2?'prospective':'ordinary');
      const r=domain.settle(id);
      assert.deepEqual(JSON.parse(before),[r.priorDecision,r.information.decision]);
      assert.deepEqual(JSON.parse(decision),r.decision);
      const saved=JSON.parse(readFileSync(join(root,'state.json')));
      assert.deepEqual(domain.snapshot(),saved);
      if(i===31||i===63||i===95){
        const restored=new FileChangeDomain({...options,actionEntropy:{...options.actionEntropy,draw:()=>{throw Error('redraw');}}});
        assert.deepEqual(restored.snapshot(),saved);
      }
      const artifacts=Object.fromEntries(readdirSync(join(root,'artifacts')).map(file=>
        [file,readFileSync(join(root,'artifacts',file),'utf8')]));
      const result=host.settle(JSON.parse(receipt),domain,mode==='shuffle'?c.flips[i]:0);
      windows.push({receipt,before,decision,binding,saved,artifacts,result});
    }finally{
      assert.equal(dirname(resolve(root)),resolve(tmpdir()));
      rmSync(root,{recursive:true,force:true});
    }
    windows.at(-1).meter={...process.cpuUsage(cpu),wall:performance.now()-start};
  }
  const trace={node:process.version,protocol:data.protocol,inputs:hash(raw),key:c.key,cfg,windows};
  const file=c.key+'-'+mode+'.json.gz';
  writeFileSync(join(out,file),gzipSync(JSON.stringify(trace),{level:4}),{flag:'wx'});
}

if(shard===null){
  mkdirSync(out,{recursive:true});
  await Promise.all(Array.from({length:workers},async (_,index)=>{
    const child=fork(new URL(import.meta.url),[out,String(index)],{windowsHide:true});
    const [status]=await once(child,'exit');
    assert.equal(status,0);
  }));
}else if(process.argv[3]==='smoke'){
  mkdirSync(out);await run(data.cases[0],'adaptive');
}else{
  for(const [i,c] of data.cases.entries())for(let j=0;j<data.arms.length;j++){
    if((data.arms.length*i+j)%workers===shard)await run(c,data.arms[(i+j)%data.arms.length]);
  }
}
