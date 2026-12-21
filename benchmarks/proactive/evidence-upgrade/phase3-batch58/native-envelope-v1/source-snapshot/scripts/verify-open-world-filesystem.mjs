import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const benchmark = path.join(repoRoot, 'benchmarks/proactive/open-world-filesystem.mjs');
const protocol = path.join(repoRoot, 'benchmarks/proactive/open-world-filesystem.protocol.json');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-open-world-verify-'));
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

const base = Date.UTC(2026, 10, 29, 12);
const paths = ['alpha', 'beta', 'gamma', 'delta'].map((name) => hash(`synthetic-secret-path/${name}`));
const schedule = [
  [0, paths[0]], [60, paths[0]], [180, paths[1]], [300, paths[0]],
  [420, paths[2]], [540, paths[1]], [660, paths[3]], [780, paths[2]],
];
const events = schedule.map(([seconds, pathSha256], index) => ({
  schemaVersion: '1.0.0-real-filesystem-pilot',
  observedAt: new Date(base + seconds * 1000).toISOString(),
  monotonicMs: base + seconds * 1000,
  pathSha256,
  extension: '.mjs',
  kind: 'change',
  size: index + 1,
  mtimeMs: base + seconds * 1000,
}));
const eventsPath = path.join(root, 'events.jsonl');
const reportPath = path.join(root, 'report.json');
fs.writeFileSync(eventsPath, `${events.map((event) => JSON.stringify(event)).join('\n')}\n`);

function run(eventFile, outputFile) {
  return spawnSync(process.execPath, [benchmark, 'score', '--events', eventFile, '--protocol', protocol, '--out', outputFile], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 4 * 1024 * 1024,
  });
}

const result = run(eventsPath, reportPath);
check('forecast scorer completes on metadata-only events', () => {
  assert.equal(result.status, 0, result.stderr);
  const summary = JSON.parse(result.stdout);
  assert.equal(summary.status, 'PASS');
  assert.equal(summary.reportSha256, hash(fs.readFileSync(reportPath)));
});
const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
check('chronological split preserves training and holdout counts', () => {
  assert.equal(report.observation.rawEventCount, 8);
  assert.equal(report.observation.clusteredChangeCount, 8);
  assert.equal(report.observation.trainingChangeCount, 5);
  assert.equal(report.observation.testingChangeCount, 3);
});
check('event and report artifacts contain no raw synthetic paths', () => {
  assert.equal(fs.readFileSync(eventsPath, 'utf8').includes('synthetic-secret-path'), false);
  assert.equal(fs.readFileSync(reportPath, 'utf8').includes('synthetic-secret-path'), false);
  assert.equal(report.observation.contentRead, false);
});
check('precision and macro recall match checkpoint evidence', () => {
  const expectedPrecision = report.metrics.proactiveTrueAlertCount / report.metrics.proactiveAlertCount;
  assert.equal(report.metrics.precisionAtK, expectedPrecision);
  const recalls = report.checkpoints.filter((checkpoint) => checkpoint.actualPaths.length > 0)
    .map((checkpoint) => checkpoint.trueAlertCount / checkpoint.actualPaths.length);
  const expectedRecall = recalls.reduce((sum, value) => sum + value, 0) / recalls.length;
  assert.equal(report.metrics.recallAtK, expectedRecall);
});
check('reactive and oracle baselines retain their evidence semantics', () => {
  assert.equal(report.metrics.reactive.meanLeadTimeMs, 0);
  assert.equal(report.metrics.reactive.reportedChanges, 3);
  assert.equal(report.metrics.oracle.precision, 1);
  assert.equal(report.metrics.oracle.recall, 1);
  assert.equal(report.metrics.oracle.deployable, false);
});
check('completion audit refuses world-best or general open-world claims', () => {
  assert.equal(report.completionAudit.status, 'NOT_ACHIEVED');
  assert.equal(report.completionAudit.worldBestEstablished, false);
  assert.equal(report.claim, 'NARROW_REAL_FILESYSTEM_PILOT_NOT_GENERAL_OPEN_WORLD_OR_WORLD_BEST_PROOF');
  assert.ok(report.evidenceLimits.length >= 4);
});
const replayPath = path.join(root, 'replay.json');
const replay = run(eventsPath, replayPath);
check('scoring is deterministic apart from generation timestamp', () => {
  assert.equal(replay.status, 0, replay.stderr);
  const repeated = JSON.parse(fs.readFileSync(replayPath, 'utf8'));
  assert.deepEqual(repeated.metrics, report.metrics);
  assert.deepEqual(repeated.checkpoints, report.checkpoints);
  assert.deepEqual(repeated.observation, report.observation);
});
const perturbed = events.map((event) => ({ ...event }));
perturbed.at(-1).pathSha256 = hash('synthetic-secret-path/future-only');
const perturbedPath = path.join(root, 'perturbed.jsonl');
const perturbedReportPath = path.join(root, 'perturbed-report.json');
fs.writeFileSync(perturbedPath, `${perturbed.map((event) => JSON.stringify(event)).join('\n')}\n`);
const perturbedResult = run(perturbedPath, perturbedReportPath);
check('future-only changes cannot alter the first precommitted forecast', () => {
  assert.equal(perturbedResult.status, 0, perturbedResult.stderr);
  const changed = JSON.parse(fs.readFileSync(perturbedReportPath, 'utf8'));
  assert.deepEqual(changed.checkpoints[0].alerts, report.checkpoints[0].alerts);
  assert.equal(changed.checkpoints[0].priorChangeCount, report.checkpoints[0].priorChangeCount);
});
const duplicatePath = path.join(root, 'duplicates.jsonl');
const duplicates = [events[0], { ...events[0], monotonicMs: events[0].monotonicMs + 500, observedAt: new Date(events[0].monotonicMs + 500).toISOString() }, ...events.slice(1)];
fs.writeFileSync(duplicatePath, `${duplicates.map((event) => JSON.stringify(event)).join('\n')}\n`);
const duplicateReportPath = path.join(root, 'duplicates-report.json');
const duplicateResult = run(duplicatePath, duplicateReportPath);
check('filesystem event bursts cluster into one observed change', () => {
  assert.equal(duplicateResult.status, 0, duplicateResult.stderr);
  const clustered = JSON.parse(fs.readFileSync(duplicateReportPath, 'utf8'));
  assert.equal(clustered.observation.rawEventCount, 9);
  assert.equal(clustered.observation.clusteredChangeCount, 8);
});
const insufficientPath = path.join(root, 'insufficient.jsonl');
fs.writeFileSync(insufficientPath, `${events.slice(0, 2).map((event) => JSON.stringify(event)).join('\n')}\n`);
const insufficient = run(insufficientPath, path.join(root, 'insufficient-report.json'));
check('insufficient real observations are rejected rather than overclaimed', () => {
  assert.notEqual(insufficient.status, 0);
  assert.match(insufficient.stderr, /Insufficient real filesystem events/);
});

const actualEventsPath = path.join(repoRoot, 'benchmarks/proactive/open-world-filesystem-events.jsonl');
const actualReportPath = path.join(repoRoot, 'benchmarks/proactive/open-world-filesystem-report.json');
check('committed real-filesystem pilot artifacts preserve provenance and scope', () => {
  const raw = fs.readFileSync(actualEventsPath, 'utf8');
  const actualEvents = raw.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
  const actualReport = JSON.parse(fs.readFileSync(actualReportPath, 'utf8'));
  const protocolData = JSON.parse(fs.readFileSync(protocol, 'utf8'));
  assert.ok(actualEvents.length >= protocolData.minimumTrainingChanges + 1);
  assert.equal(actualReport.eventsSha256, hash(fs.readFileSync(actualEventsPath)));
  assert.equal(actualReport.protocolSha256, hash(fs.readFileSync(protocol)));
  assert.equal(actualReport.observation.rawEventCount, actualEvents.length);
  assert.equal(actualReport.observation.contentRead, false);
  assert.equal(actualReport.completionAudit.status, 'NOT_ACHIEVED');
  assert.equal(actualReport.completionAudit.worldBestEstablished, false);
  assert.equal(actualReport.claim, 'NARROW_REAL_FILESYSTEM_PILOT_NOT_GENERAL_OPEN_WORLD_OR_WORLD_BEST_PROOF');
  assert.ok(actualReport.metrics.checkpointCount >= 1);
  assert.ok(actualReport.metrics.actualChangeCount >= 1);
  for (const event of actualEvents) {
    const required = ['extension', 'kind', 'monotonicMs', 'observedAt', 'pathSha256', 'schemaVersion'];
    const allowed = [...required, 'mtimeMs', 'size'];
    assert.ok(required.every((key) => Object.hasOwn(event, key)));
    assert.ok(Object.keys(event).every((key) => allowed.includes(key)));
    assert.match(event.pathSha256, /^[a-f0-9]{64}$/);
  }
});

console.log(`OPEN_WORLD_FILESYSTEM_VERIFY PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exitCode = 1;
