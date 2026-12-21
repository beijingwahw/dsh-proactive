import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fileSha256 = (file) => sha256(fs.readFileSync(file));
const mean = (values) => values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;
const stable = (value) => Array.isArray(value) ? `[${value.map(stable).join(',')}]` : value !== null && typeof value === 'object' ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}` : JSON.stringify(value);

function parseArguments(args) {
  const options = { mode: 'score' };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === 'collect') options.mode = 'collect';
    else if (argument === 'score') options.mode = 'score';
    else if (argument.startsWith('--')) {
      const key = argument.slice(2);
      const value = args[index + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`Missing value for ${argument}`);
      options[key] = value;
      index += 1;
    } else throw new Error(`Unknown argument: ${argument}`);
  }
  return options;
}

function excluded(relative, patterns) {
  return patterns.some((pattern) => new RegExp(pattern).test(relative));
}

async function collect(options) {
  const root = path.resolve(options.root ?? path.join(repoRoot, '..', '..'));
  const protocolPath = options.protocol ? path.resolve(options.protocol) : null;
  const protocol = protocolPath ? JSON.parse(fs.readFileSync(protocolPath, 'utf8')) : {
    watchedRoots: ['src', 'scripts', 'benchmarks'],
    excludedPathPatterns: ['^node_modules(?:/|$)', '^dist(?:/|$)', '^\\.verifier-tmp(?:/|$)', '^\\.git(?:/|$)', '^\\.scheduler(?:/|$)'],
  };
  const output = path.resolve(options.out ?? path.join(process.env.TEMP ?? root, 'dsh-open-world-fs-events.jsonl'));
  const durationMs = Number(options['duration-ms'] ?? options.durationMs ?? 600000);
  if (!Number.isFinite(durationMs) || durationMs < 1000) throw new Error('durationMs must be at least 1000');
  const stream = fs.createWriteStream(output, { flags: 'a' });
  const pending = new Map();
  const watchers = [];
  const startedAt = new Date().toISOString();
  const startedMs = Date.now();
  const record = (absolute, kind) => {
    if (path.resolve(absolute) === output) return;
    const relative = path.relative(root, absolute).replaceAll('\\', '/');
    if (excluded(relative, protocol.excludedPathPatterns)) return;
    let stat = null;
    try {
      const value = fs.statSync(absolute);
      if (value.isFile()) stat = { size: value.size, mtimeMs: value.mtimeMs };
    } catch {}
    stream.write(`${JSON.stringify({
      schemaVersion: '1.0.0-real-filesystem-pilot',
      observedAt: new Date().toISOString(),
      monotonicMs: Date.now(),
      pathSha256: sha256(relative),
      extension: path.extname(relative).toLowerCase(),
      kind,
      ...stat,
    })}\n`);
  };
  const watch = (target, recursive) => {
    const watcher = fs.watch(target, { recursive }, (event, filename) => {
      if (!filename) return;
      const absolute = path.join(target, filename);
      const previous = pending.get(absolute);
      if (previous) clearTimeout(previous);
      pending.set(absolute, setTimeout(() => {
        pending.delete(absolute);
        record(absolute, event);
      }, 300));
    });
    watchers.push(watcher);
  };
  for (const directory of protocol.watchedRoots) {
    const target = path.join(root, directory);
    if (fs.existsSync(target)) watch(target, true);
  }
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const target = path.join(root, entry.name);
    if (entry.isFile()) watch(target, false);
  }
  console.log(JSON.stringify({ status: 'WATCHING', root, output, startedAt, durationMs, contentRead: false }));
  await new Promise((resolve, reject) => {
    const stop = () => {
      for (const timer of pending.values()) clearTimeout(timer);
      for (const watcher of watchers) watcher.close();
      stream.end(() => resolve());
    };
    const timer = setTimeout(stop, durationMs);
    process.once('SIGTERM', () => { clearTimeout(timer); stop(); });
    process.once('SIGINT', () => { clearTimeout(timer); stop(); });
    stream.once('error', reject);
  });
  console.log(JSON.stringify({ status: 'COLLECTED', output, eventsSha256: fileSha256(output), durationMs: Date.now() - startedMs, contentRead: false }));
}

function clusterEvents(events, gapMs) {
  const clusters = [];
  const latestByPath = new Map();
  for (const event of [...events].sort((left, right) => left.monotonicMs - right.monotonicMs)) {
    const previous = latestByPath.get(event.pathSha256);
    if (previous && event.monotonicMs - previous.endMs <= gapMs) {
      previous.endMs = event.monotonicMs;
      previous.eventCount += 1;
      previous.lastSize = event.size ?? previous.lastSize;
      previous.lastMtimeMs = event.mtimeMs ?? previous.lastMtimeMs;
    } else {
      const cluster = {
        pathSha256: event.pathSha256,
        extension: event.extension,
        startMs: event.monotonicMs,
        endMs: event.monotonicMs,
        eventCount: 1,
        lastSize: event.size ?? null,
        lastMtimeMs: event.mtimeMs ?? null,
      };
      clusters.push(cluster);
      latestByPath.set(event.pathSha256, cluster);
    }
  }
  return clusters;
}

function score(options) {
  const eventsPath = path.resolve(options.events ?? path.join(process.env.TEMP ?? repoRoot, 'dsh-open-world-fs-events.jsonl'));
  const protocolPath = path.resolve(options.protocol ?? path.join(repoRoot, 'benchmarks/proactive/open-world-filesystem.protocol.json'));
  const outputPath = path.resolve(options.out ?? path.join(repoRoot, 'benchmarks/proactive/open-world-filesystem-report.json'));
  const protocol = JSON.parse(fs.readFileSync(protocolPath, 'utf8'));
  const raw = fs.readFileSync(eventsPath, 'utf8');
  const events = raw.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
  if (events.length < protocol.minimumTrainingChanges + 1) throw new Error(`Insufficient real filesystem events: ${events.length}`);
  for (const event of events) {
    if (event.schemaVersion !== '1.0.0-real-filesystem-pilot' || !Number.isFinite(event.monotonicMs) || !/^[a-f0-9]{64}$/.test(event.pathSha256)) {
      throw new Error('Invalid filesystem event schema');
    }
  }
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
    const actualPaths = new Set(actual.map((cluster) => cluster.pathSha256));
    checkpointActualObservationCount += actual.length;
    for (const cluster of actual) coveredActualKeys.add(`${cluster.pathSha256}:${cluster.startMs}`);
    const firstSeen = new Map();
    const counts = new Map();
    for (const cluster of prior) {
      if (!firstSeen.has(cluster.pathSha256)) firstSeen.set(cluster.pathSha256, cluster.startMs);
      counts.set(cluster.pathSha256, (counts.get(cluster.pathSha256) ?? 0) + 1);
    }
    const globalExposureSeconds = Math.max((checkpoint - training[0].startMs) / 1000, 1);
    const globalRate = prior.length / globalExposureSeconds;
    const forecasts = [...firstSeen.keys()].map((pathSha256) => {
      const exposureSeconds = Math.max((checkpoint - firstSeen.get(pathSha256)) / 1000, 1);
      const posteriorRate = (counts.get(pathSha256) + protocol.hazardPriorAlpha * globalRate) / (exposureSeconds + protocol.hazardPriorAlpha);
      const probability = 1 - Math.exp(-posteriorRate * protocol.forecastHorizonMs / 1000);
      return { pathSha256, probability, priorChangeCount: counts.get(pathSha256) };
    }).sort((left, right) => right.probability - left.probability || right.priorChangeCount - left.priorChangeCount || left.pathSha256.localeCompare(right.pathSha256));
    const alerts = forecasts.slice(0, protocol.topK);
    const trueAlerts = alerts.filter((alert) => actualPaths.has(alert.pathSha256));
    if (actual.length > 0) checkpointRecalls.push(trueAlerts.length / actualPaths.size);
    proactiveAlertCount += alerts.length;
    proactiveTrueAlertCount += trueAlerts.length;
    falseAlertCount += alerts.length - trueAlerts.length;
    for (const alert of trueAlerts) {
      const firstActual = actual.find((cluster) => cluster.pathSha256 === alert.pathSha256);
      leadTimes.push(firstActual.startMs - checkpoint);
    }
    for (const forecast of forecasts) brierScores.push((forecast.probability - (actualPaths.has(forecast.pathSha256) ? 1 : 0)) ** 2);
    checkpointResults.push({
      atMs: checkpoint,
      horizonEndMs: horizonEnd,
      priorChangeCount: prior.length,
      knownPathCount: forecasts.length,
      globalRatePerSecond: globalRate,
      alerts,
      actualPaths: [...actualPaths].sort(),
      trueAlertCount: trueAlerts.length,
    });
  }
  const checkpointSpanHours = checkpointTimes.length > 1 ? (checkpointTimes.at(-1) - checkpointTimes[0]) / 3600000 : 0;
  const report = {
    schemaVersion: '1.0.0-real-filesystem-forecasting-pilot-report',
    generatedAt: new Date().toISOString(),
    claim: 'NARROW_REAL_FILESYSTEM_PILOT_NOT_GENERAL_OPEN_WORLD_OR_WORLD_BEST_PROOF',
    protocolPath,
    protocolSha256: fileSha256(protocolPath),
    eventsPath,
    eventsSha256: fileSha256(eventsPath),
    observation: {
      rawEventCount: events.length,
      clusteredChangeCount: clusters.length,
      trainingChangeCount: training.length,
      testingChangeCount: testing.length,
      firstObservedAt: new Date(events[0].monotonicMs).toISOString(),
      lastObservedAt: new Date(events.at(-1).monotonicMs).toISOString(),
      contentRead: false,
    },
    metrics: {
      checkpointCount: checkpointTimes.length,
      checkpointsWithActualChanges: checkpointResults.filter((checkpoint) => checkpoint.actualPaths.length > 0).length,
      actualChangeCount: testing.length,
      checkpointActualObservationCount,
      coveredActualChangeCount: coveredActualKeys.size,
      proactiveAlertCount,
      proactiveTrueAlertCount,
      precisionAtK: proactiveAlertCount === 0 ? null : proactiveTrueAlertCount / proactiveAlertCount,
      recallAtK: mean(checkpointRecalls),
      falseAlertsPerHour: checkpointSpanHours === 0 ? null : falseAlertCount / checkpointSpanHours,
      meanLeadTimeMsForTrueAlerts: mean(leadTimes),
      meanBrierScoreAcrossKnownPaths: mean(brierScores),
      reactive: { reportedChanges: testing.length, meanLeadTimeMs: 0 },
      oracle: { precision: 1, recall: 1, deployable: false },
    },
    checkpoints: checkpointResults,
    evidenceLimits: protocol.evidenceLimits,
    completionAudit: {
      objective: '世界上最好的主动智能',
      status: 'NOT_ACHIEVED',
      verifiedScope: 'Actual project filesystem metadata forecasting under a frozen chronological protocol.',
      worldBestEstablished: false,
    },
  };
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, `${stable(report)}\n`);
  console.log(JSON.stringify({ status: 'PASS', output: outputPath, reportSha256: fileSha256(outputPath), metrics: report.metrics }, null, 2));
}

const options = parseArguments(process.argv.slice(2));
if (options.mode === 'collect') await collect(options);
else score(options);
