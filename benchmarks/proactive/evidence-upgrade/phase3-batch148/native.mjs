// Frozen, isolated tasks. The actor receives only the host role order, read
// permission and native inputs at their respective observation times.
import { FileChangeDomain } from '../../../../src/runtime/file-change-domain.ts';
import {DelayedTrial} from '../../../../src/runtime/file-paired-delayed.ts';
import {verifyFileChange,fileDigest} from '../../../../src/runtime/file-change-contract.ts';
import {operationId} from '../../../../src/runtime/operation-ledger.ts';
import {sampleFileAction} from '../../../../src/runtime/file-action-sampling.ts';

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
const data=JSON.parse(raw);
const out=resolve(process.argv[2]);
const workers=6;
const shard=process.argv[3]===undefined?null:Number(process.argv[3]);
const roles=['s0','s1'];

const priorTable=JSON.parse(readFileSync(new URL('../phase3-batch147/prior.json',import.meta.url)));
async function run(c,mode) {
  const cfg={tenantId:'paired',series:randomUUID(),firstAt:10000,mode};
  const cpu=process.cpuUsage(),start=performance.now();
  const host=new DelayedTrial(priorTable,mode);
  const model=hash(JSON.stringify(priorTable));
  const archive=new Map();
  let previous=null,reads=0,reservations=0;
  const value=(r,k)=>JSON.parse(Buffer.from(r.observation.files[roles[k]],'base64').toString('utf8')).value;
  const windows=[];
  for(let i=0;i<96;i++){
    let now=10000+3000*i;
    const order=i<32?c.swaps[i]:0;
    const coin=i>=31&&i<=91&&i%4===3?c.coins[(i-31)/4]:0;
    const p=host.plan(order);
    const forecasts=p.source?p.hypotheses[0].skip:p.hypotheses[0].write;
    const a={...p,version:'paired-paced.v1',tenantId:cfg.tenantId,id:cfg.series+'-'+i,at:now,model,mode,previous,
      forecasts,enable:false,selected:'none',ordered:[roles[p.rank],roles[1-p.rank]],order,coin,
      budget:{maxCredits:2.6,actions:1,modelTokens:0,readCap:1,reservations:16-reservations,reads:16-reads}};
    const receipt=JSON.stringify(a);
    const root=mkdtempSync(join(tmpdir(),'b148-'));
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
      const law=sampleFileAction(a.ordered,a.ordered[0],action);
      assert.deepEqual(ready.decision.behaviorProbabilities,law.probabilities);
      assert.equal(ready.decision.chosenModel,law.chosen);
      const binding=hash(JSON.stringify([a,...JSON.parse(before),ready.decision]));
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
      const op=operationId({tenantId:cfg.tenantId,instanceId:id,occurrence:'verify-valid-config-v1'});
      assert.equal(r.operationId,op);
      assert.equal(saved.operations.records[0].id,op);
      assert.equal(saved.operations.records[0].attempts.length,1);
      assert.deepEqual(verifyFileChange(r,1),r.verdict);
      assert.ok(r.applied&&r.verdict.conditionalEligible&&r.task.id===a.id&&r.decision.nodeId===a.id);
      const k=roles.indexOf(law.chosen);
      const fact={index:i,decision:r.decision.id,operation:op,role:k,value:value(r,k),coin};
      assert.equal(fact.value<=1000,r.verdict.goalAchieved);
      archive.set(i,{r,binding,other:1-k});
      let request=null,disclosure=null;
      const result=host.settle(fact,(x,why)=>{
        assert.equal(request,null);
        assert.equal(x.index,why.reason==='support'?i-3:i);
        const source=archive.get(x.index);
        assert.deepEqual(x,{index:x.index,decision:source.r.decision.id,operation:source.r.operationId,role:source.other});
        request=JSON.stringify({source:x,why,binding:source.binding,now:binding,price:.4});
        disclosure={...x,value:value(source.r,x.role),digest:fileDigest(source.r.observation.files[roles[x.role]])};
        reads++;
        return {...x,value:disclosure.value};
      });
      assert.equal(reads,result.reads);
      reservations=result.reservations;
      assert.ok(reservations<=16&&reads<=reservations);
      previous=hash(JSON.stringify([previous,binding,fact,request,disclosure,result]));
      windows.push({receipt,before,decision,binding,saved,artifacts,fact,request,disclosure,result,anchor:previous});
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

}else{
  for(const [i,c] of data.cases.entries())for(let j=0;j<2;j++){
    if((2*i+j)%workers===shard)await run(c,['eager','paced'][(i+j)%2]);
  }
}
