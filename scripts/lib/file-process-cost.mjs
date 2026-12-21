import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import assert from 'node:assert/strict';import {scoreProcessTree} from './process-tree-cost.mjs';
const hash=x=>crypto.createHash('sha256').update(x).digest('hex'),read=f=>JSON.parse(fs.readFileSync(f)),close=(a,b)=>assert.ok(Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<1e-6);
function interval(r){const cpu=(r.end.cpu.user+r.end.cpu.system-r.start.cpu.user-r.start.cpu.system)/1000,wall=r.end.wall-r.start.wall;assert.ok(cpu>=0&&wall>=0);close(r.cpuMs,cpu);close(r.elapsedMs,wall);return {cpu,wall};}
/** Augment a separately verified fixed-task score with trusted-host job clocks.
 * Old trials cannot retroactively identify startup/exit or descendant cost. */
export function scoreFileProcessCosts(root,base){
 const plan=read(path.join(root,'registered-plan.json')),p=plan.protocol,m=read(path.join(root,'manifest.json')),host=path.join(root,'process-lifetimes');
 if(!p.processBudget)return {identifiable:false,reason:'this trial has no predeclared OS process-tree measurement',totals:null};
 try{
  assert.deepEqual(p.processBudget,{maxJobs:6,cpuMs:15000,wallMs:26000,pollMs:10,allocation:'equal-per-planned-job',cpuCreditPerMs:.001,wallCreditPerMs:.0001});
  const registration=read(path.join(host,'registration.json'));assert.equal(registration.version,'file-process-registration.v1');assert.deepEqual(registration.protocol,p);assert.equal(registration.hostScope,'benchmark-supervisors-excluded-from-worker-tree');
  const protocolHash=plan.sources['benchmarks/proactive/file-hypothesis-control-process.protocol.json'];assert.equal(typeof protocolHash,'string');
  const jobs=[];for(const w of p.worlds){for(let i=0;i<p.sourceTasks;i++)jobs.push({world:w.id,caseId:'source',i,phase:'train'});for(let i=0;i<p.targetTasks;i++)for(const c of p.cases.slice(i%p.cases.length).concat(p.cases.slice(0,i%p.cases.length)))jobs.push({world:w.id,caseId:c.id,i,phase:'eval'});}
  assert.equal(m.cursor,jobs.length);assert.equal(m.completed,true);const count=Math.ceil(jobs.length/6);assert.equal(m.chunks.length,count);
  const cache=new Map(),allocations={},chunks=[];let previousHash=null,cpuMs=0,wallMs=0,envelopeCpuMs=0,envelopeWallMs=0,processes=0;
  for(let index=0;index<count;index++){
   const stem=path.join(host,String(index).padStart(4,'0')),binding=read(stem+'.binding.json'),completion=read(stem+'.complete.json'),raw=fs.readFileSync(stem+'.request.json','utf8'),report=read(stem+'.report.json'),historical=read(stem+'.manifest.json'),measured=scoreProcessTree(report,raw);
   assert.deepEqual(binding,{version:'file-process-binding.v1',index,cursorStart:index*6,plannedJobs:Math.min(6,jobs.length-index*6),protocolHash,manifestBeforeHash:previousHash});
   assert.deepEqual(JSON.parse(raw),{version:'process-tree-request.v1',executable:registration.executable,args:['--import','tsx',registration.worker,'--output',registration.output,'--process-metered',...(index?['--resume']:[])],cwd:registration.repository,budget:{cpuMs:15000,wallMs:26000},pollMs:10});
   assert.equal(registration.worker,'scripts/run-file-hypothesis-control-chunked.mjs');assert.equal(completion.version,'file-process-completion.v1');assert.equal(completion.index,index);assert.equal(completion.reportHash,hash(fs.readFileSync(stem+'.report.json')));assert.equal(completion.manifestAfterHash,hash(fs.readFileSync(stem+'.manifest.json')));previousHash=completion.manifestAfterHash;
   if(!measured.identifiable)return {identifiable:false,reason:`process ${index} has incomplete OS accounting`,totals:null};
   assert.equal(measured.success,true,'failed worker is not a complete fixed benefit trial');assert.equal(completion.processIdentifiable,true);assert.equal(completion.hostExitCode,0);assert.equal(completion.cursorEnd,Math.min((index+1)*6,jobs.length));assert.equal(historical.cursor,completion.cursorEnd);assert.equal(historical.status,'checkpointed');assert.equal(historical.chunks.length,index+1);assert.deepEqual(historical.chunks,m.chunks.slice(0,index+1));
   let ec=0,ew=0;const part=jobs.slice(index*6,Math.min((index+1)*6,jobs.length));
   const add=r=>{const x=interval(r);ec+=x.cpu;ew+=x.wall;};
   for(const j of part){const id=j.world+'-'+j.caseId;let rows=cache.get(id);if(!rows){rows=fs.readFileSync(path.join(root,id,'results.jsonl'),'utf8').trim().split('\n').map(JSON.parse);cache.set(id,rows);}assert.equal(rows[j.i].i,j.i);add(rows[j.i].resources);
    const world=m.worlds.find(w=>w.id===j.world);if(j.i===0)add(j.phase==='train'?world.sourceSetup:m.runs.find(r=>r.id===id).setup);
    if(j.phase==='eval'&&j.i===0&&j.caseId===p.cases[0].id)add(world.compilation);
   }
   const remainderCpuMs=measured.cpuMs-ec,remainderWallMs=measured.wallMs-ew;assert.ok(remainderCpuMs>=-1e-6&&remainderWallMs>=-1e-6,'OS total cannot be less than disjoint worker intervals');
   close(m.chunks[index].envelopeCpuMs,ec);assert.ok(m.chunks[index].cpuMs<=measured.cpuMs+1e-6&&m.chunks[index].wallMs<=measured.wallMs+1e-6);
   const share=(.001*remainderCpuMs+.0001*remainderWallMs)/binding.plannedJobs;for(const j of part){const id=j.world+'-'+j.caseId;allocations[id]=(allocations[id]??0)+share;}
   cpuMs+=measured.cpuMs;wallMs+=measured.wallMs;envelopeCpuMs+=ec;envelopeWallMs+=ew;processes+=measured.totalProcesses;chunks.push({index,...measured,envelopeCpuMs:ec,envelopeWallMs:ew,remainderCpuMs,remainderWallMs,perPlannedJobRemainderCost:share});
  }
  assert.equal(hash(fs.readFileSync(path.join(root,'manifest.json'))),previousHash);
  const runs=base.runs.map(r=>({...r,processRemainderCost:allocations[r.id],netWorkerLifetime:r.netAfterSetup-allocations[r.id],netIncludingCommonTrainingWorkerLifetime:r.netIncludingCommonTraining-allocations[r.id]-allocations[r.world+'-source']}));
  const totals=p.cases.map(c=>{const rows=runs.filter(r=>r.caseId===c.id);return {caseId:c.id,tasks:rows.reduce((n,r)=>n+r.tasks,0),goals:rows.reduce((n,r)=>n+r.goals,0),netWorkerLifetime:rows.reduce((n,r)=>n+r.netWorkerLifetime,0),netIncludingCommonTrainingWorkerLifetime:rows.reduce((n,r)=>n+r.netIncludingCommonTrainingWorkerLifetime,0)};});
  const comparisons=[];for(const world of [...p.worlds.map(w=>w.id),'aggregate']){const rows=world==='aggregate'?totals:runs.filter(r=>r.world===world),full=rows.find(r=>r.caseId==='mixture-value');for(const r of rows.filter(r=>r.caseId!=='mixture-value'))comparisons.push({world,comparison:'mixture-value minus '+r.caseId,goals:full.goals-r.goals,netWorkerLifetime:full.netWorkerLifetime-r.netWorkerLifetime});}
  const cost=.001*cpuMs+.0001*wallMs,remainderCost=.001*(cpuMs-envelopeCpuMs)+.0001*(wallMs-envelopeWallMs);close(Object.values(allocations).reduce((a,b)=>a+b,0),remainderCost);
  return {identifiable:true,scope:'worker-and-inherited-process-tree-from-suspended-launch-through-zero-active',supervisorCostIncluded:false,scorerCostIncluded:false,allProcessBudgetsPassed:chunks.every(c=>c.withinBudget),cpuMs,wallMs,processes,cost,envelopeCpuMs,envelopeWallMs,remainderCost,allocations,chunks,runs,totals,comparisons};
 }catch(e){if(e.code==='ENOENT')return {identifiable:false,reason:'required OS process journal or original request is missing',totals:null};throw e;}
}
