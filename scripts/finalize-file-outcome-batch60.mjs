import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
const root = path.resolve('benchmarks/proactive/evidence-upgrade/phase3-batch60');
const read = name => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const write = (name, value) => fs.writeFileSync(path.join(root, name), JSON.stringify(value, null, 2) + '\n', {flag: 'wx'});
const count = v => Array.isArray(v) ? v.length : typeof v === 'number' ? v : 0;
const numbers = v => typeof v === 'number' ? 1 : v && typeof v === 'object' ? Object.values(v).reduce((n, x) => n + numbers(x), 0) : 0;
const checks = {};
for (const name of ['source-v2', 'built-node22', 'built-node24', 'score-faults-node22', 'score-faults-node24']) {
  const r = read(name + '.json'); assert.ok(r.passed && r.results.every(x => x.passed)); checks[name] = r.results.length;
}
const before = read('before-v2.json'); assert.ok(before.results[0].passed); assert.equal(before.results[0].producerCommits, 36); assert.ok(!before.passed);
const cleanup = read('cleanup-before.json'); assert.ok(!cleanup.passed); assert.match(cleanup.results[0].error, /ENOENT/);
const current = read('source-v2.json'); assert.equal(current.results[0].producerCommits, 24); assert.equal(current.results[1].producerCommits, 2);
assert.equal(current.results[0].verifiedGoals, 8); assert.equal(current.results[1].verifiedGoals, 8);
const native = read('native-independent-node24-final.json'); assert.deepEqual(native, read('native-independent-node22-final.json'));
assert.equal(native.runs.length, 6); assert.ok(native.runs.every(r => r.unchangedFacts && r.verifiedGoals === 8 && r.process.success && r.process.withinBudget));
const related = read('related-summary.json'); assert.ok(related.passed && related.results.every(r => r.status === 0 && r.passed));
const recoveryNames = ['historical-recovery', 'generation-recovery', 'nonexecution-recovery', 'delivery-recovery', 'batch-recovery', 'lifecycle-recovery', 'envelope-recovery'];
const recoveries = [];
for (const name of recoveryNames) {
  const a = read(name + '-node22.json'), b = read(name + '-node24.json'); assert.ok(a.passed && b.passed);
  const clean = x => { x = structuredClone(x); delete x.node; return x; }; assert.deepEqual(clean(a), clean(b));
  recoveries.push({name, states: count(a.states ?? a.runs), records: a.records, releases: count(a.releases), passed: true});
}
for (const name of ['legacy-reader', 'consumer-recovery']) {
  const a = read(name + '-node22.json'), b = read(name + '-node24.json'); assert.ok(a.passed && b.passed);
  delete a.node; delete b.node; assert.deepEqual(a, b);
}
const baseline = read('baseline.json').files, changed = Object.keys(baseline).filter(f => !fs.existsSync(f) || hash(f) !== baseline[f]);
assert.deepEqual(changed.sort(), ['dist/index.d.mts', 'dist/index.mjs', 'scripts/verify-all.mjs', 'src/runtime/counterfactual-decision-ledger.ts', 'src/runtime/file-change-domain.ts', 'src/runtime/file-finite-release.ts'].sort());
for (const f of changed) assert.equal(hash(path.join('.verifier-tmp/evidence-upgrade-batch62', f)), baseline[f]);
const registry = JSON.parse(execFileSync(process.execPath, ['scripts/verify-all.mjs', '--list'], {encoding: 'utf8', maxBuffer: 2 ** 20}));
assert.equal(registry.status, 'PASS'); assert.equal(registry.scriptCount, 315);
write('registry.json', {status: registry.status, scriptCount: registry.scriptCount, expectedVerifierCount: registry.expectedVerifierCount, fullRegistryExecuted: false});
let links = 0;
for (const file of ['docs/file-outcome-batch-delivery.md', path.join(root, 'README.md')]) {
  for (const [, target] of fs.readFileSync(file, 'utf8').matchAll(/\]\(([^)]+)\)/g)) {
    if (/^https?:/.test(target) || target.endsWith('validation-summary.json')) continue;
    assert.ok(fs.existsSync(path.resolve(path.dirname(file), target)), `missing link ${target}`); links++;
  }
}
const report = {
  version: 'file-outcome-batch-validation.v1', status: 'batch-delivery-fault-recovery-and-native-probe-verified',
  checks, relatedScripts: related.results.length, relatedChecks: related.results.reduce((n, r) => n + r.checks, 0),
  nativeRuns: native.runs.length, nativeNumericFields: numbers(native), nativeMaxAbsoluteDifferenceAcrossNodeVersions: 0,
  checkpointCommitsFor12Events: {priorSingle: 36, currentSingle: 24, currentBatch: 2}, nativeMeans: native.means,
  observedBatchCostFractionSavedAgainstOldSingle: 1 - native.means['new-batch'].cost / native.means['old-single'].cost,
  nativeScope: native.scope, nativeExcluded: native.excluded, populationConfidenceClaimed: false,
  recoveries, recoveryPerRuntime: {states: recoveries.reduce((n, r) => n + r.states, 0), records: recoveries.reduce((n, r) => n + r.records, 0), releases: recoveries.reduce((n, r) => n + r.releases, 0)},
  legacyReaderStates: read('legacy-reader-node24.json').states.length, exportsUnchanged: read('legacy-reader-node24.json').exportsUnchanged,
  actualVersionCanaryConsumersRecovered: read('consumer-recovery-node24.json').rows.length,
  typecheckPassed: true, esmAndDeclarationsBuilt: true, fullVerifierRegistryExecuted: false, registryCount: 315,
  existingFilesChanged: changed, backup: '.verifier-tmp/evidence-upgrade-batch62', checkedLocalLinks: links,
  codeDigests: Object.fromEntries(changed.map(f => [f, hash(f)])),
  llmCalls: 0, policyPromoted: false, learningGainClaimed: false, fullSystemCostsMeasured: false,
  limitations: ['Two native delivery runs per method; no population performance claim.',
    'Synthetic task clocks, real file artifacts and real native process counters.',
    'At-least-once delivery requires a durably idempotent consumer.',
    'Full lifecycle learning benefit and cache controls remain to be evaluated.']
};
write('validation-summary.json', report);
write('progress.json', {version: 'file-outcome-batch-progress.v1', stage: 'batch-complete', overallResearchGoalComplete: false,
  next: ['Make branch-specific process and delivery costs available to the existing evidence planner without rewriting original predictions.',
    'Add a revision-bound effective cache control and run chronological independent task streams under matched total budgets.',
    'Validate actual-executor consultation value only after the simpler cost and cache baselines.']});
console.log(JSON.stringify({checks, relatedChecks: report.relatedChecks, recoveryPerRuntime: report.recoveryPerRuntime, nativeNumericFields: numbers(native), changedFiles: changed.length, complete: true}));
