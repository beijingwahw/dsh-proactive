// Run: node scripts/score-file-candidate-transfer-study.mjs <directory> <new-score.json>
// Independent raw-byte, probability, fit and goal scorer. No production imports.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import crypto from 'node:crypto';
import {auditFileFiniteControlState} from './lib/file-finite-control-audit.mjs';
const [directory,output]=process.argv.slice(2);assert.ok(directory&&output&&!fs.existsSync(output),'directory and new score required');
const root=path.resolve(directory),read=n=>JSON.parse(fs.readFileSync(path.join(root,n))),hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const close=(a,b)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<1e-10,`${a} != ${b}`);
const probability=(a,b)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<=2e-8*Math.max(1e-300,Math.abs(b)),`${a} != ${b}`);
const plan=read('plan.json'),candidate=read('candidate.json'),completion=read('completion.json');
assert.equal(plan.version,'file-candidate-transfer-plan.v1');assert.equal(plan.classification,'selected deterministic transfer counterexamples; synthetic mechanism and fake task clock');
assert.deepEqual(plan.fitting,{rule:'uniform-new-prior-refit-all-closed-source-events.v1',newPriors:[.5,.5],sourceAdmission:'read-only-full-domain-replay',originalReceiptsRewritten:false});
assert.deepEqual(plan.cases,[{id:'inverse-continues',relations:[1,1,1,1,1,1]},{id:'copy-returns',relations:[0,0,0,0,0,0]},{id:'copy-then-inverse',relations:[0,0,0,1,1,1]}]);
assert.deepEqual(plan.controls,['full','frozen','static']);assert.equal(plan.pairsPerRun,6);assert.equal(plan.actionDrawNumerator,2**47);assert.equal(plan.queryBudget,6);close(plan.tariffBudget,19.8);
assert.equal(plan.processCostMeasured,false);assert.equal(plan.productionAdmission,false);assert.equal(plan.registeredBeforeFittingAndFutureExecution,true);
const sourceBytes=fs.readFileSync(plan.source.path),source=JSON.parse(sourceBytes);assert.equal(hash(sourceBytes),plan.source.sha256);
const sourceAudit=auditFileFiniteControlState(source),events=source.finiteEvidence.model.events,world=source.config.finiteEvidence.world;
assert.equal(sourceAudit.pairs,18);assert.equal(sourceAudit.goals,5);assert.equal(sourceAudit.queries,15);assert.equal(sourceAudit.forecastGuard.status,'rejected');
assert.deepEqual(plan.source.eventIds,events.map(e=>e.id));assert.equal(plan.source.cutoff,events.at(-1).at);
assert.equal(candidate.version,'file-candidate-transfer-study.v1');assert.equal(candidate.kind,'research-candidate-not-production-release');assert.deepEqual(candidate.source,plan.source);assert.deepEqual(candidate.fit,plan.fitting);
assert.equal(candidate.trainingCutoff,plan.source.cutoff);assert.equal(candidate.productionAcceptance,null);assert.equal(candidate.claimBudget,'separate test families are mechanism probes; no familywise or population certificate');
assert.ok(Number.isFinite(candidate.observedFittingResources.cpuMicros)&&candidate.observedFittingResources.cpuMicros>=0&&Number.isFinite(candidate.observedFittingResources.wallMs)&&candidate.observedFittingResources.wallMs>=0);
// Multiply joint emission likelihoods from selected, acquired source evidence.
// Do not multiply by inverse propensities; the recorded policy is predictable.
let weights=[.5,.5],logPredictive=0;
for(const e of events){const qi=world.scopes.indexOf(e.query.scope),gi=world.scopes.indexOf(e.goal.scope);
 const values=world.models.map((m,j)=>weights[j]*m.contexts[e.context].filter(r=>(qi<0||r.query[qi]===e.query.label)&&r.goal[gi]===e.goal.outcome).reduce((n,r)=>n+r.probability,0));
 const mass=values.reduce((a,b)=>a+b,0);assert.ok(mass>0);logPredictive+=Math.log(mass);weights=values.map(v=>v/mass);
}
const fittedWorld=structuredClone(world),fitWorld=structuredClone(world);fittedWorld.models.forEach((m,i)=>m.prior=weights[i]);fitWorld.models.forEach(m=>m.prior=.5);
assert.deepEqual(candidate.fittedWorld.models.map(m=>({id:m.id,contexts:m.contexts})),world.models.map(m=>({id:m.id,contexts:m.contexts})));
assert.deepEqual(candidate.fittedWorld.scopes,world.scopes);assert.deepEqual(candidate.fittedWorld.assumptions,world.assumptions);assert.equal(candidate.fittedWorld.version,world.version);
candidate.fittedWorld.models.forEach((m,i)=>probability(m.prior,weights[i]));
const fit=candidate.fittedState;assert.deepEqual(fit.world,fitWorld);assert.deepEqual(fit.events,events);assert.equal(fit.version,'file-finite-evidence-state.v1');assert.equal(fit.status,'ready');assert.equal(fit.failureEventId,null);assert.equal(fit.feedback,undefined);close(fit.logPredictiveProbability,logPredictive);fit.weights.forEach((w,i)=>probability(w,weights[i]));assert.ok(weights[1]>.999);
assert.equal(completion.version,'file-candidate-transfer-completion.v1');assert.equal(completion.rows.length,9);assert.equal(completion.sourceUnchanged,true);assert.equal(completion.originalRejectedFamilyUnchanged,true);assert.equal(completion.productionPolicyActivated,false);assert.equal(completion.wholeProcessNetAdvantage,null);
const allDecisions=new Set(source.records.flatMap(r=>[r.decision.id,r.information.decision.id,...(r.priorDecision?[r.priorDecision.id]:[])])),allTasks=new Set(source.records.map(r=>r.task.id));
const allOperations=new Set(source.operations.records.map(r=>r.id)),cases=[],states=new Map();
for(const scenario of plan.cases)for(const mode of plan.controls){
 const id=scenario.id+'-'+mode,bytes=fs.readFileSync(path.join(root,id,'state.json')),s=JSON.parse(bytes),before=read(id+'-before.json');states.set(id,s);
 const row=completion.rows.find(r=>r.id===id);assert.ok(row);assert.equal(row.stateSha256,hash(bytes));assert.equal(row.mode,mode);assert.equal(row.scenario,scenario.id);assert.equal(row.records,12);assert.equal(row.fullStateRecovery,true);assert.equal(row.sourceEffectsReplayed,false);
 assert.equal(before.records.length,0);assert.equal(before.operations.records.length,0);assert.equal(before.finiteEvidence.model.events.length,0);before.finiteEvidence.model.weights.forEach((w,i)=>probability(w,weights[i]));
 assert.deepEqual(before.config,s.config);assert.deepEqual(s.config.finiteEvidence.world,candidate.fittedWorld);assert.equal(s.config.mode,mode);assert.equal(s.config.tenantId,source.config.tenantId);
 assert.equal(s.config.informationBudget,6);close(s.config.finiteEvidence.tariffBudget,19.8);assert.deepEqual(s.config.finiteEvidence.diagnostic,{version:'bounded-value-probe.v1',maxQueries:0,maxCost:0});
 const audit=auditFileFiniteControlState(s);assert.equal(audit.pairs,6);
 const bytesFor=(revision,scope,good)=>Buffer.from(JSON.stringify({schema:'config.v1',revision,value:scope===good?42:-1,unit:'ms'})).toString('base64');
 for(let i=0;i<6;i++){
  const q=s.records[2*i],g=s.records[2*i+1],at=plan.source.cutoff+10000+i*6000,good=scenario.relations[i]?1-i%2:i%2;
  const target={id:id+'-g'+i,windowStart:at+3000,windowEnd:at+4000,deadlineAt:at+5000};
  assert.deepEqual(q.task,{id:id+'-q'+i,phase:'eval',purpose:'observation-only',windowStart:at,windowEnd:at+1000,deadlineAt:at+2000,evidencePlan:{context:'c',target}});
  assert.deepEqual(g.task,{...target,phase:'eval',informationAccess:'unavailable',evidenceFrom:{context:'c',taskId:id+'-q'+i}});
  for(let j=0;j<2;j++){assert.equal(q.observation.files['s'+j],bytesFor(2*i+1,j,i%2));assert.equal(g.observation.files['s'+j],bytesFor(2*i+2,j,good));}
  for(const r of [q,g]){
   assert.ok(!allTasks.has(r.task.id));allTasks.add(r.task.id);
   const ds=[r.decision,r.information.decision,...(r.priorDecision?[r.priorDecision]:[])];
   for(const d of ds){assert.ok(d.at>plan.source.cutoff&&!allDecisions.has(d.id));allDecisions.add(d.id);}
   for(const d of [r.priorDecision??r.decision,...(r.priorDecision?[r.decision]:[])])assert.equal(d.context.actionRandomization.numerator,2**47);
  }
 }
 for(const op of s.operations.records){assert.ok(!allOperations.has(op.id));allOperations.add(op.id);}
 cases.push({id,mode,scenario:scenario.id,goals:audit.goals,queries:audit.queries,tariffCost:audit.tariffCost,tariffNet:audit.tariffNet,sourceTariffCost:sourceAudit.tariffCost,originalGoalBrier:audit.originalGoalBrier});
}
const comparisons=[];for(const scenario of plan.cases){const reference=cases.find(c=>c.id===scenario.id+'-static');for(const mode of ['full','frozen']){const c=cases.find(c=>c.id===scenario.id+'-'+mode);comparisons.push({scenario:scenario.id,control:mode,goalsDelta:c.goals-reference.goals,tariffNetDelta:c.tariffNet-reference.tariffNet,totalProcessNetDelta:null});}}
const by=id=>cases.find(c=>c.id===id);assert.equal(by('inverse-continues-full').goals,6);assert.equal(by('copy-returns-full').goals,0);assert.equal(by('copy-returns-static').goals,3);
for(const scenario of plan.cases){const a=by(scenario.id+'-full'),b=by(scenario.id+'-frozen');assert.equal(a.goals,b.goals);assert.equal(a.queries,b.queries);close(a.tariffNet,b.tariffNet);}
const report={version:'file-candidate-transfer-score.v1',classification:plan.classification,candidateInversePrior:weights[1],source:{pairs:sourceAudit.pairs,goals:sourceAudit.goals,queries:sourceAudit.queries,tariffCost:sourceAudit.tariffCost,rejectedFamilyPreserved:true},
 cases,comparisons,checks:['source raw bytes, original forecasts and effects independently verified','refit posterior reconstructed from original selected evidence','new decisions after cutoff; source identities never reused','fixed hidden task outcomes and actual selection draws verified','frozen original predictions scored against actual file results','source cost retained; whole-process advantage is unidentified'],
 productionPromotion:false,learningAdvantageFullVsFrozen:0,populationConfidenceInterval:null,conclusion:'A high fitted posterior changes actual actions, but fails on the declared returning mechanism; independent post-cutoff acceptance remains necessary.'};
fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({runs:cases.length,comparisons,candidateInversePrior:weights[1],productionPromotion:false}));
