// Independent of the budget authority/provider. Recomputes outcome and process costs.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {pathToFileURL} from 'node:url';
import {scoreFiniteSeries} from './score-file-finite-series.mjs';
import {scoreProcessTree} from './lib/process-tree-cost.mjs';
import {digest} from './lib/finite-continuing-fixture.mjs';
const near=(a,b)=>assert.ok(Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<1e-7,`${a} != ${b}`);
export function scoreBudgetedSeries(root,{bytes=f=>fs.readFileSync(f),allowReconciledCollectors=false}={}){
 const read=f=>JSON.parse(bytes(f).toString()),plan=read(path.join(root,'plan.json'));assert.equal(plan.version,'file-finite-goal-suite.v3');
 const score=scoreFiniteSeries(root,{bytes,allowReconciledCollectors}),ledger=read(path.join(plan.series.root,'costs.json')),budget=read(path.join(plan.collection.budgetRoot,'budget.json'));
 assert.equal(budget.version,'file-collection-budget.v1');assert.equal(budget.tenantId,plan.programs.baseline.source.tenantId);assert.equal(budget.root,plan.collection.budgetRoot);
 const {attempts,...identity}=budget,owner=read(budget.root+'.owner.json');assert.equal(owner.initialized,true);assert.deepEqual(owner.identity,identity);assert.equal(attempts.length,ledger.entries.length);
 const used=new Set(),operations=new Set(),totals={cpuMs:0,wallMs:0,credits:0,queries:0,actions:0,modelTokens:0},rows=[];
 for(const [i,a]of attempts.entries()){
  assert.equal(a.sequence,i);assert.equal(a.state,'closed');const e=ledger.entries[i],p=read(path.join(e.root,'plan.json')),r=score.rows[i];assert.equal(p.collection.attemptId,a.id);assert.equal(a.outputRoot,e.root);assert.equal(p.series.collectionBudgetRoot,budget.root);
  const key=JSON.stringify([budget.tenantId,a.operationId,a.occurrence]);assert.ok(!operations.has(key));operations.add(key);
  const original={id:a.id,operationId:a.operationId,occurrence:a.occurrence,outputRoot:a.outputRoot,request:a.request,toolBudget:a.toolBudget};
  assert.deepEqual(read(a.outputRoot+'.collection.json'),{version:'file-collection-owner.v1',budgetRoot:budget.root,tenantId:budget.tenantId,attemptId:a.id,inputDigest:digest(original),identityDigest:digest(identity)});
  const raw=bytes(a.requestPath).toString(),report=read(a.reportPath),m=scoreProcessTree(report,raw);assert.deepEqual(JSON.parse(raw),a.request);assert.deepEqual(report,a.process.report);assert.equal(digest(report),a.process.reportDigest);assert.ok(m.identifiable&&m.withinBudget);assert.equal(a.process.success,m.success);
  if(!m.success){assert.ok(allowReconciledCollectors&&r.collectorFailed);assert.deepEqual(a.reconciliation,{version:'file-collection-reconciliation.v1',kind:'complete-suite-after-collector-failure',suiteId:p.id,evidenceDigest:a.business.evidenceDigest});assert.equal(r.status,'rejected');}else assert.equal(a.reconciliation,undefined);
  assert.deepEqual(p.costStages.at(-1).request,a.request);assert.deepEqual(read(path.join(e.root,'costs',p.costStages.at(-1).id,'report.json')),report);
  assert.ok(a.at<=a.launchAt&&a.launchAt<=report.hostStartedAt&&report.hostStartedAt<=p.registeredAt&&report.hostFinishedAt<=e.receipt.at);
  for(const id of [report.runId,JSON.stringify([report.rootPid,report.measurement.startTicks,report.measurement.endTicks])]){assert.ok(!used.has(id));used.add(id);}
  for(const k of ['cpuMs','wallMs']){near(a.process[k],m[k]);near(m[k],r.actual[k]);}
  const tariff=r.totals.baseline.tariff+r.totals.candidate.tariff;near(a.business.tariff,tariff);assert.equal(a.business.queries,r.actual.queries);assert.equal(a.business.actions,r.actual.actions);
  assert.ok(tariff<=a.toolBudget.tariff+1e-9&&a.business.queries<=a.toolBudget.queries&&a.business.actions<=a.toolBudget.actions);
  const reserve={cpuMs:a.request.budget.cpuMs,wallMs:a.request.budget.wallMs,credits:a.toolBudget.tariff+.001*a.request.budget.cpuMs+.0001*a.request.budget.wallMs,queries:a.toolBudget.queries,actions:a.toolBudget.actions,modelTokens:0};
  for(const k of Object.keys(totals)){assert.ok(totals[k]+reserve[k]<=budget.limits[k]+1e-9,'prelaunch total exceeded budget');totals[k]+=r.actual[k];assert.ok(totals[k]<=budget.limits[k]+1e-9);}
  rows.push({id:a.id,sequence:i,state:a.state,authorizationAt:a.at,launchAt:a.launchAt,processStart:report.hostStartedAt,registrationAt:p.registeredAt,cpuMs:m.cpuMs,wallMs:m.wallMs,tariff});
 }
 for(const k of Object.keys(totals))near(totals[k],score.cumulative[k]);
 return {version:'budgeted-series-independent-score.v1',scope:'closed synthetic file collections with prelaunch authority; costs joined once across both ledgers',series:score,attempts:rows,total:totals,fullSystemCostsMeasured:false,continualLearningAdvantage:null};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){const [root,out]=process.argv.slice(2);assert.ok(root&&out&&!fs.existsSync(out));const score=scoreBudgetedSeries(root);fs.writeFileSync(out,JSON.stringify(score,null,2),{flag:'wx'});console.log(JSON.stringify({attempts:score.attempts.length,total:score.total,differences:score.series.rows.map(r=>r.difference)}));}
