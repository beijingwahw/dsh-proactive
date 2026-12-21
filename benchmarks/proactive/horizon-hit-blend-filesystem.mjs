import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runWorld } from './mutable-filesystem.mjs';
import { coldStartInclusiveBrier, knownScopeBrier } from './horizon-hit-candidate.mjs';
import { forecastHorizonHitProductionBlend } from './horizon-hit-blend-candidate.mjs';

const scriptPath = fileURLToPath(import.meta.url);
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

function attachCandidate(world, protocol) {
  const horizonMs = protocol.time.forecastHorizonTicks * protocol.time.tickMs;
  const config = {
    clusterGapMs: protocol.policy.clusterGapMs,
    horizonMs,
    horizonHitPriorStrength: protocol.candidate.horizonHitPriorStrength,
    horizonHitWeight: protocol.candidate.horizonHitWeight,
    frequencyWeight: protocol.candidate.frequencyWeight,
    productionBlendWeight: protocol.candidate.productionBlendWeight,
    horizonHitFrequencyBlendWeight: protocol.candidate.horizonHitFrequencyBlendWeight,
  };
  const history = [];
  let observationIndex = 0;
  for (const checkpoint of world.checkpoints) {
    const atMs = checkpoint.tick * protocol.time.tickMs;
    while (observationIndex < world.observations.length && world.observations[observationIndex].observedAtMs <= atMs) {
      history.push(world.observations[observationIndex]);
      observationIndex += 1;
    }
    const forecasts = forecastHorizonHitProductionBlend(
      history,
      atMs,
      checkpoint.policies.proactive.forecasts,
      config,
    );
    const alerts = forecasts.slice(0, protocol.policy.topK).map(({ scope, probability }) => ({ scope, probability }));
    checkpoint.policies.candidate = {
      alerts,
      trueAlertCount: alerts.filter((alert) => checkpoint.actualScopes.includes(alert.scope)).length,
      forecasts: forecasts.map(({ scope, probability }) => ({ scope, probability })),
    };
  }
}

function scoreWorld(world, protocol) {
  const policies = ['candidate', 'proactive', 'frequency', 'noAlert', 'oracle'];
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

function pairedComparison(candidateWorlds, baselineWorlds, baselinePolicy, metric, seed, resamples) {
  const values = [];
  let missingPairCount = 0;
  for (let index = 0; index < candidateWorlds.length; index += 1) {
    const candidate = candidateWorlds[index].metrics.candidate[metric];
    const baseline = baselineWorlds[index].metrics[baselinePolicy][metric];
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

const options = optionsFrom(process.argv.slice(2));
const protocolPath = path.resolve(options.protocol);
const outputPath = path.resolve(options.out);
const repoRoot = path.resolve(options['repo-root'] ?? path.resolve(path.dirname(scriptPath), '../..'));
const protocol = JSON.parse(fs.readFileSync(protocolPath, 'utf8'));
if (protocol.schemaVersion !== '1.4.0-horizon-hit-production-blend-comparison') throw new Error('Unsupported protocol');
if (protocol.status !== 'FROZEN_FRESH_HOLDOUT_NOT_RUN') throw new Error('Protocol is not a frozen unrun holdout');
if (protocol.candidate.horizonHitWeight + protocol.candidate.frequencyWeight !== 1) throw new Error('Horizon-hit and frequency weights must sum to one');
if (protocol.candidate.productionBlendWeight + protocol.candidate.horizonHitFrequencyBlendWeight !== 1) throw new Error('Production blend weights must sum to one');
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
if (!deterministicReplay) throw new Error('Horizon-hit production blend replay was not deterministic');
const worlds = replayWorlds[0];
const policyNames = ['candidate', 'proactive', 'frequency', 'noAlert', 'oracle'];
const aggregate = {};
for (const policy of policyNames) {
  aggregate[policy] = {};
  for (const metric of protocol.metrics) {
    const values = worlds.map((world) => world.metrics[policy][metric]).filter((value) => value !== null);
    aggregate[policy][metric] = { mean: mean(values), values };
  }
}
const pairedComparisons = {};
for (const baseline of ['proactive', 'frequency']) {
  pairedComparisons[baseline] = {};
  for (const metric of ['precision', 'recallAtK', 'meanColdStartInclusiveBrierScore', 'falseAlertsPerHour']) {
    pairedComparisons[baseline][metric] = pairedComparison(
      worlds,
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
const report = {
  schemaVersion: '1.4.0-horizon-hit-production-blend-comparison-report',
  generatedAt: new Date().toISOString(),
  claim: 'CONTROLLED_HORIZON_HIT_PRODUCTION_BLEND_FRESH_HOLDOUT_NOT_NATURAL_DEPLOYMENT_OR_WORLD_BEST_PROOF',
  protocolPath,
  protocolSha256: fileSha256(protocolPath),
  codeHashes: Object.fromEntries([
    ['benchmarks/proactive/horizon-hit-blend-filesystem.mjs', scriptPath],
    ['benchmarks/proactive/horizon-hit-blend-candidate.mjs', path.join(path.dirname(scriptPath), 'horizon-hit-blend-candidate.mjs')],
    ['benchmarks/proactive/horizon-hit-candidate.mjs', path.join(path.dirname(scriptPath), 'horizon-hit-candidate.mjs')],
    ['benchmarks/proactive/mutable-filesystem.mjs', path.join(path.dirname(scriptPath), 'mutable-filesystem.mjs')],
    ['src/world-model.ts', path.join(repoRoot, 'src/world-model.ts')],
    ['src/scope-hazard.ts', path.join(repoRoot, 'src/scope-hazard.ts')],
    ['src/runtime/scope-hazard-policy.ts', path.join(repoRoot, 'src/runtime/scope-hazard-policy.ts')],
  ].map(([label, file]) => [label, fileSha256(file)])),
  replay: { deterministicReplay, replayCount: protocol.environment.replayCount },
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
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, `${stable(report)}\n`);
console.log(JSON.stringify({ status: 'PASS', outputPath, reportSha256: fileSha256(outputPath), deterministicReplay, superiority, candidate: aggregate.candidate, proactive: aggregate.proactive, frequency: aggregate.frequency }, null, 2));
