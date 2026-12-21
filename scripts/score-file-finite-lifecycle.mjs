import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {read,auditLifecycleArm,auditLifecycleMeasuredArm,validateLifecycleStudy,lifecycleFailureLiability} from './lib/file-finite-lifecycle-audit.mjs';
const [mode,rootArg,output,id]=process.argv.slice(2),root=path.resolve(rootArg??'');assert.ok(output&&!fs.existsSync(output));
let result;
if(mode==='--arm')result=auditLifecycleArm(root,id);
else{
 assert.equal(mode,'--study');const p=read(path.join(root,'study.json')),runs=[],missing=[];validateLifecycleStudy(p);
 for(const c of p.plan.protocol.cases){try{runs.push(auditLifecycleMeasuredArm(root,c.id));}catch(e){missing.push({id:c.id,error:e.message,...lifecycleFailureLiability(root,c.id)});}}
 const full=runs.find(r=>r.id==='full'),complete=runs.length===6&&missing.length===0;
 if(complete)for(const r of runs)assert.deepEqual(r.trainingForecasts,full.trainingForecasts);
 result={version:'file-finite-lifecycle-score.v1',classification:'one-paired-synthetic-task-stream-with-real-file-execution',complete,runs,missing,
  contrasts:complete?runs.filter(r=>r!==full).map(r=>({against:r.id,evaluationGoals:full.run.evaluationGoals-r.run.evaluationGoals,lifecycleNet:full.cost.net-r.cost.net})):null,
  fullSystemCostsMeasured:false,populationAdvantageIdentifiable:false,policyPromoted:false,confidenceInterval:null,
  limitations:['Six independent training-and-evaluation lifetimes; one paired synthetic tape, not population evidence.','Only the published lifecycle boundary is metered. External measurement, scheduling and post-exit accounting remain excluded.','The durable consumer audits goal evidence; policy promotion remains disabled.','No-query is a control, not a cache baseline. No LLM calls.']};
 if(!complete)process.exitCode=1;
}
fs.writeFileSync(output,JSON.stringify(result,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(mode==='--arm'?{id,goals:result.run.goals,consumer:result.consumer}:{complete:result.complete,contrasts:result.contrasts,missing:result.missing,fullSystemCostsMeasured:false}));
