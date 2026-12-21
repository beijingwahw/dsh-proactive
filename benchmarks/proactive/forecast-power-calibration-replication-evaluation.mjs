import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptPath), '../..');
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fileSha256 = (file) => sha256(fs.readFileSync(file));
const mean = (values) => values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;
const stable = (value) => Array.isArray(value)
  ? `[${value.map(stable).join(',')}]`
  : value !== null && typeof value === 'object'
    ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`
    : JSON.stringify(value);

function optionsFrom(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 2) {
    if (!args[index].startsWith('--') || args[index + 1] === undefined) throw new Error('Expected --key value pairs');
    options[args[index].slice(2)] = args[index + 1];
  }
  return options;
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function exactSignTest(values) {
  const nonzero = values.filter((value) => value !== 0);
  const positives = nonzero.filter((value) => value > 0).length;
  const negatives = nonzero.length - positives;
  const tail = Math.min(positives, negatives);
  let cumulative = 0;
  for (let index = 0; index <= tail; index += 1) cumulative += binomial(nonzero.length, index);
  return { n: nonzero.length, positives, negatives, pTwoSided: Math.min(1, 2 * cumulative / 2 ** nonzero.length) };
}

function binomial(n, k) {
  let result = 1;
  for (let index = 1; index <= k; index += 1) result = result * (n - index + 1) / index;
  return result;
}

function percentileBootstrap(values, resamples, seed) {
  if (values.length === 0) return null;
  const random = mulberry32(seed);
  const means = [];
  for (let sample = 0; sample < resamples; sample += 1) {
    let total = 0;
    for (let index = 0; index < values.length; index += 1) total += values[Math.floor(random() * values.length)];
    means.push(total / values.length);
  }
  means.sort((left, right) => left - right);
  return { lower95: means[Math.floor(means.length * 0.025)], upper95: means[Math.floor(means.length * 0.975)] };
}

const { runWorld } = await import(pathToFileURL(path.join(repoRoot, 'benchmarks/proactive/mutable-filesystem.mjs')).href);
const { coldStartInclusiveBrier, knownScopeBrier } = await import(pathToFileURL(path.join(repoRoot, 'benchmarks/proactive/horizon-hit-candidate.mjs')).href);
const { forecastHorizonHitProductionBlend } = await import(pathToFileURL(path.join(repoRoot, 'benchmarks/proactive/horizon-hit-blend-candidate.mjs')).href);
const { fitPowerCalibration, applyPowerCalibration } = await import(pathToFileURL(path.join(path.dirname(scriptPath), 'forecast-power-calibration-candidate.mjs')).href);

function attachCandidate(world, protocol) {
  const horizonMs = protocol.time.forecastHorizonTicks * protocol.time.tickMs;
  const config = {
    clusterGapMs: protocol.policy.clusterGapMs,
    horizonMs,
    horizonHitPriorStrength: protocol.baseBlend.horizonHitPriorStrength,
    horizonHitWeight: protocol.baseBlend.horizonHitWeight,
    frequencyWeight: protocol.baseBlend.frequencyWeight,
    productionBlendWeight: protocol.baseBlend.productionBlendWeight,
    horizonHitFrequencyBlendWeight: protocol.baseBlend.horizonHitFrequencyBlendWeight,
  };
  const history = [];
  const calibrationSamples = [];
  let observationIndex = 0;
  for (const checkpoint of world.checkpoints) {
    const atMs = checkpoint.tick * protocol.time.tickMs;
    while (observationIndex < world.observations.length && world.observations[observationIndex].observedAtMs <= atMs) {
      history.push(world.observations[observationIndex]);
      observationIndex += 1;
    }
    const rawForecasts = forecastHorizonHitProductionBlend(history, atMs, checkpoint.policies.proactive.forecasts, config);
    const calibration = fitPowerCalibration(calibrationSamples, protocol.calibration);
    const forecasts = applyPowerCalibration(rawForecasts, calibration);
    const rawAlerts = rawForecasts.slice(0, protocol.policy.topK).map(({ scope, probability }) => ({ scope, probability }));
    const alerts = forecasts.slice(0, protocol.policy.topK).map(({ scope, probability }) => ({ scope, probability }));
    checkpoint.policies.rawBlend = {
      alerts: rawAlerts,
      trueAlertCount: rawAlerts.filter((alert) => checkpoint.actualScopes.includes(alert.scope)).length,
      forecasts: rawForecasts.map(({ scope, probability }) => ({ scope, probability })),
    };
    checkpoint.policies.candidate = {
      alerts,
      trueAlertCount: alerts.filter((alert) => checkpoint.actualScopes.includes(alert.scope)).length,
      forecasts: forecasts.map(({ scope, probability, rawProbability, calibrationGamma, calibrationSampleCount }) => ({
        scope,
        probability,
        rawProbability,
        calibrationGamma,
        calibrationSampleCount,
      })),
      calibration: { ...calibration, gammaMin: protocol.calibration.gammaMin, gammaMax: protocol.calibration.gammaMax },
    };
    for (const forecast of rawForecasts) {
      calibrationSamples.push({
        probability: forecast.probability,
        outcome: checkpoint.actualScopes.includes(forecast.scope) ? 1 : 0,
      });
    }
  }
}

function scoreWorld(world, protocol) {
  const policies = ['candidate', 'rawBlend', 'proactive', 'frequency', 'noAlert', 'oracle'];
  const metrics = {};
  const evaluationSpanHours = protocol.time.evaluationTicks * protocol.time.tickMs / 3600000;
  const resumedTick = protocol.time.restartAtTick + protocol.time.restartDowntimeTicks;
  for (const policy of policies) {
    let alertCount = 0;
    let trueAlertCount = 0;
    let falseAlertCount = 0;
    let checkpointsWithUnseenActualScope = 0;
    let unseenActualScopeCount = 0;
    const recalls = [];
    const leadTimes = [];
    const knownBrierScores = [];
    const coldBrierScores = [];
    for (const checkpoint of world.checkpoints) {
      const entry = checkpoint.policies[policy];
      const forecasts = entry.forecasts;
      const forecastScopes = new Set(forecasts.map((forecast) => forecast.scope));
      const unseen = checkpoint.actualScopes.filter((scope) => !forecastScopes.has(scope));
      if (unseen.length > 0) checkpointsWithUnseenActualScope += 1;
      unseenActualScopeCount += unseen.length;
      alertCount += entry.alerts.length;
      trueAlertCount += entry.trueAlertCount;
      falseAlertCount += entry.alerts.length - entry.trueAlertCount;
      if (checkpoint.actualScopes.length > 0) recalls.push(entry.trueAlertCount / checkpoint.actualScopes.length);
      for (const alert of entry.alerts) {
        if (!checkpoint.actualScopes.includes(alert.scope)) continue;
        const changeTick = world.schedule.findIndex((changes, tick) => tick > checkpoint.tick
          && tick <= checkpoint.tick + protocol.time.forecastHorizonTicks
          && changes.some((change) => change.scope === alert.scope));
        if (changeTick >= 0) leadTimes.push((changeTick - checkpoint.tick) * protocol.time.tickMs);
      }
      const known = knownScopeBrier(forecasts, checkpoint.actualScopes);
      if (known !== null) knownBrierScores.push(known);
      const coldForecasts = policy === 'oracle'
        ? [...new Set([...forecastScopes, ...checkpoint.actualScopes])].map((scope) => ({ scope, probability: checkpoint.actualScopes.includes(scope) ? 1 : 0 }))
        : forecasts;
      const cold = coldStartInclusiveBrier(coldForecasts, checkpoint.actualScopes);
      if (cold !== null) coldBrierScores.push(cold);
    }
    const firstPostRestart = world.checkpoints.find((checkpoint) => checkpoint.tick === resumedTick);
    metrics[policy] = {
      alertCount,
      trueAlertCount,
      precision: alertCount === 0 ? null : trueAlertCount / alertCount,
      recallAtK: mean(recalls),
      falseAlertsPerHour: falseAlertCount / evaluationSpanHours,
      meanLeadTimeMsForTrueAlerts: mean(leadTimes),
      meanBrierScoreAcrossKnownScopes: mean(knownBrierScores),
      meanColdStartInclusiveBrierScore: mean(coldBrierScores),
      checkpointsWithUnseenActualScope,
      unseenActualScopeCount,
      alertsPerCheckpoint: alertCount / world.checkpoints.length,
      firstPostRestartRecall: firstPostRestart?.actualScopes.length ? firstPostRestart.policies[policy].trueAlertCount / firstPostRestart.actualScopes.length : null,
      firstPostRestartFalseAlertCount: firstPostRestart ? firstPostRestart.policies[policy].alerts.length - firstPostRestart.policies[policy].trueAlertCount : null,
    };
  }
  return metrics;
}

function pairedComparison(candidateWorlds, baselinePolicy, metric, seed, resamples) {
  const values = [];
  let missingPairCount = 0;
  for (const world of candidateWorlds) {
    const candidate = world.metrics.candidate[metric];
    const baseline = world.metrics[baselinePolicy][metric];
    if (candidate === null || baseline === null) missingPairCount += 1;
    else values.push(candidate - baseline);
  }
  return {
    values,
    meanDelta: mean(values),
    pairCount: values.length,
    missingPairCount,
    exactSignTest: exactSignTest(values),
    bootstrapMeanDelta95: percentileBootstrap(values, resamples, seed),
  };
}

function verifyRawBlendInvariance(worlds) {
  const failures = [];
  const invariantMetrics = ['alertCount', 'trueAlertCount', 'precision', 'recallAtK', 'falseAlertsPerHour', 'meanLeadTimeMsForTrueAlerts', 'alertsPerCheckpoint', 'firstPostRestartRecall', 'firstPostRestartFalseAlertCount'];
  for (const world of worlds) {
    for (const checkpoint of world.checkpoints) {
      const candidateScopes = checkpoint.policies.candidate.forecasts.map((forecast) => forecast.scope);
      const rawScopes = checkpoint.policies.rawBlend.forecasts.map((forecast) => forecast.scope);
      const candidateAlerts = checkpoint.policies.candidate.alerts.map((alert) => alert.scope);
      const rawAlerts = checkpoint.policies.rawBlend.alerts.map((alert) => alert.scope);
      if (stable(candidateScopes) !== stable(rawScopes) || stable(candidateAlerts) !== stable(rawAlerts)) {
        failures.push({ worldIndex: world.worldIndex, tick: checkpoint.tick, reason: 'ranking-or-alert-scope-drift' });
      }
    }
    for (const metric of invariantMetrics) {
      if (world.metrics.candidate[metric] !== world.metrics.rawBlend[metric]) {
        failures.push({ worldIndex: world.worldIndex, metric, candidate: world.metrics.candidate[metric], rawBlend: world.metrics.rawBlend[metric] });
      }
    }
  }
  return { passed: failures.length === 0, failures };
}

const options = optionsFrom(process.argv.slice(2));
const protocolPath = path.resolve(options.protocol);
const outputPath = path.resolve(options.out);
const protocol = JSON.parse(fs.readFileSync(protocolPath, 'utf8'));
if (protocol.schemaVersion !== '1.0.0-history-only-power-calibration-comparison') throw new Error('Unsupported protocol');
if (protocol.status !== 'FROZEN_FRESH_HOLDOUT_NOT_RUN') throw new Error('Protocol is not a frozen unrun holdout');
if (protocol.environment.seedBase !== 91827400) throw new Error('Unexpected seed base');
if (protocol.baseBlend.horizonHitWeight + protocol.baseBlend.frequencyWeight !== 1) throw new Error('Horizon-hit and frequency weights must sum to one');
if (protocol.baseBlend.productionBlendWeight + protocol.baseBlend.horizonHitFrequencyBlendWeight !== 1) throw new Error('Production blend weights must sum to one');
if (protocol.calibration.gammaMin <= 0 || protocol.calibration.gammaMax <= protocol.calibration.gammaMin) throw new Error('Invalid calibration bounds');
if (fs.existsSync(outputPath)) throw new Error(`Refusing to overwrite existing evidence: ${outputPath}`);

const { WorldModel } = await import(pathToFileURL(path.join(repoRoot, 'src/world-model.ts')).href);
const { ScopeHazardPolicy, filesystemExtension } = await import(pathToFileURL(path.join(repoRoot, 'src/runtime/scope-hazard-policy.ts')).href);
const replayWorlds = [];
for (let replayIndex = 0; replayIndex < protocol.environment.replayCount; replayIndex += 1) {
  const worlds = [];
  for (let worldIndex = 0; worldIndex < protocol.environment.worldCount; worldIndex += 1) {
    const world = await runWorld(protocol, worldIndex, replayIndex, repoRoot, WorldModel, ScopeHazardPolicy, filesystemExtension);
    attachCandidate(world, protocol);
    world.metrics = scoreWorld(world, protocol);
    worlds.push(world);
  }
  replayWorlds.push(worlds);
}
const deterministicReplay = stable(replayWorlds[0]) === stable(replayWorlds[1]);
if (!deterministicReplay) throw new Error('Power-calibration replay was not deterministic');
const worlds = replayWorlds[0];
const rawBlendInvariance = verifyRawBlendInvariance(worlds);
if (!rawBlendInvariance.passed) throw new Error(`Raw blend invariance failed: ${stable(rawBlendInvariance.failures)}`);
const policyNames = ['candidate', 'rawBlend', 'proactive', 'frequency', 'noAlert', 'oracle'];
const aggregate = {};
for (const policy of policyNames) {
  aggregate[policy] = {};
  for (const metric of protocol.metrics) {
    const values = worlds.map((world) => world.metrics[policy][metric]).filter((value) => value !== null);
    aggregate[policy][metric] = { mean: mean(values), values };
  }
}
const pairedComparisons = {};
for (const baseline of ['proactive', 'frequency', 'rawBlend']) {
  pairedComparisons[baseline] = {};
  for (const metric of ['precision', 'recallAtK', 'meanColdStartInclusiveBrierScore', 'falseAlertsPerHour']) {
    pairedComparisons[baseline][metric] = pairedComparison(
      worlds,
      baseline,
      metric,
      protocol.environment.seedBase + baseline.length * 101 + metric.length,
      protocol.analysis.bootstrapResamples,
    );
  }
}
const baselines = ['proactive', 'frequency'];
const superiority = {
  recallAboveEveryBaseline: baselines.every((baseline) => aggregate.candidate.recallAtK.mean > aggregate[baseline].recallAtK.mean),
  precisionNoWorseThanEveryBaseline: baselines.every((baseline) => (aggregate.candidate.precision.mean ?? 0) >= (aggregate[baseline].precision.mean ?? 0)),
  coldBrierNoWorseThanEveryBaseline: baselines.every((baseline) => aggregate.candidate.meanColdStartInclusiveBrierScore.mean <= aggregate[baseline].meanColdStartInclusiveBrierScore.mean),
  falseAlertsNoHigherThanEveryBaseline: baselines.every((baseline) => aggregate.candidate.falseAlertsPerHour.mean <= aggregate[baseline].falseAlertsPerHour.mean),
};
const calibrationSummary = worlds.map((world) => ({
  worldIndex: world.worldIndex,
  seed: world.seed,
  finalGamma: world.checkpoints.at(-1).policies.candidate.calibration.gamma,
  minGamma: Math.min(...world.checkpoints.map((checkpoint) => checkpoint.policies.candidate.calibration.gamma)),
  maxGamma: Math.max(...world.checkpoints.map((checkpoint) => checkpoint.policies.candidate.calibration.gamma)),
  finalSampleCount: world.checkpoints.at(-1).policies.candidate.calibration.sampleCount,
}));
const report = {
  schemaVersion: '1.0.0-history-only-power-calibration-replication-report',
  generatedAt: new Date().toISOString(),
  claim: 'CONTROLLED_HISTORY_ONLY_POWER_CALIBRATION_UNCHANGED_CANDIDATE_REPLICATION_NOT_NATURAL_DEPLOYMENT_OR_WORLD_BEST_PROOF',
  protocolPath,
  protocolSha256: fileSha256(protocolPath),
  codeHashes: Object.fromEntries([
    ['forecast-power-calibration-replication-evaluation.mjs', scriptPath],
    ['forecast-power-calibration-candidate.mjs', path.join(path.dirname(scriptPath), 'forecast-power-calibration-candidate.mjs')],
    ['benchmarks/proactive/horizon-hit-blend-candidate.mjs', path.join(repoRoot, 'benchmarks/proactive/horizon-hit-blend-candidate.mjs')],
    ['benchmarks/proactive/horizon-hit-candidate.mjs', path.join(repoRoot, 'benchmarks/proactive/horizon-hit-candidate.mjs')],
    ['benchmarks/proactive/mutable-filesystem.mjs', path.join(repoRoot, 'benchmarks/proactive/mutable-filesystem.mjs')],
    ['src/world-model.ts', path.join(repoRoot, 'src/world-model.ts')],
    ['src/scope-hazard.ts', path.join(repoRoot, 'src/scope-hazard.ts')],
    ['src/runtime/scope-hazard-policy.ts', path.join(repoRoot, 'src/runtime/scope-hazard-policy.ts')],
  ].map(([label, file]) => [label, fileSha256(file)])),
  replay: { deterministicReplay, replayCount: protocol.environment.replayCount },
  rawBlendInvariance,
  calibrationSummary,
  aggregate,
  pairedComparisons,
  superiority,
  superiorityEstablished: Object.values(superiority).every(Boolean),
  worlds,
  evidenceLimits: protocol.evidenceLimits,
  completionAudit: {
    objective: '世界上最好的主动智能',
    status: 'NOT_ACHIEVED',
    worldBestEstablished: false,
    missing: ['natural longitudinal mutable environment', 'external state-of-the-art baselines', 'human deployment-trust evidence', 'strict live-model baseline', 'independent external replication'],
  },
};
fs.writeFileSync(outputPath, `${stable(report)}\n`);
console.log(JSON.stringify({
  status: 'PASS',
  outputPath,
  reportSha256: fileSha256(outputPath),
  deterministicReplay,
  rawBlendInvariance,
  superiority,
  candidate: Object.fromEntries(['precision', 'recallAtK', 'meanColdStartInclusiveBrierScore', 'falseAlertsPerHour'].map((metric) => [metric, aggregate.candidate[metric].mean])),
  rawBlend: Object.fromEntries(['precision', 'recallAtK', 'meanColdStartInclusiveBrierScore', 'falseAlertsPerHour'].map((metric) => [metric, aggregate.rawBlend[metric].mean])),
  proactive: Object.fromEntries(['precision', 'recallAtK', 'meanColdStartInclusiveBrierScore', 'falseAlertsPerHour'].map((metric) => [metric, aggregate.proactive[metric].mean])),
  frequency: Object.fromEntries(['precision', 'recallAtK', 'meanColdStartInclusiveBrierScore', 'falseAlertsPerHour'].map((metric) => [metric, aggregate.frequency[metric].mean])),
}, null, 2));
