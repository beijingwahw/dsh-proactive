import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';

const root = 'benchmarks/proactive/evidence-upgrade/phase3-batch56';
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
for (const name of ['validation-summary.json', 'progress.json']) assert.ok(!fs.existsSync(`${root}/${name}`));
const baseline = read(`${root}/baseline.json`);
assert.equal(baseline.length, 730);
for (const row of baseline) assert.equal(hash(row.file), row.sha256, row.file);

function compare(a, b) {
  let numericFields = 0, maxAbsoluteDifference = 0;
  function visit(x, y) {
    if (typeof x === 'number') {
      assert.equal(typeof y, 'number'); assert.ok(Number.isFinite(x) && Number.isFinite(y));
      const difference = Math.abs(x - y); assert.ok(difference <= 1e-12);
      numericFields++; maxAbsoluteDifference = Math.max(maxAbsoluteDifference, difference); return;
    }
    if (x === null || typeof x !== 'object') { assert.deepEqual(x, y); return; }
    assert.deepEqual(Object.keys(x), Object.keys(y)); for (const key of Object.keys(x)) visit(x[key], y[key]);
  }
  visit(a, b); return {numericFields, maxAbsoluteDifference, tolerance: 1e-12};
}

const mechanisms = ['22', '24'].map(version => read(`${root}/mechanism-node${version}.json`));
for (const report of mechanisms) {
  assert.equal(report.results.length, 7); assert.ok(report.results.every(r => r.passed)); assert.equal(report.passed, true);
  assert.equal(report.paperReproduction, false); assert.equal(report.productionImprovementEstablished, false);
  assert.equal(report.llmCalls, 0); assert.equal(report.businessActions, 0);
}
const mechanismComparison = compare(...mechanisms);
const scores = ['22', '24'].map(version => read(`${root}/native-independent-node${version}.json`));
for (const score of scores) {
  assert.equal(score.verifiedPhysicalArtifacts, true); assert.equal(score.usedCollectorScore, false);
  assert.equal(score.usedCollectorBusinessAudit, false); assert.equal(score.policyPromoted, false);
  assert.equal(score.fullSystemCostsMeasured, false);
  assert.deepEqual(score.unmeasured, ['outer launcher', 'final host certification']);
  assert.ok(score.comparison.frozenNet < 0 && score.comparison.successorNet < 0);
  assert.ok(Math.abs(score.comparison.difference - 8.90864757) < 1e-12);
  assert.equal(score.comparison.confidenceInterval, null);
}
const nativeComparison = compare(...scores);
assert.deepEqual(scores[0].comparison, read('benchmarks/proactive/evidence-upgrade/phase3-batch53/validation-summary.json').native.comparison);
const sources = read(`${root}/sources.json`); assert.equal(sources.sources.length, 5);
assert.ok(sources.sources.every(s => s.read.length && s.status && s.url.startsWith('https://')));
assert.ok(sources.sources[0].url.endsWith('2611.10382v4'));

const docs = ['docs/proactive-candidate-value-review-2026-12-06.md', `${root}/README.md`];
for (const file of docs) {
  const body = fs.readFileSync(file, 'utf8'); assert.ok(!body.includes('\uFFFD'));
  for (const match of body.matchAll(/\]\(([^)]+)\)/g)) {
    if (!/^https?:|^#/.test(match[1])) assert.ok(fs.existsSync(path.resolve(path.dirname(file), match[1])), match[1]);
  }
}
const files = [...docs, 'scripts/run-candidate-value-review.mjs', 'scripts/finalize-candidate-value-review-batch56.mjs',
  ...fs.readdirSync(root).filter(f => f.endsWith('.json')).map(f => `${root}/${f}`)];
const summary = {version: 'candidate-value-review-validation.v1', status: 'primary-source-review-and-independent-value-counterexamples-verified',
  newlyReviewedPreprints: 4, formalPublicationRechecked: 1, checksPerRuntime: 7, nodeVersions: ['22.22.1', '24.22.3'],
  mechanismComparison, nativeComparison, historicalNativeComparison: scores[0].comparison,
  historicalNativeCostsComplete: false, protectedFiles: baseline.length, protectedFilesUnchanged: true,
  productionCodeChanged: false, paperReproduction: false, productionImprovementEstablished: false,
  activeGoalComplete: false, files: files.map(file => ({file, sha256: hash(file)}))};
fs.writeFileSync(`${root}/validation-summary.json`, JSON.stringify(summary, null, 2) + '\n', {flag: 'wx'});
fs.writeFileSync(`${root}/progress.json`, JSON.stringify({status: summary.status, activeGoalComplete: false,
  decision: 'Meter complete independent learning processes first; evaluate cheap candidate screening before held-out outcome admission, including missed-benefit and screening costs.',
  next: ['Meter durable consumers, outer orchestration and final certification with an explicit accounting boundary.',
    'Freeze temporal task streams and independent total budgets for full, frozen, reset, shuffled, static and cache controls.',
    'Only admit a scoped candidate after held-out goal-and-cost evidence; keep probe scores separate from real action propensities.'],
  rollback: 'No production state or interface changed. Do not activate research candidates; preserve all previous facts, events and expenses.'}, null, 2) + '\n', {flag: 'wx'});
console.log(JSON.stringify({checksPerRuntime: 7, mechanismComparison, nativeComparison, protectedFiles: baseline.length,
  productionCodeChanged: false, productionImprovementEstablished: false}));
