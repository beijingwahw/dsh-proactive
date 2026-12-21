import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';import {spawnSync} from 'node:child_process';
const root='benchmarks/proactive/evidence-upgrade/phase3-batch45',backup='.verifier-tmp/evidence-upgrade-batch54',read=p=>JSON.parse(fs.readFileSync(p)),hash=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex'),norm=p=>p.replaceAll('\\','/');
const walk=p=>fs.readdirSync(p,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(p,e.name)):[path.join(p,e.name)]);
for(const n of ['validation-summary.json','progress.json'])assert.ok(!fs.existsSync(`${root}/${n}`));
const baseline=read(`${backup}/baseline.json`);assert.equal(baseline.length,223);
const changed=baseline.filter(x=>hash(x.file)!==x.sha256).map(x=>norm(x.file)).sort();
assert.deepEqual(changed,['src/index.ts','src/runtime/file-finite-goal-evidence.ts','src/runtime/file-finite-release.ts','dist/index.mjs','dist/index.d.mts','scripts/verify-all.mjs','docs/evidence-learning-upgrade.md'].sort());
const newSource=walk('src').map(norm).filter(file=>!baseline.some(x=>norm(x.file)===file));assert.deepEqual(newSource,['src/runtime/file-finite-cost-series.ts']);
const before=read(`${root}/before-semantic.json`);assert.equal(before.results.length,4);assert.ok(before.results.every(x=>!x.passed));
const numericBefore=read(`${root}/before-reservation-counterexample.json`);assert.equal(numericBefore.results.length,1);assert.equal(numericBefore.results[0].passed,false);assert.match(numericBefore.results[0].error,/accepted/);
for(const file of ['after-source-complete.json','after-built-node22.json']){const r=read(`${root}/${file}`);assert.equal(r.results.length,24);assert.ok(r.results.every(x=>x.passed));}
for(const file of ['rollback-source.json','rollback-built-node22.json']){const r=read(`${root}/${file}`);assert.equal(r.results.length,1);assert.equal(r.results[0].passed,true);}
const related=read(`${root}/related-summary.json`);assert.equal(related.passed,true);assert.equal(related.results.length,11);assert.equal(related.results.reduce((n,r)=>n+r.checks,0),129);assert.ok(related.results.every(r=>r.status===0&&r.passed));
const a=read(`${root}/recovery-node24.json`),b=read(`${root}/recovery-node22.json`),{node:node24,...av}=a,{node:node22,...bv}=b;
assert.equal(node24,'v24.22.3');assert.equal(node22,'v22.22.1');assert.deepEqual(av,bv);assert.equal(a.passed,true);assert.equal(a.states,168);assert.equal(a.records,4522);assert.equal(a.releases.length,19);assert.equal(a.seriesRows.length,5);assert.equal(a.oldExports,1269);assert.equal(a.newExports,1269);assert.deepEqual(a.addedExports,[]);
assert.ok([...a.rows,...a.releases,...a.seriesRows].every(x=>x.fullStateEqual&&x.bytesUnchanged));
const score=read(`${root}/native-score-final-node24.json`);assert.deepEqual(score,read(`${root}/native-score-final-node22.json`));
const f24=read(`${root}/score-forgeries-final-node24.json`),f22=read(`${root}/score-forgeries-final-node22.json`);assert.deepEqual(f24,f22);assert.equal(f24.passed,true);assert.equal(f24.rejectedForgeries.length,13);
assert.deepEqual(read(`${root}/batch38-score-current.json`),read('benchmarks/proactive/evidence-upgrade/phase3-batch38/native-score-node24.json'));
assert.equal(score.rows.length,2);assert.ok(score.rows.every(x=>x.status==='accepted'));assert.equal(score.sourceCostsOwnedOnce,true);assert.equal(score.fullSystemCostsMeasured,false);assert.equal(score.continualLearningAdvantage,null);
assert.equal(score.cumulative.cpuMs,29125);assert.ok(Math.abs(score.cumulative.wallMs-96043.4171)<1e-8);assert.ok(Math.abs(score.cumulative.credits-60.12934171)<1e-8);
const admission=read(`${root}/native-admission-v1/plan.json`),promotion=read(`${root}/native-promotion-v1/plan.json`);assert.equal(admission.series.releaseRoot,promotion.series.releaseRoot);assert.deepEqual(admission.programs,promotion.programs);assert.equal(promotion.costStages.some(x=>['source','fit'].includes(x.kind)),false);
const actuator=read(`${root}/native-promotion-v1/actuator.json`);assert.deepEqual(actuator.actual,{id:'candidate',confirmed:true});assert.equal(actuator.canary.status,'promoted');assert.equal(actuator.stable,'candidate');assert.equal(actuator.recoveredStable,'candidate');
const ledger=read(path.join(admission.series.root,'costs.json'));assert.equal(ledger.entries.length,2);assert.equal(ledger.entries.reduce((n,e)=>n+e.receipt.claims.filter(x=>x.startsWith('source:')).length,0),1);assert.equal(new Set(ledger.entries.flatMap(e=>e.receipt.claims)).size,ledger.entries.flatMap(e=>e.receipt.claims).length);
const registry=spawnSync(process.execPath,['scripts/verify-all.mjs','--list'],{encoding:'utf8',windowsHide:true});assert.equal(registry.status,0,registry.stderr);assert.equal(JSON.parse(registry.stdout).expectedVerifierCount,306);
const docs=['docs/file-finite-continuing-evidence-contract.md','docs/evidence-learning-upgrade.md'];
for(const file of docs){const txt=fs.readFileSync(file,'utf8');assert.ok(!txt.includes('\uFFFD'));for(const m of txt.matchAll(/\]\(([^)]+\.md)\)/g))if(!m[1].startsWith('http'))assert.ok(fs.existsSync(path.resolve(path.dirname(file),m[1])),m[1]);}
const scripts=['scripts/prepare-continuing-evidence-batch45.mjs','scripts/prepare-finite-series-validation-batch45.mjs','scripts/verify-file-finite-continuation.mjs','scripts/lib/finite-continuing-fixture.mjs','scripts/score-file-finite-series.mjs','scripts/audit-file-finite-series-scores.mjs','scripts/run-file-finite-series-native.mjs','scripts/run-file-finite-series-worker.mjs','scripts/run-file-finite-series-envelope.mjs','scripts/finalize-finite-series-batch45.mjs'];
const summary={batch:45,status:'continuing-fixed-program-deployment-and-cost-ownership-verified',runtimes:[node22,node24],initialFailingCases:4,additionalConfirmedCorrectnessCounterexample:1,
 mainChecksPerRuntime:24,additionalRollbackChecksPerRuntime:1,relatedChecks:129,independentScoreForgeriesRejectedPerRuntime:13,
 recoveryStatesPerRuntime:168,recoveryRecordsPerRuntime:4522,releaseJournalsPerRuntime:19,continuingRootsRevalidatedPerRuntime:5,completeRecoveryValuesEqual:true,originalRuntimeExports:1269,newRuntimeExports:1269,
 unchangedOriginalFiles:baseline.length-changed.length,changedOriginalFiles:changed,newSourceFiles:newSource,verifierRegistryCount:306,fullRepositorySuiteRun:false,
 nativeIndependentScoresEqual:true,native:score,actualStablePolicy:actuator.stable,actualCanaryResult:actuator.canary.status,oldBatch38NegativeScoreExactlyUnchanged:true,
 sourceCostsChargedOnce:true,registrationBeforeBusinessDispatch:true,preRegistrationFailureAccountingComplete:false,resultDeliveryCursorComplete:false,dynamicGenerationComplete:false,fullSystemCostsMeasured:false,activeGoalComplete:false,
 files:[...new Set([...baseline.map(x=>x.file),...newSource,...docs,...scripts,...walk(root)])].map(file=>({file:norm(file),sha256:hash(file)}))};
const progress={batch:45,status:'actual-continuing-admission-promotion-and-restart-delivered',activeGoalComplete:false,liveProcesses:[],
 previousTurnAssessment:'progress: implemented durable series ownership and cumulative budgets; independently verified genuine same-deployment admission/promotion; found and repaired a reservation-tampering correctness defect',
 next:[
  'Authorize and reserve collection attempts before source/fit/registration work; account failed and unknown collectors plus host certification without pretending their outcomes are verified.',
  'Connect immutable versioned business result events to a stable durable delivery cursor with late, duplicate and high-volume recovery; cost sequence is not an outcome cursor.',
  'Append new executable generations and archived source ancestry while preserving operation ownership, expired knowledge boundaries and cumulative budgets.',
  'Compare explicit temporal candidates with full, frozen, reset, shuffled, static and simple-history controls on newly registered future trajectories at equal model, permissions and total budget.',
 ],rollback:'Stop new series registration; switch future execution to the registered baseline. Preserve new-format costSeries roots with a compatible runtime for reconciliation. Backups in .verifier-tmp/evidence-upgrade-batch54 are for code/old-format roots; never delete series bindings, cost records or effects to downgrade.'};
for(const [name,value]of [['validation-summary.json',summary],['progress.json',progress]])fs.writeFileSync(`${root}/${name}`,JSON.stringify(value,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({checksPerRuntime:25,relatedChecks:129,recoveryStates:168,recoveryRecords:4522,releaseJournals:19,independentForgeries:13,nativeDifferences:score.rows.map(r=>r.difference),activeGoalComplete:false}));
