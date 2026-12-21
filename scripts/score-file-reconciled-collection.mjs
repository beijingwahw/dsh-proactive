// Independent recomputation: no budget/provider/learner class is imported.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';import {pathToFileURL} from 'node:url';
import {scoreBudgetedSeries} from './score-file-budgeted-series.mjs';
const hash=x=>createHash('sha256').update(x).digest('hex');
export function scoreReconciledCollection(root,{bytes=f=>fs.readFileSync(f)}={}){
 const read=f=>JSON.parse(bytes(f).toString()),p=read(path.join(root,'plan.json')),score=scoreBudgetedSeries(root,{bytes,allowReconciledCollectors:true});
 const b=read(path.join(p.collection.budgetRoot,'budget.json')),a=b.attempts.find(x=>x.id===p.collection.attemptId),row=score.series.rows.find(x=>x.id===p.id);
 assert.equal(a.process.success,false);assert.equal(row.collectorFailed,true);assert.equal(row.status,'rejected');
 const roots=[...new Set(Object.values(p.programs).map(x=>x.source.root)),...p.runs.map(r=>path.join(p.series.releaseRoot,'run-'+hash(JSON.stringify(r.id))))];
 const operations=[],seen=new Set();
 for(const dir of roots){const s=read(path.join(dir,'state.json'));assert.equal(s.config.tenantId,b.tenantId);const expected=[];
  for(const [i,r]of s.records.entries()){
   if(i%2===0&&r.information.attempts===0)continue;
   const query=i%2===0,id=query?r.information.operationId:r.operationId;
   assert.equal(id,'op1.'+hash(JSON.stringify([s.config.tenantId,r.task.id,query?'inspect-config-v1':'verify-valid-config-v1'])));
   assert.ok(!seen.has(id));seen.add(id);expected.push(id);
   const op=s.operations.records.find(x=>x.id===id);assert.ok(op&&['tool-completed','effect-confirmed','goal-verified'].includes(op.state));
   assert.deepEqual(read(path.join(dir,'artifacts',id+'.json')),query?r.information.observation:JSON.parse(r.observation.artifact));
   // Preserve the producer's ledger state. The independent artifact check above
   // proves an effect; an invalid configuration still fails the separate goal.
   operations.push({id,state:op.state,artifactEffectVerified:true,goalVerified:query?null:r.verdict.goalAchieved,attempts:op.attempts.length,kind:query?'inspection':'business',taskId:r.task.id});
  }
  assert.deepEqual(s.operations.records.map(o=>o.id).sort(),expected.sort());
 }
 assert.equal(operations.filter(o=>o.kind==='business').length,score.total.actions);assert.equal(operations.filter(o=>o.kind==='inspection').length,score.total.queries);
 return {version:'failed-collection-independent-score.v1',score,operations,collectorExitCode:a.process.report.measurement.rootExitCode,policyAdmissible:false,
  classification:'complete synthetic file business facts despite genuine or explicitly synthetic outer process failure; see original OS report',fullSystemCostsMeasured:false,continualLearningAdvantage:null};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){const [root,out]=process.argv.slice(2);assert.ok(root&&out&&!fs.existsSync(out));const score=scoreReconciledCollection(root);fs.writeFileSync(out,JSON.stringify(score,null,2),{flag:'wx'});console.log(JSON.stringify({exit:score.collectorExitCode,operations:score.operations.length,net:score.score.series.rows[0].net,total:score.score.total,policyAdmissible:false}));}
