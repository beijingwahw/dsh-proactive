// node --import tsx scripts/verify-scope-hazard.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ScopeHazardModel, SCOPE_HAZARD_MAX_EVENTS } from '../src/scope-hazard.ts';
import { WorldModel } from '../src/world-model.ts';
import { ProactiveStateStore } from '../src/runtime/proactive-state-store.ts';
import {
  ScopeHazardPolicy,
  filesystemExtension,
  ingestScopeHazardSignal,
  resolveScopeHazardPolicyConfig,
} from '../src/runtime/scope-hazard-policy.ts';
import { AutonomyLoop } from '../src/autonomy-loop.ts';
import { GoalEngine } from '../src/goal-engine.ts';
import { MetaCognitionEngine } from '../src/meta-cognition.ts';
import { StrategyEvolutionEngine } from '../src/strategy-evolution.ts';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const benchmarkDir = path.join(repoRoot, 'benchmarks/proactive');
const fixturePath = path.join(benchmarkDir, 'scope-hazard-development-fixture.json');
const reportPath = path.join(benchmarkDir, 'open-world-filesystem-v2-development-report.json');
const protocolPath = path.join(benchmarkDir, 'open-world-filesystem-v2.protocol.json');
const eventsPath = path.join(benchmarkDir, 'open-world-filesystem-events.jsonl');
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fileHash = (file) => hash(fs.readFileSync(file));
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
const protocol = JSON.parse(fs.readFileSync(protocolPath, 'utf8'));
let passed = 0;
let failed = 0;

async function check(name, run) {
  try {
    await run();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function populatedModel() {
  const model = new ScopeHazardModel(fixture.config);
  const excluded = protocol.excludedExtensionPatterns.map((pattern) => new RegExp(pattern));
  for (const event of fixture.rawEvents) {
    if (!excluded.some((pattern) => pattern.test(event.extension))) model.observeScopeEvent(event.extension, event.monotonicMs);
  }
  return model;
}

function comparableForecast(forecast) {
  return { scope: forecast.scope, probability: forecast.probability, priorChangeCount: forecast.priorChangeCount };
}

check('frozen development fixture and source hashes are preserved', () => {
  assert.equal(fileHash(fixturePath), '04bc7791ea436babe4cdba968364029dbb320dbbf9a3d83ed4b4abc91b07dd01');
  assert.equal(fileHash(reportPath), '024ab603901b7f0c2b845cd6e9b40828af3e46ee1568159eeeaf539445e764dd');
  assert.equal(fileHash(protocolPath), '2f7668f6867a578b20af8e8258081c64798118850d15363845ee7cc8ad86ea3d');
  assert.equal(fileHash(eventsPath), fixture.source.eventsSha256);
  assert.equal(fixture.source.protocolSha256, fileHash(protocolPath));
  assert.equal(fixture.source.reportSha256, fileHash(reportPath));
  assert.deepEqual(fixture.expected.checkpoints, report.checkpoints);
});

check('runtime forecasts are numerically equivalent to frozen benchmark checkpoints', () => {
  const model = populatedModel();
  for (const expected of fixture.expected.checkpoints) {
    const actual = model.forecastScopeChanges(expected.atMs);
    assert.equal(actual.atMs, expected.atMs);
    assert.equal(actual.horizonEndMs, expected.horizonEndMs);
    assert.equal(actual.priorChangeCount, expected.priorChangeCount);
    assert.equal(actual.knownScopeCount, expected.knownScopeCount);
    assert.equal(actual.globalRatePerSecond, expected.globalRatePerSecond);
    assert.deepEqual(actual.forecasts.slice(0, fixture.config.topK).map(comparableForecast), expected.alerts);
    assert.deepEqual(model.predictScopeChanges(expected.atMs).map(comparableForecast), expected.alerts);
  }
});

check('cold start and chronological forecasts do not leak future events', () => {
  const empty = new ScopeHazardModel(fixture.config);
  const cold = empty.forecastScopeChanges(fixture.rawEvents[0].monotonicMs);
  assert.equal(cold.priorChangeCount, 0);
  assert.equal(cold.knownScopeCount, 0);
  assert.deepEqual(cold.forecasts, []);
  const model = populatedModel();
  const expected = fixture.expected.checkpoints[0];
  assert.deepEqual(model.forecastScopeChanges(expected.atMs).forecasts.slice(0, fixture.config.topK).map(comparableForecast), expected.alerts);
  for (const forecast of model.forecastScopeChanges(expected.atMs).forecasts) {
    const latest = fixture.rawEvents.filter((event) => event.extension === forecast.scope && event.monotonicMs <= expected.atMs).at(-1);
    assert.equal(forecast.lastObservedAt, latest?.monotonicMs);
  }
});

check('scope event validation rejects out-of-order and unsafe input', () => {
  const model = new ScopeHazardModel({ maxEvents: 2 });
  model.observeScopeEvent('.ts', 1000);
  assert.throws(() => model.observeScopeEvent('.ts', 999), /chronological/);
  assert.throws(() => model.observeScopeEvent('bad\nscope', 1001), /unsafe control/);
  assert.throws(() => model.observeScopeEvent('.ts', Number.NaN), /finite number/);
  model.observeScopeEvent('.js', 1001);
  model.observeScopeEvent('.ts', 1002);
  assert.deepEqual(model.serialize().events, [
    { scope: '.js', observedAt: 1001 },
    { scope: '.ts', observedAt: 1002 },
  ]);
  assert.equal(model.forecastScopeChanges(1003).knownScopeCount, 2);
});

check('periodic forecasts require stable prior intervals and never leak future events', () => {
  const config = { clusterGapMs: 0, periodicForecastEnabled: true, periodicMinIntervals: 5, periodicToleranceMs: 10, forecastHorizonMs: 2000 };
  const periodic = new ScopeHazardModel(config);
  const baseline = new ScopeHazardModel({ ...config, periodicForecastEnabled: false });
  for (const at of [1000, 2000, 3000, 4000, 5000, 6000]) {
    periodic.observeScopeEvent('.ts', at);
    baseline.observeScopeEvent('.ts', at);
  }
  const upcoming = periodic.forecastScopeChanges(6500).forecasts[0];
  assert.equal(upcoming.probability, 0.9);
  assert.equal(baseline.forecastScopeChanges(6500).forecasts[0].probability < 0.9, true, 'disabled baseline remains below periodic probability');
  assert.deepEqual(periodic.forecastScopeChanges(6500).forecasts[0].lastObservedAt, 6000);
  assert.equal(periodic.forecastScopeChanges(8500).forecasts[0].probability < 0.9, true, 'missed periodic due time falls back');
  const shortHorizon = new ScopeHazardModel({ ...config, forecastHorizonMs: 400 });
  for (const at of [1000, 2000, 3000, 4000, 5000, 6000]) shortHorizon.observeScopeEvent('.ts', at);
  assert.equal(shortHorizon.forecastScopeChanges(6500).forecasts[0].probability < 0.9, true, 'due time outside horizon is not promoted');
  const irregular = new ScopeHazardModel(config);
  for (const at of [1000, 2000, 3000, 4000, 5000, 6500]) irregular.observeScopeEvent('.ts', at);
  assert.equal(irregular.forecastScopeChanges(7000).forecasts[0].probability < 0.9, true, 'unstable intervals are not promoted');
  const defaultModel = new ScopeHazardModel({ forecastHorizonMs: 2000 });
  for (const at of [1000, 2000, 3000, 4000, 5000, 6000]) defaultModel.observeScopeEvent('.ts', at);
  assert.equal(defaultModel.forecastScopeChanges(6500).forecasts[0].probability < 0.9, true, 'periodic inference is disabled by default');
});

check('v1 snapshots migrate to disabled periodic defaults and v2 round trips', () => {
  const current = new ScopeHazardModel({ periodicForecastEnabled: true });
  current.observeScopeEvent('.ts', 1000);
  const legacy = current.serialize();
  legacy.schemaVersion = 'dsh.scope-hazard.v1';
  delete legacy.config.periodicForecastEnabled;
  delete legacy.config.periodicMinIntervals;
  delete legacy.config.periodicToleranceMs;
  const restored = new ScopeHazardModel();
  restored.deserialize(legacy);
  assert.equal(restored.serialize().schemaVersion, 'dsh.scope-hazard.v2');
  assert.equal(restored.serialize().config.periodicForecastEnabled, false);
  assert.equal(restored.serialize().config.periodicMinIntervals, 5);
  assert.equal(restored.serialize().config.periodicToleranceMs, 1000);
  assert.throws(() => restored.deserialize({ ...current.serialize(), config: { ...current.serialize().config, periodicForecastEnabled: 'yes' } }), /boolean/);
  assert.throws(() => restored.deserialize({ ...current.serialize(), config: { ...current.serialize().config, periodicMinIntervals: 1 } }), /periodicMinIntervals/);
});

check('snapshot round trip preserves forecasts and rejects malformed state atomically', () => {
  const model = populatedModel();
  const snapshot = model.serialize();
  const restored = new ScopeHazardModel();
  restored.deserialize(JSON.parse(JSON.stringify(snapshot)));
  assert.deepEqual(restored.serialize(), snapshot);
  assert.deepEqual(restored.forecastScopeChanges(fixture.expected.checkpoints[0].atMs), model.forecastScopeChanges(fixture.expected.checkpoints[0].atMs));
  const before = restored.serialize();
  assert.throws(() => restored.deserialize({ ...snapshot, schemaVersion: 'dsh.scope-hazard.v3' }), /unsupported scope hazard snapshot version/);
  assert.throws(() => restored.deserialize({ ...snapshot, unknown: true }), /unknown field/);
  const unordered = JSON.parse(JSON.stringify(snapshot));
  [unordered.events[0].observedAt, unordered.events[1].observedAt] = [unordered.events[1].observedAt, unordered.events[0].observedAt];
  assert.throws(() => restored.deserialize(unordered), /chronological/);
  assert.deepEqual(restored.serialize(), before);
});

check('snapshot validation rejects unsafe keys and excessive event counts', () => {
  const model = new ScopeHazardModel();
  model.observeScopeEvent('.ts', 1000);
  const snapshot = model.serialize();
  assert.throws(() => model.deserialize(JSON.parse('{"schemaVersion":"dsh.scope-hazard.v1","config":{},"events":[],"__proto__":{}}')), /unsafe key/);
  assert.throws(() => model.deserialize({ ...snapshot, config: { ...snapshot.config, maxEvents: SCOPE_HAZARD_MAX_EVENTS + 1 } }), /maxEvents/);
  assert.throws(() => new ScopeHazardModel({ hazardPriorAlpha: 0 }), /hazardPriorAlpha/);
});

check('WorldModel attachment and proactive-state persistence preserve scope forecasts', () => {
  const world = new WorldModel();
  assert.equal(world.forecastScopeChanges(0), null);
  world.attachScopeHazard(fixture.config);
  const excluded = protocol.excludedExtensionPatterns.map((pattern) => new RegExp(pattern));
  for (const event of fixture.rawEvents) {
    if (!excluded.some((pattern) => pattern.test(event.extension))) world.observeScopeEvent(event.extension, event.monotonicMs);
  }
  const expected = world.predictScopeChanges(fixture.expected.checkpoints[0].atMs);
  const snapshot = world.serialize();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-scope-hazard-state-'));
  const statePath = path.join(root, 'proactive.json');
  const store = new ProactiveStateStore({ rootDir: root });
  store.save(statePath, { goals: null, worldModel: snapshot, curiosity: null, lessons: null, prospectiveMemory: null });
  const identity = (value) => value;
  const loaded = store.load(statePath, { goals: identity, worldModel: identity, curiosity: identity, lessons: identity, prospectiveMemory: identity });
  const restored = new WorldModel();
  restored.deserialize(loaded.worldModel);
  assert.deepEqual(restored.predictScopeChanges(fixture.expected.checkpoints[0].atMs), expected);
  const before = restored.serialize();
  const malformed = JSON.parse(JSON.stringify(before));
  malformed.scopeHazard.events[0].observedAt = malformed.scopeHazard.events[1].observedAt + 1;
  assert.throws(() => restored.deserialize(malformed), /chronological/);
  assert.deepEqual(restored.serialize(), before);
});

check('development evidence retains explicit non-completion claims', () => {
  assert.equal(fixture.completionAudit.status, 'NOT_ACHIEVED');
  assert.equal(fixture.completionAudit.worldBestEstablished, false);
  assert.equal(report.completionAudit.status, 'NOT_ACHIEVED');
  assert.equal(report.completionAudit.worldBestEstablished, false);
});

await check('scheduler scope policy is strictly opt-in and reattaches after restore', () => {
  const source = fs.readFileSync(path.join(repoRoot, 'src/index.ts'), 'utf8');
  assert.match(source, /scopeHazard\?\.enabled === true/);
  const restoreAt = source.indexOf('worldModel.deserialize(decoded.worldModel as never);');
  const reattachAt = source.indexOf('scopeHazardPolicy?.reattach();');
  const heartbeatStartAt = source.indexOf('autonomyLoop.start();');
  assert.ok(restoreAt >= 0 && reattachAt > restoreAt && heartbeatStartAt > reattachAt);
  const world = new WorldModel();
  assert.equal(world.forecastScopeChanges(0), null);
  world.attachScopeHazard();
  const snapshot = world.serialize();
  world.deserialize(snapshot);
  const policy = new ScopeHazardPolicy(world);
  policy.reattach();
  assert.deepEqual(world.serialize(), snapshot);
  const legacy = new WorldModel();
  const legacySnapshot = world.serialize();
  delete legacySnapshot.scopeHazard;
  legacy.deserialize(legacySnapshot);
  assert.equal(legacy.forecastScopeChanges(0), null);
  const legacyPolicy = new ScopeHazardPolicy(legacy);
  legacyPolicy.reattach();
  assert.notEqual(legacy.forecastScopeChanges(0), null);
});

await check('scheduler policy defaults and validation are deterministic and fail closed', () => {
  assert.deepEqual(resolveScopeHazardPolicyConfig(), {
    model: undefined,
    minProbability: 0.5,
    minPriorChanges: 1,
    maxScopeAgeMs: 3_600_000,
    cooldownMs: 300_000,
    maxInsightsPerTick: 3,
  });
  for (const value of [
    { minProbability: Number.NaN }, { minProbability: 1.1 }, { minPriorChanges: 0 },
    { minPriorChanges: 1.5 }, { maxScopeAgeMs: 0 }, { maxScopeAgeMs: 604_800_001 },
    { cooldownMs: -1 }, { maxInsightsPerTick: 0 },
    { unknown: true }, { toString: true }, { model: null },
  ]) assert.throws(() => resolveScopeHazardPolicyConfig(value));
  assert.deepEqual(resolveScopeHazardPolicyConfig({ model: { forecastHorizonMs: 1234 } }).model, { forecastHorizonMs: 1234 });
  const configuredWorld = new WorldModel();
  const configuredPolicy = new ScopeHazardPolicy(configuredWorld, {
    model: { forecastHorizonMs: 1234, topK: 2 },
  }, () => 2000);
  configuredPolicy.attach();
  assert.equal(configuredWorld.forecastScopeChanges(2000).horizonEndMs, 3234);
});

await check('host configuration schema exposes validated opt-in scope hazard settings', async () => {
  const { Config } = await import('../src/index.ts');
  const defaults = Config({}).autonomy.scopeHazard;
  assert.equal(defaults.enabled, false);
  assert.deepEqual(defaults.model, {});
  assert.equal(defaults.minProbability, 0.5);
  assert.equal(defaults.minPriorChanges, 1);
  assert.equal(defaults.maxScopeAgeMs, 3_600_000);
  assert.equal(defaults.cooldownMs, 300_000);
  assert.equal(defaults.maxInsightsPerTick, 3);
  const configured = Config({ autonomy: { scopeHazard: {
    enabled: true, minProbability: 0.2, maxScopeAgeMs: 12_345, model: {
      maxEvents: 50, periodicForecastEnabled: true, periodicMinIntervals: 6, periodicToleranceMs: 250,
    },
  } } }).autonomy.scopeHazard;
  assert.equal(configured.enabled, true);
  assert.equal(configured.minProbability, 0.2);
  assert.equal(configured.maxScopeAgeMs, 12_345);
  assert.equal(configured.model.maxEvents, 50);
  assert.equal(configured.model.periodicForecastEnabled, true);
  assert.equal(configured.model.periodicMinIntervals, 6);
  assert.equal(configured.model.periodicToleranceMs, 250);
  assert.throws(() => Config({ autonomy: { scopeHazard: { model: { periodicForecastEnabled: 'yes' } } } }));
  assert.throws(() => Config({ autonomy: { scopeHazard: { model: { periodicMinIntervals: 1 } } } }));
  assert.throws(() => Config({ autonomy: { scopeHazard: { model: { periodicToleranceMs: -1 } } } }));
  assert.throws(() => Config({ autonomy: { scopeHazard: { minProbability: 1.1 } } }));
  assert.throws(() => Config({ autonomy: { scopeHazard: { maxScopeAgeMs: 0 } } }));
  assert.throws(() => Config({ autonomy: { scopeHazard: { maxInsightsPerTick: 0 } } }));
});

await check('filesystem ingestion filters sources, transients, unsafe paths, and excess entries', () => {
  assert.equal(filesystemExtension('/tmp/a.TS'), '.ts');
  assert.equal(filesystemExtension('C:\\tmp\\a.test.mjs'), '.mjs');
  for (const value of [null, '', 'README', '.gitignore', '/tmp/a.tmp', '/tmp/a.swp', '/tmp/a\n.ts', `a.${'x'.repeat(40)}`]) {
    assert.equal(filesystemExtension(value), null);
  }
  const world = new WorldModel();
  const policy = new ScopeHazardPolicy(world);
  policy.attach();
  const makeSignal = (overrides = {}) => ({
    id: 'signal', type: 'code-change', description: 'files', source: 'fs:/tmp/project',
    payload: { files: ['/tmp/a.ts', '/tmp/b.tmp', '/tmp/c.js', 'README'] }, receivedAt: 1000, occurrences: 1,
    ...overrides,
  });
  assert.equal(policy.ingest(makeSignal({ source: 'webhook' })), 0);
  assert.equal(policy.ingest(makeSignal({ type: 'manual' })), 2);
  assert.equal(policy.ingest(makeSignal()), 2);
  assert.equal(policy.ingest(makeSignal({ payload: { files: Array.from({ length: 300 }, (_, index) => `/tmp/${index}.js`) }, receivedAt: 3000 })), 256);
  assert.equal(world.forecastScopeChanges(3000).knownScopeCount, 2);
});

await check('scheduler ingestion isolates per-signal model failures', () => {
  let reported = 0;
  const failure = new Error('capacity');
  const policy = { ingest: () => { throw failure; } };
  const signal = { type: 'code-change', source: 'filesystem' };
  assert.doesNotThrow(() => ingestScopeHazardSignal(policy, signal, (error) => {
    reported += 1;
    assert.equal(error, failure);
  }));
  assert.equal(reported, 1);
  assert.doesNotThrow(() => ingestScopeHazardSignal(null, signal, () => { reported += 1; }));
  assert.equal(reported, 1);
});

await check('scheduler advice enforces thresholds, cooldown, deterministic ordering, and tick budget', () => {
  let now = 6000;
  const world = new WorldModel();
  const policy = new ScopeHazardPolicy(world, {
    minProbability: 0.1, minPriorChanges: 1, cooldownMs: 1000, maxInsightsPerTick: 1,
  }, () => now);
  policy.attach();
  world.observeScopeEvent('.ts', 1000);
  const first = policy.advise();
  assert.equal(first.length, 1);
  assert.equal(first[0].category, 'scope-change-forecast');
  assert.deepEqual(policy.advise(), []);
  now += 999;
  assert.deepEqual(policy.advise(), []);
  now += 1;
  assert.equal(policy.advise().length, 1);

  const multiWorld = new WorldModel();
  const multi = new ScopeHazardPolicy(multiWorld, { minProbability: 0, maxInsightsPerTick: 1 }, () => now);
  multi.attach();
  for (const [index, extension] of ['.ts', '.js', '.py'].entries()) {
    multiWorld.observeScopeEvent(extension, 1000 + index * 2000);
  }
  const selected = new Set();
  for (let index = 0; index < 3; index += 1) {
    const insights = multi.advise();
    assert.equal(insights.length, 1);
    selected.add(insights[0].taskType);
  }
  assert.deepEqual(selected, new Set(['.ts', '.js', '.py']));

  const strictWorld = new WorldModel();
  const strict = new ScopeHazardPolicy(strictWorld, { minProbability: 0, minPriorChanges: 2 }, () => now);
  strict.attach();
  strictWorld.observeScopeEvent('.ts', 1000);
  assert.deepEqual(strict.advise(), []);
  const unattached = new ScopeHazardPolicy(new WorldModel());
  assert.deepEqual(unattached.advise(), []);
});

await check('scheduler advice suppresses stale scopes at the configured age boundary', () => {
  const boundaryWorld = new WorldModel();
  const boundary = new ScopeHazardPolicy(boundaryWorld, {
    minProbability: 0, maxScopeAgeMs: 5000,
  }, () => 6000);
  boundary.attach();
  boundaryWorld.observeScopeEvent('.ts', 1000);
  assert.equal(boundaryWorld.forecastScopeChanges(6000).forecasts[0].lastObservedAt, 1000);
  assert.equal(boundary.advise().length, 1);

  const staleWorld = new WorldModel();
  const stale = new ScopeHazardPolicy(staleWorld, {
    minProbability: 0, maxScopeAgeMs: 5000,
  }, () => 6001);
  stale.attach();
  staleWorld.observeScopeEvent('.ts', 1000);
  assert.deepEqual(stale.advise(), []);
});

function autonomyLoop(overrides = {}) {
  return new AutonomyLoop({
    goalEngine: new GoalEngine(),
    metaCognition: new MetaCognitionEngine(),
    evolution: new StrategyEvolutionEngine(),
    collectKpi: () => ({}),
    dispatchSubtask: () => 'signal',
    maintainer: { distillExperience: () => 0, applyForgettingCurve: () => ({ decayed: 0, forgotten: 0 }) },
    lessonProvider: () => [],
    ...overrides,
  });
}

await check('unattached and empty-advisor heartbeats remain behaviorally identical', async () => {
  const plain = await autonomyLoop().tick();
  const emptyAdvisor = await autonomyLoop({ scopeHazardAdvisor: () => [] }).tick();
  const normalize = ({ timestamp, ...report }) => report;
  assert.deepEqual(normalize(plain), normalize(emptyAdvisor));
});

await check('scope forecasts enter existing goal admission without bypassing decomposition', async () => {
  const world = new WorldModel();
  const policy = new ScopeHazardPolicy(world, { minProbability: 0.1 }, () => 2000);
  policy.attach();
  world.observeScopeEvent('.ts', 1000);
  const goals = new GoalEngine({
    decomposer: async () => [{ description: 'inspect recent TypeScript changes', taskType: '.ts' }],
  });
  const report = await autonomyLoop({ goalEngine: goals, scopeHazardAdvisor: () => policy.advise() }).tick();
  assert.ok(report.insightsCollected >= 1);
  assert.equal(report.goalsCreated, 1);
  assert.equal(goals.getAllGoals().length, 1);
  assert.equal(goals.getAllGoals()[0].subtasks.length, 1);
});

await check('scope advisor failures are isolated from heartbeat completion and persistence', async () => {
  let persisted = 0;
  const baseline = await autonomyLoop({ afterTick: () => { persisted += 1; } }).tick();
  const isolated = await autonomyLoop({
    scopeHazardAdvisor: () => { throw new Error('forecast unavailable'); },
    afterTick: () => { persisted += 1; },
  }).tick();
  assert.equal(persisted, 2);
  const normalize = ({ timestamp, ...report }) => report;
  assert.deepEqual(normalize(baseline), normalize(isolated));
});

console.log(`SCOPE_HAZARD_VERIFY PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exitCode = 1;
