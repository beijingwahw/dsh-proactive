import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fileSha256 = (file) => sha256(fs.readFileSync(file));
const mean = (values) => values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;
const stable = (value) => Array.isArray(value) ? `[${value.map(stable).join(',')}]` : value !== null && typeof value === 'object' ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}` : JSON.stringify(value);

function optionsFrom(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 2) {
    if (!args[index].startsWith('--') || args[index + 1] === undefined) throw new Error('Expected --key value pairs');
    options[args[index].slice(2)] = args[index + 1];
  }
  return options;
}

function excludedExtension(extension, patterns) {
  return patterns.some((pattern) => new RegExp(pattern).test(extension));
}

function clusterEvents(events, gapMs) {
  const clusters = [];
  const latestByScope = new Map();
  for (const event of [...events].sort((left, right) => left.monotonicMs - right.monotonicMs)) {
    const previous = latestByScope.get(event.extension);
    if (previous && event.monotonicMs - previous.endMs <= gapMs) {
      previous.endMs = event.monotonicMs;
      previous.eventCount += 1;
      previous.pathSha256Set.add(event.pathSha256);
    } else {
      const cluster = {
        scope: event.extension,
        startMs: event.monotonicMs,
        endMs: event.monotonicMs,
        eventCount: 1,
        pathSha256Set: new Set([event.pathSha256]),
      };
      clusters.push(cluster);
      latestByScope.set(event.extension, cluster);
    }
  }
  return clusters;
}

const options = optionsFrom(process.argv.slice(2));
const eventsPath = path.resolve(options.events);
const protocolPath = path.resolve(options.protocol);
const outputPath = path.resolve(options.out);
const protocol = JSON.parse(fs.readFileSync(protocolPath, 'utf8'));
if (protocol.forecastTarget !== 'extension') throw new Error('v2 scorer requires extension forecastTarget');
const raw = fs.readFileSync(eventsPath, 'utf8');
const allEvents = raw.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
if (allEvents.length < protocol.minimumTrainingChanges + 1) throw new Error(`Insufficient real filesystem events: ${allEvents.length}`);
for (const event of allEvents) {
  if (event.schemaVersion !== '1.0.0-real-filesystem-pilot' || !Number.isFinite(event.monotonicMs) || !/^[a-f0-9]{64}$/.test(event.pathSha256) || typeof event.extension !== 'string') {
    throw new Error('Invalid filesystem event schema');
  }
}
const events = allEvents.filter((event) => !excludedExtension(event.extension, protocol.excludedExtensionPatterns));
const clusters = clusterEvents(events, protocol.eventClusterGapMs);
const trainCount = Math.max(protocol.minimumTrainingChanges, Math.floor(clusters.length * protocol.chronologicalTrainFraction));
if (trainCount >= clusters.length) throw new Error(`Insufficient clustered changes for chronological holdout: ${clusters.length}`);
const training = clusters.slice(0, trainCount);
const testing = clusters.slice(trainCount);
const originMs = training.at(-1).endMs;
const endMs = testing.at(-1).endMs;
const checkpointTimes = [];
for (let at = originMs; at <= endMs; at += protocol.checkpointIntervalMs) checkpointTimes.push(at);
const checkpointResults = [];
let proactiveAlertCount = 0;
let proactiveTrueAlertCount = 0;
let falseAlertCount = 0;
let checkpointActualObservationCount = 0;
const coveredActualKeys = new Set();
const checkpointRecalls = [];
const leadTimes = [];
const brierScores = [];
for (const checkpoint of checkpointTimes) {
  const prior = clusters.filter((cluster) => cluster.endMs <= checkpoint);
  const horizonEnd = checkpoint + protocol.forecastHorizonMs;
  const actual = clusters.filter((cluster) => cluster.startMs > checkpoint && cluster.startMs <= horizonEnd);
  const actualScopes = new Set(actual.map((cluster) => cluster.scope));
  checkpointActualObservationCount += actual.length;
  for (const cluster of actual) coveredActualKeys.add(`${cluster.scope}:${cluster.startMs}`);
  const firstSeen = new Map();
  const counts = new Map();
  for (const cluster of prior) {
    if (!firstSeen.has(cluster.scope)) firstSeen.set(cluster.scope, cluster.startMs);
    counts.set(cluster.scope, (counts.get(cluster.scope) ?? 0) + 1);
  }
  const globalExposureSeconds = Math.max((checkpoint - training[0].startMs) / 1000, 1);
  const globalRate = prior.length / globalExposureSeconds;
  const forecasts = [...firstSeen.keys()].map((scope) => {
    const exposureSeconds = Math.max((checkpoint - firstSeen.get(scope)) / 1000, 1);
    const posteriorRate = (counts.get(scope) + protocol.hazardPriorAlpha * globalRate) / (exposureSeconds + protocol.hazardPriorAlpha);
    const probability = 1 - Math.exp(-posteriorRate * protocol.forecastHorizonMs / 1000);
    return { scope, probability, priorChangeCount: counts.get(scope) };
  }).sort((left, right) => right.probability - left.probability || right.priorChangeCount - left.priorChangeCount || left.scope.localeCompare(right.scope));
  const alerts = forecasts.slice(0, protocol.topK);
  const trueAlerts = alerts.filter((alert) => actualScopes.has(alert.scope));
  if (actual.length > 0) checkpointRecalls.push(trueAlerts.length / actualScopes.size);
  proactiveAlertCount += alerts.length;
  proactiveTrueAlertCount += trueAlerts.length;
  falseAlertCount += alerts.length - trueAlerts.length;
  for (const alert of trueAlerts) {
    const firstActual = actual.find((cluster) => cluster.scope === alert.scope);
    leadTimes.push(firstActual.startMs - checkpoint);
  }
  for (const forecast of forecasts) brierScores.push((forecast.probability - (actualScopes.has(forecast.scope) ? 1 : 0)) ** 2);
  checkpointResults.push({
    atMs: checkpoint,
    horizonEndMs: horizonEnd,
    priorChangeCount: prior.length,
    knownScopeCount: forecasts.length,
    globalRatePerSecond: globalRate,
    alerts,
    actualScopes: [...actualScopes].sort(),
    trueAlertCount: trueAlerts.length,
  });
}
const checkpointSpanHours = checkpointTimes.length > 1 ? (checkpointTimes.at(-1) - checkpointTimes[0]) / 3600000 : 0;
const report = {
  schemaVersion: '1.0.0-real-filesystem-extension-scope-pilot-report',
  generatedAt: new Date().toISOString(),
  claim: 'NARROW_REAL_FILESYSTEM_EXTENSION_SCOPE_PILOT_NOT_GENERAL_OPEN_WORLD_OR_WORLD_BEST_PROOF',
  protocolPath,
  protocolSha256: fileSha256(protocolPath),
  eventsPath,
  eventsSha256: fileSha256(eventsPath),
  observation: {
    rawEventCount: allEvents.length,
    excludedTransientEventCount: allEvents.length - events.length,
    scoredEventCount: events.length,
    clusteredChangeCount: clusters.length,
    trainingChangeCount: training.length,
    testingChangeCount: testing.length,
    firstObservedAt: new Date(allEvents[0].monotonicMs).toISOString(),
    lastObservedAt: new Date(allEvents.at(-1).monotonicMs).toISOString(),
    contentRead: false,
  },
  metrics: {
    checkpointCount: checkpointTimes.length,
    checkpointsWithActualChanges: checkpointResults.filter((checkpoint) => checkpoint.actualScopes.length > 0).length,
    actualChangeCount: testing.length,
    checkpointActualObservationCount,
    coveredActualChangeCount: coveredActualKeys.size,
    proactiveAlertCount,
    proactiveTrueAlertCount,
    precisionAtK: proactiveAlertCount === 0 ? null : proactiveTrueAlertCount / proactiveAlertCount,
    recallAtK: mean(checkpointRecalls),
    falseAlertsPerHour: checkpointSpanHours === 0 ? null : falseAlertCount / checkpointSpanHours,
    meanLeadTimeMsForTrueAlerts: mean(leadTimes),
    meanBrierScoreAcrossKnownScopes: mean(brierScores),
    reactive: { reportedChanges: testing.length, meanLeadTimeMs: 0 },
    oracle: { precision: 1, recall: 1, deployable: false },
  },
  checkpoints: checkpointResults,
  evidenceLimits: protocol.evidenceLimits,
  completionAudit: {
    objective: '世界上最好的主动智能',
    status: 'NOT_ACHIEVED',
    verifiedScope: 'Actual project filesystem extension-scope metadata forecasting under a frozen chronological protocol.',
    worldBestEstablished: false,
  },
};
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, `${stable(report)}\n`);
console.log(JSON.stringify({ status: 'PASS', output: outputPath, reportSha256: fileSha256(outputPath), metrics: report.metrics }, null, 2));
