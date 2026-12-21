import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {read,hash,digest,auditLifecycleMeasuredArm} from './file-finite-lifecycle-audit.mjs';
import {allocateNestedLifecycleCost} from './nested-lifecycle-cost.mjs';
export function auditFileLifecycleEnvelope(root){
 const p=read(root+'.protocol.json'),study=path.join(root,'study');assert.equal(p.version,'file-lifecycle-envelope.v1');
 assert.equal(p.allocation,'equal-share-outer-exclusive.v1');assert.deepEqual(p.armIds,['full','frozen','reset','shuffled','static','no-query']);
 assert.deepEqual(p.shares,Object.fromEntries(p.armIds.map(id=>[id,1/6])));
 assert.deepEqual(p.limits,{cpuMs:600000,wallMs:660000,credits:990,queries:120,actions:120,modelTokens:0});
 assert.deepEqual(p.attributedArmLimits,{cpuMs:190000,wallMs:290000,credits:273,queries:20,actions:20,modelTokens:0});
 assert.equal(p.budgetRoot,root+'-budget');
 const budget=read(path.join(p.budgetRoot,'budget.json'));assert.equal(budget.root,p.budgetRoot);assert.equal(budget.attempts.length,1);assert.deepEqual(budget.limits,p.limits);assert.equal(budget.tenantId,'file-lifecycle-envelope-v1');
 const a=budget.attempts[0];assert.equal(a.id,'envelope');assert.equal(a.operationId,'six-independent-learning-processes');assert.equal(a.occurrence,'once');assert.equal(a.outputRoot,root);assert.deepEqual(a.request,p.request);
 assert.deepEqual(a.toolBudget,{tariff:324,queries:120,actions:120});assert.equal(a.requestPath,path.join(p.budgetRoot,'attempts','envelope','request.json'));assert.equal(a.reportPath,path.join(p.budgetRoot,'attempts','envelope','report.json'));
 assert.deepEqual(p.request.args,[path.join(p.request.cwd,'scripts/run-file-lifecycle-envelope.mjs'),'--collect',root]);assert.deepEqual(p.request.budget,{cpuMs:600000,wallMs:660000});
 const report=read(a.reportPath),rawRequest=fs.readFileSync(a.requestPath,'utf8');assert.deepEqual(report,a.process.report);assert.equal(a.process.reportDigest,digest(report));
 assert.ok(a.launchAt>=a.at&&report.hostStartedAt>=a.launchAt);assert.equal(a.process.success,true);assert.equal(a.process.withinBudget,true);
 for(const [file,h]of Object.entries(p.code)){assert.equal(hash(fs.readFileSync(path.join(root,'source-snapshot',file))),h);}
 const studyPlan=read(path.join(study,'study.json'));assert.deepEqual(studyPlan.plan.sources,p.code,'complete outer code manifest must equal the generated study manifest');
 const runs=p.armIds.map(id=>auditLifecycleMeasuredArm(study,id));
 const children=p.armIds.map(id=>{const x=read(path.join(study,'budgets',id,'budget.json')).attempts[0];return {id,report:read(x.reportPath),rawRequest:fs.readFileSync(x.requestPath,'utf8')};});
 const accounting=allocateNestedLifecycleCost({outer:{report,rawRequest},children,shares:p.shares});
 assert.equal(a.process.cpuMs,accounting.outer.cpuMs);assert.equal(a.process.wallMs,accounting.outer.wallMs);
 const completion=read(path.join(root,'completion.json'));assert.equal(completion.pid,report.rootPid);assert.ok(completion.at>=report.hostStartedAt&&completion.at<=report.hostFinishedAt);
 const inner=read(path.join(root,'study-audit.json'));assert.equal(inner.complete,true);assert.deepEqual(inner.runs,runs);assert.equal(completion.studyAuditSha256,hash(fs.readFileSync(path.join(root,'study-audit.json'))));
 const business={tariff:runs.reduce((n,r)=>n+r.business.tariff,0),queries:runs.reduce((n,r)=>n+r.business.queries,0),actions:runs.reduce((n,r)=>n+r.business.actions,0)};
 const attributed=runs.map(r=>{const c=accounting.allocations[r.id],cost=r.business.tariff+c.cost,limits=p.attributedArmLimits;
  assert.ok(c.cpuMs<=limits.cpuMs&&c.wallMs<=limits.wallMs&&cost<=limits.credits&&r.business.queries<=limits.queries&&r.business.actions<=limits.actions);
  return {id:r.id,allGoals:r.run.goals,evaluationGoals:r.run.evaluationGoals,evaluationOriginalBrier:r.run.evaluationOriginalBrier,process:c,business:r.business,totalCost:cost,net:10*r.run.goals-cost,withinAttributedBudget:true};});
 const full=attributed.find(r=>r.id==='full');assert.ok(full);
 const evidenceDigest=digest({business,studyAuditSha256:completion.studyAuditSha256,reportDigest:digest(report)});
 if(a.state==='closed')assert.deepEqual(a.business,{...business,evidenceDigest});else{assert.equal(a.state,'observed');assert.equal(a.business,null);}
 return {version:'file-lifecycle-envelope-score.v1',kind:'one-fresh-paired-synthetic-stream-with-native-total-study-envelope',business,evidenceDigest,accounting,runs:attributed,
  contrasts:attributed.filter(r=>r!==full).map(r=>({against:r.id,evaluationGoals:full.evaluationGoals-r.evaluationGoals,net:full.net-r.net})),
  allChildBudgetsSettledInsideMeasuredEnvelope:true,outerBudgetSettled:a.state==='closed',algorithmOverheadAllocationPredeclared:true,
  fullSystemCostsMeasured:false,policyPromoted:false,populationAdvantageIdentifiable:false,cacheBaselineIncluded:false,
  excluded:['outermost measurement supervisor','outer-envelope authorization and post-exit settlement','post-hoc scientific reanalysis'],
  uncertainty:'One fresh paired task stream and machine schedule; no population interval. Shared overhead is allocated equally by predeclared convention, not a causal standalone-cost estimate.'};
}
