// Separate matched one-action forks on the final window. No outcome is
// fed back to the original series. The external files and draw stay fixed.
import {FileChangeDomain} from '../../../../src/runtime/file-change-domain.ts';
import {priceFinalRevision} from '../../../../src/runtime/file-paired-recovery-revision.ts';
import {createHash,randomUUID} from 'node:crypto';
import {gzipSync,gunzipSync} from 'node:zlib';
import {readFileSync,writeFileSync,mkdirSync,readdirSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve,join,dirname} from 'node:path';
import assert from 'node:assert/strict';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const input=readFileSync(new URL('inputs.json',import.meta.url));
const dir=new URL('revision-traces/',import.meta.url);
const record=process.argv[2]==='--record';
if(record)mkdirSync(dir,{recursive:true});
const roles=['s0','s1'];
for(const c of JSON.parse(input).cases){
  const orig=JSON.parse(gunzipSync(readFileSync(new URL('traces/'+c.key+'-baseline.json.gz',import.meta.url))));
  assert.equal(orig.inputs,hash(input));
  const file=new URL(c.key+'.json.gz',dir);
  const history=record?[]:JSON.parse(gunzipSync(readFileSync(file)));
  let cursor=0;
  for(let i=35;i<96;i+=4)for(const arm of (i%8===3?['retain','revise']:['revise','retain'])){
    const cpu=process.cpuUsage(),start=performance.now();
    const base=JSON.parse(orig.windows[i].receipt);
    const quote=priceFinalRevision(base);
    const actionIndex=arm==='revise'?quote.action:base.locked;
    const idFork=record?randomUUID():JSON.parse(history[cursor].receipt).id;
    const a={id:idFork,at:base.at,tenantId:base.tenantId,index:i,source:base.id,
      origin:hash(orig.windows[i].receipt),arm,quote,first:actionIndex,choice:0,enable:false,
      selected:'none',ordered:[roles[actionIndex],roles[1-actionIndex]],probabilities:[1-actionIndex,actionIndex],
      budget:{actions:1,reads:0,maxCredits:2.2,modelTokens:0}};
    const receipt=JSON.stringify(a);
    if(!record){
      const w=history[cursor++];
      assert.equal(receipt,w.receipt);
      const root=mkdtempSync(join(tmpdir(),'b153-reopen-'));
      try{
        mkdirSync(join(root,'input'));
        mkdirSync(join(root,'artifacts'));
        for(const role of roles)writeFileSync(join(root,'input',role+'.txt'),Buffer.from(w.saved.records[0].observation.files[role],'base64'));
        for(const [file,raw] of Object.entries(w.artifacts)){
          assert.match(file,/^op1[.][0-9a-f]{64}[.]json$/);
          writeFileSync(join(root,'artifacts',file),raw,{flag:'wx'});
        }
        writeFileSync(join(root,'state.json'),JSON.stringify(w.saved));
        const domain=new FileChangeDomain({...w.saved.config,root,now:()=>a.at+2000,
          actionEntropy:{...w.saved.config.actionEntropy,draw:()=>{throw Error('redraw')}}});
        assert.deepEqual(domain.snapshot(),w.saved);
      }finally{
        assert.equal(dirname(resolve(root)),resolve(tmpdir()));
        rmSync(root,{recursive:true,force:true});
      }
      continue;
    }
    let now=base.at;
    const root=mkdtempSync(join(tmpdir(),'b153-revision-'));
    try{
      mkdirSync(join(root,'input'));
      const write=(revision,values)=>roles.forEach((s,j)=>writeFileSync(join(root,'input',s+'.txt'),
        JSON.stringify({schema:'config.v1',revision,value:values[j],unit:'ms'})));
      write(0,[1,1]);
      const [prior,action]=c.draws[i];
      const options={root,tenantId:base.tenantId,scopes:a.ordered,seed:17,mode:'full',objective:'valid-config',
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
      const binding=hash('['+receipt+','+before.slice(1,-1)+','+decision+',null]');
      await domain.execute(id,i%8===3?'prospective':'ordinary');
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
      history.push({receipt,before,decision,binding,saved,artifacts});
    }finally{
      assert.equal(dirname(resolve(root)),resolve(tmpdir()));
      rmSync(root,{recursive:true,force:true});
    }
    history.at(-1).meter={...process.cpuUsage(cpu),wall:performance.now()-start};
  }
  assert.equal(history.length,32);
  if(record)writeFileSync(file,gzipSync(JSON.stringify(history)),{flag:'wx'});
  else assert.equal(cursor,32);
}
console.log(record?'Recorded paired terminal interventions.':'Reopened paired terminal interventions without new draws.');
