// node --import tsx scripts/verify-proactive-state-persistence.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CuriosityEngine, CuriosityStateError, CURIOSITY_MAX_SNAPSHOT_BYTES } from '../src/curiosity-engine.ts';
import { CausalKernel } from '../src/core/causal-kernel.ts';
import { AutonomyLoop, AUTONOMY_MAX_LESSON_BACKLOG } from '../src/autonomy-loop.ts';
import { GoalEngine, GOAL_MAX_SNAPSHOT_GOALS } from '../src/goal-engine.ts';
import { WorldModel, WORLD_MAX_SNAPSHOT_STATS } from '../src/world-model.ts';
import {
  ProactiveStateStore,
  ProactiveStateStoreError,
  PROACTIVE_STATE_SCHEMA_VERSION,
} from '../src/runtime/proactive-state-store.ts';

let passed = 0;
let failed = 0;
async function check(name, run) {
  try {
    await run();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}`);
    console.error(error);
  }
}
function expectCode(run, code, ErrorType) {
  assert.throws(run, (error) => {
    assert.equal(error.name, ErrorType.name);
    assert.equal(error.code, code);
    return true;
  });
}
const provider = {
  getExposure: () => ({ alpha: 5, beta: 3, gamma: 1 }),
  getExperienceCounts: () => ({ alpha: 0, beta: 0, gamma: 0 }),
  getFailureRates: () => ({ alpha: 0, beta: 0, gamma: 0 }),
};
function configuredCuriosity() {
  const engine = new CuriosityEngine(provider);
  engine.attachAdaptiveExploration({ minRatio: 0.1, maxRatio: 0.8, alpha: 0.4 });
  engine.attachCurriculum({ levelCount: 4, threshold: 0.6, promoteR: 2, demoteS: 2 });
  return engine;
}
function insight(title) {
  return { source: 'reflection', category: 'quality', severity: 0.8, message: title, suggestion: title };
}
function lesson(id, title = `suggestion ${id}`) {
  return {
    id,
    timestamp: 1_700_000_000_000,
    taskType: 'coding',
    rootCause: 'transient',
    lesson: `lesson ${id}`,
    suggestion: title,
    signalDescription: `signal ${id}`,
  };
}
function autonomyLoop(afterTick) {
  return new AutonomyLoop({
    goalEngine: new GoalEngine(),
    metaCognition: {},
    evolution: {},
    collectKpi: () => ({}),
    dispatchSubtask: () => 'signal',
    maintainer: {},
    lessonProvider: () => [],
    afterTick,
  });
}
function expectValidation(run, code) {
  assert.throws(run, (error) => {
    assert.equal(error.name, 'PersistedStateValidationError');
    assert.equal(error.code, code);
    return true;
  });
}
function populatedCuriosity() {
  const engine = configuredCuriosity();
  engine.attachMapperBlindSpot(() => ({
    nodes: [{ members: ['alpha'] }, { members: ['beta', 'gamma'] }],
    edges: [[0, 1]],
  }));
  engine.attachCausalKernel(new CausalKernel());
  assert.equal(engine.proposeExplorations(20).length, 3);
  engine.recordExploration('alpha', false, 'first miss');
  engine.recordExploration('alpha', false, 'second miss');
  engine.recordExploration('alpha', false, 'third miss');
  engine.recordExploration('beta', true, 'new knowledge');
  assert.ok(engine.recordCausalExperiment({ from: 'cause', to: 'effect', setTo: true, hypothesis: 'causal link' }, true));
  assert.ok(engine.mapperBlindSpotView());
  return engine;
}
function values() {
  return {
    goals: [{ id: 'goal-1', title: 'restore before heartbeat', subtasks: [] }],
    worldModel: { stats: [], calibrations: [] },
    curiosity: populatedCuriosity().serialize(),
    lessons: { backlog: [], consumedLessonIds: ['lesson-1'] },
    prospectiveMemory: '{"version":1,"intentions":[]}',
  };
}
function deserializers() {
  return {
    goals: (value) => value,
    worldModel: (value) => value,
    curiosity: (value) => JSON.parse(value),
    lessons: (value) => value,
    prospectiveMemory: (value) => JSON.parse(value),
  };
}
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-proactive-state-'));
try {
  console.log('Proactive state persistence verification');

  await check('completed autonomy heartbeats invoke durable-state persistence', async () => {
    let persisted = 0;
    const loop = autonomyLoop(() => { persisted += 1; });
    await loop.tick();
    await loop.tick();
    assert.equal(persisted, 2);
  });

  await check('curiosity roundtrip preserves all durable learning and behavior', () => {
    const source = populatedCuriosity();
    const serialized = source.serialize();
    const raw = JSON.parse(serialized);
    for (const field of ['explorationCounts', 'inFlightExplorations', 'noYieldCounts', 'explorations', 'causalExplorations', 'topoAxes', 'adaptiveLearning', 'curriculumLearning']) {
      assert.ok(Object.hasOwn(raw, field), `missing ${field}`);
    }
    assert.equal(raw.explorationCounts.find(([key]) => key === 'alpha')[1], 3);
    assert.deepEqual(raw.inFlightExplorations, ['gamma']);
    assert.equal(raw.noYieldCounts.find(([key]) => key === 'alpha')[1], 3);
    assert.equal(raw.causalExplorations.length, 1);
    assert.equal(raw.topoAxes.length, 3);
    const restored = configuredCuriosity();
    restored.deserialize(serialized);
    assert.equal(restored.serialize(), serialized);
    assert.equal(restored.getExplorationYield(), 0.25);
    assert.equal(restored.getCausalExplorations().length, 1);
    assert.deepEqual(restored.curriculumView(), source.curriculumView());
    assert.deepEqual(restored.adaptiveExplorationView(), source.adaptiveExplorationView());
    const next = restored.proposeExplorations(3);
    assert.ok(next.length > 0);
    assert.ok(next.every((entry) => entry.taskType !== 'alpha' && entry.taskType !== 'gamma'));
    assert.ok(!serialized.includes('getExposure'));
    assert.ok(!Object.hasOwn(raw, 'config'));
  });

  await check('curiosity rejects malformed, unsafe, incompatible, and oversize state atomically', () => {
    const target = populatedCuriosity();
    const before = target.serialize();
    const valid = JSON.parse(before);
    const cases = [];
    cases.push(['{', 'INVALID_SNAPSHOT']);
    cases.push(['null', 'INVALID_SNAPSHOT']);
    cases.push([JSON.stringify({ ...valid, version: 2 }), 'UNSUPPORTED_VERSION']);
    cases.push([JSON.stringify({ ...valid, extra: true }), 'INVALID_SNAPSHOT']);
    const duplicate = structuredClone(valid);
    duplicate.explorationCounts.push(duplicate.explorationCounts[0]);
    cases.push([JSON.stringify(duplicate), 'INVALID_SNAPSHOT']);
    const unsafe = structuredClone(valid);
    unsafe.explorationCounts.push(['__proto__', 1]);
    cases.push([JSON.stringify(unsafe), 'UNSAFE_KEY']);
    const badAxes = structuredClone(valid);
    badAxes.topoAxes[0][1].sparsity = 2;
    cases.push([JSON.stringify(badAxes), 'INVALID_SNAPSHOT']);
    const badCurriculum = structuredClone(valid);
    badCurriculum.curriculumLearning.successes = [1];
    cases.push([JSON.stringify(badCurriculum), 'INVALID_SNAPSHOT']);
    const badAdaptive = structuredClone(valid);
    badAdaptive.adaptiveLearning.yieldEwma = -1;
    cases.push([JSON.stringify(badAdaptive), 'INVALID_SNAPSHOT']);
    cases.push([JSON.stringify({ ...valid, note: 'x'.repeat(CURIOSITY_MAX_SNAPSHOT_BYTES) }), 'SNAPSHOT_TOO_LARGE']);
    for (const [index, [snapshot, code]] of cases.entries()) {
      try {
        expectCode(() => target.deserialize(snapshot), code, CuriosityStateError);
      } catch (error) {
        throw new Error(`curiosity rejection case ${index} (${code})`, { cause: error });
      }
      assert.equal(target.serialize(), before);
    }
    const proto = structuredClone(valid);
    Object.defineProperty(proto, '__proto__', { value: { polluted: true }, enumerable: true });
    expectCode(() => target.deserialize(JSON.stringify(proto)), 'UNSAFE_KEY', CuriosityStateError);
    assert.equal(target.serialize(), before);
    assert.equal({}.polluted, undefined);
  });

  await check('curiosity attachment state is validated without serializing configuration', () => {
    const snapshot = populatedCuriosity().serialize();
    const noAdaptive = new CuriosityEngine(provider);
    noAdaptive.attachCurriculum({ levelCount: 4, threshold: 0.6, promoteR: 2, demoteS: 2 });
    const before = noAdaptive.serialize();
    expectCode(() => noAdaptive.deserialize(snapshot), 'INVALID_SNAPSHOT', CuriosityStateError);
    assert.equal(noAdaptive.serialize(), before);
    const raw = JSON.parse(snapshot);
    assert.equal(Object.hasOwn(raw.adaptiveLearning, 'minRatio'), false);
    assert.equal(Object.hasOwn(raw.adaptiveLearning, 'alpha'), false);
    assert.equal(Object.hasOwn(raw.curriculumLearning, 'levelCount'), false);
  });

  await check('goal restore validates a temporary engine atomically and preserves ID counters', async () => {
    const live = new GoalEngine();
    live.generateGoalsFromInsights([insight('live goal')]);
    const before = live.serialize();
    const source = new GoalEngine();
    const [created] = source.generateGoalsFromInsights([insight('snapshot goal')]);
    assert.equal((await source.decompose(created.id)).length, 1);
    const original = source.serialize();
    assert.equal(original[0].subtasks.length, 1);
    const valid = structuredClone(original);
    valid[0].id = 'goal-42';
    valid[0].subtasks[0].id = 'subtask-42';
    const cases = [
      ['null root', 'INVALID_SNAPSHOT', () => null],
      ['missing fields', 'INVALID_SNAPSHOT', () => [{ id: 'goal-9' }]],
      ['duplicate goal', 'INVALID_SNAPSHOT', () => [valid[0], structuredClone(valid[0])]],
      ['duplicate subtask', 'INVALID_SNAPSHOT', (draft) => { draft.subtasks.push(structuredClone(draft.subtasks[0])); }],
      ['non-finite score', 'INVALID_SNAPSHOT', (draft) => { draft.valueScore = Number.NaN; }],
      ['inconsistent value', 'INVALID_SNAPSHOT', (draft) => { draft.valueScore = 1; }],
      ['invalid timestamp', 'INVALID_SNAPSHOT', (draft) => { draft.createdAt = -1; }],
      ['malformed goal ID', 'INVALID_SNAPSHOT', (draft) => { draft.id = 'goal-1.5'; }],
      ['unknown dependency', 'INVALID_SNAPSHOT', (draft) => { draft.dependsOn = ['goal-404']; }],
      ['dependency cycle', 'INVALID_SNAPSHOT', (draft) => {
        draft.dependsOn = ['goal-43'];
        return [draft, { ...structuredClone(draft), id: 'goal-43', dependsOn: ['goal-42'] }];
      }],
      ['dispatched without signal', 'INVALID_SNAPSHOT', (draft) => { draft.subtasks[0].status = 'dispatched'; }],
      ['unsafe key', 'UNSAFE_KEY', (draft) => JSON.parse(`[{"id":"goal-1","__proto__":{"polluted":true}}]`)],
      ['oversize count', 'LIMIT_EXCEEDED', () => Array.from({ length: GOAL_MAX_SNAPSHOT_GOALS + 1 }, () => ({ id: 'goal-1' }))],
      ['oversize string', 'LIMIT_EXCEEDED', (draft) => { draft.title = 'x'.repeat(1_048_577); return [draft]; }],
    ];
    for (const [name, code, mutate] of cases) {
      const draft = structuredClone(valid[0]);
      const mutated = mutate(draft);
      const candidate = mutated === undefined ? draft : mutated;
      try {
        expectValidation(() => live.deserialize(Array.isArray(candidate) ? candidate : [candidate]), code);
      } catch (error) {
        throw new Error(`goal rejection: ${name}`, { cause: error });
      }
      assert.deepEqual(live.serialize(), before, name);
    }
    assert.equal({}.polluted, undefined);
    const restored = new GoalEngine();
    restored.deserialize(valid);
    assert.deepEqual(restored.serialize(), JSON.parse(JSON.stringify(valid)));
    const [next] = restored.generateGoalsFromInsights([insight('next goal')]);
    assert.equal(next.id, 'goal-43');
    await restored.decompose(next.id);
    assert.equal(next.subtasks[0].id, 'subtask-43');
    assert.deepEqual(original[0].subtasks[0].id, 'subtask-1');
  });

  await check('world restore rejects malformed or inconsistent statistics without changing live state', () => {
    const now = Date.now();
    const source = new WorldModel();
    source.observeArrival('alpha', now);
    source.predictArrivals(60_000);
    const valid = source.serialize();
    assert.equal(valid.pendingPredictions?.length, 1);
    valid.calibrations.push({ type: 'alpha', predicted: 2, actual: 1, error: 1, timestamp: now });
    const live = new WorldModel();
    live.observeArrival('old-type', now - 1000);
    const before = live.serialize();
    const cases = [
      ['null root', 'INVALID_SNAPSHOT', () => null],
      ['extra field', 'INVALID_SNAPSHOT', (draft) => { draft.extra = true; }],
      ['duplicate type', 'INVALID_SNAPSHOT', (draft) => { draft.stats.push(structuredClone(draft.stats[0])); }],
      ['non-finite number', 'INVALID_SNAPSHOT', (draft) => { draft.stats[0].timestamps[0] = Number.POSITIVE_INFINITY; }],
      ['fractional counter', 'INVALID_SNAPSHOT', (draft) => { draft.stats[0].totalCount = 1.5; }],
      ['invalid timestamp', 'INVALID_SNAPSHOT', (draft) => { draft.stats[0].lastSeenAt = Number.NaN; }],
      ['unordered timestamps', 'INVALID_SNAPSHOT', (draft) => { draft.stats[0].timestamps = [now, now - 1]; }],
      ['histogram length', 'INVALID_SNAPSHOT', (draft) => { draft.stats[0].hourHistogram.pop(); }],
      ['histogram sum', 'INVALID_SNAPSHOT', (draft) => { draft.stats[0].hourHistogram[0] += 1; }],
      ['unknown calibration type', 'INVALID_SNAPSHOT', (draft) => { draft.calibrations[0].type = 'missing'; }],
      ['inconsistent error', 'INVALID_SNAPSHOT', (draft) => { draft.calibrations[0].error = 2; }],
      ['duplicate pending prediction identity', 'INVALID_SNAPSHOT', (draft) => { draft.pendingPredictions.push(structuredClone(draft.pendingPredictions[0])); }],
      ['pending observed count exceeds arrivals', 'INVALID_SNAPSHOT', (draft) => { draft.pendingPredictions[0].observedCount = draft.stats[0].totalCount + 1; }],
      ['unsafe key', 'UNSAFE_KEY', (draft) => JSON.parse('{"stats":[],"calibrations":[],"__proto__":{"polluted":true}}')],
      ['oversize count', 'LIMIT_EXCEEDED', (draft) => { draft.stats = Array.from({ length: WORLD_MAX_SNAPSHOT_STATS + 1 }, () => structuredClone(draft.stats[0])); }],
    ];
    for (const [name, code, mutate] of cases) {
      const draft = structuredClone(valid);
      const mutated = mutate(draft);
      const candidate = mutated === undefined ? draft : mutated;
      try {
        expectValidation(() => live.deserialize(candidate), code);
      } catch (error) {
        throw new Error(`world rejection: ${name}`, { cause: error });
      }
      assert.deepEqual(live.serialize(), before, name);
    }
    assert.equal({}.polluted, undefined);
    const restored = new WorldModel();
    restored.deserialize(valid);
    assert.deepEqual(restored.serialize(), valid);
    const pending = valid.pendingPredictions[0];
    assert.equal(restored.settleCalibrations(pending.windowEnd).length, 1);
  });

  await check('world forecasts retain independent windows and count arrivals before timestamp-ring pruning', () => {
    const realNow = Date.now;
    const base = 1_700_000_000_000;
    try {
      // A one-entry ring forces the first arrival out of retained timestamps.
      const world = new WorldModel({ maxTimestampsPerType: 1 });
      Date.now = () => base + 2_000;
      world.observeArrival('burst', base);
      world.predictArrivals(5_000); // [base+2s, base+7s]
      Date.now = () => base + 3_000;
      world.predictArrivals(5_000); // [base+3s, base+8s], must not overwrite the first
      assert.equal(world.serialize().pendingPredictions.length, 2);
      Date.now = () => base + 4_500;
      world.observeArrival('burst', base + 4_500);
      Date.now = () => base + 5_500;
      world.observeArrival('burst', base + 5_500); // first arrival is now pruned from timestamps
      Date.now = () => base + 9_000;
      const settled = world.settleCalibrations();
      assert.equal(settled.length, 2);
      assert.deepEqual(settled.map((entry) => entry.actual), [2, 2]);
      assert.equal(world.serialize().pendingPredictions, undefined);
    } finally {
      Date.now = realNow;
    }
  });

  await check('lesson restore rejects every malformed entry atomically instead of filtering', () => {
    const live = autonomyLoop();
    const prior = { backlog: [lesson('old')], consumedLessonIds: ['consumed-old'] };
    live.deserializeLessonState(prior);
    const before = live.serializeLessonState();
    const valid = { backlog: [lesson('new')], consumedLessonIds: ['consumed-new'] };
    const cases = [
      ['primitive root', 'INVALID_SNAPSHOT', () => 'bad'],
      ['unknown field', 'INVALID_SNAPSHOT', (draft) => { draft.extra = true; }],
      ['wrong backlog type', 'INVALID_SNAPSHOT', (draft) => { draft.backlog = null; }],
      ['malformed second entry', 'INVALID_SNAPSHOT', (draft) => { delete draft.backlog[0].signalDescription; draft.backlog.push(lesson('other')); }],
      ['duplicate backlog id', 'INVALID_SNAPSHOT', (draft) => { draft.backlog.push(structuredClone(draft.backlog[0])); }],
      ['duplicate consumed id', 'INVALID_SNAPSHOT', (draft) => { draft.consumedLessonIds.push('consumed-new'); }],
      ['consumed backlog overlap', 'INVALID_SNAPSHOT', (draft) => { draft.consumedLessonIds.push('new'); }],
      ['legacy overlap with live consumed IDs', 'INVALID_SNAPSHOT', (draft) => {
        delete draft.consumedLessonIds;
        draft.backlog = [lesson('consumed-old')];
      }],
      ['invalid id', 'INVALID_SNAPSHOT', (draft) => { draft.consumedLessonIds.push(7); }],
      ['invalid root cause', 'INVALID_SNAPSHOT', (draft) => { draft.backlog[0].rootCause = 'other'; }],
      ['invalid timestamp', 'INVALID_SNAPSHOT', (draft) => { draft.backlog[0].timestamp = -1; }],
      ['inconsistent counterfactual', 'INVALID_SNAPSHOT', (draft) => {
        draft.backlog[0].counterfactual = { actualModel: 'a', bestAlternative: 'b', estimatedProb: 0.9, lower: 0, upper: 0.8, verdict: 'v', evidenceSamples: 2 };
      }],
      ['unsafe key', 'UNSAFE_KEY', (draft) => JSON.parse('{"backlog":[],"consumedLessonIds":[],"__proto__":{"polluted":true}}')],
      ['oversize backlog', 'LIMIT_EXCEEDED', (draft) => {
        draft.backlog = Array.from({ length: AUTONOMY_MAX_LESSON_BACKLOG + 1 }, (_, index) => lesson(`bounded-${index}`));
      }],
      ['oversize string', 'LIMIT_EXCEEDED', (draft) => { draft.backlog[0].lesson = 'x'.repeat(8193); }],
    ];
    for (const [name, code, mutate] of cases) {
      const draft = structuredClone(valid);
      const mutated = mutate(draft);
      const candidate = mutated === undefined ? draft : mutated;
      try {
        expectValidation(() => live.deserializeLessonState(candidate), code);
      } catch (error) {
        throw new Error(`lesson rejection: ${name}`, { cause: error });
      }
      assert.deepEqual(live.serializeLessonState(), before, name);
    }
    assert.equal({}.polluted, undefined);
    const restored = autonomyLoop();
    restored.deserializeLessonState(valid);
    assert.deepEqual(restored.serializeLessonState(), valid);
  });

  await check('lesson restore keeps valid legacy partial-state and no-op compatibility', () => {
    const loop = autonomyLoop();
    const prior = { backlog: [lesson('old')], consumedLessonIds: ['consumed-old'] };
    loop.deserializeLessonState(prior);
    loop.deserializeLessonState(undefined);
    loop.deserializeLessonState(null);
    loop.deserializeLessonState({});
    assert.deepEqual(loop.serializeLessonState(), prior);
    loop.deserializeLessonState({ consumedLessonIds: ['replacement'] });
    assert.deepEqual(loop.serializeLessonState(), { backlog: prior.backlog, consumedLessonIds: ['replacement'] });
    loop.deserializeLessonState({ backlog: [lesson('replacement-backlog')] });
    assert.deepEqual(loop.serializeLessonState(), {
      backlog: [lesson('replacement-backlog')],
      consumedLessonIds: ['replacement'],
    });
  });

  await check('atomic save/load creates parents and roundtrips every bundle section', () => {
    const store = new ProactiveStateStore({ rootDir: tempRoot, maxBytes: 65_536 });
    const file = path.join('nested', 'state', 'proactive.json');
    const input = values();
    store.save(file, input);
    assert.deepEqual(store.read(file), input);
    assert.deepEqual(store.load(file, deserializers()), {
      ...input,
      curiosity: JSON.parse(input.curiosity),
      prospectiveMemory: JSON.parse(input.prospectiveMemory),
    });
    const disk = JSON.parse(fs.readFileSync(path.join(tempRoot, file), 'utf8'));
    assert.equal(disk.schemaVersion, PROACTIVE_STATE_SCHEMA_VERSION);
    assert.deepEqual(Object.keys(disk).sort(), ['schemaVersion', ...Object.keys(input)].sort());
    if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(tempRoot, file)).mode & 0o777, 0o600);
    assert.equal(fs.readdirSync(path.dirname(path.join(tempRoot, file))).some((name) => name.includes('.tmp.')), false);
  });

  await check('failed atomic rename preserves prior bytes and cleans temporary file', () => {
    const store = new ProactiveStateStore({ rootDir: tempRoot, maxBytes: 65_536 });
    const file = path.join(tempRoot, 'atomic.json');
    store.save(file, values());
    const before = fs.readFileSync(file);
    const rename = fs.renameSync;
    fs.renameSync = () => { throw new Error('simulated rename failure'); };
    try {
      expectCode(() => store.save(file, { ...values(), goals: [{ id: 'replacement' }] }), 'IO_ERROR', ProactiveStateStoreError);
    } finally {
      fs.renameSync = rename;
    }
    assert.deepEqual(fs.readFileSync(file), before);
    assert.equal(fs.readdirSync(tempRoot).some((name) => name.startsWith('atomic.json.tmp.')), false);
  });

  await check('invalid save data cannot alter an existing snapshot', () => {
    const store = new ProactiveStateStore({ rootDir: tempRoot, maxBytes: 65_536 });
    const file = path.join(tempRoot, 'invalid-save.json');
    store.save(file, values());
    const before = fs.readFileSync(file);
    const bad = values();
    bad.goals = [{ id: 'bad', callback() {} }];
    expectCode(() => store.save(file, bad), 'INVALID_STATE', ProactiveStateStoreError);
    assert.deepEqual(fs.readFileSync(file), before);
    const unsafe = values();
    Object.defineProperty(unsafe.lessons, '__proto__', { value: { polluted: true }, enumerable: true });
    expectCode(() => store.save(file, unsafe), 'UNSAFE_KEY', ProactiveStateStoreError);
    assert.deepEqual(fs.readFileSync(file), before);
  });

  await check('version mismatch and malformed schema fail before any deserializer', () => {
    const store = new ProactiveStateStore({ rootDir: tempRoot, maxBytes: 65_536 });
    const file = path.join(tempRoot, 'schema.json');
    const snapshot = { schemaVersion: PROACTIVE_STATE_SCHEMA_VERSION, ...values() };
    fs.writeFileSync(file, JSON.stringify({ ...snapshot, schemaVersion: 'future.v9' }));
    let calls = 0;
    const callbacks = Object.fromEntries(Object.keys(deserializers()).map((key) => [key, (value) => { calls += 1; return value; }]));
    expectCode(() => store.load(file, callbacks), 'VERSION_MISMATCH', ProactiveStateStoreError);
    assert.equal(calls, 0);
    delete snapshot.lessons;
    fs.writeFileSync(file, JSON.stringify(snapshot));
    expectCode(() => store.load(file, callbacks), 'INVALID_STATE', ProactiveStateStoreError);
    assert.equal(calls, 0);
  });

  await check('oversize, corrupt, truncated, and invalid UTF-8 files fail closed', () => {
    const file = path.join(tempRoot, 'corrupt.json');
    const bounded = new ProactiveStateStore({ rootDir: tempRoot, maxBytes: 256 });
    fs.writeFileSync(file, 'x'.repeat(257));
    expectCode(() => bounded.read(file), 'FILE_TOO_LARGE', ProactiveStateStoreError);
    for (const bytes of [Buffer.from('{'), Buffer.from('{"schemaVersion":'), Buffer.from([0xff, 0xfe, 0xfd])]) {
      fs.writeFileSync(file, bytes);
      expectCode(() => bounded.read(file), 'INVALID_JSON', ProactiveStateStoreError);
    }
    const store = new ProactiveStateStore({ rootDir: tempRoot, maxBytes: 65_536 });
    store.save(file, values());
    const complete = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, complete.slice(0, Math.floor(complete.length / 2)));
    expectCode(() => store.read(file), 'INVALID_JSON', ProactiveStateStoreError);
    fs.writeFileSync(file, `${' '.repeat(65_536)}${complete}`);
    expectCode(() => store.read(file), 'FILE_TOO_LARGE', ProactiveStateStoreError);
    expectCode(() => store.save(file, { ...values(), goals: 'x'.repeat(65_536) }), 'FILE_TOO_LARGE', ProactiveStateStoreError);
  });

  await check('unsafe snapshot keys are rejected without prototype pollution', () => {
    const store = new ProactiveStateStore({ rootDir: tempRoot, maxBytes: 65_536 });
    const file = path.join(tempRoot, 'unsafe.json');
    const snapshot = { schemaVersion: PROACTIVE_STATE_SCHEMA_VERSION, ...values() };
    snapshot.goals = JSON.parse('[{"id":"goal","__proto__":{"polluted":true}}]');
    fs.writeFileSync(file, JSON.stringify(snapshot));
    expectCode(() => store.read(file), 'UNSAFE_KEY', ProactiveStateStoreError);
    assert.equal({}.polluted, undefined);
    const root = JSON.parse(JSON.stringify({ schemaVersion: PROACTIVE_STATE_SCHEMA_VERSION, ...values() }));
    Object.defineProperty(root, 'constructor', { value: { polluted: true }, enumerable: true });
    fs.writeFileSync(file, JSON.stringify(root));
    expectCode(() => store.read(file), 'UNSAFE_KEY', ProactiveStateStoreError);
    assert.equal({}.polluted, undefined);
  });

  await check('decoder failure returns no partial bundle and leaves live state untouched', () => {
    const store = new ProactiveStateStore({ rootDir: tempRoot, maxBytes: 65_536 });
    const file = path.join(tempRoot, 'decode.json');
    store.save(file, values());
    const live = { goals: [{ id: 'old-goal' }], worldModel: { old: true }, curiosity: null, lessons: null, prospectiveMemory: null };
    const before = structuredClone(live);
    const callbacks = deserializers();
    callbacks.lessons = () => { throw new Error('invalid lesson schema'); };
    assert.throws(() => store.load(file, callbacks), (error) => error.name === 'ProactiveStateStoreError' && error.code === 'DESERIALIZE_FAILED' && error.section === 'lessons');
    assert.deepEqual(live, before);
  });

  await check('configured root rejects traversal and absolute escapes', () => {
    const root = path.join(tempRoot, 'confined');
    fs.mkdirSync(root);
    const store = new ProactiveStateStore({ rootDir: root, maxBytes: 65_536 });
    expectCode(() => store.save('../escape.json', values()), 'PATH_OUTSIDE_ROOT', ProactiveStateStoreError);
    expectCode(() => store.read(path.join(tempRoot, 'absolute-escape.json')), 'PATH_OUTSIDE_ROOT', ProactiveStateStoreError);
    assert.equal(fs.existsSync(path.join(tempRoot, 'escape.json')), false);
    const input = values();
    store.save('inside.json', input);
    assert.deepEqual(store.read('inside.json'), input);
  });

  await check('symlink confinement is enforced where the platform permits links', () => {
    const root = path.join(tempRoot, 'links');
    const outside = path.join(tempRoot, 'outside');
    fs.mkdirSync(root);
    fs.mkdirSync(outside);
    try {
      fs.symlinkSync(outside, path.join(root, 'jump'), process.platform === 'win32' ? 'junction' : 'dir');
    } catch (error) {
      if (error.code === 'EPERM' || error.code === 'EACCES') {
        console.log('SKIP symlink creation not permitted');
        return;
      }
      throw error;
    }
    const store = new ProactiveStateStore({ rootDir: root, maxBytes: 65_536 });
    expectCode(() => store.save('jump/escape.json', values()), 'INVALID_PATH', ProactiveStateStoreError);
    assert.equal(fs.existsSync(path.join(outside, 'escape.json')), false);
  });
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}

console.log(`\nProactive state persistence: ${passed} passed / ${failed} failed`);
if (failed > 0) process.exitCode = 1;
