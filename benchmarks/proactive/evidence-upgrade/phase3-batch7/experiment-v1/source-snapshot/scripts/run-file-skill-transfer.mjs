// node --import tsx scripts/run-file-skill-transfer.mjs --output NEW_DIR
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import assert from 'node:assert/strict';import {performance} from 'node:perf_hooks';
import {FileChangeDomain} from '../src/runtime/file-change-domain.ts';import {compileFileChangeSkill} from '../src/runtime/file-change-skill.ts';import {TaskResourceMeter} from '../src/runtime/task-resource-meter.ts';
const flag=process.argv.indexOf('--output');if(flag<0)throw new Error('explicit new output directory required');const out=path.resolve(process.argv[flag+1]);if(fs.existsSync(out))throw new Error('output already exists');fs.mkdirSync(out,{recursive:true});
const protocolFile='benchmarks/proactive/file-skill-transfer.protocol.json',protocol=JSON.parse(fs.readFileSync(protocolFile)),sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const sources=[protocolFile,'scripts/run-file-skill-transfer.mjs','scripts/score-file-skill-transfer.mjs','src/runtime/file-change-skill.ts','src/runtime/file-change-domain.ts','src/runtime/file-change-learner.ts','src/runtime/task-resource-meter.ts'];
const manifest={protocol,registeredAt:Date.now(),sources:Object.fromEntries(sources.map(f=>[f,sha(fs.readFileSync(f))])),completed:false,runs:[]};
for(const f of sources){const dest=path.join(out,'source-snapshot',f);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(f,dest);}
let rng=protocol.controllerSeed>>>0;const draw=()=>{rng=(Math.imul(1664525,rng)+1013904223)>>>0;return rng/2**32;};
const schedule=Array.from({length:protocol.sourceTasks+protocol.targetTasks},(_,i)=>protocol.scopes.map((_,s)=>({changed:true,valid:draw()<(i<protocol.sourceTasks+protocol.targetSwitchAt?protocol.sourceValidProbability:protocol.targetLateValidProbability)[s]})));
// Host-only labels are never passed to the learner or its context.
const plan={protocol,schedule,registeredAt:manifest.registeredAt,sources:manifest.sources};fs.writeFileSync(path.join(out,'registered-plan.json'),JSON.stringify(plan),{flag:'wx'});manifest.planHash=sha(JSON.stringify(plan));
const save=()=>fs.writeFileSync(path.join(out,'manifest.json'),JSON.stringify(manifest,null,2));save();
const start=performance.now(),cpu=process.cpuUsage();let envelopeCpu=0;
const journal=(root,file,row)=>fs.appendFileSync(path.join(root,file),JSON.stringify(row)+'\n');
function inputs(root){fs.mkdirSync(path.join(root,'input'),{recursive:true});for(const scope of protocol.scopes)fs.writeFileSync(path.join(root,'input',scope+'.txt'),JSON.stringify({schema:'config.v1',revision:0,value:1,unit:'ms'}));}
async function task(c,i,phase,labels){
  const meter=new TaskResourceMeter(protocol.budget),windowStart=Date.now()+protocol.planningLeadMs;
  const t={id:`${c.id}-${phase}-${i}`,phase,windowStart,windowEnd:windowStart+1000,deadlineAt:windowStart+2000};let error,record;
  try{
    const original=await meter.phase('plan',()=>c.domain.plan(t));journal(c.root,'before-information.jsonl',{i,task:t,decision:original.decision,information:original.information,budget:protocol.budget});
    await meter.phase('wait',()=>new Promise(resolve=>setTimeout(resolve,Math.max(0,t.windowEnd-Date.now()))));
    for(let j=0;j<labels.length;j++)fs.writeFileSync(path.join(c.root,'input',protocol.scopes[j]+'.txt'),JSON.stringify({schema:'config.v1',revision:i+1,value:labels[j].valid?42+j:-1,unit:'ms'}));
    if(!meter.withinBudget())throw new Error('budget exhausted before query');
    const action=await meter.phase('prepare',()=>c.domain.prepareAction(t.id));journal(c.root,'before-action.jsonl',{i,task:t,decision:action.decision,information:action.information});
    if(!meter.withinBudget())throw new Error('budget exhausted before action');
    await meter.phase('action',()=>c.domain.execute(t.id,i%2?'prospective':'ordinary'));
    record=await meter.phase('verify',()=>c.domain.settle(t.id));
  }catch(e){error=e.message;record=c.domain.records().find(r=>r.task.id===t.id);}
  const resources=meter.finish();envelopeCpu+=resources.cpuMs;journal(c.root,'results.jsonl',{i,record,resources,...(error?{error}:{})});
  if(error||!record?.applied)throw new Error(`${c.id}/${t.id}: ${error??'unresolved outcome'}`);
}
try{
  const root=path.join(out,'source');inputs(root);const sourceOptions={root,scopes:protocol.scopes,tenantId:protocol.id+'/source',seed:protocol.policySeed,mode:'full',objective:'valid-config',forecast:'task-window',information:'always',trainingInformation:'always'};
  const source={id:'source',root,domain:new FileChangeDomain(sourceOptions)};for(let i=0;i<protocol.sourceTasks;i++)await task(source,i,'train',schedule[i]);
  const snapshot=source.domain.snapshot();fs.writeFileSync(path.join(root,'training-state.json'),JSON.stringify(snapshot));
  const compiler=new TaskResourceMeter(protocol.budget),skill=compileFileChangeSkill(snapshot,{id:'same-role-config-skill',createdAt:Date.now(),validUntil:Date.now()+3600000});manifest.compilation=compiler.finish();envelopeCpu+=manifest.compilation.cpuMs;
  fs.writeFileSync(path.join(out,'skill.json'),JSON.stringify(skill));
  const cases=[];for(const c of protocol.cases){
    const setup=new TaskResourceMeter(protocol.budget),base=path.join(out,c.id);inputs(base);
    const options={root:base,scopes:protocol.scopes,tenantId:protocol.id+'/'+c.id,seed:protocol.policySeed+1,mode:c.mode,objective:'valid-config',forecast:'task-window',information:protocol.information,...(c.transfer?{skill}:{})};
    const domain=new FileChangeDomain(options);assert.equal(domain.operations.list().length,0);assert.equal(domain.records().length,0);assert.equal(domain.snapshot().goals.length,0);
    fs.writeFileSync(path.join(base,'target-start.json'),JSON.stringify(domain.snapshot()));const resources=setup.finish();envelopeCpu+=resources.cpuMs;
    cases.push({...c,root:base,options,domain});manifest.runs.push({...c,setup:resources});
  }save();
  for(let i=0;i<protocol.targetTasks;i++){
    const order=cases.slice(i%cases.length).concat(cases.slice(0,i%cases.length));for(const c of order)await task(c,i,'eval',schedule[protocol.sourceTasks+i]);
    if(i%2===1){console.log(`Target groups ${i+1}/${protocol.targetTasks}`);save();}
  }
  for(const c of cases){assert.deepEqual(new FileChangeDomain(c.options).snapshot(),c.domain.snapshot());}
  manifest.completed=true;
}catch(e){manifest.failure=e.message;process.exitCode=1;console.error(e.message);}
finally{const used=process.cpuUsage(cpu);manifest.measurement={cpuMs:(used.user+used.system)/1000,wallMs:performance.now()-start,envelopeCpuMs:envelopeCpu,outsideEnvelopeCpuMs:(used.user+used.system)/1000-envelopeCpu};save();}
