import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';

const root='benchmarks/proactive/evidence-upgrade/phase3-batch48';
const read=p=>JSON.parse(fs.readFileSync(p)), hash=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const norm=p=>p.replaceAll('\\','/');
const walk=p=>fs.readdirSync(p,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(p,e.name)):[norm(path.join(p,e.name))]);
for(const name of ['validation-summary.json','progress.json']) assert.ok(!fs.existsSync(`${root}/${name}`));
const baseline=read('.verifier-tmp/evidence-upgrade-batch56/baseline.json');
assert.equal(baseline.length,224);
const changed=baseline.filter(x=>hash(x.file)!==x.sha256).map(x=>norm(x.file)).sort();
assert.deepEqual(changed,['src/runtime/file-collection-budget.ts','src/runtime/file-finite-goal-evidence.ts','dist/index.mjs','dist/index.d.mts','scripts/verify-all.mjs'].sort());
assert.deepEqual(walk('src').filter(file=>!baseline.some(x=>norm(x.file)===file)),[]);
const before=read(`${root}/before-semantic.json`).results;
assert.equal(before.filter(x=>!x.passed).length,2);assert.equal(before.filter(x=>x.passed).length,1);
for(const name of ['after-source-final.json','after-built-node22.json']){
  const results=read(`${root}/${name}`).results;assert.equal(results.length,10);assert.ok(results.every(x=>x.passed));
}
const related=read(`${root}/related-summary.json`);
assert.equal(related.passed,true);assert.equal(related.results.length,14);
assert.equal(related.results.reduce((n,r)=>n+r.checks,0),183);assert.ok(related.results.every(r=>r.status===0&&r.passed));
const {node:n24,...a}=read(`${root}/recovery-node24.json`),{node:n22,...b}=read(`${root}/recovery-node22.json`);
assert.equal(n24,'v24.22.3');assert.equal(n22,'v22.22.1');assert.deepEqual(a,b);assert.equal(a.passed,true);
assert.equal(a.states,222);assert.equal(a.records,4738);assert.equal(a.releases.length,43);
assert.equal(a.collectionRows.length,27);assert.equal(a.failureRows.length,21);
assert.equal(a.oldExports,1270);assert.equal(a.newExports,1270);assert.deepEqual(a.addedExports,[]);
assert.ok([...a.rows,...a.releases,...a.seriesRows,...a.collectionRows,...a.failureRows].every(x=>x.fullStateEqual&&x.bytesUnchanged));
const score=read(`${root}/native-score-node24.json`),audit=read(`${root}/independent-audit-node24.json`);
assert.deepEqual(score,read(`${root}/native-score-node22.json`));assert.deepEqual(audit,read(`${root}/independent-audit-node22.json`));
assert.deepEqual(audit.score,score);assert.equal(audit.passed,true);assert.equal(audit.rejectedSemanticForgeries.length,10);
assert.equal(score.operations.length,10);assert.ok(score.operations.every(o=>o.artifactEffectVerified&&o.attempts===1));
assert.equal(score.operations.filter(o=>o.kind==='business').length,6);assert.equal(score.operations.filter(o=>o.kind==='inspection').length,4);
assert.equal(score.collectorExitCode,7);assert.equal(score.policyAdmissible,false);
assert.equal(score.fullSystemCostsMeasured,false);assert.equal(score.continualLearningAdvantage,null);
const row=score.score.series.rows[0];assert.equal(row.status,'rejected');assert.equal(row.collectorFailed,true);
assert.ok(Math.abs(row.difference+1.68726163)<1e-9);assert.deepEqual(row.runs.map(r=>r.goals),[1,1]);
assert.equal(score.score.total.cpuMs,19390.625);assert.ok(Math.abs(score.score.total.wallMs-56285.3874)<1e-8);
assert.ok(Math.abs(score.score.total.credits-38.41916374)<1e-9);
const actuator=read(`${root}/native-failed-complete-v1/actuator.json`);
assert.deepEqual(actuator.actual,{id:'baseline',confirmed:true});assert.equal(actuator.stable,'baseline');assert.equal(actuator.recoveredStable,'baseline');
assert.equal(actuator.originalEffectsUnchanged,true);assert.equal(actuator.businessReplayed,false);
const attempt=actuator.collection.attempts[0];assert.equal(attempt.state,'closed');assert.equal(attempt.process.success,false);
assert.equal(attempt.reconciliation.suiteId,'native-failed-complete-v1');assert.equal(attempt.business.evidenceDigest,attempt.reconciliation.evidenceDigest);
const historical=read(`${root}/historical-score-final.json`);assert.equal(historical.batch45Exact,true);assert.equal(historical.batch46Exact,true);
const archive=read(`${root}/native-source-archive.json`);assert.equal(archive.files.length,224);
for(const f of archive.files)assert.equal(hash(`${root}/native-source-snapshot/${f.file}`),f.sha256);
const registry=spawnSync(process.execPath,['scripts/verify-all.mjs','--list'],{encoding:'utf8',windowsHide:true});
assert.equal(registry.status,0,registry.stderr);assert.equal(JSON.parse(registry.stdout).expectedVerifierCount,309);
const docs=['docs/file-failed-collection-reconciliation.md'];
for(const f of docs)assert.ok(!fs.readFileSync(f,'utf8').includes('\uFFFD'));
const scripts=['finalize-failed-collection-batch48','prepare-failed-collection-validation-batch48','verify-file-failed-collection','score-file-finite-series','score-file-budgeted-series','score-file-reconciled-collection','audit-file-reconciled-collection','run-file-failed-collector-native','run-file-reconciled-envelope'].map(n=>`scripts/${n}.mjs`);
const summary={batch:48,status:'complete-business-failure-reconciled-without-policy-admission',runtimes:[n22,n24],initialFailingCases:2,
  regressionChecksPerRuntime:10,relatedChecks:183,independentForgeriesPerRuntime:10,
  recoveryStatesPerRuntime:222,recoveryRecordsPerRuntime:4738,releaseJournalsPerRuntime:43,collectionRootsPerRuntime:27,failureRowsPerRuntime:21,
  completeRecoveryValuesEqual:true,originalRuntimeExports:1270,newRuntimeExports:1270,verifierRegistryCount:309,fullRepositorySuiteRun:false,
  changedOriginalFiles:changed,archivedMeasuredSourceFiles:224,independentScore:score,actualStablePolicy:'baseline',originalEffectsUnchanged:true,businessReplayed:false,
  partialFailedCollectionReconciliationComplete:false,fileDomainCrossGenerationDeliveryComplete:false,dynamicGenerationComplete:false,fullSystemCostsMeasured:false,activeGoalComplete:false,
  files:[...new Set([...baseline.map(x=>x.file),...docs,...scripts,...walk(root)])].map(file=>({file:norm(file),sha256:hash(file)}))};
const progress={batch:48,status:summary.status,activeGoalComplete:false,liveProcesses:[],
  next:['Reuse the existing durable decision outbox for a file-domain cross-generation adapter, with original receipts and idempotent recovery.','Append executable generations and their source/cost ancestry, then test temporal models on untouched future tasks under equal budgets.','Reconcile partial/unknown collections only with sufficient operation evidence; retain uncertainty and reserved costs otherwise.'],
  rollback:'Stop new reconciled collectors. Preserve all original effects, reservations, reports and reconciliation records; retain a compatible reader for new states. Backup .verifier-tmp/evidence-upgrade-batch56 restores old-format code only. Never delete bindings or relaunch the same business occurrence to recover budget.'};
for(const [name,value]of [['validation-summary.json',summary],['progress.json',progress]])fs.writeFileSync(`${root}/${name}`,JSON.stringify(value,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({batch:48,relatedChecks:183,recoveryStates:222,recoveryRecords:4738,releaseJournals:43,nativeDifference:row.difference,actualStable:'baseline',activeGoalComplete:false}));
