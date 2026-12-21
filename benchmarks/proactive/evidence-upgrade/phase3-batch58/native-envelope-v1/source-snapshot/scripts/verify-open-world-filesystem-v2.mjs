import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const benchmark = path.join(repoRoot, 'benchmarks/proactive/open-world-filesystem-v2.mjs');
const protocol = path.join(repoRoot, 'benchmarks/proactive/open-world-filesystem-v2.protocol.json');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-open-world-v2-verify-'));
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fileHash = (file) => hash(fs.readFileSync(file));
let passed = 0;
let failed = 0;

function check(name, run) {
  try {
    run();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

check('frozen v2 protocol and scorer hashes are preserved', () => {
  assert.equal(fileHash(protocol), '2f7668f6867a578b20af8e8258081c64798118850d15363845ee7cc8ad86ea3d');
  assert.equal(fileHash(benchmark), 'c8d777077e281f1acab60c0d6154d9d4c32716ce07b63b8cf4bcf43e497d1a48');
});

const base = Date.UTC(2026, 10, 29, 12);
const schedule = [
  [0, '.mjs'], [60, '.json'], [180, '.mjs'], [300, '.ts'],
  [420, '.json'], [540, '.mjs'], [660, '.ts'], [780, '.json'],
  [900, '.mjs'], [1020, '.1795908619380'], [1140, '.json'], [1260, '.mjs'],
];
const events = schedule.map(([seconds, extension], index) => ({
  schemaVersion: '1.0.0-real-filesystem-pilot',
  observedAt: new Date(base + seconds * 1000).toISOString(),
  monotonicMs: base + seconds * 1000,
  pathSha256: hash(`synthetic-secret-path/${index}`),
  extension,
  kind: 'change',
  size: index + 1,
  mtimeMs: base + seconds * 1000,
}));
const eventsPath = path.join(root, 'events.jsonl');
const reportPath = path.join(root, 'report.json');
fs.writeFileSync(eventsPath, `${events.map((event) => JSON.stringify(event)).join('\n')}\n`);

function run(eventFile, outputFile) {
  return spawnSync(process.execPath, [benchmark, '--events', eventFile, '--protocol', protocol, '--out', outputFile], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 4 * 1024 * 1024,
  });
}

const result = run(eventsPath, reportPath);
check('extension-scope scorer completes and filters transient numeric suffixes', () => {
  assert.equal(result.status, 0, result.stderr);
  const summary = JSON.parse(result.stdout);
  assert.equal(summary.status, 'PASS');
  assert.equal(summary.reportSha256, fileHash(reportPath));
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  assert.equal(report.observation.rawEventCount, 12);
  assert.equal(report.observation.excludedTransientEventCount, 1);
  assert.equal(report.observation.scoredEventCount, 11);
  assert.equal(report.observation.clusteredChangeCount, 11);
  assert.equal(report.observation.trainingChangeCount, 7);
  assert.equal(report.observation.testingChangeCount, 4);
});
const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
check('precision and macro recall match extension-scope checkpoint evidence', () => {
  assert.equal(report.metrics.precisionAtK, report.metrics.proactiveTrueAlertCount / report.metrics.proactiveAlertCount);
  const recalls = report.checkpoints.filter((checkpoint) => checkpoint.actualScopes.length > 0)
    .map((checkpoint) => checkpoint.trueAlertCount / checkpoint.actualScopes.length);
  assert.equal(report.metrics.recallAtK, recalls.reduce((sum, value) => sum + value, 0) / recalls.length);
});
check('reactive and oracle baselines retain their evidence semantics', () => {
  assert.equal(report.metrics.reactive.meanLeadTimeMs, 0);
  assert.equal(report.metrics.reactive.reportedChanges, 4);
  assert.equal(report.metrics.oracle.precision, 1);
  assert.equal(report.metrics.oracle.recall, 1);
  assert.equal(report.metrics.oracle.deployable, false);
});
check('completion audit refuses world-best or general open-world claims', () => {
  assert.equal(report.completionAudit.status, 'NOT_ACHIEVED');
  assert.equal(report.completionAudit.worldBestEstablished, false);
  assert.equal(report.claim, 'NARROW_REAL_FILESYSTEM_EXTENSION_SCOPE_PILOT_NOT_GENERAL_OPEN_WORLD_OR_WORLD_BEST_PROOF');
  assert.ok(report.evidenceLimits.length >= 5);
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
perturbed.at(-1).extension = '.future-only';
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
const insufficientPath = path.join(root, 'insufficient.jsonl');
fs.writeFileSync(insufficientPath, `${events.slice(0, 2).map((event) => JSON.stringify(event)).join('\n')}\n`);
const insufficient = run(insufficientPath, path.join(root, 'insufficient-report.json'));
check('insufficient real observations are rejected rather than overclaimed', () => {
  assert.notEqual(insufficient.status, 0);
  assert.match(insufficient.stderr, /Insufficient real filesystem events/);
});

const actualEventsPath = path.join(repoRoot, 'benchmarks/proactive/open-world-filesystem-v2-holdout-events.jsonl');
const actualReportPath = path.join(repoRoot, 'benchmarks/proactive/open-world-filesystem-v2-holdout-report.json');
const actualSessionPath = path.join(repoRoot, 'benchmarks/proactive/open-world-filesystem-v2-holdout-session.json');
check('fresh-session artifacts preserve frozen provenance and narrow scope', () => {
  const actualEvents = fs.readFileSync(actualEventsPath, 'utf8').split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
  const actualReport = JSON.parse(fs.readFileSync(actualReportPath, 'utf8'));
  const actualSession = JSON.parse(fs.readFileSync(actualSessionPath, 'utf8'));
  const protocolData = JSON.parse(fs.readFileSync(protocol, 'utf8'));
  assert.ok(actualEvents.length >= 4);
  assert.equal(actualReport.eventsSha256, fileHash(actualEventsPath));
  assert.equal(actualReport.protocolSha256, fileHash(protocol));
  assert.equal(actualReport.observation.rawEventCount, actualEvents.length);
  assert.equal(actualReport.observation.contentRead, false);
  assert.equal(actualReport.completionAudit.status, 'NOT_ACHIEVED');
  assert.equal(actualReport.completionAudit.worldBestEstablished, false);
  assert.ok(actualReport.metrics.checkpointCount >= 1);
  assert.ok(actualReport.metrics.actualChangeCount >= 1);
  assert.equal(actualSession.schemaVersion, '1.0.0-real-filesystem-extension-scope-fresh-session');
  assert.equal(actualSession.collectionTaskId, 'bawakw03z');
  assert.equal(actualSession.collection.status, 'WATCHING');
  assert.equal(actualSession.completion.status, 'COLLECTED');
  assert.equal(actualSession.plannedDurationMs, 1_800_000);
  assert.ok(actualSession.completion.durationMs >= actualSession.plannedDurationMs - 1000);
  assert.ok(actualSession.completion.durationMs <= actualSession.plannedDurationMs + 5000);
  assert.ok(Date.parse(actualSession.collection.startedAt) >= Date.parse(protocolData.frozenAt));
  assert.equal(actualSession.candidateFrozenBeforeFreshSession, true);
  assert.equal(actualSession.candidateChangedAfterFreshSessionStarted, false);
  assert.equal(actualSession.freshSessionUsedForTuning, false);
  assert.equal(actualSession.liveModelUsed, false);
  assert.equal(actualSession.contentRead, false);
  assert.equal(actualSession.protocolSha256, fileHash(protocol));
  assert.equal(actualSession.scorerSha256, fileHash(benchmark));
  assert.equal(actualSession.persistedEventsSha256, fileHash(actualEventsPath));
  assert.equal(actualSession.reportSha256, fileHash(actualReportPath));
  assert.equal(actualSession.completionAudit.status, 'NOT_ACHIEVED');
  assert.equal(actualSession.completionAudit.worldBestEstablished, false);
  for (const event of actualEvents) {
    assert.ok(!Object.hasOwn(event, 'path') && !Object.hasOwn(event, 'content'));
    assert.match(event.pathSha256, /^[a-f0-9]{64}$/);
  }
  const replayResult = run(actualEventsPath, path.join(root, 'actual-replay.json'));
  assert.equal(replayResult.status, 0, replayResult.stderr);
  const replay = JSON.parse(fs.readFileSync(path.join(root, 'actual-replay.json'), 'utf8'));
  assert.deepEqual(replay.metrics, actualReport.metrics);
  assert.deepEqual(replay.checkpoints, actualReport.checkpoints);
  assert.deepEqual(replay.observation, actualReport.observation);
});

console.log(`OPEN_WORLD_FILESYSTEM_V2_VERIFY PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exitCode = 1;
