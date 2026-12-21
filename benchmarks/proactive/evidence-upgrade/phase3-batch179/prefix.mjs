import { InspectionExperiment as Treatment } from '../phase3-batch172/experiment.ts';
// Single-use output. No external service calls. All streams are admitted
// before any revision, probe or action in the batch is visible.
import { FileChangeDomain } from '../../../../src/runtime/file-change-domain.ts';
import {DatabaseSync} from 'node:sqlite';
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
const data=JSON.parse(raw),tapes=JSON.parse(protocol).tapes;
const out=resolve(process.argv[2]);
const block=Number(process.argv[3]);
if(!Number.isInteger(block)||block<0||block>=data.eligible.length)throw Error('missing stream');
const roles=['s0','s1'];
const priorTable=JSON.parse(readFileSync(new URL('../phase3-batch172/prior.json',import.meta.url)));
const panels=Array.from({length:4},(_,k)=>data.cases.filter((_,i)=>i%4===k));
async function run(panel,mode){
  const streams=[panels[panel][block]];
  const tape=tapes[panel];
  const cfg={protocol:data.protocol,coinCommitment:hash(JSON.stringify(tape)),tenantId:'paired',series:randomUUID(),firstAt:10000,mode,streams:streams.map(c=>c.key)};
  const home=mkdtempSync(join(tmpdir(),'b177-prefix-'));
  const path=join(home,'events.sqlite');
  const db=new DatabaseSync(path);
  const cpu=process.cpuUsage(),start=performance.now();
  try{
    const InspectionExperiment=Treatment;
    const queue=InspectionExperiment.create(db,cfg,priorTable,tape);
    const days=[];
    for(let i=0;i<64;i++){
      const batch=queue.plan(streams.map(c=>i<32?c.swaps[i]:0));
      const admission=JSON.stringify(batch);
      const windows=[];
      for(const [j,c] of streams.entries()){
        const a=batch.tasks[j];
        let now=a.at;
        const receipt=JSON.stringify(a);
        const root=join(home,a.id);
        mkdirSync(root);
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
        const binding=queue.bind(a,j,domain);
        await domain.execute(id,(i+j)%2?'prospective':'ordinary');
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
        const fact=queue.settle(a,j,domain);
        windows.push({receipt,before,decision,binding,saved,artifacts,fact,
          meter:{...process.cpuUsage(cpu),wall:performance.now()-start}});
      }
      const state=queue.commit(batch.key);
      assert.equal(admission,JSON.stringify(batch));
      days.push({admission,windows,state,status:queue.status(),meter:{...process.cpuUsage(cpu),wall:performance.now()-start}});
    }
    const trace={node:process.version,protocol:data.protocol,inputs:hash(raw),panel,cfg,days};
    writeFileSync(join(out,block+'-'+panel+'-'+mode+'.json.gz'),gzipSync(JSON.stringify(trace),{level:4}),{flag:'wx'});
  }finally{
    db.close();
    assert.equal(dirname(resolve(home)),resolve(tmpdir()));
    rmSync(home,{recursive:true,force:true});
  }
}

for(let k=0;k<4;k++)await run(k,'random');
