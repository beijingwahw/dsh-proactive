import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fileSha256 = (file) => sha256(fs.readFileSync(file));
const canonicalProtocolPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../benchmarks/proactive/natural-shadow-protocol.json');
const canonicalProtocolSha256 = fileSha256(canonicalProtocolPath);
const stable = (value) => Array.isArray(value)
  ? `[${value.map(stable).join(',')}]`
  : value !== null && typeof value === 'object'
    ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`
    : JSON.stringify(value);
const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const unionDurationMs = (intervals) => {
  const sorted = intervals.filter(([start, end]) => end > start).sort((left, right) => left[0] - right[0] || left[1] - right[1]);
  let total = 0;
  let current = null;
  for (const interval of sorted) {
    if (current === null) current = [...interval];
    else if (interval[0] <= current[1]) current[1] = Math.max(current[1], interval[1]);
    else { total += current[1] - current[0]; current = [...interval]; }
  }
  if (current !== null) total += current[1] - current[0];
  return total;
};
const equal = (left, right, label) => {
  if (stable(left) !== stable(right)) throw new Error(`${label} mismatch`);
};
const keys = (value, expected, label) => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`);
  equal(Object.keys(value).sort(), [...expected].sort(), `${label} keys`);
};
const integer = (value, label, min = 0) => {
  if (!Number.isInteger(value) || value < min) throw new Error(`${label} must be an integer >= ${min}`);
};
const uuid = (value, label) => {
  if (typeof value !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value)) throw new Error(`${label} must be a UUID v4`);
};

function strictJson(text) {
  let index = 0;
  function white() { while (/\s/.test(text[index] ?? '')) index += 1; }
  function string() {
    const start = index;
    if (text[index] !== '"') throw new Error('Expected JSON string');
    index += 1;
    while (index < text.length) {
      if (text[index] === '\\') { index += 2; continue; }
      if (text[index] === '"') { index += 1; return JSON.parse(text.slice(start, index)); }
      index += 1;
    }
    throw new Error('Unterminated JSON string');
  }
  function value(depth) {
    if (depth > 32) throw new Error('JSON nesting exceeds limit');
    white();
    const token = text[index];
    if (token === '"') return string();
    if (token === '{') {
      index += 1;
      white();
      const result = {};
      if (text[index] === '}') { index += 1; return result; }
      const names = new Set();
      while (true) {
        white();
        const name = string();
        if (names.has(name)) throw new Error(`Duplicate JSON key: ${name}`);
        names.add(name);
        white();
        if (text[index++] !== ':') throw new Error('Expected JSON colon');
        result[name] = value(depth + 1);
        white();
        const separator = text[index++];
        if (separator === '}') return result;
        if (separator !== ',') throw new Error('Expected JSON comma or closing brace');
      }
    }
    if (token === '[') {
      index += 1;
      white();
      const result = [];
      if (text[index] === ']') { index += 1; return result; }
      while (true) {
        result.push(value(depth + 1));
        white();
        const separator = text[index++];
        if (separator === ']') return result;
        if (separator !== ',') throw new Error('Expected JSON comma or closing bracket');
      }
    }
    const literal = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(index));
    if (!literal) throw new Error('Invalid JSON value');
    index += literal[0].length;
    return JSON.parse(literal[0]);
  }
  const result = value(0);
  white();
  if (index !== text.length) throw new Error('Trailing JSON content');
  return result;
}

function optionsFrom(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 2) {
    if (!args[index]?.startsWith('--') || args[index + 1] === undefined) throw new Error('Expected --key value pairs');
    options[args[index].slice(2)] = args[index + 1];
  }
  return options;
}

const options = optionsFrom(process.argv.slice(2));
const ledgerPath = path.resolve(options.ledger);
const reportPath = path.resolve(options.report);
const runnerPath = path.resolve(options.runner);
const modelPath = path.resolve(options.model);
const protocolPath = path.resolve(options.protocol);
const raw = fs.readFileSync(ledgerPath, 'utf8');
if (raw.length > 64 * 1024 * 1024) throw new Error('Ledger exceeds size limit');
const records = raw.split(/\r?\n/).filter(Boolean).map(strictJson);
if (records.length < 3) throw new Error('Ledger is incomplete');
if (records[0].type !== 'start' || records.at(-1).type !== 'end') throw new Error('Ledger must begin with start and end with end');
const runId = records[0].runId;
uuid(runId, 'runId');
const fieldSets = {
  start: ['schemaVersion', 'sequence', 'previousHash', 'type', 'runId', 'atMs', 'durationMs', 'intervalMs', 'shortTest', 'hashes', 'protocol', 'recordHash'],
  observation: ['schemaVersion', 'sequence', 'previousHash', 'type', 'runId', 'eventId', 'scope', 'observedAtMs', 'monotonicMs', 'recordHash'],
  'observer-clock': ['schemaVersion', 'sequence', 'previousHash', 'type', 'runId', 'offsetMs', 'roundTripMs', 'uncertaintyMs', 'recordHash'],
  'observer-progress': ['schemaVersion', 'sequence', 'previousHash', 'type', 'runId', 'atMs', 'recordHash'],
  prediction: ['schemaVersion', 'sequence', 'previousHash', 'type', 'runId', 'predictionId', 'atMs', 'horizonEndMs', 'eventWatermarkMs', 'modelObservationCount', 'priorChangeCount', 'knownScopeCount', 'globalRatePerSecond', 'forecasts', 'alerts', 'recordHash'],
  outcome: ['schemaVersion', 'sequence', 'previousHash', 'type', 'runId', 'outcomeId', 'predictionId', 'atMs', 'horizonEndMs', 'closedAtMs', 'status', 'actualScopes', 'actualObservationCount', 'recordHash'],
  downtime: ['schemaVersion', 'sequence', 'previousHash', 'type', 'runId', 'startMs', 'endMs', 'recordHash'],
  'observer-failure': ['schemaVersion', 'sequence', 'previousHash', 'type', 'runId', 'code', 'recordHash'],
  end: ['schemaVersion', 'sequence', 'previousHash', 'type', 'runId', 'atMs', 'reason', 'observerExitCode', 'observerExitSignal', 'rootFingerprint', 'recordHash'],
};
let previousHash = '0'.repeat(64);
const observations = [];
const predictions = [];
const outcomes = new Map();
const downtimes = [];
const progressRecords = [];
const eventIds = new Set();
const outcomeIds = new Set();
let previousObservationAt = -1;
let previousProgressAt = -1;
for (const [index, record] of records.entries()) {
  if (!fieldSets[record.type]) throw new Error(`Unknown ledger record type at ${index}`);
  keys(record, fieldSets[record.type], `record ${index}`);
  if (record.sequence !== index || record.previousHash !== previousHash || record.runId !== runId || record.schemaVersion !== '1.0.0-natural-shadow-ledger') throw new Error(`Ledger chain mismatch at ${index}`);
  const { recordHash, ...body } = record;
  if (sha256(stable(body)) !== recordHash) throw new Error(`Record hash mismatch at ${index}`);
  previousHash = recordHash;
  if (record.type === 'observation') {
    uuid(record.eventId, 'eventId');
    if (eventIds.has(record.eventId)) throw new Error('Duplicate observation event ID');
    eventIds.add(record.eventId);
    if (typeof record.scope !== 'string' || !/^\.[a-z0-9_-]{1,32}$/.test(record.scope)) throw new Error('Invalid observation scope');
    integer(record.observedAtMs, 'observedAtMs');
    if (!Number.isFinite(record.monotonicMs) || record.monotonicMs < 0) throw new Error('Invalid monotonic timestamp');
    if (record.observedAtMs < previousObservationAt) throw new Error('Observations are not chronological');
    previousObservationAt = record.observedAtMs;
    observations.push(record);
  } else if (record.type === 'prediction') {
    uuid(record.predictionId, 'predictionId');
    integer(record.atMs, 'prediction atMs');
    if (record.horizonEndMs <= record.atMs || (record.eventWatermarkMs !== null && record.eventWatermarkMs > record.atMs)) throw new Error('Invalid prediction horizon or watermark');
    integer(record.modelObservationCount, 'modelObservationCount');
    if (record.modelObservationCount > observations.length || record.modelObservationCount < 0) throw new Error('Invalid model observation count');
    predictions.push(record);
  } else if (record.type === 'outcome') {
    uuid(record.outcomeId, 'outcomeId');
    if (outcomeIds.has(record.outcomeId)) throw new Error('Duplicate outcome ID');
    outcomeIds.add(record.outcomeId);
    if (outcomes.has(record.predictionId)) throw new Error('Duplicate prediction outcome');
    if (!['COMPLETE', 'CENSORED'].includes(record.status)) throw new Error('Invalid outcome status');
    if (record.closedAtMs < record.horizonEndMs) throw new Error('Outcome closed before its horizon');
    outcomes.set(record.predictionId, record);
  } else if (record.type === 'observer-clock') {
    if (!Number.isInteger(record.offsetMs) || Math.abs(record.offsetMs) > 86_400_000 || !Number.isInteger(record.roundTripMs) || record.roundTripMs < 0 || record.roundTripMs > 10_000 || !Number.isInteger(record.uncertaintyMs) || record.uncertaintyMs !== Math.ceil(record.roundTripMs / 2)) throw new Error('Invalid observer clock offset');
  } else if (record.type === 'observer-progress') {
    integer(record.atMs, 'observer progress atMs');
    if (record.atMs < previousProgressAt) throw new Error('Observer progress is not chronological');
    previousProgressAt = record.atMs;
    progressRecords.push(record);
  } else if (record.type === 'downtime') {
    if (!(record.endMs > record.startMs)) throw new Error('Invalid downtime interval');
    downtimes.push(record);
  }
}
const start = records[0];
const end = records.at(-1);
const protocol = start.protocol;
const clockRecord = records[1];
if (records[1].type !== 'observer-clock' || records.filter((record) => record.type === 'observer-clock').length !== 1) throw new Error('Ledger requires exactly one initial observer clock record');
if (!['SHORT_TECHNICAL_TEST', 'PLANNED_DURATION_COMPLETE', 'INTERRUPTED_BY_SIGNAL'].includes(end.reason)) throw new Error('Invalid end reason');
if (start.shortTest && end.reason === 'PLANNED_DURATION_COMPLETE') throw new Error('Short test mislabeled as planned completion');
if (!start.shortTest && end.reason === 'SHORT_TECHNICAL_TEST') throw new Error('Natural run mislabeled as a short technical test');
if (end.reason === 'PLANNED_DURATION_COMPLETE' && (end.atMs - start.atMs < protocol.minimumDurationMs || predictions.length < protocol.minimumCheckpoints)) throw new Error('Planned completion did not meet the frozen protocol minima');
if (!start.shortTest) throw new Error('Non-short natural collection is not authorized');
for (const observation of observations) {
  if (observation.observedAtMs < start.atMs - clockRecord.uncertaintyMs || observation.observedAtMs > end.atMs + clockRecord.uncertaintyMs) throw new Error('Observation lies outside run bounds');
  if (protocol.excludedExtensions.includes(observation.scope)) throw new Error('Excluded extension entered the ledger');
}
for (const progress of progressRecords) {
  if (progress.atMs < start.atMs - clockRecord.uncertaintyMs || progress.atMs > end.atMs + clockRecord.uncertaintyMs) throw new Error('Observer progress lies outside run bounds');
}
for (const outcome of outcomes.values()) {
  if (outcome.closedAtMs > end.atMs) throw new Error('Outcome closed outside run bounds');
}
for (let index = 1; index < predictions.length; index += 1) {
  if (predictions[index].atMs < predictions[index - 1].atMs || predictions[index].atMs < start.atMs || predictions[index].atMs > end.atMs) throw new Error('Prediction checkpoints are not chronological within run bounds');
}
if (protocol.schemaVersion !== '1.0.0-natural-shadow-protocol' || protocol.model.periodicForecastEnabled !== false || !Number.isInteger(protocol.observationReorderGraceMs) || protocol.observationReorderGraceMs < 1 || protocol.observationReorderGraceMs > 10_000) throw new Error('Unsupported frozen protocol');
if (start.hashes.protocolSha256 !== fileSha256(protocolPath)) throw new Error('Protocol file hash mismatch');
if (start.hashes.canonicalProtocolSha256 !== canonicalProtocolSha256) throw new Error('Canonical protocol hash mismatch');
if (!start.shortTest && start.hashes.protocolSha256 !== canonicalProtocolSha256) throw new Error('Non-short evidence requires the canonical frozen protocol');
equal(strictJson(fs.readFileSync(protocolPath, 'utf8')), protocol, 'Frozen protocol contents');
if (start.hashes.runnerSha256 !== fileSha256(runnerPath)) throw new Error('Runner bytes differ from the frozen run');
if (start.hashes.modelSha256 !== fileSha256(modelPath)) throw new Error('Model bytes differ from the frozen run');
if (start.hashes.runtimeVersion !== process.version || start.hashes.timeDomain !== 'MONOTONIC_ANCHORED_WALL_MS' || typeof start.hashes.rootFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(start.hashes.rootFingerprint)) throw new Error('Invalid runtime provenance');
if (typeof start.shortTest !== 'boolean' || start.intervalMs < 1000 || start.intervalMs > protocol.model.forecastHorizonMs || start.durationMs < 1000) throw new Error('Invalid run bounds');
if (end.atMs < start.atMs || end.rootFingerprint !== start.hashes.rootFingerprint || !(end.observerExitCode === 0 || (end.observerExitCode === null && end.observerExitSignal === 'SIGTERM'))) throw new Error('Run did not end cleanly in the same workspace');
for (const [index, downtime] of downtimes.entries()) {
  if (downtime.startMs < start.atMs || downtime.endMs > end.atMs) throw new Error('Downtime lies outside run bounds');
  if (index && downtime.startMs < downtimes[index - 1].endMs) throw new Error('Downtime intervals overlap');
}
const { ScopeHazardModel } = await import(pathToFileURL(modelPath).href);
const model = new ScopeHazardModel(protocol.model);
let observationIndex = 0;
const predictionById = new Map();
const outcomeByPrediction = new Map();
let lateOutcomeObservationCount = 0;
for (const [recordIndex, prediction] of records.entries()) {
  if (prediction.type !== 'prediction') continue;
  if (predictionById.has(prediction.predictionId)) throw new Error('Duplicate prediction ID');
  predictionById.set(prediction.predictionId, prediction);
  if (prediction.modelObservationCount < observationIndex || prediction.modelObservationCount > observations.length) throw new Error('Model observation prefix moved backwards or exceeds ledger');
  const priorObservations = observations.filter((observation) => observation.sequence < recordIndex);
  const priorProgress = progressRecords.filter((progress) => progress.sequence < recordIndex);
  const latestPriorObservationAt = priorObservations.at(-1)?.observedAtMs ?? start.atMs;
  const latestPriorProgressAt = priorProgress.at(-1)?.atMs ?? start.atMs;
  const latestPriorSourceAt = Math.max(latestPriorObservationAt, latestPriorProgressAt);
  const watermarkAt = Math.min(prediction.atMs, latestPriorSourceAt - protocol.observationReorderGraceMs - clockRecord.uncertaintyMs);
  const stableObservationCount = priorObservations.filter((observation) => observation.observedAtMs <= watermarkAt).length;
  if (prediction.modelObservationCount !== stableObservationCount) throw new Error(`Prediction did not consume the complete stable observation prefix: declared ${prediction.modelObservationCount}, stable ${stableObservationCount}, at ${prediction.atMs}, latest ${latestPriorSourceAt}, watermark ${watermarkAt}`);
  while (observationIndex < prediction.modelObservationCount) {
    const observation = observations[observationIndex];
    if (observation.sequence >= recordIndex) throw new Error('Prediction consumed an observation appended after it');
    if (observation.observedAtMs > prediction.atMs) throw new Error('Prediction consumed a future observation');
    model.observeScopeEvent(observation.scope, observation.observedAtMs);
    observationIndex += 1;
  }
  const replay = model.forecastScopeChanges(prediction.atMs);
  equal(replay.horizonEndMs, prediction.horizonEndMs, 'Replayed horizon');
  equal(replay.priorChangeCount, prediction.priorChangeCount, 'Replayed prior change count');
  equal(replay.knownScopeCount, prediction.knownScopeCount, 'Replayed known scope count');
  equal(replay.globalRatePerSecond, prediction.globalRatePerSecond, 'Replayed global rate');
  equal(replay.forecasts, prediction.forecasts, 'Replayed forecasts');
  equal(prediction.alerts, prediction.forecasts.slice(0, protocol.model.topK), 'Top-K alerts');
  equal(prediction.eventWatermarkMs, observationIndex ? observations[observationIndex - 1].observedAtMs : null, 'Event watermark');
  const outcome = outcomes.get(prediction.predictionId);
  if (!outcome) continue;
  const outcomeRecordIndex = records.findIndex((record) => record.type === 'outcome' && record.outcomeId === outcome.outcomeId);
  const observationsBeforeOutcome = observations.filter((observation) => observation.sequence < outcomeRecordIndex);
  const progressBeforeOutcome = progressRecords.filter((progress) => progress.sequence < outcomeRecordIndex);
  const latestObservationBeforeOutcome = observationsBeforeOutcome.at(-1)?.observedAtMs ?? start.atMs;
  const latestProgressBeforeOutcome = progressBeforeOutcome.at(-1)?.atMs ?? start.atMs;
  const latestSourceBeforeOutcome = Math.max(latestObservationBeforeOutcome, latestProgressBeforeOutcome);
  const outcomeWatermarkAt = Math.min(outcome.closedAtMs, latestSourceBeforeOutcome - protocol.observationReorderGraceMs - clockRecord.uncertaintyMs);
  if (outcome.horizonEndMs > outcomeWatermarkAt) throw new Error('Outcome closed before its horizon was covered by the stable observation prefix');
  equal(outcome.atMs, prediction.atMs, 'Outcome origin');
  equal(outcome.horizonEndMs, prediction.horizonEndMs, 'Outcome horizon');
  const actualEvents = observations.filter((observation) => observation.sequence < outcomeRecordIndex && observation.observedAtMs > prediction.atMs && observation.observedAtMs <= prediction.horizonEndMs);
  const actualScopes = [...new Set(actualEvents.map((observation) => observation.scope))].sort();
  equal(actualScopes, outcome.actualScopes, 'Observed outcome scopes');
  equal(actualEvents.length, outcome.actualObservationCount, 'Observed outcome count');
  const censored = downtimes.some((downtime) => downtime.startMs < prediction.horizonEndMs && downtime.endMs > prediction.atMs);
  equal(censored ? 'CENSORED' : 'COMPLETE', outcome.status, 'Outcome censoring');
  lateOutcomeObservationCount += observations.filter((observation) => observation.sequence > outcomeRecordIndex && observation.observedAtMs > prediction.atMs && observation.observedAtMs <= prediction.horizonEndMs).length;
  outcomeByPrediction.set(prediction.predictionId, outcome);
}
if (lateOutcomeObservationCount > 0) throw new Error('Outcome omitted a late-delivered observation within its horizon');
for (const outcome of outcomes.values()) if (!predictionById.has(outcome.predictionId)) throw new Error('Outcome has no prediction');
const completed = predictions.filter((prediction) => outcomeByPrediction.get(prediction.predictionId)?.status === 'COMPLETE');
const censored = predictions.filter((prediction) => outcomeByPrediction.get(prediction.predictionId)?.status === 'CENSORED');
let alertCount = 0;
let outcomeConditionedAlertCount = 0;
let unresolvedKnownOutcomeAlertCount = 0;
let trueAlertCount = 0;
let definiteFalseAlertCount = 0;
let brierTotal = 0;
let brierCount = 0;
let recallTotal = 0;
let recallCount = 0;
const leadTimes = [];
for (const prediction of predictions) {
  alertCount += prediction.alerts.length;
  if (outcomeByPrediction.get(prediction.predictionId)?.status !== 'COMPLETE') {
    unresolvedKnownOutcomeAlertCount += prediction.alerts.length;
    continue;
  }
  const outcome = outcomeByPrediction.get(prediction.predictionId);
  const actual = new Set(outcome.actualScopes);
  const trueAlerts = prediction.alerts.filter((alert) => actual.has(alert.scope));
  outcomeConditionedAlertCount += prediction.alerts.length;
  trueAlertCount += trueAlerts.length;
  definiteFalseAlertCount += prediction.alerts.length - trueAlerts.length;
  if (actual.size) { recallTotal += trueAlerts.length / actual.size; recallCount += 1; }
  for (const alert of trueAlerts) {
    const first = observations.find((observation) => observation.scope === alert.scope && observation.observedAtMs > prediction.atMs && observation.observedAtMs <= prediction.horizonEndMs);
    leadTimes.push(first.observedAtMs - prediction.atMs);
  }
  for (const forecast of prediction.forecasts) {
    brierTotal += (forecast.probability - (actual.has(forecast.scope) ? 1 : 0)) ** 2;
    brierCount += 1;
  }
}
const report = strictJson(fs.readFileSync(reportPath, 'utf8'));
keys(report, ['schemaVersion', 'generatedAt', 'runId', 'claim', 'hashes', 'protocolPath', 'protocolSha256', 'observation', 'metrics', 'evidenceLimits', 'completionAudit'], 'report');
keys(report.hashes, ['protocolSha256', 'canonicalProtocolSha256', 'runnerSha256', 'modelSha256', 'runtimeVersion', 'platform', 'timeDomain', 'rootFingerprint', 'ledgerSha256'], 'report hashes');
if (report.runId !== runId || report.schemaVersion !== '1.0.0-natural-shadow-report') throw new Error('Report identity mismatch');
if (!Number.isFinite(Date.parse(report.generatedAt))) throw new Error('Invalid report generation time');
if (report.protocolPath !== protocolPath) throw new Error('Report protocol path mismatch');
if (report.hashes.ledgerSha256 !== fileSha256(ledgerPath) || report.protocolSha256 !== start.hashes.protocolSha256) throw new Error('Report evidence hash mismatch');
equal(report.hashes.canonicalProtocolSha256, canonicalProtocolSha256, 'Report canonical protocol hash');
equal(report.hashes.runnerSha256, start.hashes.runnerSha256, 'Report runner hash');
equal(report.hashes.modelSha256, start.hashes.modelSha256, 'Report model hash');
equal(report.hashes.runtimeVersion, start.hashes.runtimeVersion, 'Report runtime version');
equal(report.hashes.platform, start.hashes.platform, 'Report platform');
equal(report.hashes.timeDomain, start.hashes.timeDomain, 'Report time domain');
equal(report.hashes.rootFingerprint, start.hashes.rootFingerprint, 'Report root fingerprint');
const durationMs = end.atMs - start.atMs;
const downtimeMs = downtimes.reduce((sum, downtime) => sum + downtime.endMs - downtime.startMs, 0);
equal(report.observation, {
  rootFingerprint: start.hashes.rootFingerprint,
  startedAtMs: start.atMs,
  endedAtMs: end.atMs,
  durationMs,
  intervalMs: start.intervalMs,
  observationReorderGraceMs: protocol.observationReorderGraceMs,
  checkpointCount: predictions.length,
  minimumCheckpointsMet: predictions.length >= protocol.minimumCheckpoints,
  minimumDurationMet: durationMs >= protocol.minimumDurationMs,
  shortTest: start.shortTest,
  contentRead: false,
  pathsPersisted: false,
  userNotifications: 0,
  observerEventCount: observations.length,
  observerProgressCount: progressRecords.length,
  clockOffsetMs: clockRecord.offsetMs,
  clockRoundTripMs: clockRecord.roundTripMs,
  clockUncertaintyMs: clockRecord.uncertaintyMs,
  scopes: [...new Set(observations.map((observation) => observation.scope))].sort(),
  downtimeMs,
  downtimeFraction: downtimeMs / Math.max(durationMs, 1),
  downtimeRecords: downtimes.map(({ sequence, previousHash, type, runId: _runId, recordHash: _hash, ...downtime }) => downtime),
  observerExitCode: end.observerExitCode,
  observerExitSignal: end.observerExitSignal,
}, 'Observation report');
const scoredExposureMs = unionDurationMs(completed.map((prediction) => [prediction.atMs, prediction.horizonEndMs]));
const forecastExposureMs = unionDurationMs(predictions.map((prediction) => [prediction.atMs, prediction.horizonEndMs]));
const excludedExposureMs = Math.max(durationMs - scoredExposureMs, 0);
const expectedMetrics = {
  completedPredictionCount: completed.length,
  censoredPredictionCount: censored.length,
  unreconciledPredictionCount: predictions.length - completed.length - censored.length,
  scoredExposureMs,
  forecastExposureMs,
  excludedExposureMs,
  reconciliationRate: predictions.length ? (completed.length + censored.length) / predictions.length : null,
  predictionsWithActualChanges: completed.filter((prediction) => outcomeByPrediction.get(prediction.predictionId).actualScopes.length > 0).length,
  actualScopeObservationCount: completed.reduce((sum, prediction) => sum + outcomeByPrediction.get(prediction.predictionId).actualScopes.length, 0),
  proactiveAlertCount: alertCount,
  outcomeConditionedAlertCount,
  unresolvedKnownOutcomeAlertCount,
  proactiveTrueAlertCount: trueAlertCount,
  definiteFalseAlertCount,
  precisionAtKOnCompleteOutcomes: outcomeConditionedAlertCount ? trueAlertCount / outcomeConditionedAlertCount : null,
  precisionAtKAllAlertsBounds: alertCount > 0 ? { lower: trueAlertCount / alertCount, upper: (trueAlertCount + unresolvedKnownOutcomeAlertCount) / alertCount } : null,
  precisionAtKAllAlertsStatus: alertCount === 0 ? 'NO_ALERTS' : unresolvedKnownOutcomeAlertCount > 0 ? 'BOUNDS_ONLY_UNRESOLVED_OUTCOMES' : 'EXACT_ALL_ALERTS_OUTCOME_RESOLVED',
  recallAtK: recallCount ? recallTotal / recallCount : null,
  meanBrierScoreAcrossKnownScopes: brierCount ? brierTotal / brierCount : null,
  meanLeadTimeMsForTrueAlerts: mean(leadTimes),
  falseAlertsPerHour: forecastExposureMs > 0 ? definiteFalseAlertCount / (forecastExposureMs / 3_600_000) : null,
  falseAlertsPerScoredHour: scoredExposureMs > 0 ? (outcomeConditionedAlertCount - trueAlertCount) / (scoredExposureMs / 3_600_000) : null,
  reactive: { reportedChanges: completed.reduce((sum, prediction) => sum + outcomeByPrediction.get(prediction.predictionId).actualScopes.length, 0), meanLeadTimeMs: 0 },
  oracle: { precision: 1, recall: 1, deployable: false },
};
equal(report.metrics, expectedMetrics, 'Metrics report');
equal(report.completionAudit, { objective: '世界上最好的主动智能', status: 'NOT_ACHIEVED', worldBestEstablished: false, humanTrustEstablished: false, independentDeploymentSuperiorityEstablished: false }, 'Completion audit');
if (report.claim !== 'SHADOW_FORECASTING_EVIDENCE_ONLY_NOT_NATURAL_DEPLOYMENT_OR_WORLD_BEST_PROOF') throw new Error('Report overclaims its evidence');
if (!Array.isArray(report.evidenceLimits) || report.evidenceLimits.length < protocol.claimLimits.length) throw new Error('Evidence limits are incomplete');
equal(report.evidenceLimits.slice(0, protocol.claimLimits.length), protocol.claimLimits, 'Protocol claim limits');
for (const required of ['Short technical tests establish harness mechanics only.', 'Non-short natural deployment collection is disabled because no deployment, recruitment, consent, or data-collection authorization exists.', 'Incomplete end-of-run horizons are reported as unreconciled, not silently counted as correct.', 'Prediction and outcome records share an append-only unkeyed hash chain; the observer process cannot read the ledger.', 'Superseded legacy denominator note (retained for audit): "False-alert rate uses the union duration of completed scored horizons; censored and unreconciled exposure is excluded and reported separately." The current false-alert denominator uses the union duration of all forecast-exposure horizons, including censored and unreconciled horizons; only definite false alerts enter the numerator, unresolved alerts remain bounded rather than imputed, and completed scored exposure is reported separately.', 'Events observed before clock calibration are buffered and committed only after the observer-clock record.', 'Observer shutdown advances the stable observation watermark through an appended progress record before final outcome reconciliation.', 'Outcomes are reconciled only after observer shutdown and complete stdout drainage; shutdown event counts must match received events.']) {
  if (!report.evidenceLimits.includes(required)) throw new Error('Report omits a mandatory evidence limit');
}
console.log(JSON.stringify({ status: 'PASS', records: records.length, predictions: predictions.length, completed: completed.length, censored: censored.length, unreconciled: predictions.length - completed.length - censored.length, ledgerSha256: fileSha256(ledgerPath), reportSha256: fileSha256(reportPath) }, null, 2));
