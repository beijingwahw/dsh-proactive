import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import assert from 'node:assert/strict';import {performance} from 'node:perf_hooks';
import {FileChangeDomain} from '../src/runtime/file-change-domain.ts';import {compileFileChangeSkill} from '../src/runtime/file-change-skill.ts';import {TaskResourceMeter} from '../src/runtime/task-resource-meter.ts';
const flag=process.argv.indexOf('--output');if(flag<0)throw new Error('explicit new output required');const out=path.resolve(process.argv[flag+1]);if(fs.existsSync(out))throw new Error('output already exists');fs.mkdirSync(out,{recursive:true});
const protocolFile='benchmarks/proactive/file-hypothesis-control.protocol.json',protocol=JSON.parse(fs.readFileSync(protocolFile)),sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const sources=[protocolFile,'scripts/run-file-hypothesis-control.mjs','scripts/score-file-hypothesis-control.mjs','src/runtime/file-hypothesis-policy.ts','src/runtime/file-hypothesis-shadow.ts','src/runtime/file-change-domain.ts','src/runtime/file-change-learner.ts','src/runtime/file-change-skill.ts','src/runtime/task-resource-meter.ts'];
const manifest={protocol,registeredAt:Date.now(),sources:Object.fromEntries(sources.map(f=>[f,sha(fs.readFileSync(f))])),completed:false,worlds:[],runs:[]};
for(const f of sources){const dest=path.join(out,'source-snapshot',f);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(f,dest);}
const schedules=Object.fromEntries(protocol.worlds.map(w=>{let n=w.seed>>>0;const draw=()=>{n=(Math.imul(1664525,n)+1013904223)>>>0;return n/2**32;};return [w.id,Array.from({length:protocol.sourceTasks+protocol.targetTasks},(_,i)=>protocol.scopes.map((_,j)=>draw()<(i<protocol.sourceTasks+w.switchAt?w.sourceProbabilities:w.lateProbabilities)[j]))];}));
const plan={protocol,schedules,registeredAt:manifest.registeredAt,sources:manifest.sources};fs.writeFileSync(path.join(out,'registered-plan.json'),JSON.stringify(plan),{flag:'wx'});manifest.planHash=sha(JSON.stringify(plan));
const save=()=>fs.writeFileSync(path.join(out,'manifest.json'),JSON.stringify(manifest,null,2)),journal=(root,file,row)=>fs.appendFileSync(path.join(root,file),JSON.stringify(row)+'\n');save();
const start=performance.now(),cpu=process.cpuUsage();let envelopeCpu=0;
function inputs(root){fs.mkdirSync(path.join(root,'input'),{recursive:true});for(const s of protocol.scopes)fs.writeFileSync(path.join(root,'input',s+'.txt'),JSON.stringify({schema:'config.v1',revision:0,value:1,unit:'ms'}));}
async function task(c,i,phase,labels){
  const meter=new TaskResourceMeter(protocol.budget),windowStart=Date.now()+protocol.planningLeadMs,t={id:`${c.id}-${phase}-${i}`,phase,windowStart,windowEnd:windowStart+1000,deadlineAt:windowStart+2000};let error,record;
  try{
    const original=await meter.phase('plan',()=>c.domain.plan(t));journal(c.root,'before-information.jsonl',{i,task:t,decision:original.decision,information:original.information,budget:protocol.budget});
    await meter.phase('wait',()=>new Promise(resolve=>setTimeout(resolve,Math.max(0,t.windowEnd-Date.now()))));
    for(let j=0;j<labels.length;j++)fs.writeFileSync(path.join(c.root,'input',protocol.scopes[j]+'.txt'),JSON.stringify({schema:'config.v1',revision:i+1,value:labels[j]?42+j:-1,unit:'ms'}));
    if(!meter.withinBudget())throw new Error('budget exhausted before query');
    const action=await meter.phase('prepare',()=>c.domain.prepareAction(t.id));journal(c.root,'before-action.jsonl',{i,task:t,decision:action.decision,information:action.information});
    if(!meter.withinBudget())throw new Error('budget exhausted before dispatch');
    await meter.phase('action',()=>c.domain.execute(t.id,i%2?'prospective':'ordinary'));record=await meter.phase('verify',()=>c.domain.settle(t.id));
  }catch(e){error=e.message;record=c.domain.records().find(r=>r.task.id===t.id);}
  const resources=meter.finish();envelopeCpu+=resources.cpuMs;journal(c.root,'results.jsonl',{i,record,resources,...(error?{error}:{})});
  if(error||!record?.applied)throw new Error(`${c.id}/${t.id}: ${error??'unresolved outcome retained'}`);
}
try{for(const w of protocol.worlds){
  const setup=new TaskResourceMeter(protocol.budget),id=w.id+'-source',root=path.join(out,id);inputs(root);
  const config={root,scopes:protocol.scopes,tenantId:protocol.id+'/'+id,seed:protocol.policySeed,mode:'full',objective:'valid-config',forecast:'task-window',information:'always',trainingInformation:'always'};
  const source={id,root,domain:new FileChangeDomain(config)},sourceSetup=setup.finish();envelopeCpu+=sourceSetup.cpuMs;
  for(let i=0;i<protocol.sourceTasks;i++)await task(source,i,'train',schedules[w.id][i]);
  const snapshot=source.domain.snapshot();fs.writeFileSync(path.join(root,'training-state.json'),JSON.stringify(snapshot));
  const meter=new TaskResourceMeter(protocol.budget),skill=compileFileChangeSkill(snapshot,{id:w.id+'-skill',createdAt:Date.now(),validUntil:Date.now()+3600000}),compilation=meter.finish();envelopeCpu+=compilation.cpuMs;
  fs.writeFileSync(path.join(out,w.id+'-skill.json'),JSON.stringify(skill));manifest.worlds.push({id:w.id,sourceId:id,sourceSetup,compilation});
  const cases=[];for(const c of protocol.cases){
    const meter=new TaskResourceMeter(protocol.budget),id=w.id+'-'+c.id,root=path.join(out,id);inputs(root);
    const options={root,scopes:protocol.scopes,tenantId:protocol.id+'/'+id,seed:protocol.policySeed+1,mode:c.mode,objective:'valid-config',forecast:'task-window',information:c.information,...(c.transfer?{skill}:{}),...(c.mixture?{hypotheses:'source-local-mixture.v1'}:{})};
    const domain=new FileChangeDomain(options);assert.equal(domain.operations.list().length,0);assert.equal(domain.records().length,0);fs.writeFileSync(path.join(root,'target-start.json'),JSON.stringify(domain.snapshot()));
    const setup=meter.finish();envelopeCpu+=setup.cpuMs;cases.push({...c,id,root,options,domain});manifest.runs.push({world:w.id,caseId:c.id,id,setup});
  }save();
  for(let i=0;i<protocol.targetTasks;i++){
    const order=cases.slice(i%cases.length).concat(cases.slice(0,i%cases.length));for(const c of order)await task(c,i,'eval',schedules[w.id][protocol.sourceTasks+i]);
    if(i%2===1){console.log(`${w.id} target groups ${i+1}/${protocol.targetTasks}`);save();}
  }
  for(const c of cases)assert.deepEqual(new FileChangeDomain(c.options).snapshot(),c.domain.snapshot());
}manifest.completed=true;}catch(e){manifest.failure=e.message;process.exitCode=1;console.error(e.message);}
finally{const used=process.cpuUsage(cpu);manifest.measurement={cpuMs:(used.user+used.system)/1000,wallMs:performance.now()-start,envelopeCpuMs:envelopeCpu,outsideEnvelopeCpuMs:(used.user+used.system)/1000-envelopeCpu};save();}
