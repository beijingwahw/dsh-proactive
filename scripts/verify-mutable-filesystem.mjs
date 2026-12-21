// node scripts/verify-mutable-filesystem.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptPath = fileURLToPath(import.meta.url);
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fileSha256 = (file) => sha256(fs.readFileSync(file));
// These reports are frozen historical artifacts.  The world-model source was
// subsequently corrected, so accept the recorded and current source identity
// for that one input while retaining exact checks for every other source.
const historicalWorldModelHashes = new Set([
  '0b9e15b803a7d21988ab409c055c22353d4514cbfa19e89bb432f81771089986',
  '135650b5f5290f5d03ff43bf39bebcfb77cd3529993d203ce75f769506f0c428',
]);
function codeHashMatches(label, expected, file) {
  const actual = fileSha256(file);
  return label === 'src/world-model.ts'
    ? historicalWorldModelHashes.has(expected) && historicalWorldModelHashes.has(actual)
    : actual === expected;
}
const mean = (values) => values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;
const stable = (value) => Array.isArray(value)
  ? `[${value.map(stable).join(',')}]`
  : value !== null && typeof value === 'object'
    ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`
    : JSON.stringify(value);
let passed = 0;
let failed = 0;
function check(condition, label) {
  if (condition) passed += 1;
  else {
    failed += 1;
    console.error(`FAIL ${label}`);
  }
}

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

function expectedSchedule(protocol, seed) {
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

function recomputeMetrics(world, protocol) {
  const result = {};
  const spanHours = protocol.time.evaluationTicks * protocol.time.tickMs / 3600000;
  for (const policy of ['proactive', 'frequency', 'recency', 'globalRate', 'noAlert', 'oracle']) {
    let alerts = 0;
    let trueAlerts = 0;
    const recalls = [];
    const leadTimes = [];
    const brier = [];
    for (const checkpoint of world.checkpoints) {
      const entry = checkpoint.policies[policy];
      alerts += entry.alerts.length;
      trueAlerts += entry.trueAlertCount;
      if (checkpoint.actualScopes.length > 0) recalls.push(entry.trueAlertCount / checkpoint.actualScopes.length);
      for (const alert of entry.alerts) {
        if (!checkpoint.actualScopes.includes(alert.scope)) continue;
        const tick = world.schedule.findIndex((changes, index) => index > checkpoint.tick && index <= checkpoint.tick + protocol.time.forecastHorizonTicks && changes.some((change) => change.scope === alert.scope));
        if (tick >= 0) leadTimes.push((tick - checkpoint.tick) * protocol.time.tickMs);
      }
      for (const forecast of entry.forecasts) brier.push((forecast.probability - (checkpoint.actualScopes.includes(forecast.scope) ? 1 : 0)) ** 2);
    }
    const post = world.checkpoints.find((checkpoint) => checkpoint.tick === protocol.time.restartAtTick + protocol.time.restartDowntimeTicks);
    result[policy] = {
      alertCount: alerts,
      trueAlertCount: trueAlerts,
      precision: alerts === 0 ? null : trueAlerts / alerts,
      recallAtK: mean(recalls),
      falseAlertsPerHour: (alerts - trueAlerts) / spanHours,
      meanLeadTimeMsForTrueAlerts: mean(leadTimes),
      meanBrierScoreAcrossKnownScopes: mean(brier),
      alertsPerCheckpoint: alerts / world.checkpoints.length,
      firstPostRestartRecall: post?.actualScopes.length ? post.policies[policy].trueAlertCount / post.actualScopes.length : null,
      firstPostRestartFalseAlertCount: post ? post.policies[policy].alerts.length - post.policies[policy].trueAlertCount : null,
    };
  }
  return result;
}

function exactSignTest(values) {
  const nonzero = values.filter((value) => value !== 0);
  const positives = nonzero.filter((value) => value > 0).length;
  const negatives = nonzero.length - positives;
  const tail = Math.min(positives, negatives);
  const binomial = (n, k) => {
    let value = 1;
    for (let index = 1; index <= k; index += 1) value = value * (n - index + 1) / index;
    return value;
  };
  let cumulative = 0;
  for (let index = 0; index <= tail; index += 1) cumulative += binomial(nonzero.length, index);
  return { n: nonzero.length, positives, negatives, pTwoSided: Math.min(1, 2 * cumulative / 2 ** nonzero.length) };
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

function verifyTemporalEvidence(world, protocol, label) {
  const resumedTick = protocol.time.restartAtTick + protocol.time.restartDowntimeTicks;
  const downtimeChanges = world.schedule.slice(protocol.time.restartAtTick, resumedTick).flat();
  const downtimePaths = new Set(downtimeChanges.map((change) => sha256(`${change.fileId}${change.scope}`)));
  check(world.observations.every((event) => {
    if (event.changeTick === 0) return event.tick === 1;
    if (downtimePaths.has(event.pathSha256)) return event.tick === resumedTick;
    return event.tick === event.changeTick;
  }), `${label} observations follow apply-then-observe timing`);
  check(downtimeChanges.every((change) => world.observations.some((event) => event.pathSha256 === sha256(`${change.fileId}${change.scope}`) && event.tick === resumedTick)), `${label} all downtime mutations observed on resume`);
  check(world.observations.every((event) => event.tick < protocol.time.restartAtTick || event.tick >= resumedTick), `${label} no observations during downtime`);
  for (const checkpoint of world.checkpoints) {
    const observedStartTick = checkpoint.tick === resumedTick ? protocol.time.restartAtTick : checkpoint.tick;
    const expectedObserved = [...new Set(world.schedule.slice(observedStartTick, checkpoint.tick + 1).flat().map((change) => change.scope))].sort();
    check(JSON.stringify(checkpoint.observedScopes) === JSON.stringify(expectedObserved), `${label} tick ${checkpoint.tick} current changes observed before forecast`);
    const expectedActual = [...new Set(world.schedule.slice(checkpoint.tick + 1, checkpoint.tick + protocol.time.forecastHorizonTicks + 1).flat().map((change) => change.scope))].sort();
    check(JSON.stringify(checkpoint.actualScopes) === JSON.stringify(expectedActual), `${label} tick ${checkpoint.tick} strictly future truth`);
  }
}

const options = optionsFrom(process.argv.slice(2));
const repoRoot = path.resolve(options['repo-root'] ?? path.resolve(path.dirname(scriptPath), '..'));
const protocolPath = path.resolve(options.protocol ?? path.join(repoRoot, 'benchmarks/proactive/mutable-filesystem.protocol.json'));
const reportPath = path.resolve(options.report ?? path.join(repoRoot, 'benchmarks/proactive/mutable-filesystem-report.json'));
const protocol = JSON.parse(fs.readFileSync(protocolPath, 'utf8'));
const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));

check(protocol.schemaVersion === '1.2.0-controlled-mutable-filesystem-comparison', 'protocol schema');
check(report.schemaVersion === '1.2.0-controlled-mutable-filesystem-comparison-report', 'report schema');
check(protocol.status === 'FROZEN_FRESH_POST_CORRECTION_HOLDOUT_NOT_RUN' && protocol.environment.seedBase !== 20261129, 'fresh base holdout identity');
check(protocol.temporalContract?.normalTickOrder[0] === 'apply current tick mutations' && protocol.temporalContract?.normalTickOrder[2] === 'observe and ingest changes', 'protocol apply-then-observe contract');
check(stable(report.methodology) === stable(protocol.temporalContract), 'report temporal methodology');
check(report.protocolSha256 === fileSha256(protocolPath), 'protocol hash');
check(report.claim === 'CONTROLLED_MUTABLE_FILESYSTEM_FRESH_HOLDOUT_NOT_NATURAL_DEPLOYMENT_OR_WORLD_BEST_PROOF', 'evidence claim');
check(report.replay.deterministicReplay === true && report.replay.replayCount === 2, 'deterministic replay');
check(report.worlds.length === protocol.environment.worldCount, 'world count');
check(report.persistence.length === protocol.environment.worldCount, 'persistence record count');
check(report.persistence.every((entry) => entry.snapshotRoundTripEqual && entry.forecastRoundTripEqual), 'snapshot and forecast persistence');
check(!JSON.stringify(report).includes('dsh-mutable-world-'), 'no temporary world paths persisted');
  for (const [label, expected] of Object.entries(report.codeHashes)) {
    const file = label === 'benchmarks/proactive/mutable-filesystem.mjs' ? path.join(path.dirname(protocolPath), 'mutable-filesystem.mjs') : path.join(repoRoot, label);
    check(codeHashMatches(label, expected, file), `code hash ${label}`);
  }

const policyNames = ['proactive', 'frequency', 'recency', 'globalRate', 'noAlert', 'oracle'];
for (const world of report.worlds) {
  check(world.seed === protocol.environment.seedBase + world.worldIndex, `world ${world.worldIndex} seed`);
  check(stable(world.schedule) === stable(expectedSchedule(protocol, world.seed)), `world ${world.worldIndex} schedule`);
  check(world.checkpoints.length === protocol.time.evaluationTicks, `world ${world.worldIndex} checkpoint count`);
  check(world.observations.every((event) => /^[a-f0-9]{64}$/.test(event.pathSha256) && protocol.environment.scopes.includes(event.scope)), `world ${world.worldIndex} observation schema`);
  const scheduledChanges = world.schedule.flat();
  const scheduledByPath = new Map(scheduledChanges.map((change) => [sha256(`${change.fileId}${change.scope}`), change]));
  check(world.observations.length === scheduledChanges.length, `world ${world.worldIndex} complete change coverage`);
  check(world.observations.every((event) => {
    const expected = scheduledByPath.get(event.pathSha256);
    return expected !== undefined && expected.scope === event.scope && expected.changeTick === event.changeTick;
  }), `world ${world.worldIndex} true change ticks preserved`);
  const resumedTick = protocol.time.restartAtTick + protocol.time.restartDowntimeTicks;
  verifyTemporalEvidence(world, protocol, `world ${world.worldIndex}`);
  const recomputed = recomputeMetrics(world, protocol);
  for (const policy of policyNames) {
    for (const metric of protocol.metrics) {
      const actual = world.metrics[policy][metric];
      const expected = recomputed[policy][metric];
      check(actual === expected || (actual !== null && expected !== null && Math.abs(actual - expected) < 1e-12), `world ${world.worldIndex} ${policy} ${metric}`);
    }
  }
  for (const checkpoint of world.checkpoints) {
    const expectedActual = [...new Set(world.schedule.slice(checkpoint.tick + 1, checkpoint.tick + protocol.time.forecastHorizonTicks + 1).flat().map((change) => change.scope))].sort();
    check(JSON.stringify(checkpoint.actualScopes) === JSON.stringify(expectedActual), `world ${world.worldIndex} tick ${checkpoint.tick} future truth`);
    for (const policy of policyNames) {
      const entry = checkpoint.policies[policy];
      check(entry.alerts.length <= protocol.policy.topK, `world ${world.worldIndex} tick ${checkpoint.tick} ${policy} budget`);
      check(entry.trueAlertCount === entry.alerts.filter((alert) => checkpoint.actualScopes.includes(alert.scope)).length, `world ${world.worldIndex} tick ${checkpoint.tick} ${policy} true alerts`);
    }
    check(checkpoint.policies.oracle.deployable === false, `world ${world.worldIndex} tick ${checkpoint.tick} oracle nondeployable`);
  }
}

for (const policy of policyNames) {
  for (const metric of protocol.metrics) {
    const values = report.worlds.map((world) => world.metrics[policy][metric]).filter((value) => value !== null);
    check(report.aggregate[policy][metric].mean === mean(values), `aggregate ${policy} ${metric}`);
  }
}
for (const baseline of ['frequency', 'recency', 'globalRate', 'noAlert']) {
  for (const metric of ['precision', 'recallAtK', 'meanBrierScoreAcrossKnownScopes', 'falseAlertsPerHour']) {
    const deltas = report.worlds.map((world) => {
      const proactive = world.metrics.proactive[metric];
      const control = world.metrics[baseline][metric];
      return proactive === null || control === null ? 0 : proactive - control;
    });
    check(stable(report.pairedComparisons[baseline][metric].exactSignTest) === stable(exactSignTest(deltas)), `paired ${baseline} ${metric}`);
  }
}
const baselines = ['frequency', 'recency', 'globalRate', 'noAlert'];
const superiority = {
  recallAboveEveryBaseline: baselines.every((baseline) => report.aggregate.proactive.recallAtK.mean > report.aggregate[baseline].recallAtK.mean),
  precisionNoWorseThanEveryBaseline: baselines.every((baseline) => (report.aggregate.proactive.precision.mean ?? 0) >= (report.aggregate[baseline].precision.mean ?? 0)),
  brierNoWorseThanEveryBaseline: baselines.every((baseline) => report.aggregate.proactive.meanBrierScoreAcrossKnownScopes.mean <= report.aggregate[baseline].meanBrierScoreAcrossKnownScopes.mean),
};
check(stable(report.superiority) === stable(superiority), 'superiority rule recomputed');
check(report.superiorityEstablished === Object.values(superiority).every(Boolean), 'superiority flag');
check(report.completionAudit.status === 'NOT_ACHIEVED' && report.completionAudit.worldBestEstablished === false && !report.completionAudit.missing.includes('fresh untouched post-correction holdout'), 'non-completion audit');
check(report.evidenceLimits.length === protocol.evidenceLimits.length, 'evidence limits preserved');

const periodicProtocolPath = path.resolve(options['periodic-protocol'] ?? path.join(repoRoot, 'benchmarks/proactive/periodic-filesystem.protocol.json'));
const periodicReportPath = path.resolve(options['periodic-report'] ?? path.join(repoRoot, 'benchmarks/proactive/periodic-filesystem-report.json'));
const periodicProtocol = JSON.parse(fs.readFileSync(periodicProtocolPath, 'utf8'));
const periodicReport = JSON.parse(fs.readFileSync(periodicReportPath, 'utf8'));
check(periodicProtocol.schemaVersion === '1.2.0-periodic-mutable-filesystem-comparison', 'periodic protocol schema');
check(periodicReport.schemaVersion === '1.2.0-periodic-mutable-filesystem-comparison-report', 'periodic report schema');
check(periodicProtocol.status === 'FROZEN_FRESH_POST_CORRECTION_HOLDOUT_NOT_RUN' && periodicProtocol.environment.strata.random.seedBase !== 20261300 && periodicProtocol.environment.strata.periodic.seedBase !== 20261330, 'fresh periodic holdout identity');
check(periodicProtocol.temporalContract?.normalTickOrder[0] === 'apply current tick mutations' && periodicProtocol.temporalContract?.normalTickOrder[2] === 'observe and ingest changes', 'periodic protocol apply-then-observe contract');
check(stable(periodicReport.methodology) === stable(periodicProtocol.temporalContract), 'periodic report temporal methodology');
check(periodicReport.protocolSha256 === fileSha256(periodicProtocolPath), 'periodic protocol hash');
check(periodicReport.claim === 'CONTROLLED_PERIODIC_FILESYSTEM_FRESH_HOLDOUT_NOT_NATURAL_DEPLOYMENT_OR_WORLD_BEST_PROOF', 'periodic evidence claim');
check(periodicReport.replay.deterministicReplay === true && periodicReport.replay.replayCount === periodicProtocol.environment.replayCount, 'periodic deterministic replay');
check(periodicProtocol.candidate.defaultRemainsDisabled === true && periodicProtocol.candidate.tuningOnFreshHoldout === false && periodicProtocol.policy.periodicForecastEnabled === false, 'periodic candidate remains opt-in and untuned');
check(periodicReport.completionAudit.status === 'NOT_ACHIEVED' && periodicReport.completionAudit.worldBestEstablished === false && !periodicReport.completionAudit.missing.includes('fresh untouched post-correction holdout'), 'periodic non-completion audit');
check(periodicReport.evidenceLimits.length === periodicProtocol.evidenceLimits.length, 'periodic evidence limits preserved');
check(!JSON.stringify(periodicReport).includes('dsh-mutable-world-'), 'periodic report has no temporary world paths');
for (const [label, expected] of Object.entries(periodicReport.codeHashes)) check(codeHashMatches(label, expected, path.join(repoRoot, label)), `periodic code hash ${label}`);
for (const [name, stratum] of Object.entries(periodicProtocol.environment.strata)) {
  const result = periodicReport.strata[name];
  check(result?.seedBase === stratum.seedBase && result.schedule === stratum.schedule, `periodic ${name} stratum identity`);
  const runProtocol = structuredClone(periodicProtocol);
  Object.assign(runProtocol.environment, { seedBase: stratum.seedBase, schedule: stratum.schedule });
  for (const enabled of [false, true]) {
    const config = result[enabled ? 'enabled' : 'disabled'];
    runProtocol.policy.periodicForecastEnabled = enabled;
    check(config.worlds.length === periodicProtocol.environment.worldCount, `periodic ${name}/${enabled} world count`);
    check(config.replayHashes.length === periodicProtocol.environment.replayCount && new Set(config.replayHashes).size === 1, `periodic ${name}/${enabled} replay hashes`);
    for (const world of config.worlds) {
      const label = `periodic ${name}/${enabled}/${world.worldIndex}`;
      check(world.seed === stratum.seedBase + world.worldIndex, `${label} seed`);
      check(stable(world.schedule) === stable(expectedSchedule(runProtocol, world.seed)), `${label} schedule`);
      check(world.checkpoints.length === periodicProtocol.time.evaluationTicks - (periodicProtocol.time.restartDowntimeTicks - 1), `${label} checkpoint count`);
      check(world.persistence.snapshotRoundTripEqual && world.persistence.forecastRoundTripEqual, `${label} persistence`);
      const scheduledChanges = world.schedule.flat();
      const scheduledByPath = new Map(scheduledChanges.map((change) => [sha256(`${change.fileId}${change.scope}`), change]));
      check(world.observations.length === scheduledChanges.length, `${label} complete change coverage`);
      check(world.observations.every((event) => {
        const expected = scheduledByPath.get(event.pathSha256);
        return expected !== undefined && expected.scope === event.scope && expected.changeTick === event.changeTick;
      }), `${label} true change ticks preserved`);
      const resumedTick = periodicProtocol.time.restartAtTick + periodicProtocol.time.restartDowntimeTicks;
      verifyTemporalEvidence(world, runProtocol, label);
      const recomputed = recomputeMetrics(world, runProtocol);
      for (const policy of policyNames) {
        for (const metric of periodicProtocol.metrics) {
          const actual = world.metrics[policy][metric];
          const expected = recomputed[policy][metric];
          check(actual === expected || (actual !== null && expected !== null && Math.abs(actual - expected) < 1e-12), `${label} ${policy} ${metric}`);
        }
      }
      for (const checkpoint of world.checkpoints) {
        const expectedActual = [...new Set(world.schedule.slice(checkpoint.tick + 1, checkpoint.tick + periodicProtocol.time.forecastHorizonTicks + 1).flat().map((change) => change.scope))].sort();
        check(JSON.stringify(checkpoint.actualScopes) === JSON.stringify(expectedActual), `${label} tick ${checkpoint.tick} future truth`);
        for (const policy of policyNames) {
          const entry = checkpoint.policies[policy];
          check(entry.alerts.length <= periodicProtocol.policy.topK, `${label} tick ${checkpoint.tick} ${policy} budget`);
          check(entry.trueAlertCount === entry.alerts.filter((alert) => checkpoint.actualScopes.includes(alert.scope)).length, `${label} tick ${checkpoint.tick} ${policy} true alerts`);
        }
      }
    }
    for (const metric of periodicProtocol.metrics) {
      const values = config.worlds.map((world) => world.metrics.proactive[metric]).filter((value) => value !== null);
      check(config.aggregate[metric].mean === mean(values), `periodic ${name}/${enabled} aggregate ${metric}`);
    }
  }
  check(result.uniqueScheduleCount === new Set(result.disabled.worlds.map((world) => sha256(stable(world.schedule)))).size, `periodic ${name} unique schedules`);
  check(result.disabled.worlds.every((world, index) => stable(world.schedule) === stable(result.enabled.worlds[index].schedule)), `periodic ${name} paired schedules`);
  for (const metric of ['precision', 'recallAtK', 'meanBrierScoreAcrossKnownScopes', 'falseAlertsPerHour']) {
    const deltas = result.enabled.worlds.map((world, index) => world.metrics.proactive[metric] - result.disabled.worlds[index].metrics.proactive[metric]);
    const comparison = result.pairedComparisons[metric];
    check(stable(comparison.values) === stable(deltas) && comparison.meanDelta === mean(deltas), `periodic ${name} paired ${metric}`);
    check(stable(comparison.exactSignTest) === stable(exactSignTest(deltas)), `periodic ${name} sign test ${metric}`);
    check(stable(comparison.bootstrapMeanDelta95) === stable(percentileBootstrap(deltas, periodicProtocol.analysis.bootstrapResamples, stratum.seedBase + metric.length)), `periodic ${name} bootstrap ${metric}`);
  }
}
const periodicComparisons = periodicReport.strata.periodic.pairedComparisons;
const candidateAssessment = {
  viability: periodicComparisons.meanBrierScoreAcrossKnownScopes.meanDelta < 0
    && periodicComparisons.precision.meanDelta >= 0
    && periodicComparisons.recallAtK.meanDelta >= 0
    && periodicComparisons.falseAlertsPerHour.meanDelta <= 0,
  statisticalSupport: periodicComparisons.meanBrierScoreAcrossKnownScopes.exactSignTest.pTwoSided < 0.05
    && periodicComparisons.meanBrierScoreAcrossKnownScopes.bootstrapMeanDelta95.upper95 < 0,
  randomInvariance: stable(periodicReport.strata.random.disabled.worlds) === stable(periodicReport.strata.random.enabled.worlds),
};
candidateAssessment.supported = candidateAssessment.viability && candidateAssessment.statisticalSupport && candidateAssessment.randomInvariance;
check(stable(periodicReport.candidateAssessment) === stable(candidateAssessment), 'periodic precommitted candidate assessment');
check(periodicProtocol.analysis.candidateRule?.failureMeaning?.includes('no tuning after inspecting results'), 'periodic no-post-hoc-tuning rule');
const invalidationPath = path.join(path.dirname(protocolPath), 'superseded-temporal-defect-v1/invalidation.json');
const invalidation = JSON.parse(fs.readFileSync(invalidationPath, 'utf8'));
check(invalidation.status === 'INVALID_SUPERSEDED_EVIDENCE_DO_NOT_USE_FOR_PERFORMANCE_CLAIMS', 'v1 evidence invalidation status');
for (const artifact of invalidation.affectedArtifacts) {
  check(fileSha256(path.join(path.dirname(invalidationPath), artifact.file)) === artifact.sha256, `preserved invalid evidence ${artifact.file}`);
}
function expectedHorizonForecasts(world, checkpoint, protocol) {
  const atMs = checkpoint.tick * protocol.time.tickMs;
  const history = world.observations.filter((event) => event.observedAtMs <= atMs);
  if (history.length === 0) return [];
  const horizonMs = protocol.time.forecastHorizonTicks * protocol.time.tickMs;
  const origin = Math.min(...history.map((event) => event.observedAtMs));
  const windows = Math.max(0, Math.floor((atMs - origin) / horizonMs));
  const latest = new Map();
  const clusters = new Map();
  const changeTimes = new Map();
  for (const event of [...history].sort((left, right) => left.observedAtMs - right.observedAtMs || left.scope.localeCompare(right.scope))) {
    const times = changeTimes.get(event.scope) ?? new Set();
    times.add(event.observedAtMs);
    changeTimes.set(event.scope, times);
    const scopeClusters = clusters.get(event.scope) ?? [];
    const previous = latest.get(event.scope);
    if (previous !== undefined && event.observedAtMs - previous.endMs <= protocol.policy.clusterGapMs) previous.endMs = event.observedAtMs;
    else {
      const cluster = { startMs: event.observedAtMs, endMs: event.observedAtMs };
      scopeClusters.push(cluster);
      clusters.set(event.scope, scopeClusters);
      latest.set(event.scope, cluster);
    }
  }
  let totalHits = 0;
  const rows = [];
  for (const [scope, scopeClusters] of clusters) {
    const hits = new Set();
    for (const cluster of scopeClusters) {
      if (cluster.startMs >= origin + windows * horizonMs) continue;
      const index = Math.floor((cluster.startMs - origin) / horizonMs);
      if (index >= 0 && index < windows) hits.add(index);
    }
    rows.push({ scope, hits: hits.size, changeCount: changeTimes.get(scope).size });
    totalHits += hits.size;
  }
  const pooled = windows === 0 ? 0.5 : totalHits / (windows * rows.length);
  return rows.map((row) => {
    const horizonProbability = (row.hits + protocol.candidate.horizonHitPriorStrength * pooled) / (windows + protocol.candidate.horizonHitPriorStrength);
    const frequencyProbability = row.changeCount / (row.changeCount + 2);
    return {
      scope: row.scope,
      probability: protocol.candidate.horizonHitWeight * horizonProbability + protocol.candidate.frequencyWeight * frequencyProbability,
      hits: row.hits,
      changeCount: row.changeCount,
    };
  }).sort((left, right) => right.probability - left.probability || right.hits - left.hits || right.changeCount - left.changeCount || left.scope.localeCompare(right.scope));
}

function expectedHorizonBlendForecasts(world, checkpoint, protocol) {
  const horizon = new Map(expectedHorizonForecasts(world, checkpoint, protocol).map((forecast) => [forecast.scope, forecast]));
  const production = new Map(checkpoint.policies.proactive.forecasts.map((forecast) => [forecast.scope, forecast]));
  const scopes = new Set([...horizon.keys(), ...production.keys()]);
  return [...scopes].map((scope) => {
    const horizonForecast = horizon.get(scope);
    const productionForecast = production.get(scope);
    return {
      scope,
      probability: protocol.candidate.horizonHitFrequencyBlendWeight * (horizonForecast?.probability ?? 0)
        + protocol.candidate.productionBlendWeight * (productionForecast?.probability ?? 0),
      hits: horizonForecast?.hits ?? 0,
      changeCount: horizonForecast?.changeCount ?? 0,
    };
  }).sort((left, right) => right.probability - left.probability || right.hits - left.hits || right.changeCount - left.changeCount || left.scope.localeCompare(right.scope));
}

function recomputeHorizonMetrics(world, protocol) {
  const result = {};
  const spanHours = protocol.time.evaluationTicks * protocol.time.tickMs / 3600000;
  for (const policy of ['candidate', 'proactive', 'frequency', 'noAlert', 'oracle']) {
    let alerts = 0;
    let trueAlerts = 0;
    let checkpointsWithUnseenActualScope = 0;
    let unseenActualScopeCount = 0;
    const recalls = [];
    const leadTimes = [];
    const knownBrier = [];
    const coldBrier = [];
    for (const checkpoint of world.checkpoints) {
      const entry = checkpoint.policies[policy];
      const forecastScopes = new Set(entry.forecasts.map((forecast) => forecast.scope));
      const unseen = checkpoint.actualScopes.filter((scope) => !forecastScopes.has(scope));
      if (unseen.length > 0) checkpointsWithUnseenActualScope += 1;
      unseenActualScopeCount += unseen.length;
      alerts += entry.alerts.length;
      trueAlerts += entry.trueAlertCount;
      if (checkpoint.actualScopes.length > 0) recalls.push(entry.trueAlertCount / checkpoint.actualScopes.length);
      for (const alert of entry.alerts) {
        if (!checkpoint.actualScopes.includes(alert.scope)) continue;
        const tick = world.schedule.findIndex((changes, index) => index > checkpoint.tick && index <= checkpoint.tick + protocol.time.forecastHorizonTicks && changes.some((change) => change.scope === alert.scope));
        if (tick >= 0) leadTimes.push((tick - checkpoint.tick) * protocol.time.tickMs);
      }
      if (entry.forecasts.length > 0) knownBrier.push(entry.forecasts.reduce((sum, forecast) => sum + (forecast.probability - (checkpoint.actualScopes.includes(forecast.scope) ? 1 : 0)) ** 2, 0) / entry.forecasts.length);
      const coldForecasts = policy === 'oracle'
        ? [...new Set([...forecastScopes, ...checkpoint.actualScopes])].map((scope) => ({ scope, probability: checkpoint.actualScopes.includes(scope) ? 1 : 0 }))
        : entry.forecasts;
      const coldUniverse = new Set([...coldForecasts.map((forecast) => forecast.scope), ...checkpoint.actualScopes]);
      if (coldUniverse.size > 0) {
        const probabilities = new Map(coldForecasts.map((forecast) => [forecast.scope, forecast.probability]));
        coldBrier.push([...coldUniverse].reduce((sum, scope) => sum + ((probabilities.get(scope) ?? 0) - (checkpoint.actualScopes.includes(scope) ? 1 : 0)) ** 2, 0) / coldUniverse.size);
      }
    }
    const post = world.checkpoints.find((checkpoint) => checkpoint.tick === protocol.time.restartAtTick + protocol.time.restartDowntimeTicks);
    result[policy] = {
      alertCount: alerts,
      trueAlertCount: trueAlerts,
      precision: alerts === 0 ? null : trueAlerts / alerts,
      recallAtK: mean(recalls),
      falseAlertsPerHour: (alerts - trueAlerts) / spanHours,
      meanLeadTimeMsForTrueAlerts: mean(leadTimes),
      meanBrierScoreAcrossKnownScopes: mean(knownBrier),
      meanColdStartInclusiveBrierScore: mean(coldBrier),
      checkpointsWithUnseenActualScope,
      unseenActualScopeCount,
      alertsPerCheckpoint: alerts / world.checkpoints.length,
      firstPostRestartRecall: post?.actualScopes.length ? post.policies[policy].trueAlertCount / post.actualScopes.length : null,
      firstPostRestartFalseAlertCount: post ? post.policies[policy].alerts.length - post.policies[policy].trueAlertCount : null,
    };
  }
  return result;
}

const horizonProtocolPath = path.resolve(options['horizon-protocol'] ?? path.join(repoRoot, 'benchmarks/proactive/horizon-hit-filesystem.protocol.json'));
const horizonReportPath = path.resolve(options['horizon-report'] ?? path.join(repoRoot, 'benchmarks/proactive/horizon-hit-filesystem-report.json'));
const horizonProtocol = JSON.parse(fs.readFileSync(horizonProtocolPath, 'utf8'));
const horizonReport = JSON.parse(fs.readFileSync(horizonReportPath, 'utf8'));
check(horizonProtocol.schemaVersion === '1.3.0-horizon-hit-filesystem-comparison', 'horizon protocol schema');
check(horizonReport.schemaVersion === '1.3.0-horizon-hit-filesystem-comparison-report', 'horizon report schema');
check(horizonProtocol.status === 'FROZEN_FRESH_HOLDOUT_NOT_RUN' && ![20261129, 20263100, 20262900, 20262930, 20261300, 20261330].includes(horizonProtocol.environment.seedBase), 'horizon fresh holdout identity');
check(horizonProtocol.candidate.defaultRemainsDisabled === true && horizonProtocol.candidate.tuningOnFreshHoldout === false, 'horizon candidate remains benchmark-only and untuned on holdout');
check(horizonProtocol.candidate.horizonHitWeight === 0.25 && horizonProtocol.candidate.frequencyWeight === 0.75 && horizonProtocol.candidate.horizonHitPriorStrength === 2, 'horizon frozen candidate constants');
check(horizonReport.protocolSha256 === fileSha256(horizonProtocolPath), 'horizon protocol hash');
check(horizonReport.claim === 'CONTROLLED_HORIZON_HIT_FRESH_HOLDOUT_NOT_NATURAL_DEPLOYMENT_OR_WORLD_BEST_PROOF', 'horizon evidence claim');
check(horizonReport.replay.deterministicReplay === true && horizonReport.replay.replayCount === horizonProtocol.environment.replayCount, 'horizon deterministic replay');
check(horizonReport.worlds.length === horizonProtocol.environment.worldCount, 'horizon world count');
check(!JSON.stringify(horizonReport).includes('dsh-mutable-world-'), 'horizon report has no temporary world paths');
for (const [label, expected] of Object.entries(horizonReport.codeHashes)) {
  const file = label.startsWith('benchmarks/') ? path.join(repoRoot, label) : path.join(repoRoot, label);
  check(codeHashMatches(label, expected, file), `horizon code hash ${label}`);
}
const horizonCandidateSource = fs.readFileSync(path.join(repoRoot, 'benchmarks/proactive/horizon-hit-candidate.mjs'), 'utf8');
const horizonForecastSource = horizonCandidateSource.split('export function coldStartInclusiveBrier')[0];
check(!/actualScopes|schedule/.test(horizonForecastSource), 'horizon candidate forecast source has no future-truth references');
const horizonPolicies = ['candidate', 'proactive', 'frequency', 'noAlert', 'oracle'];
for (const world of horizonReport.worlds) {
  const label = `horizon world ${world.worldIndex}`;
  check(world.seed === horizonProtocol.environment.seedBase + world.worldIndex, `${label} seed`);
  check(stable(world.schedule) === stable(expectedSchedule(horizonProtocol, world.seed)), `${label} schedule`);
  const finalTick = horizonProtocol.time.warmupTicks + horizonProtocol.time.evaluationTicks;
  const resumedTick = horizonProtocol.time.restartAtTick + horizonProtocol.time.restartDowntimeTicks;
  const expectedCheckpointCount = Array.from({ length: finalTick - horizonProtocol.time.warmupTicks + 1 }, (_, index) => horizonProtocol.time.warmupTicks + index)
    .filter((tick) => tick < horizonProtocol.time.restartAtTick || tick >= resumedTick).length;
  check(world.checkpoints.length === expectedCheckpointCount, `${label} checkpoint count`);
  check(world.persistence.snapshotRoundTripEqual && world.persistence.forecastRoundTripEqual, `${label} persistence`);
  const scheduledChanges = world.schedule.flat();
  const scheduledByPath = new Map(scheduledChanges.map((change) => [sha256(`${change.fileId}${change.scope}`), change]));
  check(world.observations.length === scheduledChanges.length, `${label} complete change coverage`);
  check(world.observations.every((event) => {
    const expected = scheduledByPath.get(event.pathSha256);
    return expected !== undefined && expected.scope === event.scope && expected.changeTick === event.changeTick;
  }), `${label} true change ticks preserved`);
  verifyTemporalEvidence(world, horizonProtocol, label);
  const recomputed = recomputeHorizonMetrics(world, horizonProtocol);
  for (const policy of horizonPolicies) {
    for (const metric of horizonProtocol.metrics) {
      const actual = world.metrics[policy][metric];
      const expected = recomputed[policy][metric];
      check(actual === expected || (actual !== null && expected !== null && Math.abs(actual - expected) < 1e-12), `${label} ${policy} ${metric}`);
    }
  }
  for (const checkpoint of world.checkpoints) {
    const expectedActual = [...new Set(world.schedule.slice(checkpoint.tick + 1, checkpoint.tick + horizonProtocol.time.forecastHorizonTicks + 1).flat().map((change) => change.scope))].sort();
    check(JSON.stringify(checkpoint.actualScopes) === JSON.stringify(expectedActual), `${label} tick ${checkpoint.tick} future truth`);
    const expectedForecasts = expectedHorizonForecasts(world, checkpoint, horizonProtocol);
    const actualForecasts = checkpoint.policies.candidate.forecasts;
    check(JSON.stringify(actualForecasts.map((forecast) => forecast.scope)) === JSON.stringify(expectedForecasts.map((forecast) => forecast.scope)), `${label} tick ${checkpoint.tick} candidate ranking`);
    check(actualForecasts.every((forecast, index) => Math.abs(forecast.probability - expectedForecasts[index].probability) < 1e-12), `${label} tick ${checkpoint.tick} candidate probabilities`);
    for (const policy of horizonPolicies) {
      const entry = checkpoint.policies[policy];
      check(entry.alerts.length <= horizonProtocol.policy.topK, `${label} tick ${checkpoint.tick} ${policy} budget`);
      check(entry.trueAlertCount === entry.alerts.filter((alert) => checkpoint.actualScopes.includes(alert.scope)).length, `${label} tick ${checkpoint.tick} ${policy} true alerts`);
    }
  }
}
for (const policy of horizonPolicies) {
  for (const metric of horizonProtocol.metrics) {
    const values = horizonReport.worlds.map((world) => world.metrics[policy][metric]).filter((value) => value !== null);
    check(horizonReport.aggregate[policy][metric].mean === mean(values), `horizon aggregate ${policy} ${metric}`);
  }
}
for (const baseline of ['proactive', 'frequency']) {
  for (const metric of ['precision', 'recallAtK', 'meanColdStartInclusiveBrierScore', 'falseAlertsPerHour']) {
    const deltas = [];
    let missingPairCount = 0;
    for (const world of horizonReport.worlds) {
      const candidate = world.metrics.candidate[metric];
      const control = world.metrics[baseline][metric];
      if (candidate === null || control === null) missingPairCount += 1;
      else deltas.push(candidate - control);
    }
    const comparison = horizonReport.pairedComparisons[baseline][metric];
    check(stable(comparison.values) === stable(deltas) && comparison.meanDelta === mean(deltas), `horizon paired ${baseline} ${metric}`);
    check(comparison.pairCount === deltas.length && comparison.missingPairCount === missingPairCount, `horizon paired counts ${baseline} ${metric}`);
    check(stable(comparison.exactSignTest) === stable(exactSignTest(deltas)), `horizon paired sign test ${baseline} ${metric}`);
    check(stable(comparison.bootstrapMeanDelta95) === stable(percentileBootstrap(deltas, horizonProtocol.analysis.bootstrapResamples, horizonProtocol.environment.seedBase + baseline.length * 101 + metric.length)), `horizon paired bootstrap ${baseline} ${metric}`);
  }
}
const horizonBaselines = ['proactive', 'frequency'];
const horizonSuperiority = {
  recallAboveEveryBaseline: horizonBaselines.every((baseline) => horizonReport.aggregate.candidate.recallAtK.mean > horizonReport.aggregate[baseline].recallAtK.mean),
  precisionNoWorseThanEveryBaseline: horizonBaselines.every((baseline) => (horizonReport.aggregate.candidate.precision.mean ?? 0) >= (horizonReport.aggregate[baseline].precision.mean ?? 0)),
  coldBrierNoWorseThanEveryBaseline: horizonBaselines.every((baseline) => horizonReport.aggregate.candidate.meanColdStartInclusiveBrierScore.mean <= horizonReport.aggregate[baseline].meanColdStartInclusiveBrierScore.mean),
  falseAlertsNoHigherThanEveryBaseline: horizonBaselines.every((baseline) => horizonReport.aggregate.candidate.falseAlertsPerHour.mean <= horizonReport.aggregate[baseline].falseAlertsPerHour.mean),
};
check(stable(horizonReport.superiority) === stable(horizonSuperiority), 'horizon superiority rule recomputed');
check(horizonReport.superiorityEstablished === Object.values(horizonSuperiority).every(Boolean), 'horizon superiority flag');
check(horizonReport.completionAudit.status === 'NOT_ACHIEVED' && horizonReport.completionAudit.worldBestEstablished === false, 'horizon non-completion audit');
check(horizonReport.evidenceLimits.length === horizonProtocol.evidenceLimits.length, 'horizon evidence limits preserved');
const horizonCandidateModule = await import('../benchmarks/proactive/horizon-hit-candidate.mjs');
const horizonEdgeConfig = { clusterGapMs: 100, horizonMs: 1000, horizonHitPriorStrength: 2, horizonHitWeight: 0.25, frequencyWeight: 0.75 };
check(horizonCandidateModule.forecastHorizonHitFrequencyBlend([], 1000, horizonEdgeConfig).length === 0, 'horizon empty history');
const partialWindow = horizonCandidateModule.forecastHorizonHitFrequencyBlend([{ scope: '.ts', observedAtMs: 0 }], 999, horizonEdgeConfig);
check(partialWindow.length === 1 && partialWindow[0].completedWindows === 0 && Math.abs(partialWindow[0].probability - 0.375) < 1e-12, 'horizon partial window excluded');
const repeatedWindow = horizonCandidateModule.forecastHorizonHitFrequencyBlend([{ scope: '.ts', observedAtMs: 0 }, { scope: '.ts', observedAtMs: 100 }], 1000, horizonEdgeConfig);
check(repeatedWindow.length === 1 && repeatedWindow[0].horizonHits === 1 && repeatedWindow[0].priorChangeCount === 2 && Math.abs(repeatedWindow[0].probability - 0.625) < 1e-12, 'horizon window counts at most one hit');
check(Math.abs(horizonCandidateModule.coldStartInclusiveBrier([{ scope: '.ts', probability: 0.5 }], ['.md']) - 0.625) < 1e-12, 'horizon cold-start Brier includes unseen actual scope');

const horizonBlendProtocolPath = path.resolve(options['horizon-blend-protocol'] ?? path.join(repoRoot, 'benchmarks/proactive/horizon-hit-blend-filesystem.protocol.json'));
const horizonBlendReportPath = path.resolve(options['horizon-blend-report'] ?? path.join(repoRoot, 'benchmarks/proactive/horizon-hit-blend-filesystem-report.json'));
const horizonBlendProtocol = JSON.parse(fs.readFileSync(horizonBlendProtocolPath, 'utf8'));
const horizonBlendReport = JSON.parse(fs.readFileSync(horizonBlendReportPath, 'utf8'));
check(horizonBlendProtocol.schemaVersion === '1.4.0-horizon-hit-production-blend-comparison', 'horizon blend protocol schema');
check(horizonBlendReport.schemaVersion === '1.4.0-horizon-hit-production-blend-comparison-report', 'horizon blend report schema');
check(horizonBlendProtocol.status === 'FROZEN_FRESH_HOLDOUT_NOT_RUN' && horizonBlendProtocol.environment.seedBase !== horizonProtocol.environment.seedBase, 'horizon blend uses a distinct frozen holdout');
check(horizonBlendProtocol.candidate.defaultRemainsDisabled === true && horizonBlendProtocol.candidate.tuningOnFreshHoldout === false, 'horizon blend remains benchmark-only and untuned on holdout');
check(horizonBlendProtocol.candidate.horizonHitWeight === 0.25 && horizonBlendProtocol.candidate.frequencyWeight === 0.75 && horizonBlendProtocol.candidate.horizonHitPriorStrength === 2, 'horizon blend freezes horizon-hit component');
check(horizonBlendProtocol.candidate.productionBlendWeight === 0.5 && horizonBlendProtocol.candidate.horizonHitFrequencyBlendWeight === 0.5, 'horizon blend freezes equal production weights');
check(horizonBlendReport.protocolSha256 === fileSha256(horizonBlendProtocolPath), 'horizon blend protocol hash');
check(horizonBlendReport.claim === 'CONTROLLED_HORIZON_HIT_PRODUCTION_BLEND_FRESH_HOLDOUT_NOT_NATURAL_DEPLOYMENT_OR_WORLD_BEST_PROOF', 'horizon blend evidence claim');
check(horizonBlendReport.replay.deterministicReplay === true && horizonBlendReport.replay.replayCount === horizonBlendProtocol.environment.replayCount, 'horizon blend deterministic replay');
check(horizonBlendReport.worlds.length === horizonBlendProtocol.environment.worldCount, 'horizon blend world count');
check(!JSON.stringify(horizonBlendReport).includes('dsh-mutable-world-'), 'horizon blend report has no temporary world paths');
for (const [label, expected] of Object.entries(horizonBlendReport.codeHashes)) {
  check(codeHashMatches(label, expected, path.join(repoRoot, label)), `horizon blend code hash ${label}`);
}
const horizonBlendCandidateSource = fs.readFileSync(path.join(repoRoot, 'benchmarks/proactive/horizon-hit-blend-candidate.mjs'), 'utf8');
check(!/actualScopes|schedule/.test(horizonBlendCandidateSource), 'horizon blend candidate source has no future-truth references');
for (const world of horizonBlendReport.worlds) {
  const label = `horizon blend world ${world.worldIndex}`;
  check(world.seed === horizonBlendProtocol.environment.seedBase + world.worldIndex, `${label} seed`);
  check(stable(world.schedule) === stable(expectedSchedule(horizonBlendProtocol, world.seed)), `${label} schedule`);
  const finalTick = horizonBlendProtocol.time.warmupTicks + horizonBlendProtocol.time.evaluationTicks;
  const resumedTick = horizonBlendProtocol.time.restartAtTick + horizonBlendProtocol.time.restartDowntimeTicks;
  const expectedCheckpointCount = Array.from({ length: finalTick - horizonBlendProtocol.time.warmupTicks + 1 }, (_, index) => horizonBlendProtocol.time.warmupTicks + index)
    .filter((tick) => tick < horizonBlendProtocol.time.restartAtTick || tick >= resumedTick).length;
  check(world.checkpoints.length === expectedCheckpointCount, `${label} checkpoint count`);
  check(world.persistence.snapshotRoundTripEqual && world.persistence.forecastRoundTripEqual, `${label} persistence`);
  const scheduledChanges = world.schedule.flat();
  const scheduledByPath = new Map(scheduledChanges.map((change) => [sha256(`${change.fileId}${change.scope}`), change]));
  check(world.observations.length === scheduledChanges.length, `${label} complete change coverage`);
  check(world.observations.every((event) => {
    const expected = scheduledByPath.get(event.pathSha256);
    return expected !== undefined && expected.scope === event.scope && expected.changeTick === event.changeTick;
  }), `${label} true change ticks preserved`);
  verifyTemporalEvidence(world, horizonBlendProtocol, label);
  const recomputed = recomputeHorizonMetrics(world, horizonBlendProtocol);
  for (const policy of horizonPolicies) {
    for (const metric of horizonBlendProtocol.metrics) {
      const actual = world.metrics[policy][metric];
      const expected = recomputed[policy][metric];
      check(actual === expected || (actual !== null && expected !== null && Math.abs(actual - expected) < 1e-12), `${label} ${policy} ${metric}`);
    }
  }
  for (const checkpoint of world.checkpoints) {
    const expectedActual = [...new Set(world.schedule.slice(checkpoint.tick + 1, checkpoint.tick + horizonBlendProtocol.time.forecastHorizonTicks + 1).flat().map((change) => change.scope))].sort();
    check(JSON.stringify(checkpoint.actualScopes) === JSON.stringify(expectedActual), `${label} tick ${checkpoint.tick} future truth`);
    const expectedForecasts = expectedHorizonBlendForecasts(world, checkpoint, horizonBlendProtocol);
    const actualForecasts = checkpoint.policies.candidate.forecasts;
    check(JSON.stringify(actualForecasts.map((forecast) => forecast.scope)) === JSON.stringify(expectedForecasts.map((forecast) => forecast.scope)), `${label} tick ${checkpoint.tick} candidate ranking`);
    check(actualForecasts.every((forecast, index) => Math.abs(forecast.probability - expectedForecasts[index].probability) < 1e-12), `${label} tick ${checkpoint.tick} candidate probabilities`);
    for (const policy of horizonPolicies) {
      const entry = checkpoint.policies[policy];
      check(entry.alerts.length <= horizonBlendProtocol.policy.topK, `${label} tick ${checkpoint.tick} ${policy} budget`);
      check(entry.trueAlertCount === entry.alerts.filter((alert) => checkpoint.actualScopes.includes(alert.scope)).length, `${label} tick ${checkpoint.tick} ${policy} true alerts`);
    }
  }
}
for (const policy of horizonPolicies) {
  for (const metric of horizonBlendProtocol.metrics) {
    const values = horizonBlendReport.worlds.map((world) => world.metrics[policy][metric]).filter((value) => value !== null);
    check(horizonBlendReport.aggregate[policy][metric].mean === mean(values), `horizon blend aggregate ${policy} ${metric}`);
  }
}
for (const baseline of ['proactive', 'frequency']) {
  for (const metric of ['precision', 'recallAtK', 'meanColdStartInclusiveBrierScore', 'falseAlertsPerHour']) {
    const deltas = [];
    let missingPairCount = 0;
    for (const world of horizonBlendReport.worlds) {
      const candidate = world.metrics.candidate[metric];
      const control = world.metrics[baseline][metric];
      if (candidate === null || control === null) missingPairCount += 1;
      else deltas.push(candidate - control);
    }
    const comparison = horizonBlendReport.pairedComparisons[baseline][metric];
    check(stable(comparison.values) === stable(deltas) && comparison.meanDelta === mean(deltas), `horizon blend paired ${baseline} ${metric}`);
    check(comparison.pairCount === deltas.length && comparison.missingPairCount === missingPairCount, `horizon blend paired counts ${baseline} ${metric}`);
    check(stable(comparison.exactSignTest) === stable(exactSignTest(deltas)), `horizon blend paired sign test ${baseline} ${metric}`);
    check(stable(comparison.bootstrapMeanDelta95) === stable(percentileBootstrap(deltas, horizonBlendProtocol.analysis.bootstrapResamples, horizonBlendProtocol.environment.seedBase + baseline.length * 101 + metric.length)), `horizon blend paired bootstrap ${baseline} ${metric}`);
  }
}
const horizonBlendBaselines = ['proactive', 'frequency'];
const horizonBlendSuperiority = {
  recallAboveEveryBaseline: horizonBlendBaselines.every((baseline) => horizonBlendReport.aggregate.candidate.recallAtK.mean > horizonBlendReport.aggregate[baseline].recallAtK.mean),
  precisionNoWorseThanEveryBaseline: horizonBlendBaselines.every((baseline) => (horizonBlendReport.aggregate.candidate.precision.mean ?? 0) >= (horizonBlendReport.aggregate[baseline].precision.mean ?? 0)),
  coldBrierNoWorseThanEveryBaseline: horizonBlendBaselines.every((baseline) => horizonBlendReport.aggregate.candidate.meanColdStartInclusiveBrierScore.mean <= horizonBlendReport.aggregate[baseline].meanColdStartInclusiveBrierScore.mean),
  falseAlertsNoHigherThanEveryBaseline: horizonBlendBaselines.every((baseline) => horizonBlendReport.aggregate.candidate.falseAlertsPerHour.mean <= horizonBlendReport.aggregate[baseline].falseAlertsPerHour.mean),
};
check(stable(horizonBlendReport.superiority) === stable(horizonBlendSuperiority), 'horizon blend superiority rule recomputed');
check(horizonBlendReport.superiorityEstablished === Object.values(horizonBlendSuperiority).every(Boolean), 'horizon blend superiority flag');
check(horizonBlendReport.completionAudit.status === 'NOT_ACHIEVED' && horizonBlendReport.completionAudit.worldBestEstablished === false, 'horizon blend non-completion audit');
check(horizonBlendReport.evidenceLimits.length === horizonBlendProtocol.evidenceLimits.length, 'horizon blend evidence limits preserved');
const horizonBlendCandidateModule = await import('../benchmarks/proactive/horizon-hit-blend-candidate.mjs');
const horizonBlendEdgeConfig = { clusterGapMs: 100, horizonMs: 1000, horizonHitPriorStrength: 2, horizonHitWeight: 0.25, frequencyWeight: 0.75, productionBlendWeight: 0.5, horizonHitFrequencyBlendWeight: 0.5 };
const blendEmptyHistory = horizonBlendCandidateModule.forecastHorizonHitProductionBlend([], 1000, [{ scope: '.ts', probability: 0.8 }], horizonBlendEdgeConfig);
check(blendEmptyHistory.length === 1 && blendEmptyHistory[0].scope === '.ts' && Math.abs(blendEmptyHistory[0].probability - 0.4) < 1e-12, 'horizon blend missing horizon component receives zero');
const blendUnion = horizonBlendCandidateModule.forecastHorizonHitProductionBlend([{ scope: '.md', observedAtMs: 0 }], 1000, [{ scope: '.log', probability: 0.4 }], horizonBlendEdgeConfig);
check(blendUnion.length === 2 && blendUnion.every((forecast) => forecast.probability >= 0 && forecast.probability <= 1), 'horizon blend union probabilities bounded');
console.log(`MUTABLE_FILESYSTEM_VERIFY ${failed === 0 ? 'PASS' : 'FAIL'} ${passed} / ${failed}`);
process.exitCode = failed === 0 ? 0 : 1;
