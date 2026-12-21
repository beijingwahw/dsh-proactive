import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runWorld } from './mutable-filesystem.mjs';

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptPath), '../..');
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fileSha256 = (file) => sha256(fs.readFileSync(file));
const stable = (value) => Array.isArray(value)
  ? `[${value.map(stable).join(',')}]`
  : value !== null && typeof value === 'object'
    ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`
    : JSON.stringify(value);
const mean = (values) => values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;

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

function binomial(n, k) {
  let result = 1;
  for (let index = 1; index <= k; index += 1) result = result * (n - index + 1) / index;
  return result;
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

const options = optionsFrom(process.argv.slice(2));
const protocolPath = path.resolve(options.protocol ?? path.join(repoRoot, 'benchmarks/proactive/periodic-filesystem.protocol.json'));
const outputPath = path.resolve(options.out ?? path.join(repoRoot, 'benchmarks/proactive/periodic-filesystem-report.json'));
const protocol = JSON.parse(fs.readFileSync(protocolPath, 'utf8'));
if (protocol.schemaVersion !== '1.2.0-periodic-mutable-filesystem-comparison') throw new Error('Unsupported protocol');
if (fs.existsSync(outputPath)) throw new Error(`Refusing to overwrite existing evidence: ${outputPath}`);
const { WorldModel } = await import(pathToFileURL(path.join(repoRoot, 'src/world-model.ts')).href);
const { ScopeHazardPolicy, filesystemExtension } = await import(pathToFileURL(path.join(repoRoot, 'src/runtime/scope-hazard-policy.ts')).href);
const strata = {};
for (const [name, stratum] of Object.entries(protocol.environment.strata)) {
  const configs = {};
  for (const enabled of [false, true]) {
    const runProtocol = structuredClone(protocol);
    Object.assign(runProtocol.environment, { seedBase: stratum.seedBase, schedule: stratum.schedule });
    runProtocol.policy.periodicForecastEnabled = enabled;
    const replays = [];
    for (let replayIndex = 0; replayIndex < protocol.environment.replayCount; replayIndex += 1) {
      const worlds = [];
      for (let worldIndex = 0; worldIndex < protocol.environment.worldCount; worldIndex += 1) {
        worlds.push(await runWorld(runProtocol, worldIndex, replayIndex, repoRoot, WorldModel, ScopeHazardPolicy, filesystemExtension));
      }
      replays.push(worlds);
    }
    const replayHashes = replays.map((worlds) => sha256(stable(worlds)));
    if (new Set(replayHashes).size !== 1) throw new Error(`Nondeterministic replay: ${name}/${enabled}`);
    const aggregate = Object.fromEntries(protocol.metrics.map((metric) => {
      const values = replays[0].map((world) => world.metrics.proactive[metric]).filter((value) => value !== null);
      return [metric, { mean: mean(values), values }];
    }));
    configs[String(enabled)] = { worlds: replays[0], replayHashes, aggregate };
  }
  const pairedComparisons = {};
  for (const metric of ['precision', 'recallAtK', 'meanBrierScoreAcrossKnownScopes', 'falseAlertsPerHour']) {
    const deltas = configs.true.worlds.map((world, index) => world.metrics.proactive[metric] - configs.false.worlds[index].metrics.proactive[metric]);
    pairedComparisons[metric] = {
      meanDelta: mean(deltas),
      exactSignTest: exactSignTest(deltas),
      bootstrapMeanDelta95: percentileBootstrap(deltas, protocol.analysis.bootstrapResamples, stratum.seedBase + metric.length),
      values: deltas,
    };
  }
  const uniqueSchedules = new Set(configs.false.worlds.map((world) => sha256(stable(world.schedule)))).size;
  strata[name] = {
    seedBase: stratum.seedBase,
    schedule: stratum.schedule,
    uniqueScheduleCount: uniqueSchedules,
    disabled: configs.false,
    enabled: configs.true,
    pairedComparisons,
  };
}
const periodicComparisons = strata.periodic.pairedComparisons;
const candidateAssessment = {
  viability: periodicComparisons.meanBrierScoreAcrossKnownScopes.meanDelta < 0
    && periodicComparisons.precision.meanDelta >= 0
    && periodicComparisons.recallAtK.meanDelta >= 0
    && periodicComparisons.falseAlertsPerHour.meanDelta <= 0,
  statisticalSupport: periodicComparisons.meanBrierScoreAcrossKnownScopes.exactSignTest.pTwoSided < 0.05
    && periodicComparisons.meanBrierScoreAcrossKnownScopes.bootstrapMeanDelta95.upper95 < 0,
  randomInvariance: stable(strata.random.disabled.worlds) === stable(strata.random.enabled.worlds),
};
candidateAssessment.supported = candidateAssessment.viability && candidateAssessment.statisticalSupport && candidateAssessment.randomInvariance;
const report = {
  schemaVersion: '1.2.0-periodic-mutable-filesystem-comparison-report',
  generatedAt: new Date().toISOString(),
  claim: 'CONTROLLED_PERIODIC_FILESYSTEM_FRESH_HOLDOUT_NOT_NATURAL_DEPLOYMENT_OR_WORLD_BEST_PROOF',
  protocolPath,
  protocolSha256: fileSha256(protocolPath),
  methodology: protocol.temporalContract,
  codeHashes: Object.fromEntries([
    'benchmarks/proactive/periodic-filesystem.mjs',
    'benchmarks/proactive/mutable-filesystem.mjs',
    'src/world-model.ts',
    'src/scope-hazard.ts',
    'src/runtime/scope-hazard-policy.ts',
  ].map((file) => [file, fileSha256(path.join(repoRoot, file))])),
  replay: { deterministicReplay: true, replayCount: protocol.environment.replayCount },
  strata,
  candidateAssessment,
  evidenceLimits: protocol.evidenceLimits,
  completionAudit: {
    objective: '世界上最好的主动智能',
    status: 'NOT_ACHIEVED',
    worldBestEstablished: false,
    missing: ['natural longitudinal mutable environment', 'external state-of-the-art baselines', 'human deployment-trust evidence', 'strict live-model baseline'],
  },
};
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, `${stable(report)}\n`);
console.log(JSON.stringify({
  status: 'PASS',
  outputPath,
  reportSha256: fileSha256(outputPath),
  strata: Object.fromEntries(Object.entries(strata).map(([name, value]) => [name, {
    uniqueScheduleCount: value.uniqueScheduleCount,
    disabled: value.disabled.aggregate,
    enabled: value.enabled.aggregate,
    pairedComparisons: value.pairedComparisons,
  }])),
}, null, 2));
