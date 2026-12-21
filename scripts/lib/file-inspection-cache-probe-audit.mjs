// Fixed-task/raw-byte and raw-OS scorer. No production planner/goal imports.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
import {scoreProcessTree} from './process-tree-cost.mjs';
import {auditFileInspectionCache} from '../../src/runtime/finite-evidence-audit/file-inspection-cache-audit.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex'),read=f=>JSON.parse(fs.readFileSync(f));
export function auditInspectionCacheProbe(location){
 const root=path.resolve(location),p=read(path.join(root,'protocol.json'));assert.equal(p.version,'file-inspection-cache-probe.v1');
 assert.deepEqual(p.cases.map(c=>c.method),['none','reuse','bypass','bypass','reuse','none']);assert.equal(p.tasks,12);assert.deepEqual(p.budgetPerProcess,{cpuMs:30000,wallMs:60000});
 assert.equal(p.modelTokens,0);assert.equal(p.queriesPerRun,12);assert.equal(p.actionsPerRun,12);
 for(const [f,h]of Object.entries(p.sources))assert.equal(hash(fs.readFileSync(path.join(root,f))),h);
 const inventory=(revision,good)=>Object.fromEntries(['s0','s1'].map(s=>[s,Buffer.from(JSON.stringify({schema:'config.v1',revision,value:s===good?42:-2,unit:'ms'})).toString('base64')]));
 const runs=[];
 for(const c of p.cases){
  const dir=path.join(root,c.id),s=read(path.join(dir,'state.json'));assert.equal(s.config.tenantId,p.tenantId);assert.equal(s.config.mode,'frozen');assert.equal(s.records.length,12);
  if(c.method==='none')assert.equal(s.config.inspectionCache,undefined);else assert.deepEqual(s.config.inspectionCache,{version:'file-inspection-cache.v1',mode:c.method,maxEntries:4,maxAgeMs:86400000});
  const cache=auditFileInspectionCache(s);if(cache)assert.equal(cache.hits,c.method==='reuse'?10:0);
  let before=inventory(0,'s1'),goals=0,tariff=0;const decisions=[];
  for(const [i,r]of s.records.entries()){
   assert.deepEqual(r.task,{id:'t'+i,phase:'eval',windowStart:10000+i*3000,windowEnd:11000+i*3000,deadlineAt:12000+i*3000});
   assert.deepEqual(r.baseline,before);const current=inventory(i%2+1,i%2?'s1':'s0');assert.deepEqual(r.observation.files,current);assert.equal(r.observation.at,r.task.windowEnd);
   const q=r.information,o=q.observation;assert.equal(q.attempts,1);assert.equal(q.decision.chosenModel,'inspect:'+o.scope);assert.equal(o.bytes,current[o.scope]);assert.equal(o.digest,hash(Buffer.from(o.bytes,'base64')));assert.equal(o.at,r.task.windowEnd);
   assert.deepEqual(read(path.join(dir,'artifacts',q.operationId+'.json')),o);
   for(const [id,occurrence]of [[q.operationId,'inspect-config-v1'],[r.operationId,'verify-valid-config-v1']]){const op=s.operations.records.find(o=>o.id===id);assert.ok(op);assert.equal(op.attempts.length,1);assert.deepEqual(op.identity,{tenantId:p.tenantId,instanceId:r.task.id,occurrence});}
   const chosen=r.decision.chosenModel;assert.ok(['s0','s1'].includes(chosen));const b=Buffer.from(current[chosen],'base64'),accepted=JSON.parse(b).value>=0,goal=accepted&&current[chosen]!==before[chosen];
   const a=fs.readFileSync(path.join(dir,'artifacts',r.operationId+'.json'),'utf8');assert.equal(r.observation.artifact,a);assert.deepEqual(JSON.parse(a),{version:'valid-config-change.v1',taskId:r.task.id,decisionId:r.decision.id,operationId:r.operationId,scope:chosen,digest:hash(b)});
   assert.equal(r.verdict.goalAchieved,goal);const costs={reasoning:.2,waiting:.1,action:1,verification:.4,failure:goal?0:.5,total:0,information:.4};costs.total=costs.reasoning+costs.waiting+costs.action+costs.verification+costs.failure+costs.information;
   assert.deepEqual(r.verdict.costs,costs);assert.equal(r.verdict.netValue,10*Number(goal)-costs.total);goals+=Number(goal);tariff+=costs.total;
   decisions.push({chosen,probabilities:r.decision.behaviorProbabilities,predictions:r.decision.predictions,query:q.decision.chosenModel,goal});before=current;
  }
  for(const scope of ['s0','s1'])assert.equal(fs.readFileSync(path.join(dir,'input',scope+'.txt')).toString('base64'),before[scope]);
  const raw=fs.readFileSync(path.join(root,c.id+'.request.json'),'utf8'),request=JSON.parse(raw),report=read(path.join(root,c.id+'.report.json'));
  assert.deepEqual(request.budget,p.budgetPerProcess);assert.deepEqual(request.args,[path.join(root,'worker.mjs'),'--worker',root,c.id]);assert.equal(read(path.join(root,c.id+'.launch.json')).requestHash,hash(raw));
  const processCost=scoreProcessTree(report,raw);assert.ok(processCost.identifiable&&processCost.success&&processCost.withinBudget);assert.equal(read(path.join(dir,'completion.json')).pid,report.measurement.rootPid);
  if(runs.length)assert.deepEqual(decisions,runs[0].decisions);
  runs.push({id:c.id,method:c.method,goals,queries:12,actions:12,tariffCost:tariff,net:10*goals-tariff-processCost.cost,cache,decisions,process:processCost});
 }
 const means=Object.fromEntries(['none','reuse','bypass'].map(method=>{const rows=runs.filter(r=>r.method===method);return [method,Object.fromEntries(['cpuMs','wallMs','cost'].map(k=>[k,rows.reduce((n,r)=>n+r.process[k],0)/rows.length]))];}));
 return {version:'file-inspection-cache-native-score.v1',runs,means,cacheMinusUncachedCost:means.reuse.cost-means.none.cost,cacheMinusBypassCost:means.reuse.cost-means.bypass.cost,
  unit:'work-credit',costRates:{cpuMs:.001,wallMs:.0001},scope:p.scope,excluded:p.excluded,fullSystemCostsMeasured:false,modelTokens:0,learningGainClaimed:false,populationConfidenceClaimed:false,
  classification:'two native runs per arm, synthetic repeated-revision tasks, observed process costs only'};
}
