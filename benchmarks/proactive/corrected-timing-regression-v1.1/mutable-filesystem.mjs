import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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
  return {
    lower95: means[Math.floor(means.length * 0.025)],
    upper95: means[Math.floor(means.length * 0.975)],
  };
}

export function buildSchedule(protocol, seed) {
  const random = mulberry32(seed);
  const totalTicks = protocol.time.warmupTicks + protocol.time.evaluationTicks;
  const schedule = Array.from({ length: totalTicks + 1 }, () => []);
  let fileCounter = 0;
  for (let tick = 0; tick < totalTicks; tick += 1) {
    const forced = tick < protocol.time.warmupTicks || tick === 4 || tick === 7 || tick === 10;
    const count = protocol.environment.schedule === 'periodic'
      ? 0
      : forced ? 1 + Math.floor(random() * 2) : Math.floor(random() * 3);
    for (let index = 0; index < count; index += 1) {
      const scope = protocol.environment.scopes[Math.floor(random() * protocol.environment.scopes.length)];
      schedule[tick].push({ changeTick: tick, scope, fileId: `f_${fileCounter++}`, size: 1 + (fileCounter % 7) });
    }
    if (protocol.environment.schedule === 'periodic' && tick > 0) {
      for (const [index, scope] of protocol.environment.scopes.entries()) {
        const basePeriod = protocol.environment.periods[index % protocol.environment.periods.length];
        const period = basePeriod + ((seed >>> (index * 3)) % 3);
        const phase = (seed + index * 3) % period;
        if ((tick + phase) % period !== 0) continue;
        schedule[tick].push({ changeTick: tick, scope, fileId: `f_${fileCounter++}`, size: 1 + (fileCounter % 7) });
      }
    }
  }
  return schedule;
}

function scopeFromFile(name, filesystemExtension) {
  const extension = filesystemExtension(name);
  return extension !== null && !['.tmp', '.swp'].includes(extension) ? extension : null;
}

function scanWorld(root, filesystemExtension) {
  const files = new Map();
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const scope = scopeFromFile(entry.name, filesystemExtension);
    if (scope === null) continue;
    const absolute = path.join(root, entry.name);
    const stat = fs.statSync(absolute);
    files.set(entry.name, { scope, size: stat.size, pathSha256: sha256(entry.name) });
  }
  return files;
}

function applySchedule(root, changes, tick, fileTicks) {
  for (const change of changes) {
    const name = `${change.fileId}${change.scope}`;
    fs.writeFileSync(path.join(root, name), 'x'.repeat(change.size));
    fileTicks.set(name, tick);
  }
}

function baselineForecast(policy, history, atMs, horizonMs, knownScopes) {
  const counts = new Map();
  const lastSeen = new Map();
  for (const event of history) {
    counts.set(event.scope, (counts.get(event.scope) ?? 0) + 1);
    lastSeen.set(event.scope, event.observedAtMs);
  }
  const firstSeen = history.length === 0 ? atMs : Math.min(...history.map((event) => event.observedAtMs));
  const globalRate = history.length / Math.max((atMs - firstSeen) / 1000, 1);
  const forecasts = knownScopes.map((scope) => {
    const count = counts.get(scope) ?? 0;
    const last = lastSeen.get(scope);
    let probability;
    if (policy === 'frequency') probability = count / (count + 2);
    else if (policy === 'recency') probability = last === undefined ? 0 : Math.exp(-(atMs - last) / horizonMs);
    else probability = 1 - Math.exp(-globalRate * horizonMs / 1000);
    return { scope, probability, priorChangeCount: count, lastObservedAt: last ?? null };
  });
  forecasts.sort((left, right) => {
    if (policy === 'recency') return (right.lastObservedAt ?? -1) - (left.lastObservedAt ?? -1) || right.probability - left.probability || left.scope.localeCompare(right.scope);
    if (policy === 'globalRate') return right.probability - left.probability || left.scope.localeCompare(right.scope);
    return right.probability - left.probability || right.priorChangeCount - left.priorChangeCount || left.scope.localeCompare(right.scope);
  });
  return forecasts;
}

function scoreWorld(checkpoints, protocol, schedule) {
  const predictivePolicies = ['proactive', 'frequency', 'recency', 'globalRate', 'noAlert', 'oracle'];
  const metrics = {};
  const evaluationSpanHours = protocol.time.evaluationTicks * protocol.time.tickMs / 3600000;
  for (const policy of predictivePolicies) {
    let alertCount = 0;
    let trueAlertCount = 0;
    let falseAlertCount = 0;
    const recalls = [];
    const leadTimes = [];
    const brierScores = [];
    for (const checkpoint of checkpoints) {
      const result = checkpoint.policies[policy];
      alertCount += result.alerts.length;
      trueAlertCount += result.trueAlertCount;
      falseAlertCount += result.alerts.length - result.trueAlertCount;
      if (checkpoint.actualScopes.length > 0) recalls.push(result.trueAlertCount / checkpoint.actualScopes.length);
      for (const alert of result.alerts) {
        if (!checkpoint.actualScopes.includes(alert.scope)) continue;
        const changeTick = schedule.findIndex((changes, tick) => tick > checkpoint.tick && tick <= checkpoint.tick + protocol.time.forecastHorizonTicks && changes.some((change) => change.scope === alert.scope));
        if (changeTick >= 0) leadTimes.push((changeTick - checkpoint.tick) * protocol.time.tickMs);
      }
      for (const forecast of result.forecasts) brierScores.push((forecast.probability - (checkpoint.actualScopes.includes(forecast.scope) ? 1 : 0)) ** 2);
    }
    const firstPostRestart = checkpoints.find((checkpoint) => checkpoint.tick === protocol.time.restartAtTick + protocol.time.restartDowntimeTicks);
    metrics[policy] = {
      alertCount,
      trueAlertCount,
      precision: alertCount === 0 ? null : trueAlertCount / alertCount,
      recallAtK: mean(recalls),
      falseAlertsPerHour: falseAlertCount / evaluationSpanHours,
      meanLeadTimeMsForTrueAlerts: mean(leadTimes),
      meanBrierScoreAcrossKnownScopes: mean(brierScores),
      alertsPerCheckpoint: alertCount / checkpoints.length,
      firstPostRestartRecall: firstPostRestart?.actualScopes.length ? firstPostRestart.policies[policy].trueAlertCount / firstPostRestart.actualScopes.length : null,
      firstPostRestartFalseAlertCount: firstPostRestart ? firstPostRestart.policies[policy].alerts.length - firstPostRestart.policies[policy].trueAlertCount : null,
    };
  }
  metrics.reactive = {
    reportedChangeCount: checkpoints.reduce((sum, checkpoint) => sum + checkpoint.observedScopes.length, 0),
    meanLeadTimeMs: 0,
    deployableForecast: false,
  };
  return metrics;
}

export async function runWorld(protocol, worldIndex, replayIndex, repoRoot, WorldModel, ScopeHazardPolicy, filesystemExtension) {
  const seed = protocol.environment.seedBase + worldIndex;
  const schedule = buildSchedule(protocol, seed);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `dsh-mutable-world-${worldIndex}-${replayIndex}-`));
  try {
    for (const scope of protocol.environment.scopes) fs.writeFileSync(path.join(root, `initial${scope}`), 'x');
    const fileTicks = new Map();
    let previous = scanWorld(root, filesystemExtension);
    applySchedule(root, schedule[0], 0, fileTicks);
    const worldModel = new WorldModel();
    let clockMs = 0;
    let policy = new ScopeHazardPolicy(worldModel, {
      model: {
        clusterGapMs: protocol.policy.clusterGapMs,
        forecastHorizonMs: protocol.time.forecastHorizonTicks * protocol.time.tickMs,
        topK: protocol.policy.topK,
        hazardPriorAlpha: protocol.policy.hazardPriorAlpha,
        periodicForecastEnabled: protocol.policy.periodicForecastEnabled ?? false,
        periodicMinIntervals: protocol.policy.periodicMinIntervals ?? 5,
        periodicToleranceMs: protocol.policy.periodicToleranceMs ?? 1000,
      },
      minProbability: protocol.policy.minProbability,
      minPriorChanges: protocol.policy.minPriorChanges,
      maxScopeAgeMs: protocol.policy.maxScopeAgeMs,
      cooldownMs: protocol.policy.cooldownMs,
      maxInsightsPerTick: protocol.policy.maxInsightsPerTick,
    }, () => clockMs);
    policy.attach();
    let lastObservedTick = 0;
    let restartSnapshot = null;
    let restartForecast = null;
    let persistence = null;
    const history = [];
    const checkpoints = [];
    const observations = [];
    const totalTicks = protocol.time.warmupTicks + protocol.time.evaluationTicks;
    for (let tick = 1; tick <= totalTicks; tick += 1) {
      clockMs = tick * protocol.time.tickMs;
      if (tick === protocol.time.restartAtTick) {
        restartSnapshot = worldModel.serialize();
        restartForecast = worldModel.forecastScopeChanges(clockMs);
        applySchedule(root, schedule[tick], tick, fileTicks);
        continue;
      }
      if (tick > protocol.time.restartAtTick && tick < protocol.time.restartAtTick + protocol.time.restartDowntimeTicks) {
        applySchedule(root, schedule[tick], tick, fileTicks);
        continue;
      }
      if (tick === protocol.time.restartAtTick + protocol.time.restartDowntimeTicks) {
        const restored = new WorldModel();
        restored.deserialize(restartSnapshot);
        worldModel.deserialize(restored.serialize());
        policy = new ScopeHazardPolicy(worldModel, {
          model: {
            clusterGapMs: protocol.policy.clusterGapMs,
            forecastHorizonMs: protocol.time.forecastHorizonTicks * protocol.time.tickMs,
            topK: protocol.policy.topK,
            hazardPriorAlpha: protocol.policy.hazardPriorAlpha,
            periodicForecastEnabled: protocol.policy.periodicForecastEnabled ?? false,
            periodicMinIntervals: protocol.policy.periodicMinIntervals ?? 5,
            periodicToleranceMs: protocol.policy.periodicToleranceMs ?? 1000,
          },
          minProbability: protocol.policy.minProbability,
          minPriorChanges: protocol.policy.minPriorChanges,
          maxScopeAgeMs: protocol.policy.maxScopeAgeMs,
          cooldownMs: protocol.policy.cooldownMs,
          maxInsightsPerTick: protocol.policy.maxInsightsPerTick,
        }, () => clockMs);
        policy.reattach();
        persistence = {
          snapshotRoundTripEqual: stable(restartSnapshot) === stable(worldModel.serialize()),
          forecastRoundTripEqual: stable(restartForecast) === stable(worldModel.forecastScopeChanges(protocol.time.restartAtTick * protocol.time.tickMs)),
        };
      }
      applySchedule(root, schedule[tick], tick, fileTicks);
      const current = scanWorld(root, filesystemExtension);
      const changed = [];
      for (const [name, metadata] of current) {
        const prior = previous.get(name);
        if (prior === undefined || prior.size !== metadata.size) changed.push({ ...metadata, name, changeTick: fileTicks.get(name) ?? lastObservedTick + 1 });
      }
      previous = current;
      if (changed.length > 0) {
        policy.ingest({ source: 'fs:mutable-world', receivedAt: clockMs, payload: { files: changed.map((change) => change.name) } });
        const observedScopes = new Set();
        for (const change of changed) {
          const event = { tick, changeTick: change.changeTick, observedAtMs: clockMs, scope: change.scope, pathSha256: change.pathSha256, size: change.size };
          observations.push(event);
          if (!observedScopes.has(change.scope)) {
            history.push(event);
            observedScopes.add(change.scope);
          }
        }
      }
      lastObservedTick = tick;
      if (tick < protocol.time.warmupTicks) {
        continue;
      }
      const horizonEndTick = tick + protocol.time.forecastHorizonTicks;
      const actualScopes = [...new Set(schedule.slice(tick + 1, horizonEndTick + 1).flat().map((change) => change.scope))].sort();
      const knownScopes = [...new Set(history.map((event) => event.scope))].sort();
      const prediction = worldModel.forecastScopeChanges(clockMs);
      const advice = policy.advise();
      const forecastByScope = new Map(prediction.forecasts.map((forecast) => [forecast.scope, forecast]));
      const proactiveAlerts = advice.map((insight) => ({ scope: insight.taskType, probability: forecastByScope.get(insight.taskType)?.probability ?? insight.severity }));
      const policies = {};
      policies.proactive = {
        alerts: proactiveAlerts,
        trueAlertCount: proactiveAlerts.filter((alert) => actualScopes.includes(alert.scope)).length,
        forecasts: prediction.forecasts.map(({ scope, probability }) => ({ scope, probability })),
      };
      for (const baseline of ['frequency', 'recency', 'globalRate']) {
        const forecasts = baselineForecast(baseline, history, clockMs, protocol.time.forecastHorizonTicks * protocol.time.tickMs, knownScopes);
        const alerts = forecasts.slice(0, protocol.policy.topK).map(({ scope, probability }) => ({ scope, probability }));
        policies[baseline] = { alerts, trueAlertCount: alerts.filter((alert) => actualScopes.includes(alert.scope)).length, forecasts: forecasts.map(({ scope, probability }) => ({ scope, probability })) };
      }
      policies.noAlert = { alerts: [], trueAlertCount: 0, forecasts: knownScopes.map((scope) => ({ scope, probability: 0 })) };
      policies.oracle = {
        alerts: actualScopes.slice(0, protocol.policy.topK).map((scope) => ({ scope, probability: 1 })),
        trueAlertCount: Math.min(actualScopes.length, protocol.policy.topK),
        forecasts: knownScopes.map((scope) => ({ scope, probability: actualScopes.includes(scope) ? 1 : 0 })),
        deployable: false,
      };
      checkpoints.push({ tick, actualScopes, observedScopes: [...new Set(changed.map((change) => change.scope))].sort(), policies });
    }
    return {
      worldIndex,
      seed,
      schedule,
      observations,
      checkpoints,
      persistence,
      metrics: scoreWorld(checkpoints, protocol, schedule),
    };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
const options = optionsFrom(process.argv.slice(2));
const protocolPath = path.resolve(options.protocol);
const outputPath = path.resolve(options.out);
const repoRoot = path.resolve(options['repo-root'] ?? path.resolve(path.dirname(scriptPath), '../../..'));
const protocol = JSON.parse(fs.readFileSync(protocolPath, 'utf8'));
if (protocol.schemaVersion !== '1.1.0-controlled-mutable-filesystem-comparison') throw new Error('Unsupported protocol');
if (fs.existsSync(outputPath)) throw new Error(`Refusing to overwrite existing evidence: ${outputPath}`);
const { WorldModel } = await import(pathToFileURL(path.join(repoRoot, 'src/world-model.ts')).href);
const { ScopeHazardPolicy, filesystemExtension } = await import(pathToFileURL(path.join(repoRoot, 'src/runtime/scope-hazard-policy.ts')).href);
const replayWorlds = [];
for (let replayIndex = 0; replayIndex < protocol.environment.replayCount; replayIndex += 1) {
  const worlds = [];
  for (let worldIndex = 0; worldIndex < protocol.environment.worldCount; worldIndex += 1) {
    worlds.push(await runWorld(protocol, worldIndex, replayIndex, repoRoot, WorldModel, ScopeHazardPolicy, filesystemExtension));
  }
  replayWorlds.push(worlds);
}
const deterministicReplay = stable(replayWorlds[0]) === stable(replayWorlds[1]);
if (!deterministicReplay) throw new Error('Mutable-world replay was not deterministic');
const worlds = replayWorlds[0];
const policyNames = ['proactive', 'frequency', 'recency', 'globalRate', 'noAlert', 'oracle'];
const aggregate = {};
for (const policy of policyNames) {
  aggregate[policy] = {};
  for (const metric of protocol.metrics) {
    const values = worlds.map((world) => world.metrics[policy][metric]).filter((value) => value !== null);
    aggregate[policy][metric] = { mean: mean(values), values };
  }
}
const pairedComparisons = {};
for (const baseline of ['frequency', 'recency', 'globalRate', 'noAlert']) {
  const comparison = {};
  for (const metric of ['precision', 'recallAtK', 'meanBrierScoreAcrossKnownScopes', 'falseAlertsPerHour']) {
    const deltas = worlds.map((world) => {
      const proactive = world.metrics.proactive[metric];
      const control = world.metrics[baseline][metric];
      return proactive === null || control === null ? 0 : proactive - control;
    });
    comparison[metric] = {
      meanDelta: mean(deltas),
      exactSignTest: exactSignTest(deltas),
      bootstrapMeanDelta95: percentileBootstrap(deltas, protocol.analysis.bootstrapResamples, protocol.environment.seedBase + baseline.length * 101 + metric.length),
    };
  }
  pairedComparisons[baseline] = comparison;
}
const deployableBaselines = ['frequency', 'recency', 'globalRate', 'noAlert'];
const superiority = {
  recallAboveEveryBaseline: deployableBaselines.every((baseline) => aggregate.proactive.recallAtK.mean > aggregate[baseline].recallAtK.mean),
  precisionNoWorseThanEveryBaseline: deployableBaselines.every((baseline) => (aggregate.proactive.precision.mean ?? 0) >= (aggregate[baseline].precision.mean ?? 0)),
  brierNoWorseThanEveryBaseline: deployableBaselines.every((baseline) => aggregate.proactive.meanBrierScoreAcrossKnownScopes.mean <= aggregate[baseline].meanBrierScoreAcrossKnownScopes.mean),
};
const report = {
  schemaVersion: '1.1.0-controlled-mutable-filesystem-comparison-report',
  generatedAt: new Date().toISOString(),
  claim: 'CONTROLLED_MUTABLE_FILESYSTEM_CORRECTED_TIMING_EVIDENCE_NOT_NATURAL_DEPLOYMENT_OR_WORLD_BEST_PROOF',
  protocolPath,
  protocolSha256: fileSha256(protocolPath),
  methodology: protocol.temporalContract,
  codeHashes: Object.fromEntries([
    ['benchmarks/proactive/mutable-filesystem.mjs', scriptPath],
    ['src/world-model.ts', path.join(repoRoot, 'src/world-model.ts')],
    ['src/scope-hazard.ts', path.join(repoRoot, 'src/scope-hazard.ts')],
    ['src/runtime/scope-hazard-policy.ts', path.join(repoRoot, 'src/runtime/scope-hazard-policy.ts')],
  ].map(([label, file]) => [label, fileSha256(file)])),
  replay: { deterministicReplay, replayCount: protocol.environment.replayCount },
  persistence: worlds.map((world) => ({ worldIndex: world.worldIndex, ...world.persistence })),
  aggregate,
  pairedComparisons,
  superiority,
  superiorityEstablished: superiority.recallAboveEveryBaseline && superiority.precisionNoWorseThanEveryBaseline && superiority.brierNoWorseThanEveryBaseline,
  worlds,
  evidenceLimits: protocol.evidenceLimits,
  completionAudit: {
    objective: '世界上最好的主动智能',
    status: 'NOT_ACHIEVED',
    worldBestEstablished: false,
    missing: ['natural longitudinal mutable environment', 'external state-of-the-art baselines', 'human deployment-trust evidence', 'strict live-model baseline', 'fresh untouched post-correction holdout'],
  },
};
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, `${stable(report)}\n`);
console.log(JSON.stringify({ status: 'PASS', outputPath, reportSha256: fileSha256(outputPath), deterministicReplay, superiority: report.superiority, proactive: aggregate.proactive }, null, 2));
}
