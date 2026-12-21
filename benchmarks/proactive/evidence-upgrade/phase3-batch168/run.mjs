import { collect } from './broker.mjs';
import { InspectionArchive } from '../../../../src/runtime/file-inspection-archive.ts';
import { InspectionExperiment as Treatment } from './experiment.ts';
// Single-use output. No external service calls. All streams are admitted
// before any revision, probe or action in the batch is visible.
import { FileChangeDomain } from '../../../../src/runtime/file-change-domain.ts';
import {DatabaseSync} from 'node:sqlite';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createHash,randomUUID } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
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
const inventory=JSON.parse(readFileSync(new URL('./inventory.json',import.meta.url)));
assert.equal(inventory.protocol,data.protocol);
const out=resolve(process.argv[2]);
const workers=5, resume=process.argv[3]==='--resume';
const shard=process.argv[3]===undefined||resume?null:Number(process.argv[3]);
const roles=['s0','s1'];
const priorTable=JSON.parse(readFileSync(new URL('./prior.json',import.meta.url)));
const panels=Array.from({length:4},(_,k)=>data.cases.filter((_,i)=>i%4===k));
async function run(panel,mode){
  const streams=panels[panel];
  const tape=tapes[panel];
  const cfg={archiveScope:data.protocol,coinCommitment:hash(JSON.stringify(tape)),tenantId:'paired',series:randomUUID(),firstAt:10000,mode,streams:streams.map(c=>c.key)};
  const home=mkdtempSync(join(tmpdir(),'b167-'));
  const path=join(home,'events.sqlite');
  const db=new DatabaseSync(path);
  const cpu=process.cpuUsage(),start=performance.now();
  try{
    const InspectionExperiment=Treatment;
    const opened=[];
    let archive=new InspectionArchive(db,inventory,2,operation=>{
      const bytes=readFileSync(new URL('archive/'+operation+'.json',import.meta.url));
      opened.push({operation,bytes:bytes.length,sha:hash(bytes)});
      return bytes;
    });
    const authenticate=q=>{
      assert.ok(archive.snapshot().records.some(r=>r.id===q.operation&&r.state==='tool-completed'));
      return archive.read(q);
    };
    const queue=InspectionExperiment.create(db,cfg,priorTable,tape,authenticate);
    let audit=null;
    const days=[];
    for(let i=0;i<96;i++){
      if(i===64){
        const spec=queue.audit();
        const {proof,meter}=await collect(spec,q=>archive.read(q),tape[64]);
        assert.equal(opened.length,proof.steps.length);
        const operations=archive.snapshot();
        const persisted=new InspectionArchive(db,inventory,2,()=>{throw Error('reopened past revision');});
        assert.deepEqual(persisted.snapshot(),operations);
        queue.confirm(proof);
        queue.confirm(proof);
        audit={spec,proof,meter,operations,opened:opened.slice()};
      }
      const request=queue.offer();
      let witness=null;
      if(request){
        assert.deepEqual(queue.offer(),request);
        if(request.next){
          witness=archive.read(request.next);
          queue.accept(witness);
          queue.accept(witness);
        }
      }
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
      days.push({request,witness,admission,windows,state,status:queue.status(),meter:{...process.cpuUsage(cpu),wall:performance.now()-start}});
    }
    const trace={node:process.version,protocol:data.protocol,inputs:hash(raw),panel,cfg,days,audit,archive:{operations:archive.snapshot(),opened}};
    writeFileSync(join(out,panel+'-'+mode+'.json.gz'),gzipSync(JSON.stringify(trace),{level:4}),{flag:'wx'});
  }finally{
    db.close();
    assert.equal(dirname(resolve(home)),resolve(tmpdir()));
    rmSync(home,{recursive:true,force:true});
  }
}

if(shard===null){
  if(resume){
    for(const name of readdirSync(out)){
      const t=JSON.parse(gunzipSync(readFileSync(join(out,name))));
      assert.ok([0,1,2,3].includes(t.panel)&&data.arms.includes(t.cfg.mode));
      assert.equal(name,t.panel+'-'+t.cfg.mode+'.json.gz');
      assert.equal(t.inputs,hash(raw));
      assert.equal(t.days.length,96);
      assert.equal(t.days.at(-1).status.cursor,96);
    }
  }else mkdirSync(out);
  assert.ok(data.eligible.length);
  await Promise.all(Array.from({length:workers},async (_,index)=>{
    const child=fork(new URL(import.meta.url),[out,String(index),...(resume?['--resume']:[])],{windowsHide:true});
    const [status]=await once(child,'exit');
    assert.equal(status,0);
  }));
}else{
  const existing=new Set(process.argv[4]==='--resume'?readdirSync(out):[]);
  for(let p=0;p<4;p++)for(let j=0;j<data.arms.length;j++){
    const mode=data.arms[(p+j)%data.arms.length];
    if((data.arms.length*p+j)%workers===shard&&!existing.has(p+'-'+mode+'.json.gz'))await run(p,mode);
  }
}
