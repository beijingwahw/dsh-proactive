// Run: npm run build && node scripts/verify-proactive-quality.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const benchmark = path.join(repoRoot, 'benchmarks/proactive/quality.mjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-proactive-quality-'));
const failures = [];
let passed = 0;
const check = (name, run) => {
  try {
    run();
    passed += 1;
    console.log(`  PASS ${name}`);
  } catch (error) {
    failures.push(`${name}:${error instanceof Error ? error.message : String(error)}`);
  }
};
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const outputs = [];

try {
  for (let index = 0; index < 2; index += 1) {
    const output = path.join(root, `report-${index}.json`);
    const run = spawnSync(process.execPath, [benchmark, `--output=${output}`], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 120_000,
      maxBuffer: 1024 * 1024,
    });
    assert.equal(run.status, 0, JSON.stringify({ stdout: run.stdout, stderr: run.stderr, error: run.error }));
    assert.ok(fs.existsSync(output), 'benchmark report missing');
    outputs.push(fs.readFileSync(output));
  }

  const report = JSON.parse(outputs[0]);
  const evidence = report.evidence;
  check('two-independent-runs-are-byte-identical', () => {
    assert.deepEqual(outputs[0], outputs[1]);
    assert.match(report.reportId, /^proactive-quality-[a-f0-9]{24}$/);
  });
  check('report-status-is-derived-from-complete-gate-coverage', () => {
    assert.equal(report.status, 'PASS');
    assert.equal(report.gates.length, 9);
    assert.ok(report.gates.every((gate) => gate.passed === true));
    assert.deepEqual(report.gates.map((gate) => gate.name), [
      'anticipation-recall',
      'anticipation-precision',
      'anticipation-calibration',
      'acceptance-prevents-false-completion',
      'acceptance-verifies-real-completion',
      'degradation-detection',
      'bounded-self-correction',
      'recovery',
      'beats-reactive-baseline',
    ]);
  });
  check('anticipation-results-recompute-from-raw-events', () => {
    assert.equal(evidence.proactive.anticipation.length, 5);
    assert.equal(evidence.reactive.anticipation.length, 5);
    for (const record of evidence.proactive.anticipation) {
      assert.equal(record.truePositives + record.missed, 12);
      assert.equal(record.truePositives, 12);
      assert.equal(record.falsePositives, 0);
      assert.equal(record.recall, 1);
      assert.equal(record.precision, 1);
      assert.equal(record.f1, 1);
      assert.equal(record.meanLeadMs, record.intervalMs);
      assert.equal(record.calibrationSamples, 12);
      assert.ok(record.calibrationMae <= 0.26);
    }
    assert.ok(evidence.reactive.anticipation.every((record) => record.truePositives === 0 && record.missed === 12 && record.reactiveArrivals === 12));
  });
  check('goal-acceptance-results-recompute-from-transitions', () => {
    for (const record of evidence.proactive.goalCompletion) {
      assert.equal(record.weakTransition, null);
      assert.equal(record.completedWithWeakOutput, false);
      assert.equal(record.acceptanceStatus, 'met');
      assert.equal(record.verificationTransition, 'completed');
      assert.equal(record.finalStatus, 'completed');
      assert.equal(record.executedSubtasks, 1);
    }
    assert.ok(evidence.reactive.goalCompletion.every((record) => record.completedWithWeakOutput === true && record.acceptanceStatus === undefined));
  });
  check('self-correction-is-bounded-and-recovery-is-observed', () => {
    for (const record of evidence.proactive.adaptation) {
      assert.equal(record.degradedDetected, true);
      assert.equal(record.recovered, true);
      assert.equal(record.bounded, true);
      assert.equal(record.selfCorrected, true);
      assert.ok(record.tuningCount >= 2);
      assert.deepEqual(record.tuningParameters, ['maxRetries', 'qualityThreshold']);
      assert.ok(record.maxRetries <= 3);
      assert.ok(record.qualityThreshold >= 0.5 && record.qualityThreshold <= 0.95);
      assert.ok(record.lowCapabilityThreshold < 0.7);
      assert.ok(record.recoveredCapabilityThreshold > record.lowCapabilityThreshold);
    }
    assert.ok(evidence.reactive.adaptation.every((record) => record.tuningCount === 0 && record.maxRetries === 2 && record.qualityThreshold === 0.7));
  });
  check('scores-and-summaries-match-raw-evidence', () => {
    const anticipationMae = evidence.proactive.anticipation.reduce((sum, record) => sum + record.calibrationMae, 0) / 5;
    assert.ok(Math.abs(report.summaries.proactive.anticipation.calibrationMae - anticipationMae) < 1e-12);
    assert.equal(report.summaries.proactive.goalCompletion.falseCompletionCount, 0);
    assert.equal(report.summaries.proactive.goalCompletion.verifiedCompletionCount, 5);
    assert.equal(report.summaries.proactive.adaptation.selfCorrectionCount, 5);
    assert.equal(report.scores.proactiveScore, 1);
    assert.equal(report.scores.reactiveScore, 0);
    assert.equal(report.scores.delta, 1);
  });
  check('artifact-binds-current-code-and-disclaims-world-best-claim', () => {
    for (const [relative, expected] of Object.entries(report.codeHashes)) {
      assert.equal(sha256(fs.readFileSync(path.join(repoRoot, relative))), expected);
    }
    assert.equal(report.network, 'disabled');
    assert.equal(report.liveModel, false);
    assert.equal(report.claim, 'MEASURED_FIXTURE_QUALITY_ONLY');
    assert.ok(report.limitations.some((limitation) => limitation.includes('not evidence of world-best intelligence')));
  });
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(JSON.stringify({ status: failures.length === 0 ? 'PASS' : 'FAIL', testCount: 7, passed, failures }, null, 2));
if (failures.length > 0) process.exitCode = 1;
