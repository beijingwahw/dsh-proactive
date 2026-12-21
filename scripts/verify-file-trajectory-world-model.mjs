import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { FileChangeDomain } from '../src/runtime/file-change-domain.ts';
import { exportFileTrajectory } from '../src/runtime/file-trajectory-bridge.ts';
import { FileTrajectoryWorldModel } from '../src/runtime/file-trajectory-world-model.ts';

const scratch = path.join(process.cwd(), '.verifier-tmp');
fs.mkdirSync(scratch, { recursive: true });
const root = fs.mkdtempSync(path.join(scratch, 'file-trajectory-world-model-'));
const canonical = value => value === null || typeof value !== 'object' ? JSON.stringify(value)
  : Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
  : '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
const digest = value => crypto.createHash('sha256').update(canonical(value)).digest('hex');
const config = revision => JSON.stringify({ schema: 'config.v1', revision, unit: 'ms', value: revision });
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, a + ' differs from ' + b);
const split = { trainUntil: 6000, evalFrom: 7000 };
const tenantId = 'world-model-tenant';

// The host fixes every change before planning. Neither the chosen action nor
// the model's forecasts can affect which source files are changed.
async function trajectory({ objective = 'valid-config', information = 'none', initial = config(0),
  first = 0, last = 5, taskId = (i, phase) => phase + '-' + i, loseLast = false, lateLast = false, predict } = {}) {
  const dir = fs.mkdtempSync(path.join(root, 'run-'));
  const input = path.join(dir, 'input');
  fs.mkdirSync(input);
  const write = value => {
    for (const name of ['a', 'b']) fs.writeFileSync(path.join(input, name + '.txt'), value);
  };
  write(initial);
  let now = 1000 + first * 3000;
  const domain = new FileChangeDomain({
    root: dir, scopes: ['a', 'b'], tenantId, seed: 31, mode: 'full', objective,
    forecast: 'task-window', information, actionSampling: 'epsilon-uniform-48.v1',
    actionEntropy: { method: 'host-uniform-48.v1', sourceId: 'world-model-test.v1', draw: () => 0 }, now: () => now,
  });
  const forecasts = [];
  for (let i = first; i <= last; i += 1) {
    now = 1000 + i * 3000;
    const phase = i < 2 ? 'train' : 'eval';
    const task = { id: taskId(i, phase), phase, windowStart: now, windowEnd: now + 1000, deadlineAt: now + 2000 };
    const planned = await domain.plan(task);
    now = task.windowEnd;
    write(i % 2 === 0 ? config(1) : initial);
    const { decision } = await domain.prepareAction(task.id);
    if (predict) {
      const file = path.join(dir, task.id + '-forecast.json');
      fs.writeFileSync(file, JSON.stringify(predict(tenantId, decision)), { flag: 'wx', flush: true });
      forecasts.push(JSON.parse(fs.readFileSync(file, 'utf8')));
    }
    await domain.execute(task.id, i % 2 === 0 ? 'ordinary' : 'prospective');
    if (loseLast && i === last) fs.unlinkSync(domain.artifactPath(planned.operationId));
    now = task.deadlineAt + Number(lateLast && i === last);
    domain.settle(task.id);
  }
  return { snapshot: domain.snapshot(), forecasts };
}

try {
  const { snapshot } = await trajectory();
  const exported = exportFileTrajectory(snapshot);
  const world = new FileTrajectoryWorldModel({ prior: 1, minTrainingSamples: 2 });
  const fitted = world.fit(exported, split);
  assert.equal(fitted.trainingEventIds.length, 2);
  assert.equal(fitted.states.length, 2);
  assert.deepEqual(fitted.actions, ['a']);
  const score = world.score(exported);
  assert.equal(score.identifiable, true, JSON.stringify(score));
  assert.equal(score.samples, 4);
  close(score.brier, 2 / 9);
  close(score.logLoss, Math.log(1.5));
  assert.equal(score.transitionAccuracy, 1);
  assert.equal(score.rewardBrier, 0);

  // Regenerate a self-consistent event chain after changing the checkpoint.
  // One corrupted row invalidates the batch, even if other samples suffice.
  const rejected = (source, mutate, phase = 2) => {
    const copy = structuredClone(source);
    const record = copy.records[phase];
    const op = id => copy.operations.records.find(item => item.id === id);
    mutate(record, op(record.operationId), op(record.information?.operationId), copy);
    const forged = exportFileTrajectory(copy);
    assert.equal(world.score(forged).identifiable, false, String(mutate));
    assert.throws(() => new FileTrajectoryWorldModel().fit(forged, split), /invalid evidence|invalid export|time split/, String(mutate));
  };
  rejected(snapshot, (_, op) => { op.binding = 'tampered-operation-binding'; });
  assert.throws(() => new FileTrajectoryWorldModel().fit(exported, { trainUntil: 5999, evalFrom: 7000 }), /time split/);
  // First eval plan at 7000, action receipt at 8000, settlement at 9000.
  assert.throws(() => new FileTrajectoryWorldModel().fit(exported, { trainUntil: 6000, evalFrom: 8000 }), /time split/);
  rejected(snapshot, (_, op) => { op.binding = 'tampered-training-binding'; }, 0);
  rejected(snapshot, (_, op) => { op.attempts[0].startedAt--; });
  rejected(snapshot, (_, op) => { op.attempts[0].state = 'not-executed'; });
  rejected(snapshot, (_, op) => { op.attempts[0].state = 'outcome-unknown'; });
  rejected(snapshot, (_, op) => { delete op.reconciled; });
  rejected(snapshot, r => { r.priorDecision.predictions.a = .0001; });
  rejected(snapshot, r => { r.decision.predictions.a = .0001; });
  rejected(snapshot, r => { r.information.decision.budget.tokens++; });
  rejected(snapshot, r => { r.information.decision.policyVersion = 'unrelated'; });
  rejected(snapshot, r => { r.decision.context.resourceBudget.total = 50; });
  rejected(snapshot, r => { r.information.decision.context.resourceBudget.total = 50; });
  rejected(snapshot, (_, op) => { op.reconciled.receiptId = 'different'; });
  rejected(snapshot, r => { r.observation.artifact = null; });
  rejected(snapshot, r => { r.observation.files.a = r.baseline.a; });
  rejected(snapshot, r => { r.baseline.a = Buffer.from('other').toString('base64'); });
  rejected(snapshot, r => { r.decision.context.windowEnd++; });
  rejected(snapshot, r => { r.decision.policyVersion = ''; });
  rejected(snapshot, r => { r.decision.behaviorProbabilities = null; });
  rejected(snapshot, r => { r.decision.predictions.a = null; });
  rejected(snapshot, r => { r.decision.context.actionRandomization.numerator = 2 ** 48 - 1; });
  rejected(snapshot, (r, _, __, copy) => { r.task.id = copy.records[0].task.id; });
  const tampered = structuredClone(exported);
  tampered.events[2].evidence.raw.baseline.a = Buffer.from('other').toString('base64');
  assert.equal(world.score(tampered).reason, 'invalid-export');
  const incomplete = structuredClone(exported);
  delete incomplete.operations;
  assert.equal(world.score(incomplete).identifiable, false);

  const missing = exportFileTrajectory((await trajectory({ loseLast: true })).snapshot);
  assert.equal(missing.events.at(-1).outcome, 'result-missing');
  const partial = world.score(missing);
  assert.equal(partial.identifiable, true);
  assert.equal(partial.samples, 3);
  assert.equal(partial.excludedEvidence, 1);
  assert.equal(score.predictionSource, 'offline-replay');
  const late = exportFileTrajectory((await trajectory({ lateLast: true })).snapshot);
  const lateResult = world.score(late);
  assert.equal(lateResult.samples, 4);
  assert.equal(lateResult.transitions.at(-1).reward, 0);
  assert.equal(lateResult.rewardBrier, .25);
  const contradictory = structuredClone(missing);
  contradictory.operations.records.at(-1).binding = 'forged';
  assert.equal(world.score(contradictory).reason, 'invalid-evidence');
  const novel = await trajectory({ first: 2, initial: config(99) });
  assert.equal(world.score(exportFileTrajectory(novel.snapshot)).reason, 'unknown-state');
  const overlap = await trajectory({ first: 2, last: 2, taskId: () => 'train-0' });
  assert.equal(world.score(exportFileTrajectory(overlap.snapshot)).reason, 'invalid-evidence');

  for (const objective of ['change', 'valid-config']) {
    const { snapshot: paid } = await trajectory({ objective, initial: 'invalid-config', information: 'always' });
    const data = exportFileTrajectory(paid);
    const model = new FileTrajectoryWorldModel();
    const train = model.fit(data, split);
    const test = model.score(data);
    assert.ok(data.events.every(event => event.evidence.queryState === 'effect-confirmed'));
    assert.deepEqual(train.transitions.map(t => t.reward), objective === 'change' ? [1, 1] : [1, 0]);
    assert.deepEqual(test.transitions.map(t => t.reward), objective === 'change' ? [1, 1, 1, 1] : [1, 0, 1, 0]);
    assert.equal(test.rewardBrier, 0);
    assert.equal(test.excludedEvidence, 0);
    const recovered = structuredClone(data);
    const queryProof = recovered.operations.records.find(op => op.id === recovered.events[2].evidence.queryOperationId);
    Object.assign(queryProof.attempts[0], { state: 'outcome-unknown', evidence: 'process-restarted-during-execution' });
    const actionProof = recovered.operations.records.find(op => op.id === recovered.events[2].operationId);
    Object.assign(actionProof.attempts[0], { state: 'outcome-unknown', evidence: 'process-restarted-during-execution' });
    assert.deepEqual(model.score(recovered), test);
    rejected(paid, (_, __, query) => { query.attempts[0].state = 'not-executed'; });
    rejected(paid, (_, __, query) => { query.binding = 'wrong'; });
    rejected(paid, (_, __, query) => { query.reconciled.receiptId = 'wrong'; });
    rejected(paid, r => { r.information.observation.qualifies = !r.information.observation.qualifies; });
    rejected(paid, r => { r.information.observation.bytes = r.baseline.a; });
    rejected(paid, r => { r.decision.context.observedRevision.at++; });
    rejected(paid, r => { r.information.decision.context.parentDecisionId = 'wrong'; });
    rejected(paid, r => { delete r.information; });
  }

  const restored = FileTrajectoryWorldModel.restore(JSON.parse(JSON.stringify(fitted)));
  assert.deepEqual(restored.snapshot(), fitted);
  assert.deepEqual(restored.score(exported), score);
  const forgedModel = structuredClone(fitted);
  forgedModel.model.r_hat[0][0] += 0.25;
  assert.throws(() => FileTrajectoryWorldModel.restore(forgedModel), /model does not match/);
  const forgedSupport = structuredClone(fitted);
  forgedSupport.supportedStateActions[0].action = 'unsupported-action';
  assert.throws(() => FileTrajectoryWorldModel.restore(forgedSupport), /support mismatch/);
  for (const change of [
    s => { s.transitions[0].reward = 0.75; },
    s => { s.transitions[0].phase = 'eval'; },
    s => { s.transitions[1].observedAt++; },
    s => { s.transitions[0].at = s.transitions[0].observedAt + 1; },
    s => { s.trainingEventIds.reverse(); },
    s => { s.transitions[1].taskId = s.transitions[0].taskId; },
    s => { s.tenantId = 'other'; },
  ]) {
    const copy = structuredClone(fitted);
    change(copy);
    copy.transitionsDigest = digest(copy.transitions);
    assert.throws(() => FileTrajectoryWorldModel.restore(copy), /invalid training|invalid transition/, String(change));
  }
  // Train on a physically separate prefix and predict before executing any
  // held-out action. The outcome scorer independently checks each forecast.
  const prefix = await trajectory({ last: 1 });
  const frozen = new FileTrajectoryWorldModel();
  frozen.fit(exportFileTrajectory(prefix.snapshot), split);
  const later = await trajectory({ first: 2, predict: frozen.predict.bind(frozen) });
  const replay = exportFileTrajectory(later.snapshot);
  const checked = frozen.score(replay, later.forecasts);
  assert.equal(checked.identifiable, true);
  assert.equal(checked.samples, 4);
  assert.equal(checked.predictionSource, 'supplied-forecast');
  assert.deepEqual(FileTrajectoryWorldModel.restore(frozen.snapshot()).score(replay, JSON.parse(JSON.stringify(later.forecasts))), checked);
  close(checked.brier, 2 / 9);
  for (const [i, row] of later.forecasts.entries()) {
    assert.equal(row.reward, 1);
    close(row.nextStateProbabilities[checked.transitions[i].nextState], 2 / 3);
  }
  assert.equal(frozen.score(replay, later.forecasts.slice(1)).identifiable, false);
  assert.equal(frozen.score(replay, later.forecasts.toReversed()).identifiable, false);
  later.forecasts[0].reward = 0;
  assert.equal(frozen.score(replay, later.forecasts).identifiable, false);
  console.log(JSON.stringify({
    worldModel: true, train: fitted.trainingEventIds.length, eval: score.samples,
    states: fitted.states.length, actions: fitted.actions.length, livePredictions: checked.samples,
    missing: partial.excludedEvidence, score: { brier: score.brier, logLoss: score.logLoss, transitionAccuracy: score.transitionAccuracy, rewardBrier: score.rewardBrier },
  }));
} finally { fs.rmSync(root, { recursive: true, force: true }); }

