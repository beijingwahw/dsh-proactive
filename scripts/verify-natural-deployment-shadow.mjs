import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runnerPath = path.join(repoRoot, 'scripts', 'run-natural-deployment-shadow.mjs');
const verifierPath = path.join(repoRoot, 'scripts', 'natural-shadow-verifier.mjs');
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const stable = (value) => Array.isArray(value)
  ? `[${value.map(stable).join(',')}]`
  : value !== null && typeof value === 'object'
    ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`
    : JSON.stringify(value);
const unionDurationMs = (intervals) => {
  const sorted = intervals.filter(([start, end]) => end > start).sort((left, right) => left[0] - right[0]);
  let total = 0;
  let current = null;
  for (const interval of sorted) {
    if (current === null) current = [...interval];
    else if (interval[0] <= current[1]) current[1] = Math.max(current[1], interval[1]);
    else { total += current[1] - current[0]; current = [...interval]; }
  }
  return total + (current === null ? 0 : current[1] - current[0]);
};
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-natural-shadow-test-'));
const root = path.join(tempRoot, 'workspace');
const modelDir = path.join(tempRoot, 'model');
const protocolPath = path.join(tempRoot, 'protocol.json');
const ledgerPath = path.join(tempRoot, 'ledger.jsonl');
const reportPath = path.join(tempRoot, 'report.json');
const modelPath = path.join(modelDir, 'scope-hazard.mjs');
const privateSentinel = 'PRIVATE_CONTENT_MUST_NOT_ENTER_LEDGER';

function command(args, options = {}) {
  return spawnSync(process.execPath, args, {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 30_000,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
    ...options,
  });
}

function verify(ledger = ledgerPath, report = reportPath, model = modelPath) {
  return command([verifierPath, '--ledger', ledger, '--report', report, '--protocol', protocolPath, '--runner', runnerPath, '--model', model]);
}

function expectVerifierFailure(label, ledger = ledgerPath, report = reportPath, model = modelPath, expectedMessage) {
  const result = verify(ledger, report, model);
  assert.notEqual(result.status, 0, `${label} was accepted`);
  assert.ok(!result.error, `${label} verifier did not terminate normally`);
  if (expectedMessage) assert.match(result.stderr, expectedMessage, `${label} failed for an unexpected reason`);
  return result;
}

async function verifyObserverDrainage() {
  const drainRoot = path.join(tempRoot, 'drain-workspace');
  fs.mkdirSync(drainRoot);
  const runId = crypto.randomUUID();
  const child = spawn(process.execPath, [
    runnerPath,
    '--observe', 'true',
    '--protocol', path.join(repoRoot, 'benchmarks', 'proactive', 'natural-shadow-protocol.json'),
    '--runId', runId,
  ], { cwd: drainRoot, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let buffer = '';
  let eventCount = 0;
  let shutdownEventCount = null;
  let clockSent = false;
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const ready = new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error(`Observer drainage handshake timed out: ${stderr}`)), 10_000);
    child.once('error', reject);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        const record = JSON.parse(line);
        if (record.type === 'event') eventCount += 1;
        if (record.type === 'observer-shutdown') shutdownEventCount = record.eventCount;
        if (record.type === 'ready' && !clockSent) {
          clockSent = true;
          child.stdin.write(`${JSON.stringify({ type: 'clock-request', runId, requestId: crypto.randomUUID() })}\n`);
        }
        if (record.type === 'clock-response') {
          clearTimeout(deadline);
          resolve();
        }
      }
    });
  });
  await ready;
  for (let index = 0; index < 400; index += 1) fs.writeFileSync(path.join(drainRoot, `burst-${index}.ts`), 'x');
  await new Promise((resolve) => setTimeout(resolve, 300));
  const eventsBeforeShutdown = eventCount;
  assert.ok(eventsBeforeShutdown > 0, 'Observer emitted no burst events before shutdown');
  const closedPromise = new Promise((resolve, reject) => {
    const deadline = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Observer did not drain and close'));
    }, 5000);
    child.once('close', (code, signal) => {
      clearTimeout(deadline);
      resolve({ code, signal });
    });
  });
  child.stdout.pause();
  child.stdin.write(`${JSON.stringify({ type: 'shutdown-request', runId })}\n`);
  await new Promise((resolve) => setTimeout(resolve, 2500));
  child.stdout.resume();
  const closed = await closedPromise;
  assert.deepEqual(closed, { code: 0, signal: null }, `Observer shutdown failed: ${stderr}`);
  assert.ok(eventCount >= eventsBeforeShutdown, 'Observer lost buffered events during shutdown');
  assert.equal(eventCount, shutdownEventCount, 'Observer shutdown count does not match drained events');
  assert.equal(buffer, '', 'Observer stdout ended with a partial record');
  return eventCount;
}

async function verifyClockHandshakeExcludesReadyDelay() {
  const clockRoot = path.join(tempRoot, 'clock-workspace');
  fs.mkdirSync(clockRoot);
  const runId = crypto.randomUUID();
  const child = spawn(process.execPath, [
    runnerPath,
    '--observe', 'true',
    '--protocol', path.join(repoRoot, 'benchmarks', 'proactive', 'natural-shadow-protocol.json'),
    '--runId', runId,
  ], { cwd: clockRoot, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let buffer = '';
  let stderr = '';
  let sentAtMs = null;
  let readyReceivedAtMs = null;
  let readyDelayMs = null;
  let measured = null;
  let recordIndex = 0;
  let clockResponseIndex = -1;
  let firstEventIndex = -1;
  let eventCount = 0;
  let heartbeatBeforeClock = false;
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const response = new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error(`Delayed-ready clock test timed out: ${stderr}`)), 10_000);
    child.once('error', reject);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        const record = JSON.parse(line);
        const currentIndex = recordIndex++;
        if (record.type === 'ready') {
          readyReceivedAtMs = Date.now();
          for (let index = 0; index < 8; index += 1) fs.writeFileSync(path.join(clockRoot, `pre-clock-${index}.ts`), 'x');
          setTimeout(() => {
            sentAtMs = Date.now();
            child.stdin.write(`${JSON.stringify({ type: 'clock-request', runId, requestId: crypto.randomUUID() })}\n`);
          }, 1200);
        } else if (record.type === 'heartbeat' && clockResponseIndex < 0) {
          heartbeatBeforeClock = true;
        } else if (record.type === 'event') {
          eventCount += 1;
          if (firstEventIndex < 0) firstEventIndex = currentIndex;
        } else if (record.type === 'clock-response') {
          clockResponseIndex = currentIndex;
          const receivedAtMs = Date.now();
          const roundTripMs = Math.max(0, Math.round(receivedAtMs - sentAtMs - (record.monotonicMs - record.atMs)));
          const offsetMs = Math.round(((record.atMs - sentAtMs) + (record.monotonicMs - receivedAtMs)) / 2);
          const uncertaintyMs = Math.ceil(roundTripMs / 2);
          readyDelayMs = sentAtMs - readyReceivedAtMs;
          measured = { offsetMs, roundTripMs, uncertaintyMs };
          clearTimeout(deadline);
          resolve();
        }
      }
    });
  });
  await response;
  assert.ok(readyDelayMs >= 1100, 'Clock test did not delay processing after observer readiness');
  assert.ok(heartbeatBeforeClock, 'Pre-calibration test did not cross a heartbeat interval');
  assert.ok(Math.abs(measured.offsetMs) <= measured.uncertaintyMs + 2, `Ready transport delay contaminated clock offset: ${JSON.stringify(measured)}`);
  child.stdin.write(`${JSON.stringify({ type: 'shutdown-request', runId })}\n`);
  const closed = await new Promise((resolve, reject) => {
    const deadline = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Clock observer did not close')); }, 5000);
    child.once('close', (code, signal) => { clearTimeout(deadline); resolve({ code, signal }); });
  });
  assert.deepEqual(closed, { code: 0, signal: null });
  assert.ok(eventCount > 0, 'Pre-calibration mutation was lost');
  assert.ok(firstEventIndex > clockResponseIndex, 'Observer event was emitted before clock calibration');
  return { readyDelayMs, ...measured, heartbeatBeforeClock, bufferedEventCount: eventCount };
}

function rechain(records) {
  let previousHash = '0'.repeat(64);
  return records.map((record, sequence) => {
    const { recordHash: _recordHash, ...body } = record;
    body.sequence = sequence;
    body.previousHash = previousHash;
    const recordHash = sha256(stable(body));
    previousHash = recordHash;
    return { ...body, recordHash };
  });
}

async function runCollector({ duration = '8000', interval = '1000', allowShortTest = true, enforceTechnicalMinima = false, mutate = true, rootDir = root, schedule, env } = {}) {
  const child = spawn(process.execPath, [
    runnerPath,
    '--root', rootDir,
    '--protocol', protocolPath,
    '--model', modelPath,
    '--ledger', ledgerPath,
    '--report', reportPath,
    '--duration', duration,
    '--interval', interval,
    '--allow-short-test', String(allowShortTest),
    '--enforce-test-minima', String(enforceTechnicalMinima),
  ], { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: env ? { ...process.env, ...env } : process.env });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const completion = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code, signal) => resolve({ code, signal }));
  });
  const mutations = [
    [700, 'a.ts', privateSentinel],
    [900, path.join('node_modules', 'excluded.js'), privateSentinel],
    [1500, '.env', privateSentinel],
    [2300, 'b.md', 'markdown'],
    [3700, 'a.ts', 'second revision'],
    [5100, 'c.json', '{}'],
    [6500, 'excluded.log', privateSentinel],
  ];
  if (mutate) for (const [delay, name, content] of mutations) {
    setTimeout(() => {
      const file = path.join(rootDir, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
    }, delay);
  }
  if (schedule) schedule();
  const result = await completion;
  assert.equal(result.code, 0, `Collector failed: ${stderr}\n${stdout}`);
  assert.match(stdout, /"status": "PASS"/);
  return JSON.parse(fs.readFileSync(reportPath, 'utf8'));
}

let primaryError = null;
try {
  fs.mkdirSync(root);
  const protocol = JSON.parse(fs.readFileSync(path.join(repoRoot, 'benchmarks', 'proactive', 'natural-shadow-protocol.json'), 'utf8'));
  protocol.model.forecastHorizonMs = 2000;
  protocol.minimumDurationMs = 1000;
  protocol.minimumCheckpoints = 1;
  fs.writeFileSync(protocolPath, JSON.stringify(protocol));
  const build = command(['node_modules/tsdown/dist/run.mjs', 'src/scope-hazard.ts', '--format', 'esm', '--out-dir', modelDir]);
  assert.equal(build.status, 0, build.stderr);
  await runCollector();

  const ledger = fs.readFileSync(ledgerPath, 'utf8');
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  const records = ledger.trim().split(/\r?\n/).map((line) => JSON.parse(line));
  const scopes = new Set(records.filter((record) => record.type === 'observation').map((record) => record.scope));
  assert.ok(scopes.has('.ts') && scopes.has('.md') && scopes.has('.json'));
  assert.ok(!scopes.has('.js') && !scopes.has('.log') && !scopes.has('.env'));
  assert.ok(!ledger.includes(privateSentinel) && !ledger.includes(root));
  assert.equal(report.observation.pathsPersisted, false);
  assert.equal(report.observation.contentRead, false);
  assert.equal(report.observation.userNotifications, 0);
  assert.equal(report.observation.shortTest, true);
  assert.ok(report.observation.observerProgressCount > 0);
  assert.ok(Number.isInteger(report.observation.clockOffsetMs));
  assert.ok(Number.isInteger(report.observation.clockRoundTripMs) && report.observation.clockRoundTripMs >= 0);
  assert.equal(report.observation.clockUncertaintyMs, Math.ceil(report.observation.clockRoundTripMs / 2));
  assert.ok(report.metrics.completedPredictionCount > 0);
  assert.ok(report.metrics.unreconciledPredictionCount > 0);
  const completedOutcomes = records.filter((record) => record.type === 'outcome' && record.status === 'COMPLETE');
  assert.equal(report.metrics.scoredExposureMs, unionDurationMs(completedOutcomes.map((outcome) => [outcome.atMs, outcome.horizonEndMs])));
  assert.ok(report.metrics.scoredExposureMs > 0 && report.metrics.scoredExposureMs < report.observation.durationMs);
  assert.equal(report.metrics.scoredExposureMs + report.metrics.excludedExposureMs, report.observation.durationMs);
  assert.equal(report.metrics.proactiveAlertCount, report.metrics.outcomeConditionedAlertCount + report.metrics.unresolvedKnownOutcomeAlertCount);
  assert.equal(report.metrics.definiteFalseAlertCount, report.metrics.outcomeConditionedAlertCount - report.metrics.proactiveTrueAlertCount);
  assert.equal(report.metrics.falseAlertsPerHour, report.metrics.definiteFalseAlertCount / (report.metrics.forecastExposureMs / 3_600_000));
  assert.equal(report.metrics.falseAlertsPerScoredHour, report.metrics.definiteFalseAlertCount / (report.metrics.scoredExposureMs / 3_600_000));
  assert.deepEqual(report.metrics.precisionAtKAllAlertsBounds, {
    lower: report.metrics.proactiveTrueAlertCount / report.metrics.proactiveAlertCount,
    upper: (report.metrics.proactiveTrueAlertCount + report.metrics.unresolvedKnownOutcomeAlertCount) / report.metrics.proactiveAlertCount,
  });
  assert.ok(report.evidenceLimits.includes('Superseded legacy denominator note (retained for audit): "False-alert rate uses the union duration of completed scored horizons; censored and unreconciled exposure is excluded and reported separately." The current false-alert denominator uses the union duration of all forecast-exposure horizons, including censored and unreconciled horizons; only definite false alerts enter the numerator, unresolved alerts remain bounded rather than imputed, and completed scored exposure is reported separately.'));
  assert.ok(report.evidenceLimits.includes('Non-short natural deployment collection is disabled because no deployment, recruitment, consent, or data-collection authorization exists.'));
  assert.equal(report.completionAudit.status, 'NOT_ACHIEVED');
  const verified = verify();
  assert.equal(verified.status, 0, verified.stderr);
  assert.match(verified.stdout, /"status": "PASS"/);

  const protocolSubstitution = command([
    runnerPath,
    '--root', root,
    '--protocol', protocolPath,
    '--model', modelPath,
    '--ledger', path.join(tempRoot, 'substitution.jsonl'),
    '--report', path.join(tempRoot, 'substitution-report.json'),
    '--duration', '1000',
    '--interval', '1000',
    '--allow-short-test', 'false',
  ]);
  assert.notEqual(protocolSubstitution.status, 0);
  assert.match(protocolSubstitution.stderr, /Non-short evidence requires the canonical frozen protocol/);
  assert.equal(fs.existsSync(path.join(tempRoot, 'substitution.jsonl')), false);

  const canonicalProtocolPath = path.join(repoRoot, 'benchmarks', 'proactive', 'natural-shadow-protocol.json');
  const canonicalProtocol = JSON.parse(fs.readFileSync(canonicalProtocolPath, 'utf8'));
  const unauthorizedLedger = path.join(tempRoot, 'unauthorized-natural.jsonl');
  const unauthorizedReport = path.join(tempRoot, 'unauthorized-natural-report.json');
  const unauthorizedInterval = Math.min(canonicalProtocol.model.forecastHorizonMs, Math.max(1000, Math.floor(canonicalProtocol.minimumDurationMs / canonicalProtocol.minimumCheckpoints)));
  assert.ok(unauthorizedInterval <= canonicalProtocol.model.forecastHorizonMs);
  const unauthorizedRun = command([
    runnerPath,
    '--root', root,
    '--protocol', canonicalProtocolPath,
    '--model', modelPath,
    '--ledger', unauthorizedLedger,
    '--report', unauthorizedReport,
    '--duration', String(canonicalProtocol.minimumDurationMs),
    '--interval', String(unauthorizedInterval),
    '--allow-short-test', 'false',
  ]);
  assert.notEqual(unauthorizedRun.status, 0);
  assert.match(unauthorizedRun.stderr, /Natural deployment collection is not authorized/);
  assert.equal(fs.existsSync(unauthorizedLedger), false);
  assert.equal(fs.existsSync(unauthorizedReport), false);

  const forgedNaturalRecords = structuredClone(records);
  forgedNaturalRecords[0].shortTest = false;
  forgedNaturalRecords.at(-1).reason = 'PLANNED_DURATION_COMPLETE';
  const forgedNaturalLedger = path.join(tempRoot, 'forged-natural.jsonl');
  fs.writeFileSync(forgedNaturalLedger, `${rechain(forgedNaturalRecords).map((record) => JSON.stringify(record)).join('\n')}\n`);
  expectVerifierFailure('Forged non-short natural collection', forgedNaturalLedger, reportPath, modelPath, /Non-short natural collection is not authorized/);

  const hashTamper = path.join(tempRoot, 'hash-tamper.jsonl');
  fs.writeFileSync(hashTamper, ledger.replace('"scope":".ts"', '"scope":".xx"'));
  expectVerifierFailure('Unkeyed record tampering', hashTamper);

  const duplicateKey = path.join(tempRoot, 'duplicate-key.jsonl');
  fs.writeFileSync(duplicateKey, ledger.replace('{', '{"atMs":0,'));
  expectVerifierFailure('Duplicate JSON key', duplicateKey);

  const metricTamper = path.join(tempRoot, 'metric-tamper.json');
  const forgedReport = structuredClone(report);
  forgedReport.metrics.precisionAtK = 0.123456;
  fs.writeFileSync(metricTamper, JSON.stringify(forgedReport));
  expectVerifierFailure('Forged metric', ledgerPath, metricTamper);

  const exposureTamper = path.join(tempRoot, 'exposure-tamper.json');
  const forgedExposureReport = structuredClone(report);
  forgedExposureReport.metrics.scoredExposureMs = report.observation.durationMs;
  forgedExposureReport.metrics.excludedExposureMs = 0;
  fs.writeFileSync(exposureTamper, JSON.stringify(forgedExposureReport));
  expectVerifierFailure('Forged scored exposure', ledgerPath, exposureTamper);

  const falseAlertTamper = path.join(tempRoot, 'false-alert-tamper.json');
  const forgedFalseAlertReport = structuredClone(report);
  forgedFalseAlertReport.metrics.falseAlertsPerHour = (report.metrics.proactiveAlertCount - report.metrics.proactiveTrueAlertCount) / (report.metrics.forecastExposureMs / 3_600_000);
  fs.writeFileSync(falseAlertTamper, JSON.stringify(forgedFalseAlertReport));
  expectVerifierFailure('Unresolved alerts imputed as false', ledgerPath, falseAlertTamper);

  const shutdownLimitTamper = path.join(tempRoot, 'shutdown-limit-tamper.json');
  const forgedShutdownReport = structuredClone(report);
  forgedShutdownReport.evidenceLimits = forgedShutdownReport.evidenceLimits.filter((limit) => !limit.startsWith('Outcomes are reconciled only after observer shutdown'));
  fs.writeFileSync(shutdownLimitTamper, JSON.stringify(forgedShutdownReport));
  expectVerifierFailure('Omitted shutdown evidence limit', ledgerPath, shutdownLimitTamper, modelPath, /mandatory evidence limit/);

  const clockTamper = path.join(tempRoot, 'clock-tamper.jsonl');
  const clockRecords = structuredClone(records);
  clockRecords[1].uncertaintyMs += 1;
  fs.writeFileSync(clockTamper, `${rechain(clockRecords).map(stable).join('\n')}\n`);
  expectVerifierFailure('Inconsistent clock uncertainty', clockTamper, reportPath, modelPath, /Invalid observer clock offset/);

  const progressTamper = path.join(tempRoot, 'progress-tamper.jsonl');
  const progressRecords = structuredClone(records);
  const progress = progressRecords.filter((record) => record.type === 'observer-progress');
  assert.ok(progress.length >= 2);
  progress[1].atMs = progress[0].atMs - 1;
  fs.writeFileSync(progressTamper, `${rechain(progressRecords).map(stable).join('\n')}\n`);
  expectVerifierFailure('Nonchronological observer progress', progressTamper, reportPath, modelPath, /Observer progress is not chronological/);

  const changedModel = path.join(tempRoot, 'changed-model.mjs');
  fs.copyFileSync(modelPath, changedModel);
  fs.appendFileSync(changedModel, '\n// changed after collection\n');
  expectVerifierFailure('Changed model bytes', ledgerPath, reportPath, changedModel);

  const futureLedger = path.join(tempRoot, 'future-information.jsonl');
  const futureRecords = structuredClone(records);
  const predictionIndex = futureRecords.findIndex((record) => record.type === 'prediction');
  const observationIndex = futureRecords.findIndex((record, index) => index > predictionIndex && record.type === 'observation');
  assert.ok(predictionIndex >= 0 && observationIndex > predictionIndex);
  futureRecords[predictionIndex].modelObservationCount = futureRecords.slice(0, observationIndex + 1).filter((record) => record.type === 'observation').length;
  futureRecords[predictionIndex].eventWatermarkMs = futureRecords[observationIndex].observedAtMs;
  fs.writeFileSync(futureLedger, `${rechain(futureRecords).map(stable).join('\n')}\n`);
  expectVerifierFailure('Re-chained future-information consumption', futureLedger);

  const omittedPrefixLedger = path.join(tempRoot, 'omitted-stable-prefix.jsonl');
  const omittedPrefixRecords = structuredClone(records);
  const omittedPrediction = omittedPrefixRecords.find((record) => record.type === 'prediction' && record.modelObservationCount > 0);
  assert.ok(omittedPrediction);
  omittedPrediction.modelObservationCount -= 1;
  omittedPrediction.eventWatermarkMs = omittedPrediction.modelObservationCount ? records.filter((record) => record.type === 'observation')[omittedPrediction.modelObservationCount - 1].observedAtMs : null;
  fs.writeFileSync(omittedPrefixLedger, `${rechain(omittedPrefixRecords).map(stable).join('\n')}\n`);
  expectVerifierFailure('Re-chained stable-prefix omission', omittedPrefixLedger, reportPath, modelPath, /complete stable observation prefix/);

  const duplicateEventLedger = path.join(tempRoot, 'duplicate-event.jsonl');
  const duplicateEventRecords = structuredClone(records);
  const eventRecords = duplicateEventRecords.filter((record) => record.type === 'observation');
  assert.ok(eventRecords.length >= 2);
  eventRecords[1].eventId = eventRecords[0].eventId;
  fs.writeFileSync(duplicateEventLedger, `${rechain(duplicateEventRecords).map(stable).join('\n')}\n`);
  expectVerifierFailure('Duplicate observation identity', duplicateEventLedger, reportPath, modelPath, /Duplicate observation event ID/);

  const prematureCompletionLedger = path.join(tempRoot, 'premature-completion.jsonl');
  const prematureEndAt = records[0].atMs + 1000;
  const prematureRecords = [
    { ...structuredClone(records[0]), shortTest: false },
    structuredClone(records[1]),
    ...records.slice(2).filter((record) => (record.atMs ?? -1) <= prematureEndAt).map((record) => structuredClone(record)),
  ];
  prematureRecords.push({ ...structuredClone(records.at(-1)), atMs: prematureEndAt, reason: 'PLANNED_DURATION_COMPLETE' });
  fs.writeFileSync(prematureCompletionLedger, `${rechain(prematureRecords).map(stable).join('\n')}\n`);
  const prematureResult = command([verifierPath, '--ledger', prematureCompletionLedger, '--report', reportPath, '--protocol', protocolPath, '--runner', runnerPath, '--model', modelPath]);
  assert.notEqual(prematureResult.status, 0);
  assert.match(prematureResult.stderr, /did not meet the frozen protocol minima/);

  const outcomeLedger = path.join(tempRoot, 'forged-outcome.jsonl');
  const outcomeRecords = structuredClone(records);
  const forgedOutcome = outcomeRecords.find((record) => record.type === 'outcome');
  assert.ok(forgedOutcome);
  forgedOutcome.actualScopes = [...forgedOutcome.actualScopes, '.forged'];
  forgedOutcome.actualObservationCount += 1;
  fs.writeFileSync(outcomeLedger, `${rechain(outcomeRecords).map(stable).join('\n')}\n`);
  expectVerifierFailure('Re-chained forged outcome', outcomeLedger);

  protocol.minimumDurationMs = 2500;
  protocol.minimumCheckpoints = 4;
  fs.writeFileSync(protocolPath, JSON.stringify(protocol));
  fs.unlinkSync(ledgerPath);
  fs.unlinkSync(reportPath);
  await runCollector({ duration: '4000', allowShortTest: true, enforceTechnicalMinima: true, mutate: false });
  const technicalMinimaReport = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  assert.equal(technicalMinimaReport.observation.shortTest, true);
  assert.equal(technicalMinimaReport.observation.minimumDurationMet, true);
  assert.equal(technicalMinimaReport.observation.minimumCheckpointsMet, true);
  assert.ok(technicalMinimaReport.observation.durationMs >= 4000);
  assert.ok(technicalMinimaReport.observation.checkpointCount >= 4);
  assert.ok(technicalMinimaReport.observation.observerProgressCount > 0);
  assert.ok(technicalMinimaReport.metrics.completedPredictionCount > 0);
  assert.equal(technicalMinimaReport.observation.observerEventCount, 0);
  const technicalMinimaVerification = verify();
  assert.equal(technicalMinimaVerification.status, 0, technicalMinimaVerification.stderr);

  const raceRoot = path.join(tempRoot, 'race-workspace');
  const outsideRoot = path.join(tempRoot, 'outside-workspace');
  fs.mkdirSync(path.join(raceRoot, 'raced'), { recursive: true });
  fs.mkdirSync(path.join(raceRoot, 'node_modules'), { recursive: true });
  fs.mkdirSync(outsideRoot, { recursive: true });
  fs.writeFileSync(path.join(raceRoot, 'node_modules', 'excluded.js'), privateSentinel);
  fs.symlinkSync(outsideRoot, path.join(raceRoot, 'escape'), 'junction');
  fs.unlinkSync(ledgerPath);
  fs.unlinkSync(reportPath);
  const containmentReport = await runCollector({
    duration: '3000',
    rootDir: raceRoot,
    mutate: false,
    schedule: () => {
      setTimeout(() => {
        fs.renameSync(path.join(raceRoot, 'raced'), path.join(raceRoot, 'moved'));
        fs.symlinkSync(outsideRoot, path.join(raceRoot, 'raced'), 'junction');
        fs.writeFileSync(path.join(outsideRoot, 'intruder.ts'), privateSentinel);
      }, 900);
    },
  });
  assert.equal(containmentReport.observation.observerEventCount, 0, JSON.stringify(containmentReport.observation));
  assert.deepEqual(containmentReport.observation.scopes, []);
  assert.equal(containmentReport.observation.observerExitCode, 0);
  assert.equal(containmentReport.observation.observerExitSignal, null);
  assert.equal(fs.readFileSync(ledgerPath, 'utf8').includes(privateSentinel), false);
  const containmentVerification = verify();
  assert.equal(containmentVerification.status, 0, containmentVerification.stderr);

  const swapRoot = path.join(tempRoot, 'swap-workspace');
  const swapOutside = path.join(tempRoot, 'swap-outside');
  fs.mkdirSync(path.join(swapRoot, 'raced'), { recursive: true });
  fs.mkdirSync(swapOutside, { recursive: true });
  fs.writeFileSync(path.join(swapOutside, 'trigger.ts'), privateSentinel);
  const swapPreload = path.join(tempRoot, 'swap-preload.mjs');
  fs.writeFileSync(swapPreload, `
import fs from 'node:fs';
import path from 'node:path';
if (process.argv.includes('--observe')) {
  const root = process.env.DSH_TEST_SWAP_ROOT;
  const outside = process.env.DSH_TEST_SWAP_OUTSIDE;
  const watched = path.join(root, 'raced');
  const moved = path.join(root, 'moved');
  const trigger = path.join(watched, 'trigger.ts');
  const originalLstat = fs.lstatSync;
  let swapped = false;
  fs.lstatSync = (target, ...args) => {
    const resolved = path.resolve(String(target));
    if (!swapped && resolved === trigger) {
      swapped = true;
      fs.renameSync(watched, moved);
      fs.symlinkSync(outside, watched, 'junction');
    }
    return originalLstat(resolved, ...args);
  };
}
`);
  fs.unlinkSync(ledgerPath);
  fs.unlinkSync(reportPath);
  const swapReport = await runCollector({
    duration: '3000',
    rootDir: swapRoot,
    mutate: false,
    env: {
      DSH_TEST_SWAP_ROOT: swapRoot,
      DSH_TEST_SWAP_OUTSIDE: swapOutside,
      NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${pathToFileURL(swapPreload).href}`].filter(Boolean).join(' '),
    },
    schedule: () => setTimeout(() => fs.writeFileSync(path.join(swapRoot, 'raced', 'trigger.ts'), 'local'), 900),
  });
  assert.equal(swapReport.observation.observerEventCount, 0, 'Child lookup emitted an event through a swapped parent junction');
  const swapVerification = verify();
  assert.equal(swapVerification.status, 0, swapVerification.stderr);

  const delayedRoot = path.join(tempRoot, 'delayed-workspace');
  fs.mkdirSync(delayedRoot);
  const delayedPreload = path.join(tempRoot, 'delayed-event-preload.mjs');
  fs.writeFileSync(delayedPreload, `
if (process.argv.includes('--observe')) {
  const originalStdoutWrite = process.stdout.write.bind(process.stdout);
  const queued = [];
  process.stdout.write = (chunk, ...args) => {
    if (typeof chunk === 'string') {
      try {
        const record = JSON.parse(chunk);
        if (record.type === 'event' && record.scope === '.late') {
          queued.push(chunk);
          return true;
        }
      } catch {}
    }
    return originalStdoutWrite(chunk, ...args);
  };
  process.stdin.prependListener('data', (chunk) => {
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    if (text.includes('"shutdown-request"')) {
      for (const pending of queued.splice(0)) originalStdoutWrite(pending);
    }
  });
}
`);
  fs.unlinkSync(ledgerPath);
  fs.unlinkSync(reportPath);
  const delayedReport = await runCollector({
    duration: '4000',
    rootDir: delayedRoot,
    mutate: false,
    env: {
      NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${pathToFileURL(delayedPreload).href}`].filter(Boolean).join(' '),
    },
    schedule: () => setTimeout(() => fs.writeFileSync(path.join(delayedRoot, 'late.late'), 'late'), 2500),
  });
  const delayedRecords = fs.readFileSync(ledgerPath, 'utf8').trim().split(/\r?\n/).map((line) => JSON.parse(line));
  const lateObservationIndex = delayedRecords.findIndex((record) => record.type === 'observation' && record.scope === '.late');
  const lateOutcomeIndex = delayedRecords.findIndex((record) => record.type === 'outcome' && record.actualScopes.includes('.late'));
  assert.ok(lateObservationIndex >= 0, 'Delayed in-horizon event was lost');
  assert.ok(lateOutcomeIndex > lateObservationIndex, `Outcome was reconciled before shutdown-delivered event drainage: ${JSON.stringify({ lateObservationIndex, lateOutcomeIndex })}`);
  const lateObservation = delayedRecords[lateObservationIndex];
  const lateOutcome = delayedRecords[lateOutcomeIndex];
  assert.ok(lateObservation.observedAtMs > lateOutcome.atMs && lateObservation.observedAtMs <= lateOutcome.horizonEndMs, 'Delayed event was not inside the reconciled prediction horizon');
  assert.ok(delayedReport.metrics.predictionsWithActualChanges > 0);
  const delayedVerification = verify();
  assert.equal(delayedVerification.status, 0, delayedVerification.stderr);

  const drainedEventCount = await verifyObserverDrainage();
  const clockHandshake = await verifyClockHandshakeExcludesReadyDelay();

  console.log(JSON.stringify({
    status: 'PASS',
    checks: ['real observer process', 'privacy exclusions', 'pre-outcome ledger', 'model replay', 'metric replay', 'hash tamper', 'duplicate JSON key', 'model drift', 'future-information attack', 'stable-prefix omission', 'duplicate event identity', 'canonical protocol binding', 'unauthorized natural collection blocked', 'forged non-short evidence rejected', 'premature planned completion', 'outcome forgery', 'clock uncertainty validation', 'progress chronology validation', 'scored-exposure replay', 'quiet-period horizon reconciliation', 'technical-minima extension', 'watcher containment race', 'child-lookup junction swap containment', 'shutdown-delayed event reconciliation', 'shutdown evidence-limit binding', 'stdout backpressure drainage', 'delayed-ready clock handshake', 'pre-calibration event buffering', 'forecast-exposure false-alert denominator'],
    completedPredictions: report.metrics.completedPredictionCount,
    unreconciledPredictions: report.metrics.unreconciledPredictionCount,
    drainedEventCount,
    clockHandshake,
  }, null, 2));
} catch (error) {
  primaryError = error;
  throw error;
} finally {
  try {
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch (cleanupError) {
    if (primaryError === null) throw cleanupError;
    console.error(`Temporary-directory cleanup failed: ${cleanupError.message}`);
  }
}
