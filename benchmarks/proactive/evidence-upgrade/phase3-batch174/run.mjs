// Research-only runner. The policy receives samples and verified answers.
// Only the host sees bytes, the dispatch tapes and the archive.
import {FileChangeDomain} from '../../../../src/runtime/file-change-domain.ts';
import {acceptsFileConfiguration,verifyFileChange} from '../../../../src/runtime/file-change-contract.ts';
import {revisionValue} from '../../../../src/runtime/file-paired-write-host.ts';
import {inspectionSample} from '../../../../src/runtime/file-inspection-design.ts';
import {BoundedTiming} from '../../../../src/runtime/file-inspection-bounded-timing.ts';
import {planTiming,resolveTiming,closeTiming} from '../../../../src/runtime/file-inspection-timing.ts';
import {createHash,randomUUID} from 'node:crypto';
import {gzipSync,gunzipSync} from 'node:zlib';
import {readFileSync,writeFileSync,mkdirSync,readdirSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve,join,dirname} from 'node:path';
import assert from 'node:assert/strict';

const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const read=name=>readFileSync(new URL('./'+name,import.meta.url));
const prior=JSON.parse(read('../phase3-batch172/prior.json')),data=JSON.parse(read('inputs.json'));
const design=JSON.parse(read('protocol.json'));
const out=new URL('./native/',import.meta.url);
const roles=['s0','s1'];
const panel=Number(process.argv[2]);
assert.ok([0,1,2,3].includes(panel));
const cases=data.cases.filter((_,i)=>i%4===panel);
const prefix=JSON.parse(gunzipSync(read('traces/'+panel+'-random.json.gz'))).days.slice(0,64);
const observations=prefix.map(day=>day.windows.map(w=>w.saved.records[0]));
const row=(r,j)=>({id:r.task.id,operation:r.operationId,stream:cases[j].key,files:r.observation.files});
const archivePrefix=observations.map(day=>day.map(row));

function answer(request,archive){
  if(!request)return null;
  const {index,role,stream}=request;
  const r=archive[index][stream];
  assert.equal(r.stream,cases[stream].key);
  const bytes=r.files[roles[role]];
  const hit=acceptsFileConfiguration(bytes);
  revisionValue(bytes,hit);
  return {request,id:r.id,operation:r.operation,stream:r.stream,bytes,hit};
}

async function execute(home,c,task){
  const {id,index:i,ordered,enable,at}=task;
  let now=at;
  const root=join(home,id);
  mkdirSync(root);
  mkdirSync(join(root,'input'));
  function write(revision,values){
    roles.forEach((s,j)=>writeFileSync(join(root,'input',s+'.txt'),
      JSON.stringify({schema:'config.v1',revision,value:values[j],unit:'ms'})));
  }
  write(0,[1,1]);
  const [priorDraw,draw]=c.draws[i];
  const options={root,tenantId:'paired',scopes:ordered,seed:17,mode:'full',objective:'valid-config',
    forecast:'task-window',information:'value',trainingInformation:'none',informationBudget:1,
    conditionalMemory:{version:'tracking-task-evidence.v1',halfLifeTasks:8},
    acquisitionRule:'margin-response.v1',actionSampling:'epsilon-uniform-48.v1',
    actionEntropy:{method:'host-uniform-48.v1',sourceId:'paired-stream',draw:(_,stage)=>stage==='prior'?priorDraw:draw},now:()=>now};
  const d=new FileChangeDomain(options);
  if(!enable)d.activateInformationPolicy({id:'stream.no-read.v1',information:'none',expectedPreviousId:d.currentInformationPolicy().id});
  const first=await d.plan({id,phase:'eval',windowStart:at,windowEnd:at+1000,deadlineAt:at+2000,remainingTasks:1});
  const before=JSON.stringify([first.decision,first.information.decision]);
  now+=1000;
  write(1,c.values[i]);
  const ready=await d.prepareAction(id);
  const decision=JSON.stringify(ready.decision);
  const receipt=JSON.stringify(task);
  const binding=hash([task,...JSON.parse(before),ready.decision,ready.information.observation?.digest??null]);
  await d.execute(id,i%2?'prospective':'ordinary');
  const r=d.settle(id);
  const saved=JSON.parse(readFileSync(join(root,'state.json')));
  assert.deepEqual(d.snapshot(),saved);
  assert.deepEqual(JSON.parse(before),[r.priorDecision,r.information.decision]);
  assert.deepEqual(JSON.parse(decision),r.decision);
  assert.deepEqual(verifyFileChange(r,1),r.verdict);
  assert.equal(r.applied,true);
  assert.equal(r.task.id,id);
  assert.equal(r.information.decision.chosenModel,task.selected);
  const x=r.information.observation;
  assert.equal(Boolean(x),enable);
  const chosen=roles.indexOf(r.decision.chosenModel);
  const hit=r.verdict.goalAchieved;
  revisionValue(r.observation.files[roles[chosen]],hit);
  if(x){
    assert.equal(x.scope,ordered[0]);
    assert.equal(x.bytes,r.observation.files[x.scope]);
    revisionValue(x.bytes,x.qualifies);
  }
  const sample=inspectionSample({draw,chosen,hit,inspected:x?.qualifies??null},roles.indexOf(ordered[0]),enable);
  const artifacts=Object.fromEntries(readdirSync(join(root,'artifacts')).map(file=>
    [file,readFileSync(join(root,'artifacts',file),'utf8')]));
  return {receipt,before,decision,binding,saved,artifacts,sample};
}

async function run(mode){
  const memory=mode.replace(/^wait-/,'');
  const policy=mode.startsWith('wait-')?'wait':mode==='bounded'?'flex':mode;
  const series=randomUUID();
  const home=mkdtempSync(join(tmpdir(),'b173-'));
  const cpu=process.cpuUsage(),start=performance.now();
  try{
    const controller=mode==='bounded'?new BoundedTiming(prior):null;
    const archive=archivePrefix.slice();
    let streams=cases.map((_,j)=>['reset','static'].includes(memory)?[]:prefix.map(d=>d.state.samples[j]));
    const days=[];
    let reserve=false,previous=hash([design,panel,mode,series]);
    for(let i=64;i<96;i++){
      const rotation=(i-32)%cases.length;
      const decision=i%2?null:controller?.plan(streams,'flex');
      const certificate=decision?.certificate??null;
      const plan=i%2?null:decision?.plan??planTiming(prior,streams,policy,rotation);
      const proposal=JSON.stringify(plan);
      const reply=answer(plan?.request,archive);
      const resolved=plan?resolveTiming(prior,streams,plan,reply?{...reply.request,hit:reply.hit}:null):
        closeTiming(prior,streams,reserve,rotation);
      const {actions,laws}=resolved;
      if(plan)streams=resolved.streams;
      reserve=plan?.choice==='wait';
      if(reply)assert.ok(actions.every(a=>a<2));
      assert.ok(actions.filter(a=>a>=2).length<=1);
      const key=hash([previous,i,proposal,reply,actions,laws]);
      const tasks=actions.map((a,j)=>{
        const ordered=[roles[a%2],roles[1-a%2]],enable=a>=2;
        return {key,stream:cases[j].key,index:i,id:series+'-'+j+'-'+i,tenantId:'paired',at:10000+3000*i,
          ordered,enable,selected:enable?'inspect:'+ordered[0]:'none',budget:{actions:1,reads:Number(enable),maxCredits:2.6,modelTokens:0}};
      });
      const admission=JSON.stringify({previous,i,proposal,reply,actions,laws,key,tasks});
      const windows=[];
      for(const [j,c] of cases.entries())windows.push(await execute(home,c,tasks[j]));
      archive.push(windows.map((w,j)=>row(w.saved.records[0],j)));
      if(!['frozen','static','reset'].includes(memory))streams=streams.map((s,j)=>{
        const x=windows[memory==='shuffle'?(j+cases.length-1)%cases.length:j].sample;
        return s.concat(memory==='masked'?{...x,disclosed:null}:x);
      });
      previous=hash([key,windows.map(w=>[w.binding,w.sample]),streams]);
      days.push({admission,certificate,windows,previous,meter:{...process.cpuUsage(cpu),wall:performance.now()-start}});
    }
    const trace={panel,mode,series,days};
    writeFileSync(new URL(panel+'-'+mode+'.json.gz',out),gzipSync(JSON.stringify(trace),{level:4}),{flag:'wx'});
    console.log(panel,mode,days.at(-1).meter);
  }finally{
    assert.equal(dirname(resolve(home)),resolve(tmpdir()));
    rmSync(home,{recursive:true,force:true});
  }
}
const order=design.modes.slice();
if(panel%2)order.reverse();
for(const mode of order)await run(mode);
