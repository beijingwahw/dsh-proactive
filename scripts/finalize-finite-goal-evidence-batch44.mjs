import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';

const root='benchmarks/proactive/evidence-upgrade/phase3-batch44';
const backup='.verifier-tmp/evidence-upgrade-batch53';
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const hash=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const walk=p=>fs.readdirSync(p,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(p,e.name)):[path.join(p,e.name)]);
const norm=p=>p.replaceAll('\\','/');
for(const name of ['validation-summary.json','progress.json'])assert.ok(!fs.existsSync(`${root}/${name}`),'do not overwrite completed batch');

const baseline=read(`${backup}/baseline.json`);
assert.equal(baseline.length,216);
const allowed=new Set(['src/index.ts','dist/index.mjs','dist/index.d.mts','scripts/verify-all.mjs','docs/evidence-learning-upgrade.md']);
const changes=baseline.filter(x=>hash(x.file)!==x.sha256).map(x=>norm(x.file)).sort();
assert.deepEqual(changes,[...allowed].sort());
const additions=walk('src').map(norm).filter(p=>!baseline.some(x=>norm(x.file)===p)).sort();
assert.deepEqual(additions,[
 'src/runtime/file-finite-goal-evidence.ts',
 'src/runtime/finite-evidence-audit/file-action-audit.mjs',
 'src/runtime/finite-evidence-audit/file-finite-control-audit.d.mts',
 'src/runtime/finite-evidence-audit/file-finite-control-audit.mjs',
 'src/runtime/finite-evidence-audit/file-finite-reference.mjs',
 'src/runtime/finite-evidence-audit/process-tree-cost.d.mts',
 'src/runtime/finite-evidence-audit/process-tree-cost.mjs',
].sort());
const auditNames=['file-action-audit','file-finite-control-audit','file-finite-reference','process-tree-cost'];
for(const n of auditNames){
 assert.equal(hash(`src/runtime/finite-evidence-audit/${n}.mjs`),hash(`${backup}/scripts/lib/${n}.mjs`),'independent numerical oracle unchanged');
 assert.ok(fs.readFileSync(`scripts/lib/${n}.mjs`,'utf8').includes(`../../src/runtime/finite-evidence-audit/${n}.mjs`));
}

const before=read(`${root}/before-semantic.json`);
assert.equal(before.results.length,4);assert.ok(before.results.every(r=>!r.passed));
for(const f of ['after-source-final.json','after-built-node22.json']){
 const r=read(`${root}/${f}`);assert.equal(r.results.length,20);assert.ok(r.results.every(x=>x.passed));
}
const related=read(`${root}/related-summary.json`);
assert.ok(related.passed&&related.results.every(x=>x.passed&&x.status===0));
assert.equal(related.results.reduce((a,x)=>a+x.checks,0),93);
const recovery=read(`${root}/recovery-node24.json`),recovery22=read(`${root}/recovery-node22.json`);
assert.equal(recovery.node,'v24.22.3');assert.equal(recovery22.node,'v22.22.1');
const {node:unused,...ra}=recovery,{node:unused22,...rb}=recovery22;assert.deepEqual(ra,rb);
assert.ok(recovery.passed);assert.equal(recovery.states,143);assert.equal(recovery.records,4422);assert.equal(recovery.releases.length,14);
assert.equal(recovery.oldExports,1267);assert.equal(recovery.newExports,1269);
assert.ok(recovery.rows.every(x=>x.fullStateEqual&&x.bytesUnchanged));
assert.ok(recovery.releases.every(x=>x.fullStateEqual&&x.bytesUnchanged));

const score=read(`${root}/native-score-final-node24.json`);
assert.deepEqual(score,read(`${root}/native-score-final-node22.json`));
assert.deepEqual(read(`${root}/batch38-score-current.json`),read('benchmarks/proactive/evidence-upgrade/phase3-batch38/native-score-node24.json'));
assert.ok(Math.abs(score.difference-9.20870396)<1e-10);
assert.equal(score.fullSystemCostsMeasured,false);assert.equal(score.continualLearningAdvantage,null);
const outer=read(`${root}/native-envelope-v1/costs/coordinator/report.json`).measurement;
assert.equal(score.totals.baseline.cpuMs+score.totals.candidate.cpuMs,outer.cpuMs);
assert.ok(Math.abs(score.totals.baseline.wallMs+score.totals.candidate.wallMs-outer.wallMs)<1e-7);
const actuator=read(`${root}/native-envelope-v1/actuator.json`);
assert.equal(actuator.verdict.status,'accepted');assert.equal(actuator.actual.id,'candidate');assert.equal(actuator.actual.confirmed,true);assert.equal(actuator.canary.status,'active');
const rollback=read(`${root}/native-pilot-v2/rollback-current-contract.json`);
assert.equal(rollback.current.status,'unidentifiable');assert.deepEqual(rollback.actual,{id:'baseline',confirmed:true});
const failed=read(`${root}/native-pilot-v1/costs/source/report.json`).measurement;
assert.equal(failed.rootExitCode,1);const failedCost=.001*failed.cpuMs+.0001*failed.wallMs;
assert.equal(failedCost,1.38564958);

const registry=spawnSync(process.execPath,['scripts/verify-all.mjs','--list'],{encoding:'utf8',windowsHide:true});
assert.equal(registry.status,0,registry.stderr);const listed=JSON.parse(registry.stdout);
assert.equal(listed.expectedVerifierCount,305);
const typecheck=spawnSync(process.execPath,['node_modules/typescript/bin/tsc','--noEmit'],{encoding:'utf8',windowsHide:true,timeout:120000});
assert.equal(typecheck.status,0,typecheck.stderr||typecheck.stdout);

const docs=['docs/file-finite-goal-evidence-contract.md','docs/proactive-compute-review-2026-12-06.md','docs/evidence-learning-upgrade.md'];
for(const file of docs){
 const txt=fs.readFileSync(file,'utf8');assert.ok(!txt.includes('\uFFFD'));
 for(const m of txt.matchAll(/\]\(([^)]+\.md)\)/g))if(!m[1].startsWith('http'))assert.ok(fs.existsSync(path.resolve(path.dirname(file),m[1])),m[1]);
}
// Declared project examples, not paper measurements or production performance.
const amortization={prepare:12,savingPerTask:3,one:3-12,four:4*3-12,five:5*3-12,refreshEveryThree:3*3-12,extraReadPerTask:4};
assert.deepEqual([amortization.one,amortization.four,amortization.five,amortization.refreshEveryThree],[-9,0,3,-3]);
assert.ok(amortization.savingPerTask-amortization.extraReadPerTask<0);

const files=[...new Set([...baseline.map(x=>x.file),...additions,...auditNames.map(n=>`scripts/lib/${n}.mjs`),...docs,...walk(root),
 'scripts/verify-file-finite-goal-evidence.mjs','scripts/lib/finite-goal-fixture.mjs',
 'scripts/run-file-finite-goal-worker.mjs','scripts/run-file-finite-goal-native.mjs',
 'scripts/run-file-finite-goal-envelope.mjs','scripts/score-file-finite-goal-suite.mjs',
 'scripts/finalize-finite-goal-evidence-batch44.mjs'])].map(file=>({file:norm(file),sha256:hash(file)}));
const summary={batch:44,status:'bounded-finite-lifecycle-admission-verified',runtimes:[recovery22.node,recovery.node],
 initialFailingCases:4,sourceChecks:20,builtNode22Checks:20,relatedChecks:93,
 statesPerRuntime:143,recordsPerRuntime:4422,releaseJournalsPerRuntime:14,completeRecoveryValuesEqual:true,
 oldRuntimeExports:1267,newRuntimeExports:1269,unchangedOriginalFiles:baseline.length-changes.length,changedOriginalFiles:changes,newSourceFiles:additions,
 unchangedExtractedNumericAudits:4,typecheck:true,verifierRegistryCount:305,fullRepositorySuiteRun:false,
 independentNativeScoresEqual:true,oldBatch38ScoreExactlyUnchanged:true,native:score,
 actualAdmission:actuator.actual,canaryStatus:actuator.canary.status,continuousPromotionVerified:false,
 failedDevelopmentWorkerCost:failedCost,intermediateWorkerOnlyDeploymentRolledBack:true,
 researchArithmeticExample:amortization,fullSystemCostsMeasured:false,activeGoalComplete:false,files};
const progress={batch:44,status:'production-admission-and-new-primary-research-delivered',activeGoalComplete:false,liveProcesses:[],
 previousTurnAssessment:'progress: original decision and outcome evidence plus measured collection-tree costs now drive a real bounded admission actuator; no claim of generalized or continual-learning advantage',
 next:[
  'Represent historical source/fit process groups and unique cost ownership across cohorts; never recreate a business action merely to obtain a fresh enclosing process report.',
  'Register new trials against the same continuing deployment root; preserve actual version attribution, immutable programs and stable result cursors.',
  'Append candidate generations with archived ancestor evidence, cumulative budget and validity/dependency contracts for reusable preparation.',
  'Compare temporal candidates with full, frozen, reset, shuffled, static and simple-history controls on newly registered future trajectories under the same total budget.',
 ],rollback:'Stop new admission; switch future work to the registered baseline. Restore changed code/wrappers from .verifier-tmp/evidence-upgrade-batch53 if needed; retain source facts, programs, outcome ledgers and cost reports. Reconcile unknown work with compatible code.'};
for(const [name,value]of [['validation-summary.json',summary],['progress.json',progress]])fs.writeFileSync(`${root}/${name}`,JSON.stringify(value,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({checks:20,related:93,states:143,records:4422,releases:14,nativeDifference:score.difference,activeGoalComplete:false}));
