// Research-only runner. The policy receives samples and verified answers.
// Only the host sees bytes, the dispatch tapes and the archive.
import {FileChangeDomain} from '../../../../src/runtime/file-change-domain.ts';
import {verifyFileChange} from '../../../../src/runtime/file-change-contract.ts';
import {revisionValue} from '../../../../src/runtime/file-paired-write-host.ts';
import {inspectionSample} from '../../../../src/runtime/file-inspection-design.ts';
import {InspectionPurchase} from '../../../../src/runtime/file-inspection-purchase.ts';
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
const future=process.argv[3]==='future';
const audit=future?JSON.parse(read('audits/'+sourceIndex()+'.json')):null;
function sourceIndex(){return Number(process.argv[2]);}
const out=new URL(future?'./future/':'./native/',import.meta.url);
const roles=['s0','s1'];
const source=sourceIndex();
assert.ok(Number.isInteger(source)&&source>=0&&source<data.eligible.length);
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
  return {receipt,before,decision,binding,saved,artifacts,sample,fact:{chosen,draw,hit,inspected:x?.qualifies??null}};
}

async function run(panel,mode,c,prefix){
  const series=randomUUID();
  const home=mkdtempSync(join(tmpdir(),'b179-'));
  const cpu=process.cpuUsage(),start=performance.now();
  try{
    const history=prefix.days.map(d=>d.state.samples[0]);
    const anchor=prefix.days.at(-1).status.head;
    const scope=hash([data.protocol,source,panel,series,c.key,anchor]);
    const cfg={scope,mode,flips:c.flips};
    let learner=new InspectionPurchase(prior,history,cfg);
    const days=[];
    const reopen=()=>{
      const saved=learner.snapshot();
      const file=join(home,'checkpoint-'+days.length+'.json');
      writeFileSync(file,JSON.stringify(saved),{flag:'wx'});
      learner=InspectionPurchase.reopen(prior,history,cfg,JSON.parse(readFileSync(file)));
      assert.deepEqual(learner.snapshot(),saved);
      return saved;
    };
    for(let i=64;i<(future?80:96);i++){
      const p=learner.plan(),admission=JSON.stringify(p);
      const pending=i===(future?71:79)?reopen():null;
      assert.deepEqual(learner.plan(),p);
      const {first,action}=p.plan;
      const ordered=[roles[first],roles[1-first]],enable=action>=2;
      const task={key:p.key,stream:c.key,index:i,id:series+'-0-'+i,tenantId:'paired',at:10000+3000*i,
        ordered,enable,selected:enable?'inspect:'+ordered[0]:'none',
        budget:{actions:1,reads:Number(enable),maxCredits:2.6,modelTokens:0}};
      const w=await execute(home,c,task);
      const event={key:p.key,binding:w.binding,fact:w.fact};
      const status=learner.settle(event);
      const checkpoint=i===(future?75:87)?reopen():null;
      assert.deepEqual(learner.settle(event),status);
      days.push({admission,pending,w,status,checkpoint,meter:{...process.cpuUsage(cpu),wall:performance.now()-start}});
    }
    const trace={source,panel,mode,series,days,saved:learner.snapshot()};
    writeFileSync(new URL(source+'-'+panel+'-'+mode+'.json.gz',out),gzipSync(JSON.stringify(trace),{level:4}),{flag:'wx'});
    console.log(source,panel,mode,days.at(-1).meter);
  }finally{
    assert.equal(dirname(resolve(home)),resolve(tmpdir()));
    rmSync(home,{recursive:true,force:true});
  }
}
if(future){
  assert.equal(audit.i,source);
  assert.equal(audit.head,hash([data.protocol,source,audit.results]));
}
for(let k=0;k<4;k++){
  let prefix=JSON.parse(gunzipSync(read('traces/'+source+'-'+k+'-random.json.gz')));
  let c=data.cases[4*source+k];
  if(future){
    const direct=JSON.parse(gunzipSync(read('native/'+source+'-'+k+'-never.json.gz')));
    const tail=direct.days.map(d=>({state:{samples:[d.w.sample]},status:d.status}));
    tail.at(-1).status={head:hash([direct.saved.head,audit.head])};
    prefix={days:prefix.days.slice(32).concat(tail)};
    c={...c,values:c.values.slice(32),draws:c.draws.slice(32)};
  }
  const policy=future?JSON.parse(read('design.json')).nativeModes:process.argv[3]==='compare'?['support']:['never'];
  const start=(4*source+k)%policy.length;
  const modes=policy.slice(start).concat(policy.slice(0,start));
  if(k%2)modes.reverse();
  for(const m of modes)await run(k,m,c,prefix);
}
