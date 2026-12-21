import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';import {spawnSync} from 'node:child_process';
const root='benchmarks/proactive/evidence-upgrade/phase3-batch46',backup='.verifier-tmp/evidence-upgrade-batch55',read=p=>JSON.parse(fs.readFileSync(p)),hash=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex'),norm=p=>p.replaceAll('\\','/');
const walk=p=>fs.readdirSync(p,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(p,e.name)):[path.join(p,e.name)]);
for(const n of ['validation-summary.json','progress.json'])assert.ok(!fs.existsSync(`${root}/${n}`));
const baseline=read(`${backup}/baseline.json`);assert.equal(baseline.length,224);
const changed=baseline.filter(x=>hash(x.file)!==x.sha256).map(x=>norm(x.file)).sort();
assert.deepEqual(changed,['src/index.ts','src/runtime/file-finite-cost-series.ts','src/runtime/file-finite-goal-evidence.ts','src/runtime/file-finite-release.ts','dist/index.mjs','dist/index.d.mts','scripts/verify-all.mjs','docs/evidence-learning-upgrade.md'].sort());
const newSource=walk('src').map(norm).filter(file=>!baseline.some(x=>norm(x.file)===file));assert.deepEqual(newSource,['src/runtime/file-collection-budget.ts']);
const before=read(`${root}/before-semantic.json`);assert.equal(before.results.length,4);assert.ok(before.results.every(x=>!x.passed));
for(const file of ['before-input-counterexample.json','before-chronology-counterexample.json']){const r=read(`${root}/${file}`);assert.equal(r.results.length,1);assert.equal(r.results[0].passed,false);}
for(const file of ['after-source-final.json','after-built-final-node22.json']){const r=read(`${root}/${file}`);assert.equal(r.results.length,24);assert.ok(r.results.every(x=>x.passed));}
for(const file of ['integration-final-source.json','integration-final-built-node22.json']){const r=read(`${root}/${file}`);assert.equal(r.results.length,5);assert.ok(r.results.every(x=>x.passed));}
const related=read(`${root}/related-summary.json`);assert.equal(related.passed,true);assert.equal(related.results.length,12);assert.equal(related.results.reduce((n,r)=>n+r.checks,0),154);assert.ok(related.results.every(r=>r.status===0&&r.passed));
const a=read(`${root}/recovery-node24.json`),b=read(`${root}/recovery-node22.json`),{node:node24,...av}=a,{node:node22,...bv}=b;
assert.equal(node24,'v24.22.3');assert.equal(node22,'v22.22.1');assert.deepEqual(av,bv);assert.equal(a.passed,true);assert.equal(a.states,179);assert.equal(a.records,4566);assert.equal(a.releases.length,22);assert.equal(a.collectionRows.length,6);assert.equal(a.oldExports,1269);assert.equal(a.newExports,1270);assert.deepEqual(a.addedExports,['FileCollectionBudget']);
assert.ok([...a.rows,...a.releases,...a.seriesRows,...a.collectionRows].every(x=>x.fullStateEqual&&x.bytesUnchanged));
const score=read(`${root}/native-score-node24.json`);assert.deepEqual(score,read(`${root}/native-score-node22.json`));
const audit=read(`${root}/independent-audit-node24.json`);assert.deepEqual(audit,read(`${root}/independent-audit-node22.json`));assert.equal(audit.passed,true);assert.equal(audit.rejectedSemanticForgeries.length,11);assert.deepEqual(audit.score,score);assert.equal(audit.faults.length,3);
assert.deepEqual(read(`${root}/batch38-score-current.json`),read('benchmarks/proactive/evidence-upgrade/phase3-batch38/native-score-node24.json'));
assert.equal(score.series.rows.length,1);const native=score.series.rows[0];assert.equal(native.status,'rejected');assert.deepEqual(native.runs.map(r=>r.goals),[2,2]);assert.ok(Math.abs(native.difference+1.62087095)<1e-9);
assert.equal(score.total.cpuMs,18312.5);assert.equal(score.total.wallMs,56391.219);assert.ok(Math.abs(score.total.credits-36.8516219)<1e-9);assert.equal(score.fullSystemCostsMeasured,false);assert.equal(score.continualLearningAdvantage,null);
const p=read(`${root}/native-admission-v1/plan.json`),actuator=read(`${root}/native-admission-v1/actuator.json`),budget=read(path.join(p.collection.budgetRoot,'budget.json'));
assert.deepEqual(actuator.actual,{id:'baseline',confirmed:true});assert.equal(actuator.stable,'baseline');assert.equal(actuator.recoveredStable,'baseline');assert.equal(actuator.canary,null);assert.equal(budget.attempts.length,1);assert.equal(budget.attempts[0].state,'closed');
assert.ok(budget.attempts[0].at<=budget.attempts[0].launchAt&&budget.attempts[0].launchAt<=budget.attempts[0].process.report.hostStartedAt&&budget.attempts[0].process.report.hostStartedAt<p.registeredAt);
const fault=read(`${root}/native-faults-v1/results.json`);assert.equal(fault.results.length,3);assert.ok(fault.results.every(r=>r.retryBlocked&&!r.businessVerified));assert.deepEqual(fault.results.map(r=>r.state),['observed','observed','unknown']);assert.deepEqual(fault.results.map(r=>r.measured.cost),[.05530274,.06849911,null]);
assert.equal(read(`${root}/recovery-clock-failure.json`).historicalEvidenceModified,false);
const registry=spawnSync(process.execPath,['scripts/verify-all.mjs','--list'],{encoding:'utf8',windowsHide:true});assert.equal(registry.status,0,registry.stderr);assert.equal(JSON.parse(registry.stdout).expectedVerifierCount,308);
const docs=['docs/file-collection-budget-contract.md','docs/evidence-learning-upgrade.md'];
for(const file of docs){const txt=fs.readFileSync(file,'utf8');assert.ok(!txt.includes('\uFFFD'));for(const m of txt.matchAll(/\]\(([^)]+\.md)\)/g))if(!m[1].startsWith('http'))assert.ok(fs.existsSync(path.resolve(path.dirname(file),m[1])),m[1]);}
const oldScorer=fs.readFileSync(`${backup}/scripts/score-file-finite-series.mjs`,'utf8'),currentScorer=fs.readFileSync('scripts/score-file-finite-series.mjs','utf8');
const archive=read(`${root}/native-source-archive.json`);assert.equal(archive.files.length,224);for(const item of archive.files)assert.equal(hash(`${root}/native-source-snapshot/${item.file}`),item.sha256);
assert.equal(currentScorer,oldScorer.replace("assert.equal(first.version,'file-finite-goal-suite.v2')","assert.ok(['file-finite-goal-suite.v2','file-finite-goal-suite.v3'].includes(first.version))"));
const scripts=['scripts/prepare-collection-budget-batch46.mjs','scripts/prepare-collection-validation-batch46.mjs','scripts/verify-file-collection-budget.mjs','scripts/verify-file-budgeted-evidence.mjs','scripts/lib/budgeted-continuing-fixture.mjs','scripts/score-file-finite-series.mjs','scripts/score-file-budgeted-series.mjs','scripts/audit-file-budgeted-scores.mjs','scripts/run-file-collection-faults-native.mjs','scripts/run-file-budgeted-native.mjs','scripts/run-file-budgeted-worker.mjs','scripts/run-file-budgeted-envelope.mjs','scripts/finalize-collection-budget-batch46.mjs'];
scripts.push('scripts/archive-collection-native-source-batch46.mjs');
const summary={batch:46,status:'prelaunch-budget-and-failure-cost-retention-verified-with-negative-native-admission',runtimes:[node22,node24],initialFailingCases:4,additionalWriteOrderingCounterexamples:2,archivedMeasuredSourceFiles:archive.files.length,
 budgetChecksPerRuntime:24,integrationChecksPerRuntime:5,relatedChecks:154,independentScoreForgeriesRejectedPerRuntime:11,nativeInfrastructureFaultCases:3,
 recoveryStatesPerRuntime:179,recoveryRecordsPerRuntime:4566,releaseJournalsPerRuntime:22,collectionBudgetRootsRevalidatedPerRuntime:6,completeRecoveryValuesEqual:true,originalRuntimeExports:1269,newRuntimeExports:1270,
 unchangedOriginalFiles:baseline.length-changed.length,changedOriginalFiles:changed,newSourceFiles:newSource,verifierRegistryCount:308,fullRepositorySuiteRun:false,
 nativeIndependentScoresEqual:true,native:score,actualStablePolicy:'baseline',nativeCandidateRejected:true,nativePromotionAttempted:false,oldBatch38NegativeScoreExactlyUnchanged:true,
 failureCosts:audit.faults,registrationBeforeBusinessDispatch:true,collectionAuthorizationBeforeSource:true,unknownProcessCostsConvertedToZero:false,
 failedBusinessReconciliationComplete:false,resultDeliveryCursorComplete:false,dynamicGenerationComplete:false,fullSystemCostsMeasured:false,activeGoalComplete:false,
 files:[...new Set([...baseline.map(x=>x.file),...newSource,...docs,...scripts,...walk(root)])].map(file=>({file:norm(file),sha256:hash(file)}))};
const progress={batch:46,status:'prelaunch-authorization-real-fault-evidence-and-negative-admission-delivered',activeGoalComplete:false,liveProcesses:[],
 previousTurnAssessment:'progress: source acquisition now starts after durable shared resource reservation; real failures retain costs or uncertainty; independent native comparison rejected the candidate; two write-ordering defects were reproduced and fixed',
 next:[
  'Add operation-level reconciliation for failed collectors: identify verified no-effect versus known effects versus unresolved results; never infer absence from exit code, and do not erase reserved unknown costs.',
  'Connect actual-version result events to a stable durable delivery cursor, preserving original decisions under late, duplicate and high-throughput delivery; this is required for cross-generation learning.',
  'Append executable generations and archived source ancestry under existing cumulative budgets, then compare explicit temporal candidates on future trajectories against full, frozen, reset, shuffled, static and simple-history controls.',
  'Measure remaining host certification/launcher work with a declared bounded accounting boundary; retain fullSystemCostsMeasured=false until covered.',
 ],rollback:'Stop new budgeted launchers; retain v3 bindings, authorization, requests, reports, operation effects and both cost journals. Use compatible runtime to reconcile new roots. Backups in .verifier-tmp/evidence-upgrade-batch55 restore old-format code only; never delete bindings to obtain fresh budget or replay an occurrence.'};
for(const [name,value]of [['validation-summary.json',summary],['progress.json',progress]])fs.writeFileSync(`${root}/${name}`,JSON.stringify(value,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({checksPerRuntime:29,relatedChecks:154,recoveryStates:179,recoveryRecords:4566,releaseJournals:22,independentForgeries:11,nativeDifference:native.difference,actualStable:'baseline',activeGoalComplete:false}));
