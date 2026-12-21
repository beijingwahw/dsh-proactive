// Explicit fixed-size chunks end only between fully journaled tasks. No task retry.
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import assert from 'node:assert/strict';import {performance} from 'node:perf_hooks';
import {FileChangeDomain} from '../src/runtime/file-change-domain.ts';import {compileFileChangeSkill} from '../src/runtime/file-change-skill.ts';import {TaskResourceMeter} from '../src/runtime/task-resource-meter.ts';
const flag=process.argv.indexOf('--output');if(flag<0)throw new Error('explicit output required');const out=path.resolve(process.argv[flag+1]),resume=process.argv.includes('--resume'),max=6,metered=process.argv.includes('--process-metered');
const read=f=>JSON.parse(fs.readFileSync(f)),sha=b=>crypto.createHash('sha256').update(b).digest('hex'),manifestFile=path.join(out,'manifest.json');
let m,plan;
if(!resume){
  if(fs.existsSync(out)){if(!metered)throw new Error('new output required');assert.deepEqual(fs.readdirSync(out),['process-lifetimes'],'host may reserve only the process journal before first launch');}else fs.mkdirSync(out,{recursive:true});
  const f=metered?'benchmarks/proactive/file-hypothesis-control-process.protocol.json':'benchmarks/proactive/file-hypothesis-control-chunked.protocol.json',p=read(f),files=[f,'scripts/run-file-hypothesis-control-chunked.mjs','scripts/score-file-hypothesis-control.mjs','src/runtime/file-hypothesis-policy.ts','src/runtime/file-hypothesis-shadow.ts','src/runtime/file-change-domain.ts','src/runtime/file-change-learner.ts','src/runtime/file-change-skill.ts','src/runtime/task-resource-meter.ts',...(metered?['scripts/run-metered-file-hypothesis-chunk.mjs','scripts/measure-process-tree.ps1','scripts/lib/ProcessTreeMeter.cs','scripts/lib/process-tree-cost.mjs','scripts/lib/file-process-cost.mjs']:[])];
  const sources=Object.fromEntries(files.map(f=>[f,sha(fs.readFileSync(f))]));for(const f of files){const dst=path.join(out,'source-snapshot',f);fs.mkdirSync(path.dirname(dst),{recursive:true});fs.copyFileSync(f,dst);}
  const schedules=Object.fromEntries(p.worlds.map(w=>{let n=w.seed>>>0;const draw=()=>{n=(Math.imul(1664525,n)+1013904223)>>>0;return n/2**32;};return [w.id,Array.from({length:p.sourceTasks+p.targetTasks},(_,i)=>p.scopes.map((_,j)=>draw()<(i<p.sourceTasks+w.switchAt?w.sourceProbabilities:w.lateProbabilities)[j]))];}));
  plan={protocol:p,schedules,sources,registeredAt:Date.now()};fs.writeFileSync(path.join(out,'registered-plan.json'),JSON.stringify(plan),{flag:'wx'});
  m={protocol:p,sources,registeredAt:plan.registeredAt,planHash:sha(JSON.stringify(plan)),worlds:[],runs:[],cursor:0,chunks:[],completed:false,status:'checkpointed'};
}else{m=read(manifestFile);plan=read(path.join(out,'registered-plan.json'));assert.equal(m.planHash,sha(fs.readFileSync(path.join(out,'registered-plan.json'))));assert.equal(m.status,'checkpointed','interrupted work requires explicit reconciliation, not automatic continuation');if(m.completed)throw new Error('fixed trial already complete');for(const [f,h]of Object.entries(m.sources))assert.equal(sha(fs.readFileSync(f)),h,'runtime changed since registration: '+f);}
const p=m.protocol,save=()=>{const temp=manifestFile+'.tmp';const fd=fs.openSync(temp,'w');try{fs.writeFileSync(fd,JSON.stringify(m,null,2));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(temp,manifestFile);};
const journal=(dir,file,row)=>{const fd=fs.openSync(path.join(dir,file),'a');try{fs.writeFileSync(fd,JSON.stringify(row)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}};
const cpu=process.cpuUsage(),wall=performance.now();let envelopeCpu=0,done=0;m.status='running';save();
const inputs=root=>{fs.mkdirSync(path.join(root,'input'),{recursive:true});for(const s of p.scopes)fs.writeFileSync(path.join(root,'input',s+'.txt'),JSON.stringify({schema:'config.v1',revision:0,value:1,unit:'ms'}));};
const jobs=[];for(const w of p.worlds){for(let i=0;i<p.sourceTasks;i++)jobs.push({w,i,phase:'train',case:{id:'source',mode:'full',information:'always',transfer:false,mixture:false}});for(let i=0;i<p.targetTasks;i++){const order=p.cases.slice(i%p.cases.length).concat(p.cases.slice(0,i%p.cases.length));for(const c of order)jobs.push({w,i,phase:'eval',case:c});}}
try{
 for(;m.cursor<jobs.length&&done<max;done++){
  const job=jobs[m.cursor],{w,i,phase,case:c}=job,id=w.id+'-'+c.id,root=path.join(out,id);let meta=m.worlds.find(x=>x.id===w.id),skill;
  if(!meta){meta={id:w.id,sourceId:w.id+'-source'};m.worlds.push(meta);}
  if(phase==='eval'){
    const skillFile=path.join(out,w.id+'-skill.json');
    if(!fs.existsSync(skillFile)){const meter=new TaskResourceMeter(p.budget),s=read(path.join(out,w.id+'-source','state.json'));assert.equal(s.records.length,p.sourceTasks);assert.ok(s.records.every(r=>r.applied));fs.writeFileSync(path.join(out,w.id+'-source','training-state.json'),JSON.stringify(s));skill=compileFileChangeSkill(s,{id:w.id+'-skill',createdAt:Date.now(),validUntil:Date.now()+24*3600000});fs.writeFileSync(skillFile,JSON.stringify(skill),{flag:'wx'});meta.compilation=meter.finish();envelopeCpu+=meta.compilation.cpuMs;save();}else skill=read(skillFile);
  }
  const config={root,scopes:p.scopes,tenantId:p.id+'/'+id,seed:p.policySeed+(phase==='eval'?1:0),mode:c.mode,objective:'valid-config',forecast:'task-window',information:c.information,...(phase==='train'?{trainingInformation:'always'}:{}),...(c.transfer?{skill}:{}),...(c.mixture?{hypotheses:'source-local-mixture.v1'}:{})};
  if(!fs.existsSync(root)){
    const meter=new TaskResourceMeter(p.budget);inputs(root);const domain=new FileChangeDomain(config);const setup=meter.finish();envelopeCpu+=setup.cpuMs;
    if(phase==='train')meta.sourceSetup=setup;else{fs.writeFileSync(path.join(root,'target-start.json'),JSON.stringify(domain.snapshot()));m.runs.push({world:w.id,caseId:c.id,id,setup});}save();
  }
  const meter=new TaskResourceMeter(p.budget);let domain,record,error,t;
  try{
    domain=await meter.phase('restore',()=>new FileChangeDomain(config));assert.equal(domain.records().length,i,'no automatic replay of a task with partial journals');assert.ok(domain.records().every(r=>r.applied));
    const windowStart=Date.now()+p.planningLeadMs;t={id:`${id}-${phase}-${i}`,phase,windowStart,windowEnd:windowStart+1000,deadlineAt:windowStart+2000};
    const original=await meter.phase('plan',()=>domain.plan(t));journal(root,'before-information.jsonl',{i,task:t,decision:original.decision,information:original.information,budget:p.budget});
    await meter.phase('wait',()=>new Promise(resolve=>setTimeout(resolve,Math.max(0,t.windowEnd-Date.now()))));
    const labels=plan.schedules[w.id][(phase==='train'?0:p.sourceTasks)+i];for(let j=0;j<labels.length;j++)fs.writeFileSync(path.join(root,'input',p.scopes[j]+'.txt'),JSON.stringify({schema:'config.v1',revision:i+1,value:labels[j]?42+j:-1,unit:'ms'}));
    if(!meter.withinBudget())throw new Error('whole budget exhausted before query');const action=await meter.phase('prepare',()=>domain.prepareAction(t.id));journal(root,'before-action.jsonl',{i,task:t,decision:action.decision,information:action.information});
    if(!meter.withinBudget())throw new Error('whole budget exhausted before action');await meter.phase('action',()=>domain.execute(t.id,i%2?'prospective':'ordinary'));record=await meter.phase('verify',()=>domain.settle(t.id));
  }catch(e){error=e.message;record=domain?.records().find(r=>r.task.id===t?.id);}
  const resources=meter.finish();envelopeCpu+=resources.cpuMs;journal(root,'results.jsonl',{i,record,resources,...(error?{error}:{})});
  if(error||!record?.applied)throw new Error(`${id}/${i}: ${error??'unresolved retained'}`);m.cursor++;save();
 }
 m.completed=m.cursor===jobs.length;m.status='checkpointed';
}catch(e){m.status='failed';m.failure=e.message;process.exitCode=1;}
finally{const used=process.cpuUsage(cpu);m.chunks.push({cpuMs:(used.user+used.system)/1000,wallMs:performance.now()-wall,envelopeCpuMs:envelopeCpu,outsideEnvelopeCpuMs:(used.user+used.system)/1000-envelopeCpu});m.measurement=Object.fromEntries(['cpuMs','wallMs','envelopeCpuMs','outsideEnvelopeCpuMs'].map(k=>[k,m.chunks.reduce((n,c)=>n+c[k],0)]));save();console.log(JSON.stringify({cursor:m.cursor,total:jobs.length,completed:m.completed,status:m.status,failure:m.failure}));}
