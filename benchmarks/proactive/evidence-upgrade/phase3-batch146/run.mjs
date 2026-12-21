// Frozen, isolated tasks. The actor receives only the host role order, read
// permission and native inputs at their respective observation times.
import { FileChangeDomain } from '../../../../src/runtime/file-change-domain.ts';
import {reviewPlan} from '../../../../src/runtime/file-paired-review.ts';
import {acceptsFileConfiguration,fileDigest} from '../../../../src/runtime/file-change-contract.ts';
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
assert.equal(hash(protocol),'e241980ff7902206f8b097b5b72df839479f9227b431e4c07f6da6d7db401520');
assert.equal(JSON.parse(raw).protocol,hash(protocol));
assert.deepEqual(JSON.parse(raw).arms,JSON.parse(protocol).arms);
const data=JSON.parse(raw);
const out=resolve(process.argv[2]);
const workers=6;
const shard=process.argv[3]===undefined?null:Number(process.argv[3]);
const roles=['s0','s1'];

// The review port is a metered disclosure from immutable past host snapshots.
// It never invokes another tool and is not a production billing claim.
function closeTraining(facts,reveal){
  const labels=[],rounds=[];
  for(;;){
    const receipt=JSON.stringify(reviewPlan(facts,labels)),plan=JSON.parse(receipt);
    if(plan.selected===null)return {rounds,receipt,rank:plan.rank};
    const index=plan.selected;
    const result=reveal(index,facts[index].id,1-facts[index].role);
    labels.push({index,hit:result.hit});
    rounds.push({receipt,result});
  }
}

async function run(c){
  const cfg={tenantId:'paired',series:randomUUID(),firstAt:10000,rule:'paired-review.v1',scopes:roles};
  const windows=[],facts=[];
  let review;
  const cpu=process.cpuUsage(),start=performance.now();
  for(let i=0;i<96;i++){
    let now=10000+3000*i;
    if(i===32){
      const used=new Set();
      review=closeTraining(facts,(index,id,role)=>{
        assert.ok(index>=0&&index<32&&!used.has(index)&&used.size<8);
        const r=windows[index].saved.records[0];
        assert.equal(r.decision.id,id);
        assert.notEqual(r.decision.chosenModel,roles[role]);
        used.add(index);
        const bytes=r.observation.files[roles[role]];
        return {index,id,role,digest:fileDigest(bytes),hit:acceptsFileConfiguration(bytes)};
      });
    }
    // Independent fair ordering. The native prior draw is distinct.
    const rank=i<32?c.swaps[i]:review.rank;
    const a={ordered:[roles[rank],roles[1-rank]],id:cfg.series+'-'+i,at:now,enable:false,selected:'none',
      rank,draw:i<32?c.swaps[i]:null,probabilities:i<32?[.5,.5]:[1-rank,rank],
      joint:i<32?null:JSON.parse(review.receipt).joint,budget:{actions:1,modelTokens:0,maxCredits:2.2}};
    const receipt=JSON.stringify(a);
    const root=mkdtempSync(join(tmpdir(),'b146-'));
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
      await domain.execute(id,i%2?'prospective':'ordinary');
      const r=domain.settle(id);
      assert.deepEqual(JSON.parse(before),[r.priorDecision,r.information.decision]);
      assert.deepEqual(JSON.parse(decision),r.decision);
      const saved=JSON.parse(readFileSync(join(root,'state.json')));
      assert.deepEqual(domain.snapshot(),saved);
      if(i===31||i===63||i===95){
        domain=new FileChangeDomain({...options,actionEntropy:{...options.actionEntropy,draw:()=>{throw Error('redraw');}}});
        assert.deepEqual(domain.snapshot(),saved);
      }
      const artifacts=Object.fromEntries(readdirSync(join(root,'artifacts')).map(file=>
        [file,readFileSync(join(root,'artifacts',file),'utf8')]));
      if(i<32){
        const r=saved.records[0];
        assert.ok(r.applied&&r.verdict.conditionalEligible);
        facts.push({id:r.decision.id,role:roles.indexOf(r.decision.chosenModel),hit:r.verdict.goalAchieved});
      }
      windows.push({receipt,before,decision,saved,artifacts});
    }finally{
      assert.equal(dirname(resolve(root)),resolve(tmpdir()));
      rmSync(root,{recursive:true,force:true});
    }
    windows.at(-1).meter={...process.cpuUsage(cpu),wall:performance.now()-start};
  }
  const trace={node:process.version,protocol:data.protocol,inputs:hash(raw),key:c.key,cfg,windows,review};
  const file=c.key+'.json.gz';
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
  mkdirSync(out);await run(data.cases[0]);
}else{
  for(const [i,c] of data.cases.entries())if(i%workers===shard)await run(c);
}
