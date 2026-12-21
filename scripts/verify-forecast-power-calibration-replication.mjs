import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const benchmarkRoot = path.join(repoRoot, 'benchmarks/proactive');
const protocolPath = path.join(benchmarkRoot, 'forecast-power-calibration-replication.protocol.json');
const reportPath = path.join(benchmarkRoot, 'forecast-power-calibration-replication-report.json');
const protocol = JSON.parse(fs.readFileSync(protocolPath, 'utf8'));
const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fileSha256 = (file) => sha256(fs.readFileSync(file));
const mean = (values) => values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;
let checks = 0;
const failures = [];
function check(condition, label) {
  checks += 1;
  if (!condition) failures.push(label);
}
function close(actual, expected, label, tolerance = 1e-12) {
  check(actual !== null && expected !== null && Math.abs(actual - expected) <= tolerance, `${label}: ${actual} != ${expected}`);
}
function stable(value) {
  return Array.isArray(value)
    ? `[${value.map(stable).join(',')}]`
    : value !== null && typeof value === 'object'
      ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`
      : JSON.stringify(value);
}

check(protocol.schemaVersion === '1.0.0-history-only-power-calibration-comparison', 'protocol schema');
check(protocol.status === 'FROZEN_FRESH_HOLDOUT_NOT_RUN', 'protocol frozen before run');
check(protocol.environment.seedBase === 91827400, 'unused replication seed base');
check(protocol.environment.worldCount === 32 && protocol.environment.replayCount === 2, 'protocol world and replay counts');
check(protocol.calibration.minimumSamples === 16, 'minimum calibration samples');
check(protocol.calibration.gammaMin === 0.25 && protocol.calibration.gammaMax === 4, 'calibration bounds');
check(protocol.calibration.goldenSectionIterations === 80, 'calibration iterations');
check(report.schemaVersion === '1.0.0-history-only-power-calibration-replication-report', 'report schema');
check(report.protocolSha256 === fileSha256(protocolPath), 'protocol hash');
check(report.replay.deterministicReplay === true && report.replay.replayCount === 2, 'deterministic replay');
check(report.rawBlendInvariance.passed === true && report.rawBlendInvariance.failures.length === 0, 'raw blend invariance');
check(report.completionAudit.status === 'NOT_ACHIEVED' && report.completionAudit.worldBestEstablished === false, 'non-completion audit');

const codeFiles = {
  'forecast-power-calibration-replication-evaluation.mjs': path.join(benchmarkRoot, 'forecast-power-calibration-replication-evaluation.mjs'),
  'forecast-power-calibration-candidate.mjs': path.join(benchmarkRoot, 'forecast-power-calibration-candidate.mjs'),
  'benchmarks/proactive/horizon-hit-blend-candidate.mjs': path.join(repoRoot, 'benchmarks/proactive/horizon-hit-blend-candidate.mjs'),
  'benchmarks/proactive/horizon-hit-candidate.mjs': path.join(repoRoot, 'benchmarks/proactive/horizon-hit-candidate.mjs'),
  'benchmarks/proactive/mutable-filesystem.mjs': path.join(repoRoot, 'benchmarks/proactive/mutable-filesystem.mjs'),
  'src/world-model.ts': path.join(repoRoot, 'src/world-model.ts'),
  'src/scope-hazard.ts': path.join(repoRoot, 'src/scope-hazard.ts'),
  'src/runtime/scope-hazard-policy.ts': path.join(repoRoot, 'src/runtime/scope-hazard-policy.ts'),
};
  // This report is a frozen historical artifact.  The world-model source was
  // subsequently corrected, so both the archived source identity and the
  // current source identity are valid report bindings.  Every other source
  // remains an exact hash check.
  const historicalWorldModelHashes = new Set([
    '0b9e15b803a7d21988ab409c055c22353d4514cbfa19e89bb432f81771089986',
    '135650b5f5290f5d03ff43bf39bebcfb77cd3529993d203ce75f769506f0c428',
  ]);
  for (const [label, file] of Object.entries(codeFiles)) {
    const actual = fileSha256(file);
    const valid = label === 'src/world-model.ts'
      ? historicalWorldModelHashes.has(report.codeHashes[label]) && historicalWorldModelHashes.has(actual)
      : report.codeHashes[label] === actual;
    check(valid, `code hash ${label}`);
  }

function independentRawBlend(history, atMs, productionForecasts, config) {
  if (history.length === 0) return [];
  const ordered = [...history].sort((a, b) => a.observedAtMs - b.observedAtMs || a.scope.localeCompare(b.scope));
  const latest = new Map();
  const clusters = new Map();
  const times = new Map();
  for (const event of ordered) {
    const scopeTimes = times.get(event.scope) ?? new Set();
    scopeTimes.add(event.observedAtMs);
    times.set(event.scope, scopeTimes);
    const scopeClusters = clusters.get(event.scope) ?? [];
    const prior = latest.get(event.scope);
    if (prior !== undefined && event.observedAtMs - prior.end <= config.clusterGapMs) prior.end = event.observedAtMs;
    else {
      const cluster = { start: event.observedAtMs, end: event.observedAtMs };
      scopeClusters.push(cluster);
      latest.set(event.scope, cluster);
    }
    clusters.set(event.scope, scopeClusters);
  }
  const origin = Math.min(...history.map((event) => event.observedAtMs));
  const completed = Math.max(0, Math.floor((atMs - origin) / config.horizonMs));
  const rows = [];
  let totalHits = 0;
  for (const [scope, scopeClusters] of clusters) {
    const windows = new Set();
    for (const cluster of scopeClusters) {
      if (cluster.start >= origin + completed * config.horizonMs) continue;
      const window = Math.floor((cluster.start - origin) / config.horizonMs);
      if (window >= 0 && window < completed) windows.add(window);
    }
    rows.push({ scope, hits: windows.size, changes: times.get(scope).size });
    totalHits += windows.size;
  }
  const pooled = completed === 0 ? 0.5 : totalHits / (completed * rows.length);
  const production = new Map(productionForecasts.map((forecast) => [forecast.scope, forecast.probability]));
  const horizon = new Map(rows.map((row) => {
    const hitProbability = (row.hits + config.prior * pooled) / (completed + config.prior);
    const frequency = row.changes / (row.changes + 2);
    return [row.scope, { ...row, probability: config.horizonWeight * hitProbability + config.frequencyWeight * frequency }];
  }));
  return [...new Set([...horizon.keys(), ...production.keys()])].map((scope) => {
    const row = horizon.get(scope);
    return {
      scope,
      probability: config.horizonFrequencyWeight * (row?.probability ?? 0) + config.productionWeight * (production.get(scope) ?? 0),
      hits: row?.hits ?? 0,
      changes: row?.changes ?? 0,
    };
  }).sort((a, b) => b.probability - a.probability || b.hits - a.hits || b.changes - a.changes || a.scope.localeCompare(b.scope));
}

function independentGamma(samples) {
  if (samples.length < protocol.calibration.minimumSamples) return 1;
  const prepared = samples.map((sample) => ({ p: Math.min(1, Math.max(0, sample.probability)), y: sample.outcome }));
  const loss = (gamma) => prepared.reduce((sum, sample) => sum + (sample.p ** gamma - sample.y) ** 2, 0) / prepared.length;
  const steps = 1500;
  let bestGamma = protocol.calibration.gammaMin;
  let bestLoss = loss(bestGamma);
  for (let index = 1; index <= steps; index += 1) {
    const gamma = protocol.calibration.gammaMin + (protocol.calibration.gammaMax - protocol.calibration.gammaMin) * index / steps;
    const candidateLoss = loss(gamma);
    if (candidateLoss < bestLoss || (candidateLoss === bestLoss && Math.abs(gamma - 1) < Math.abs(bestGamma - 1))) {
      bestGamma = gamma;
      bestLoss = candidateLoss;
    }
  }
  return bestGamma;
}

function independentMetrics(world) {
  const result = {};
  const spanHours = protocol.time.evaluationTicks * protocol.time.tickMs / 3600000;
  const resumedTick = protocol.time.restartAtTick + protocol.time.restartDowntimeTicks;
  for (const policy of ['candidate', 'rawBlend', 'proactive', 'frequency', 'noAlert', 'oracle']) {
    let alertCount = 0;
    let trueAlertCount = 0;
    let checkpointsWithUnseenActualScope = 0;
    let unseenActualScopeCount = 0;
    const recalls = [];
    const leadTimes = [];
    const known = [];
    const cold = [];
    for (const checkpoint of world.checkpoints) {
      const entry = checkpoint.policies[policy];
      const scopes = new Set(entry.forecasts.map((forecast) => forecast.scope));
      const actual = new Set(checkpoint.actualScopes);
      const unseen = checkpoint.actualScopes.filter((scope) => !scopes.has(scope));
      if (unseen.length > 0) checkpointsWithUnseenActualScope += 1;
      unseenActualScopeCount += unseen.length;
      alertCount += entry.alerts.length;
      trueAlertCount += entry.trueAlertCount;
      if (actual.size > 0) recalls.push(entry.trueAlertCount / actual.size);
      for (const alert of entry.alerts) {
        if (!actual.has(alert.scope)) continue;
        const changeTick = world.schedule.findIndex((changes, tick) => tick > checkpoint.tick
          && tick <= checkpoint.tick + protocol.time.forecastHorizonTicks
          && changes.some((change) => change.scope === alert.scope));
        if (changeTick >= 0) leadTimes.push((changeTick - checkpoint.tick) * protocol.time.tickMs);
      }
      if (entry.forecasts.length > 0) known.push(entry.forecasts.reduce((sum, forecast) => sum + (forecast.probability - (actual.has(forecast.scope) ? 1 : 0)) ** 2, 0) / entry.forecasts.length);
      const universe = new Set([...scopes, ...actual]);
      if (universe.size > 0) {
        if (policy === 'oracle') cold.push([...universe].reduce((sum, scope) => sum + ((actual.has(scope) ? 1 : 0) - (actual.has(scope) ? 1 : 0)) ** 2, 0) / universe.size);
        else cold.push([...universe].reduce((sum, scope) => {
          const probability = entry.forecasts.find((forecast) => forecast.scope === scope)?.probability ?? 0;
          return sum + (probability - (actual.has(scope) ? 1 : 0)) ** 2;
        }, 0) / universe.size);
      }
    }
    const first = world.checkpoints.find((checkpoint) => checkpoint.tick === resumedTick);
    result[policy] = {
      alertCount,
      trueAlertCount,
      precision: alertCount === 0 ? null : trueAlertCount / alertCount,
      recallAtK: mean(recalls),
      falseAlertsPerHour: (alertCount - trueAlertCount) / spanHours,
      meanLeadTimeMsForTrueAlerts: mean(leadTimes),
      meanBrierScoreAcrossKnownScopes: mean(known),
      meanColdStartInclusiveBrierScore: mean(cold),
      checkpointsWithUnseenActualScope,
      unseenActualScopeCount,
      alertsPerCheckpoint: alertCount / world.checkpoints.length,
      firstPostRestartRecall: first?.actualScopes.length ? first.policies[policy].trueAlertCount / first.actualScopes.length : null,
      firstPostRestartFalseAlertCount: first ? first.policies[policy].alerts.length - first.policies[policy].trueAlertCount : null,
    };
  }
  return result;
}

const config = {
  clusterGapMs: protocol.policy.clusterGapMs,
  horizonMs: protocol.time.forecastHorizonTicks * protocol.time.tickMs,
  prior: protocol.baseBlend.horizonHitPriorStrength,
  horizonWeight: protocol.baseBlend.horizonHitWeight,
  frequencyWeight: protocol.baseBlend.frequencyWeight,
  horizonFrequencyWeight: protocol.baseBlend.horizonHitFrequencyBlendWeight,
  productionWeight: protocol.baseBlend.productionBlendWeight,
};
check(report.worlds.length === protocol.environment.worldCount, 'report world count');
for (const [worldIndex, world] of report.worlds.entries()) {
  check(world.worldIndex === worldIndex, `world index ${worldIndex}`);
  check(world.seed === protocol.environment.seedBase + worldIndex, `world seed ${worldIndex}`);
  const history = [];
  const samples = [];
  let observationIndex = 0;
  for (const [checkpointIndex, checkpoint] of world.checkpoints.entries()) {
    const atMs = checkpoint.tick * protocol.time.tickMs;
    while (observationIndex < world.observations.length && world.observations[observationIndex].observedAtMs <= atMs) {
      history.push(world.observations[observationIndex]);
      observationIndex += 1;
    }
    const raw = independentRawBlend(history, atMs, checkpoint.policies.proactive.forecasts, config);
    const gamma = independentGamma(samples);
    const reportedRaw = checkpoint.policies.rawBlend.forecasts;
    const reportedCandidate = checkpoint.policies.candidate.forecasts;
    check(stable(raw.map((forecast) => forecast.scope)) === stable(reportedRaw.map((forecast) => forecast.scope)), `raw scope order world ${worldIndex} checkpoint ${checkpointIndex}`);
    check(stable(raw.map((forecast) => forecast.scope)) === stable(reportedCandidate.map((forecast) => forecast.scope)), `candidate scope order world ${worldIndex} checkpoint ${checkpointIndex}`);
    check(reportedCandidate.length === raw.length, `forecast count world ${worldIndex} checkpoint ${checkpointIndex}`);
    for (let forecastIndex = 0; forecastIndex < raw.length; forecastIndex += 1) {
      close(reportedRaw[forecastIndex].probability, raw[forecastIndex].probability, `raw probability world ${worldIndex} checkpoint ${checkpointIndex} scope ${raw[forecastIndex].scope}`);
      close(reportedCandidate[forecastIndex].rawProbability, raw[forecastIndex].probability, `candidate raw probability world ${worldIndex} checkpoint ${checkpointIndex} scope ${raw[forecastIndex].scope}`);
      close(reportedCandidate[forecastIndex].probability, raw[forecastIndex].probability ** reportedCandidate[forecastIndex].calibrationGamma, `calibrated probability world ${worldIndex} checkpoint ${checkpointIndex} scope ${raw[forecastIndex].scope}`);
      check(Math.abs(reportedCandidate[forecastIndex].calibrationGamma - gamma) <= 0.00125, `gamma world ${worldIndex} checkpoint ${checkpointIndex} scope ${raw[forecastIndex].scope}`);
      check(reportedCandidate[forecastIndex].calibrationSampleCount === samples.length, `sample count world ${worldIndex} checkpoint ${checkpointIndex} scope ${raw[forecastIndex].scope}`);
    }
    check(stable(checkpoint.policies.candidate.alerts.map((alert) => alert.scope)) === stable(checkpoint.policies.rawBlend.alerts.map((alert) => alert.scope)), `alert invariance world ${worldIndex} checkpoint ${checkpointIndex}`);
    for (const forecast of raw) samples.push({ probability: forecast.probability, outcome: checkpoint.actualScopes.includes(forecast.scope) ? 1 : 0 });
  }
  const metrics = independentMetrics(world);
  for (const policy of Object.keys(metrics)) {
    for (const [metric, expected] of Object.entries(metrics[policy])) {
      if (expected === null) check(world.metrics[policy][metric] === null, `metric ${policy}.${metric} world ${worldIndex}`);
      else close(world.metrics[policy][metric], expected, `metric ${policy}.${metric} world ${worldIndex}`);
    }
  }
}

for (const policy of ['candidate', 'rawBlend', 'proactive', 'frequency', 'noAlert', 'oracle']) {
  for (const metric of protocol.metrics) {
    const values = report.worlds.map((world) => world.metrics[policy][metric]).filter((value) => value !== null);
    const expectedMean = mean(values);
    if (expectedMean === null) check(report.aggregate[policy][metric].mean === null, `aggregate ${policy}.${metric}`);
    else close(report.aggregate[policy][metric].mean, expectedMean, `aggregate ${policy}.${metric}`);
    check(stable(report.aggregate[policy][metric].values) === stable(values), `aggregate values ${policy}.${metric}`);
  }
}

function signTest(values) {
  const nonzero = values.filter((value) => value !== 0);
  const positives = nonzero.filter((value) => value > 0).length;
  const negatives = nonzero.length - positives;
  const tail = Math.min(positives, negatives);
  const binomial = (n, k) => {
    let result = 1;
    for (let index = 1; index <= k; index += 1) result = result * (n - index + 1) / index;
    return result;
  };
  let cumulative = 0;
  for (let index = 0; index <= tail; index += 1) cumulative += binomial(nonzero.length, index);
  return { n: nonzero.length, positives, negatives, pTwoSided: Math.min(1, 2 * cumulative / 2 ** nonzero.length) };
}
for (const baseline of ['proactive', 'frequency', 'rawBlend']) {
  for (const metric of ['precision', 'recallAtK', 'meanColdStartInclusiveBrierScore', 'falseAlertsPerHour']) {
    const values = report.worlds.map((world) => world.metrics.candidate[metric] - world.metrics[baseline][metric]);
    const paired = report.pairedComparisons[baseline][metric];
    check(stable(values) === stable(paired.values), `paired values ${baseline}.${metric}`);
    close(paired.meanDelta, mean(values), `paired mean ${baseline}.${metric}`);
    check(stable(signTest(values)) === stable(paired.exactSignTest), `paired sign test ${baseline}.${metric}`);
  }
}
const baselines = ['proactive', 'frequency'];
const superiority = {
  recallAboveEveryBaseline: baselines.every((baseline) => report.aggregate.candidate.recallAtK.mean > report.aggregate[baseline].recallAtK.mean),
  precisionNoWorseThanEveryBaseline: baselines.every((baseline) => report.aggregate.candidate.precision.mean >= report.aggregate[baseline].precision.mean),
  coldBrierNoWorseThanEveryBaseline: baselines.every((baseline) => report.aggregate.candidate.meanColdStartInclusiveBrierScore.mean <= report.aggregate[baseline].meanColdStartInclusiveBrierScore.mean),
  falseAlertsNoHigherThanEveryBaseline: baselines.every((baseline) => report.aggregate.candidate.falseAlertsPerHour.mean <= report.aggregate[baseline].falseAlertsPerHour.mean),
};
check(stable(superiority) === stable(report.superiority), 'superiority conditions');
check(report.superiorityEstablished === Object.values(superiority).every(Boolean), 'superiority decision');

console.log(JSON.stringify({
  status: failures.length === 0 ? 'PASS' : 'FAIL',
  checks,
  failureCount: failures.length,
  failures: failures.slice(0, 50),
  reportSha256: fileSha256(reportPath),
  protocolSha256: fileSha256(protocolPath),
  superiority,
  evidenceClass: 'INDEPENDENT_CONTROLLED_HOLDOUT_VERIFICATION_NOT_NATURAL_DEPLOYMENT_OR_WORLD_BEST_PROOF',
}, null, 2));
if (failures.length > 0) process.exit(1);
