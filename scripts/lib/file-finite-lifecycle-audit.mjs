// Independent observer: no production domain, learner, ledger or verifier import.
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import assert from 'node:assert/strict';
import {scoreFileFiniteNativeRuns,finiteNativeNet,auditFileFiniteNativePlan} from './file-finite-native-audit.mjs';
import {scoreProcessTree} from './process-tree-cost.mjs';
export const read=f=>JSON.parse(fs.readFileSync(f,'utf8'));
export const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,x])=>[k,canonical(x)])):v;
export const digest=v=>hash(JSON.stringify(canonical(v)));
const near=(a,b)=>assert.ok(Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=1e-8,`${a} != ${b}`);
export function validateLifecycleStudy(protocol){
 assert.equal(protocol.version,'file-finite-lifecycle-study.v1');auditFileFiniteNativePlan(protocol.plan);
 assert.equal(protocol.parallelArms,2);assert.equal(protocol.cacheBaselineIncluded,false);
 assert.deepEqual(protocol.limits,{cpuMs:90000,wallMs:180000,credits:162,queries:20,actions:20,modelTokens:0});
 assert.deepEqual(Object.keys(protocol.requests).sort(),protocol.plan.protocol.cases.map(c=>c.id).sort());
 assert.deepEqual(protocol.plan.lifecycle,{version:'file-finite-lifecycle.v1',consumerFault:'first-business-ack-loss'});
}
export function lifecycleFailureLiability(study,id){
 // Keep known OS expense even when semantic evidence is invalid. Unverified
 // business work retains the reserved cap; absence is never inferred.
 try{
  const b=read(path.join(study,'budgets',id,'budget.json'));assert.equal(b.attempts.length,1);const a=b.attempts[0];
  let cost=null,reason=null;try{cost=scoreProcessTree(read(a.reportPath),fs.readFileSync(a.requestPath,'utf8'));}catch(e){reason=e.message;}
  const measured=cost?.identifiable===true,processExpense=measured?cost.cost:null;
  return {knownProcessExpense:processExpense,process:measured?cost:null,unverifiedBusinessReserve:a.toolBudget,
   conservativeLiability:measured?processExpense+a.toolBudget.tariff:null,reason:reason??(!measured?'OS lifetime incomplete':null),retryAuthorized:false};
 }catch(e){return {knownProcessExpense:null,conservativeLiability:null,reason:e.message,retryAuthorized:false};}
}
export function auditLifecycleConsumer(s,c,expectedBusiness=20){
 assert.equal(c.version,'file-finite-lifecycle-consumer.v1');assert.equal(s.outcomeDelivery.version,'file-outcome-delivery.v1');assert.equal(s.outcomeDelivery.fromSequence,0);
 assert.equal(s.decisions.policyOutbox.length,0);assert.equal(c.events.length,s.decisions.sequence);assert.equal(c.events.length,s.outcomeDelivery.acknowledged.length);
 assert.equal(c.lostAcknowledgements,1);assert.equal(c.duplicateDeliveries,1);
 const expectedGoals=[],completed=new Set(),receipts=new Set();
 for(const [i,e]of c.events.entries()){
  assert.equal(e.sequence,i+1);assert.deepEqual(s.outcomeDelivery.acknowledged[i],{sequence:e.sequence,digest:digest(e)});
  assert.ok(e.decision);const r=s.records.find(r=>[r.decision,r.priorDecision,r.information?.decision].some(d=>d?.id===e.decision.id));assert.ok(r,'original task missing');
  assert.ok(!receipts.has(e.decision.id),'repeated original decision');receipts.add(e.decision.id);
  const original=[r.decision,r.priorDecision,r.information?.decision].find(d=>d?.id===e.decision.id);assert.deepEqual(e.decision,original);
  assert.equal(e.chosenModel,original.chosenModel);assert.equal(e.taskType,original.taskType);assert.equal(e.nodeId,original.nodeId);assert.equal(e.failureMode,undefined);
  near(e.chosenPropensity,original.behaviorProbabilities[original.chosenModel]);assert.ok(e.at>=original.at);
  const business=e.taskType==='verified-file-change'&&e.decision.id===r.decision.id&&!!r.execution;
  if(business){
   assert.equal(e.evidenceKind,'tool-completed');assert.equal(e.outcome,1);assert.equal(e.quality,1);
   assert.deepEqual(e.costs,{tokens:0,money:null,actionMs:r.execution.elapsedMs,reasoningMs:null,waitingMs:r.task.windowEnd-r.task.windowStart});
   assert.ok(!completed.has(e.decision.id));completed.add(e.decision.id);assert.ok(r.verdict&&r.observation);
   expectedGoals.push({decisionId:original.id,policyVersion:original.policyVersion,goalAchieved:r.verdict.goalAchieved,originalForecast:original.predictions[original.chosenModel],artifactSha256:hash(r.observation.artifact)});
  }else{
   const query=e.taskType==='file-observation-choice'&&!!r.information.observation;
   assert.equal(e.evidenceKind,query?'tool-completed':'not-executed');assert.equal(e.outcome,query?1:null);assert.equal(e.quality,query?1:0);assert.equal(e.costs,undefined);
  }
 }
 assert.equal(expectedGoals.length,expectedBusiness);assert.deepEqual(c.goals,expectedGoals);
 assert.equal(c.lostSequence,c.events.find(e=>e.taskType==='verified-file-change'&&e.evidenceKind==='tool-completed').sequence);
 return {events:c.events.length,goals:expectedGoals.filter(g=>g.goalAchieved).length,businessCompletions:expectedGoals.length,duplicateDeliveries:1,lostAcknowledgements:1,operationalCompletionIsGoalReward:false};
}
export function auditLifecycleArm(root,id){
 const plan=read(path.join(root,'registered-plan.json'));assert.deepEqual(plan.lifecycle,{version:'file-finite-lifecycle.v1',consumerFault:'first-business-ack-loss'});
 const all=scoreFileFiniteNativeRuns(root);assert.equal(all.runs.length,1);assert.equal(all.runs[0].caseId,id);assert.equal(all.missing.length,5);
 const run=all.runs[0];assert.equal(run.taskBudgetsMet,true);assert.equal(run.process.withinBudget,true);
 const dir=path.join(root,id),s=read(path.join(dir,'state.json')),consumer=auditLifecycleConsumer(s,read(path.join(dir,'consumer.json')));
 assert.equal(consumer.goals,run.goals);const recovery=read(path.join(dir,'lifecycle-recovery.json'));
 assert.equal(recovery.version,'file-finite-lifecycle-recovery.v1');assert.equal(recovery.snapshotEqual,true);
 assert.equal(recovery.rawStateBefore,hash(fs.readFileSync(path.join(dir,'state.json'))));assert.equal(recovery.rawStateAfter,recovery.rawStateBefore);
 const {details,support,trainingForecasts,...summary}=run;
 return {version:'file-finite-lifecycle-business-audit.v1',id,planSha256:hash(fs.readFileSync(path.join(root,'registered-plan.json'))),stateSha256:hash(fs.readFileSync(path.join(dir,'state.json'))),consumer,
  run:summary,trainingForecasts,business:{tariff:run.executionCost,queries:run.queries,actions:20},
  querySupport:{supportGaps:support.supportGaps,effectiveSampleSize:support.effectiveSampleSize,estimate:null},policyPromoted:false};
}
export function auditLifecycleMeasuredArm(study,id){
 const protocol=read(path.join(study,'study.json'));validateLifecycleStudy(protocol);
 const root=path.join(study,'arms',id);assert.deepEqual(read(path.join(root,'registered-plan.json')),protocol.plan);
 const result=auditLifecycleArm(root,id);
 const budget=read(path.join(study,'budgets',id,'budget.json'));assert.equal(budget.attempts.length,1);const a=budget.attempts[0];
 assert.deepEqual(budget.limits,protocol.limits);assert.equal(budget.root,path.join(study,'budgets',id));assert.equal(budget.tenantId,'file-lifecycle-v1-'+id);
 assert.equal(a.id,'lifecycle');assert.equal(a.operationId,'whole-learning-process');assert.equal(a.occurrence,id);assert.equal(a.outputRoot,root);
 assert.deepEqual(a.toolBudget,{tariff:54,queries:20,actions:20});
 assert.equal(a.requestPath,path.join(budget.root,'attempts','lifecycle','request.json'));assert.equal(a.reportPath,path.join(budget.root,'attempts','lifecycle','report.json'));
 const raw=fs.readFileSync(a.requestPath,'utf8'),request=JSON.parse(raw),report=read(a.reportPath),cost=scoreProcessTree(report,raw);
 assert.deepEqual(a.request,request);assert.equal(a.process.reportDigest,digest(report));
 assert.ok(Number.isSafeInteger(a.launchAt)&&a.launchAt>=a.at&&report.hostStartedAt>=a.launchAt&&report.hostFinishedAt>=report.hostStartedAt);
 assert.deepEqual(request,protocol.requests[id]);assert.deepEqual(request.args,[path.join(request.cwd,'scripts/run-file-finite-lifecycle.mjs'),'--arm',study,id]);
 assert.deepEqual(request.budget,{cpuMs:protocol.limits.cpuMs,wallMs:protocol.limits.wallMs});assert.ok(cost.identifiable&&cost.success&&cost.withinBudget);
 assert.deepEqual(read(path.join(root,'business-audit.json')),result);assert.deepEqual(a.process.report,report);
 const done=read(path.join(root,'lifecycle-completion.json'));assert.equal(done.pid,report.rootPid);assert.equal(done.businessAuditSha256,hash(fs.readFileSync(path.join(root,'business-audit.json'))));
 assert.ok(done.at>=report.hostStartedAt&&done.at<=report.hostFinishedAt);assert.ok(cost.cpuMs>=result.run.process.cpuMs&&cost.wallMs>=result.run.process.wallMs);
 assert.equal(a.state,'closed');assert.deepEqual(a.business,{...result.business,evidenceDigest:digest(result)});
 near(a.process.cpuMs,cost.cpuMs);near(a.process.wallMs,cost.wallMs);assert.equal(a.process.success,true);assert.equal(a.process.withinBudget,true);
 const net=finiteNativeNet({goals:result.run.goals,pairs:20,tariffCost:result.run.tariffCost,cpuMs:cost.cpuMs,wallMs:cost.wallMs});
 assert.ok(net.totalCost<=protocol.limits.credits);near(net.totalCost,cost.cost+a.business.tariff);
 return {...result,wholeLifecycle:cost,cost:net,extraBeyondWorker:{cpuMs:cost.cpuMs-result.run.process.cpuMs,wallMs:cost.wallMs-result.run.process.wallMs,cost:cost.cost-result.run.process.cost},
  lifetimeScope:'arm startup/import, own training, online evaluation, journal delivery, injected lost acknowledgement and recovery, independent business audit, process exit',
  fullSystemCostsMeasured:false,excluded:['external measurement supervisor','experiment task generation and scheduling','post-exit OS-report aggregation and budget settlement','post-hoc scientific reanalysis'],populationAdvantageIdentifiable:false};
}
