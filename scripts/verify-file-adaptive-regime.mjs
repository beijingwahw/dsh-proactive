// node --import tsx scripts/verify-file-adaptive-regime.mjs
// Independent fixed drift regression for the adaptive transfer mode.  The
// host supplies labels only to the file fixture and scores the original
// settled receipts.  The learner never receives a synthetic label.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FileChangeDomain } from '../src/runtime/file-change-domain.ts';
import { compileFileChangeSkill } from '../src/runtime/file-change-skill.ts';
import { acceptsFileConfiguration } from '../src/runtime/file-change-contract.ts';

const scopes = ['s0', 's1'];
const sourceTasks = 12;
const targetTasks = 16;
const base = 1000000;
const step = 3000;
const actionEntropy = {
  method: 'host-uniform-48.v1', sourceId: 'adaptive-regime-fixed.v1',
  draw: (taskId, stage) => {
    const match = taskId.match(/(?:train|eval)-(\d+)$/);
    const index = Number(match?.[1] ?? 0);
    let state = (Math.imul(index + 1, 2654435761) + (stage === 'action' ? 2246822519 : 3266489917)) >>> 0;
    state = Math.imul(state ^ (state >>> 16), 2246822519) >>> 0;
    return state * 65536 + ((state ^ (state >>> 13)) & 0xffff);
  },
};

function inputs(root) {
  fs.mkdirSync(path.join(root, 'input'), { recursive: true });
  for (const scope of scopes) fs.writeFileSync(path.join(root, 'input', `${scope}.txt`), JSON.stringify({ schema: 'config.v1', revision: 0, value: 1, unit: 'ms' }));
}

function writeLabels(root, revision, valid) {
  for (let i = 0; i < scopes.length; i++) {
    fs.writeFileSync(path.join(root, 'input', `${scopes[i]}.txt`), JSON.stringify({
      schema: 'config.v1', revision, value: valid[i] ? 42 + i : -1, unit: 'ms',
    }));
  }
}

async function settleTask(fixture, index, phase, valid) {
  const start = fixture.nextStart(index, phase);
  const task = { id: `${fixture.id}-${phase}-${index}`, phase, windowStart: start, windowEnd: start + 1000, deadlineAt: start + 2000 };
  fixture.setNow(start);
  const planned = await fixture.domain.plan(task);
  assert.equal(planned.task.id, task.id);
  fixture.setNow(task.windowEnd);
  writeLabels(fixture.root, index + 1, valid);
  await fixture.domain.prepareAction(task.id);
  await fixture.domain.execute(task.id, 'ordinary');
  fixture.setNow(task.deadlineAt);
  const record = fixture.domain.settle(task.id);
  assert.ok(record.verdict && typeof record.verdict.goalAchieved === 'boolean', `${fixture.id} unresolved result`);
  assert.equal(record.observation?.at, task.deadlineAt);
  return record;
}

function score(records, schedule) {
  let goals = 0;
  for (const [i, record] of records.entries()) {
    const valid = schedule[i][scopes.indexOf(record.decision.chosenModel)];
    // The independent score is derived from the actual selected scope and the
    // registered fixture schedule.  It does not trust a learner-reported score.
    const bytes = record.observation?.files?.[record.decision.chosenModel];
    const expected = Boolean(valid && record.observation && record.observation.at <= record.task.deadlineAt && typeof bytes === 'string' && acceptsFileConfiguration(bytes));
    assert.equal(record.verdict.goalAchieved, expected, `${record.task.id} goal semantics drifted`);
    goals += Number(expected);
  }
  return goals;
}

function stableDecision(record) {
  const context = record.decision.context;
  return {
    chosenModel: record.decision.chosenModel,
    predictions: record.decision.predictions,
    behaviorProbabilities: record.decision.behaviorProbabilities,
    policyVersion: record.decision.policyVersion,
    mode: context.mode,
    rawPredictions: context.rawPredictions,
    conditionalPredictions: context.conditionalPredictions,
    windowForecast: context.windowForecast,
    parameterAt: context.parameterAt,
    adaptiveRegime: context.adaptiveRegime,
  };
}

async function runCase(root, id, mode, skill, schedule) {
  inputs(root);
  let now = base + sourceTasks * step + 500;
  const options = {
    root, scopes, tenantId: `adaptive-regime/${id}`, seed: 8127,
    mode, objective: 'valid-config', forecast: 'task-window', information: 'none',
    conditionalMemory: { version: 'discounted-task-evidence.v1', halfLifeTasks: 4 }, actionSampling: 'epsilon-uniform-48.v1',
    actionEntropy, ...(skill ? { skill } : {}), now: () => now,
  };
  const domain = new FileChangeDomain(options);
  const records = [];
  for (let i = 0; i < targetTasks; i++) {
    const record = await settleTask({ id, root, domain, nextStart: () => now + (i ? step : 0), setNow: value => { now = value; } }, i, 'eval', schedule[i]);
    records.push(record);
    now = record.observation.at + 1000;
  }
  const learner = domain.learner.snapshot();
  return {
    id, mode, goals: score(records, schedule), choices: records.map(r => r.decision.chosenModel), records,
    adaptiveRegime: learner.adaptiveRegime ?? null,
    state: domain.snapshot(),
  };
}

function adaptiveOptions(root, id, nowRef, skill) {
  return {
    root, scopes, tenantId: `adaptive-regime/${id}`, seed: 8127,
    mode: 'adaptive', objective: 'valid-config', forecast: 'task-window', information: 'none',
    conditionalMemory: { version: 'discounted-task-evidence.v1', halfLifeTasks: 4 },
    actionSampling: 'epsilon-uniform-48.v1', actionEntropy,
    ...(skill ? { skill } : {}), now: () => nowRef.value,
  };
}

async function assertOneErrorRollback(root) {
  inputs(root);
  const clock = { value: base };
  const options = adaptiveOptions(root, 'one-error', clock);
  const domain = new FileChangeDomain(options);
  const record = await settleTask({
    id: 'one-error', root, domain, nextStart: () => clock.value, setNow: t => { clock.value = t; },
  }, 0, 'eval', [true, true]);
  // One surprising success has Brier error (1 - 1/4)^2. It must survive
  // rollback of a later preparation, including the original task clock.
  assert.equal(record.decision.predictions[record.decision.chosenModel], .25);
  assert.equal(record.verdict.goalAchieved, true);
  const before = domain.snapshot();
  const gate = before.learner.adaptiveRegime;
  assert.deepEqual([gate.active, gate.observations, gate.failures], [false, 1, 1]);
  const decompose = domain.goals.decompose;
  domain.goals.decompose = async () => { throw new Error('injected preparation fault'); };
  clock.value = base + step;
  try {
    await assert.rejects(domain.plan({
      id: 'fault', phase: 'eval', windowStart: clock.value, windowEnd: clock.value + 1000, deadlineAt: clock.value + 2000,
    }), /injected preparation fault/);
  } finally {
    domain.goals.decompose = decompose;
  }
  assert.deepEqual(domain.snapshot(), before);
  assert.deepEqual(new FileChangeDomain(options).snapshot(), before);
  for (const edit of [{observations: 0}, {observations: 2, failures: 2}, {active: true, preferred: 's1', openedAt: base, reason: 'prequential-brier-gate.v1'}]) {
    assert.throws(() => domain.learner.restore({...before.learner, adaptiveRegime: {...gate, ...edit}}), /invalid adaptive regime/);
  }
  assert.deepEqual(domain.snapshot(), before);
}

async function unchanged(domain, clock, id) {
  const task = { id, phase: 'eval', windowStart: clock.value, windowEnd: clock.value + 1000, deadlineAt: clock.value + 2000 };
  await domain.plan(task);
  clock.value = task.windowEnd;
  await domain.execute(id);
  clock.value = task.deadlineAt;
  const row = domain.settle(id);
  const scope = row.decision.chosenModel;
  assert.equal(row.observation.files[scope], row.baseline[scope]);
  assert.equal(row.verdict.reason, 'unchanged-file');
  assert.equal(row.verdict.conditionalEligible, false);
  return row;
}

async function assertConditionalIsolation(root) {
  inputs(root);
  const clock = { value: base };
  const options = {...adaptiveOptions(root, 'unchanged', clock), conditionalMemory: {version: 'pooled-task-evidence.v1', halfLifeTasks: 4}};
  const domain = new FileChangeDomain(options);
  const row = await unchanged(domain, clock, 'no-change');
  const saved = domain.snapshot();
  const memory = saved.learner.conditionalMemory;
  assert.deepEqual(memory.observed, {}, 'unchanged source cannot label configuration acceptance');
  for (const scope of scopes) assert.deepEqual(memory.arms[scope], {successes: 0, failures: 0});
  assert.deepEqual(saved.learner.world.scopeWindows.records[0].changes, {s0: false, s1: false});
  assert.equal(saved.learner.adaptiveRegime.observations, 1);
  assert.deepEqual(new FileChangeDomain(options).snapshot(), saved);

  // Historical v1 wrote the failed goal directly to the selected conditional
  // arm. Preserve the original receipts and only apply new semantics going forward.
  const legacy = JSON.parse(JSON.stringify(saved, (k, v) => k === 'adaptiveConditionalUpdate' ? undefined : v));
  const selected = row.decision.chosenModel;
  legacy.learner.conditionalMemory.arms[selected].failures = 1;
  legacy.learner.conditionalMemory.observed[selected] = false;
  fs.writeFileSync(path.join(root, 'state.json'), JSON.stringify(legacy));
  const migrated = new FileChangeDomain(options);
  assert.deepEqual(migrated.snapshot(), legacy);
  clock.value = base + step;
  const next = await unchanged(migrated, clock, 'no-change-again');
  assert.equal(next.decision.context.adaptiveConditionalUpdate, 'verified-change.v1');
  const after = migrated.snapshot();
  assert.deepEqual(after.learner.conditionalMemory.arms, legacy.learner.conditionalMemory.arms);
  assert.deepEqual(after.learner.conditionalMemory.observed, {});
  assert.deepEqual(new FileChangeDomain(options).snapshot(), after);

  clock.value = base + 2 * step;
  const task = {id: 'expired', phase: 'eval', windowStart: clock.value, windowEnd: clock.value + 1000, deadlineAt: clock.value + 2000};
  await migrated.plan(task);
  // Even an unexecuted decision with no labels yet cannot downgrade the
  // update rule after the first marked receipt.
  const stripped = JSON.stringify(migrated.snapshot(), function (key, value) {
    return key === 'adaptiveConditionalUpdate' && this.windowStart === task.windowStart ? undefined : value;
  });
  fs.writeFileSync(path.join(root, 'state.json'), stripped);
  assert.throws(() => new FileChangeDomain(options), /recovery contradicts/);
  clock.value = task.windowEnd;
  writeLabels(root, 1, [true, true]);
  await migrated.execute(task.id);
  clock.value = task.deadlineAt + 1;
  const late = migrated.settle(task.id);
  assert.equal(late.verdict.reason, 'verification-expired');
  assert.equal(late.verdict.conditionalEligible, false);
  const final = migrated.snapshot();
  assert.deepEqual(final.learner.conditionalMemory.arms, legacy.learner.conditionalMemory.arms);
  assert.deepEqual(final.learner.conditionalMemory.observed, {});
  assert.deepEqual(new FileChangeDomain(options).snapshot(), final);
}

async function assertIndependentQuerySurvives(root) {
  inputs(root);
  const clock = {value: base};
  const options = {...adaptiveOptions(root, 'query-only', clock), information: 'always',
    actionEntropy: {...actionEntropy, draw: () => 2 ** 48 - 1}};
  const domain = new FileChangeDomain(options);
  const task = {id: 'changed-query', phase: 'eval', windowStart: base, windowEnd: base + 1000, deadlineAt: base + 2000};
  const planned = await domain.plan(task);
  assert.equal(planned.information.decision.chosenModel, 'inspect:s0');
  fs.writeFileSync(path.join(root, 'input', 's0.txt'), JSON.stringify({schema: 'config.v1', revision: 1, value: 7, unit: 'ms'}));
  clock.value = task.windowEnd;
  await domain.execute(task.id);
  clock.value = task.deadlineAt;
  const row = domain.settle(task.id);
  assert.equal(row.decision.chosenModel, 's1');
  assert.equal(row.verdict.conditionalEligible, false);
  assert.equal(row.information.observation.bytes, row.observation.files.s0);
  const saved = domain.snapshot();
  assert.deepEqual(saved.learner.conditionalMemory.observed, {s0: true});
  assert.deepEqual(saved.learner.conditionalMemory.arms, {s0: {successes: 1, failures: 0}, s1: {successes: 0, failures: 0}});
  assert.deepEqual(saved.learner.plasticity.events.map(e => e.evidenceKind), ['verified-observation']);
  assert.deepEqual(new FileChangeDomain(options).snapshot(), saved);
}

async function runAdaptiveWithRestart(root, skill, schedule, restartAt) {
  inputs(root);
  const nowRef = { value: base + sourceTasks * step + 500 };
  const options = adaptiveOptions(root, 'adaptive', nowRef, skill);
  let domain = new FileChangeDomain(options);
  const records = [];
  for (let i = 0; i < targetTasks; i++) {
    const fixture = { id: 'adaptive', root, domain, nextStart: () => nowRef.value + (i ? step : 0), setNow: value => { nowRef.value = value; } };
    records.push(await settleTask(fixture, i, 'eval', schedule[i]));
    nowRef.value = records.at(-1).observation.at + 1000;
    if (i === 1) {
      const current = records[i], learner = domain.snapshot().learner;
      assert.equal(learner.adaptiveRegime.openedAt, current.observation.at);
      assert.equal(learner.lastEvidenceAt, current.observation.at);
      assert.deepEqual(learner.world.scopeWindows.records, [{
        id: current.decision.id + '/adaptive-regime/window', context: 'file-task/1000',
        windowStart: current.task.windowStart, windowEnd: current.task.windowEnd,
        observedAt: current.observation.at, changes: {s0: true, s1: true},
      }]);
    }
    if (i === 2) {
      assert.deepEqual(records[i].priorDecision.context.windowForecast.samples, {s0: 1, s1: 1});
      assert.deepEqual(records[i].priorDecision.context.rawPredictions, {s0: 2 / 3, s1: 2 / 3});
    }
    if (i + 1 === restartAt) {
      const before = domain.snapshot();
      const resumed = new FileChangeDomain(options);
      assert.deepEqual(resumed.learner.snapshot(), domain.learner.snapshot(), 'learner state changed across restart');
      assert.deepEqual(resumed.records(), domain.records(), 'receipt history changed across restart');
      assert.deepEqual(resumed.snapshot(), before, 'domain checkpoint changed across restart');
      domain = resumed;
    }
  }
  return { records, state: domain.snapshot(), learner: domain.learner.snapshot() };
}

async function assertAdaptiveTamperRejected(root, skill, schedule) {
  inputs(root);
  const nowRef = { value: base + sourceTasks * step + 500 };
  const options = adaptiveOptions(root, 'adaptive-tamper', nowRef, skill);
  const domain = new FileChangeDomain(options);
  for (let i = 0; i < 2; i++) {
    const record = await settleTask({ id: 'adaptive-tamper', root, domain, nextStart: () => nowRef.value + (i ? step : 0), setNow: value => { nowRef.value = value; } }, i, 'eval', schedule[i]);
    nowRef.value = record.observation.at + 1000;
  }
  const tampered = domain.snapshot();
  tampered.learner.adaptiveRegime.preferred = 's0';
  fs.writeFileSync(path.join(root, 'state.json'), JSON.stringify(tampered));
  assert.throws(() => new FileChangeDomain(options), /recovery contradicts|incompatible/, 'tampered adaptive checkpoint was accepted');
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'file-adaptive-regime-'));
  try {
    const checks = await Promise.allSettled([
      assertOneErrorRollback(path.join(root, 'one-error')),
      assertConditionalIsolation(path.join(root, 'unchanged')),
      assertIndependentQuerySurvives(path.join(root, 'query-only')),
    ]);
    const failures = checks.filter(c => c.status === 'rejected');
    assert.equal(failures.length, 0, failures.map(c => c.reason.stack).join('\n'));
    const sourceRoot = path.join(root, 'source'); inputs(sourceRoot);
    let sourceNow = base;
    const sourceOptions = {
      root: sourceRoot, scopes, tenantId: 'adaptive-regime/source', seed: 8127,
      mode: 'full', objective: 'valid-config', forecast: 'task-window', information: 'always', conditionalMemory: { version: 'discounted-task-evidence.v1', halfLifeTasks: 4 }, actionSampling: 'epsilon-uniform-48.v1', actionEntropy, now: () => sourceNow,
    };
    const source = new FileChangeDomain(sourceOptions);
    // The source role is deliberately stable on s0.  The target role reverses
    // the valid scope after transfer, creating a bounded, known drift.
    const sourceSchedule = Array.from({ length: sourceTasks }, () => [true, false]);
    for (let i = 0; i < sourceTasks; i++) {
      const start = base + i * step;
      sourceNow = start;
      const task = { id: `source-train-${i}`, phase: 'train', windowStart: start, windowEnd: start + 1000, deadlineAt: start + 2000 };
      await source.plan(task); sourceNow = task.windowEnd; writeLabels(sourceRoot, i + 1, sourceSchedule[i]);
      await source.prepareAction(task.id); await source.execute(task.id, 'ordinary'); sourceNow = task.deadlineAt; source.settle(task.id);
    }
    const training = source.snapshot();
    const skill = compileFileChangeSkill(training, { id: 'adaptive-regime-skill', createdAt: sourceNow + 100, validUntil: sourceNow + 10 ** 9 });
    const targetSchedule = Array.from({ length: targetTasks }, () => [false, true]);
    const cases = [];
    for (const [id, mode, transfer] of [['full', 'full', true], ['static', 'static', true], ['adaptive', 'adaptive', true], ['cold', 'full', false]]) {
      cases.push(await runCase(path.join(root, id), id, mode, transfer ? skill : undefined, targetSchedule));
    }
    const byId = Object.fromEntries(cases.map(c => [c.id, c]));
    const adaptive = byId.adaptive, full = byId.full, staticRun = byId.static, cold = byId.cold;
    assert.ok(adaptive.adaptiveRegime, 'adaptive mode must persist its regime state');
    assert.equal(adaptive.adaptiveRegime.version, 'adaptive-regime.v1');
    assert.equal(adaptive.adaptiveRegime.window, 2);
    assert.ok(adaptive.adaptiveRegime.observations >= adaptive.adaptiveRegime.window);
    assert.equal(adaptive.adaptiveRegime.active, true, 'target drift must open the adaptive gate');
    assert.ok(adaptive.adaptiveRegime.failures >= 0);
    assert.ok(adaptive.goals > full.goals, `adaptive ${adaptive.goals} did not exceed full ${full.goals}`);
    assert.ok(adaptive.goals > staticRun.goals, `adaptive ${adaptive.goals} did not exceed static ${staticRun.goals}`);
    const restartRoot = path.join(root, 'adaptive-restart');
    const restarted = await runAdaptiveWithRestart(restartRoot, skill, targetSchedule, 6);
    assert.deepEqual(restarted.records.map(r => r.decision.chosenModel), adaptive.choices, 'restart changed adaptive actions');
    assert.deepEqual(restarted.records.map(stableDecision), adaptive.records.map(stableDecision), 'restart changed frozen decision context');
    assert.deepEqual(restarted.records.map(r => r.verdict.goalAchieved), adaptive.records.map(r => r.verdict.goalAchieved), 'restart changed verified outcomes');
    assert.deepEqual(restarted.learner.adaptiveRegime, adaptive.adaptiveRegime, 'restart changed adaptive regime state');
    await assertAdaptiveTamperRejected(path.join(root, 'adaptive-tamper'), skill, targetSchedule);
    // Stable target control. The imported source regime remains applicable,
    // so ordinary verified outcomes must not manufacture a drift alarm.
    const noDriftSchedule = Array.from({ length: targetTasks }, () => [true, false]);
    const noDrift = await runCase(path.join(root, 'adaptive-no-drift'), 'adaptive-no-drift', 'adaptive', skill, noDriftSchedule);
    assert.ok(noDrift.adaptiveRegime, 'no-drift adaptive run must persist regime state');
    assert.equal(noDrift.adaptiveRegime.active, false, 'stable target falsely opened the adaptive gate');
    assert.equal(noDrift.adaptiveRegime.failures, 0, 'stable target retained a false drift failure');
    assert.ok(noDrift.adaptiveRegime.observations >= targetTasks, 'stable control did not score all settled outcomes');
    assert.equal(noDrift.goals, score(noDrift.records, noDriftSchedule), 'stable control score was not independently recomputed');
    // Cold is an informative control.  This regression does not claim that a
    // transfer can beat a fresh learner on every distribution.
    const report = {
      suite: 'file-adaptive-regime', version: 'adaptive-regime.v1',
      classification: 'synthetic-fixed-drift-with-real-file-effects',
      sourceTasks, targetTasks,
      source: { tenantId: sourceOptions.tenantId, records: training.records.length, schedule: sourceSchedule },
      runs: [...cases, noDrift].map(c => ({ id: c.id, mode: c.mode, goals: c.goals, choices: c.choices, adaptiveRegime: c.adaptiveRegime })),
      comparisons: {
        adaptiveVsFullGoals: adaptive.goals - full.goals,
        adaptiveVsStaticGoals: adaptive.goals - staticRun.goals,
        adaptiveVsColdGoals: adaptive.goals - cold.goals,
      },
      assertions: { gateOpened: true, adaptiveWindow: 2, adaptiveStrictlyExceedsFull: true, adaptiveStrictlyExceedsStatic: true, restartEquivalent: true, tamperRejected: true, noDriftGateClosed: true,
        oneErrorRollback: true, conditionalIsolation: true, legacyReplay: true, queryLabelPreserved: true, gateWindowRetained: true },
      limitations: [
        'One registered fixed drift trajectory with real local file effects.',
        'This verifies a gate and a bounded comparative result, not population-level causal superiority.',
        'Cold is a control and is not treated as an optimized deployment policy.',
      ],
    };
    console.log(JSON.stringify(report, null, 2));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });


