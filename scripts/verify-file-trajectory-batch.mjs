import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FileChangeDomain } from '../src/runtime/file-change-domain.ts';
import { FileTrajectoryJournal } from '../src/runtime/file-trajectory-journal.ts';
import { FileTrajectoryRuntime } from '../src/runtime/file-trajectory-runtime.ts';
import { FileTrajectoryPolicyLearningBridge } from '../src/runtime/file-trajectory-policy-learning-bridge.ts';
import { exportFileTrajectory } from '../src/runtime/file-trajectory-bridge.ts';
import { scoreFileTrajectory } from './score-file-trajectory.mjs';
import { inspectTrajectoryOutcome } from './file-trajectory-evidence.mjs';

const scratch = path.join(process.cwd(), '.verifier-tmp');
fs.mkdirSync(scratch, { recursive: true });
const root = fs.mkdtempSync(path.join(scratch, 'file-trajectory-batch-'));

try {
  const input = path.join(root, 'input');
  fs.mkdirSync(input);
  for (const [name, value] of [['a', 0], ['b', 0]]) {
    fs.writeFileSync(path.join(input, `${name}.txt`), JSON.stringify({ schema: 'config.v1', revision: 0, unit: 'ms', value }));
  }
  let now = 1000;
  const actionEntropy = {
    method: 'host-uniform-48.v1',
    sourceId: 'trajectory-batch.v1',
    draw: (taskId, stage) => {
      const text = `${taskId}:${stage}`;
      let value = 0;
      for (const character of text) value = (value * 131 + character.charCodeAt(0)) % 2 ** 48;
      return value;
    },
  };
  const domain = new FileChangeDomain({
    root,
    scopes: ['a', 'b'],
    tenantId: 'trajectory-batch-tenant',
    seed: 17,
    mode: 'full',
    objective: 'valid-config',
    forecast: 'task-window',
    information: 'none',
    actionSampling: 'epsilon-uniform-48.v1',
    actionEntropy,
    now: () => now,
  });
  const journal = new FileTrajectoryJournal({ tenantId: 'trajectory-batch-tenant' });
  const runtime = new FileTrajectoryRuntime(() => domain.snapshot(), journal);
  const learned = new FileTrajectoryPolicyLearningBridge({
    tenantId: 'trajectory-batch-tenant',
    initialState: { verifiedGoals: 0, policyVersions: [] },
    verifyGoal: record => record.event.evidence.verdict?.status === 'goal-achieved'
      ? { independentConfirmation: true, evidenceId: `host/${record.sourceEventId}`, evidenceDigest: 'd'.repeat(64), source: 'batch-host-verifier.v1' }
      : null,
    reduce: (state, feed) => ({
      verifiedGoals: state.verifiedGoals + 1,
      policyVersions: [...state.policyVersions, feed.actualPolicyVersion],
    }),
  });
  const outcomes = [];
  const runTask = async (phase, index, shouldChangeChosen) => {
    const task = { id: `${phase}-${index}`, phase, windowStart: now, windowEnd: now + 1000, deadlineAt: now + 2000 };
    const planned = await domain.plan(task);
    now = task.windowEnd;
    const chosen = planned.decision.chosenModel;
    if (shouldChangeChosen) fs.writeFileSync(path.join(input, `${chosen}.txt`), JSON.stringify({ schema: 'config.v1', revision: index + 1, unit: 'ms', value: index + 10 }));
    else fs.writeFileSync(path.join(input, `${chosen}.txt`), Buffer.from(planned.baseline[chosen], 'base64'));
    await domain.execute(task.id);
    now = task.deadlineAt;
    const settled = domain.settle(task.id);
    outcomes.push({ phase, taskId: task.id, priorChoice: chosen, chosen: settled.decision.chosenModel, verdict: settled.verdict?.status });
    const learnedPage = domain.syncTrajectoryAndLearn(journal, learned);
    assert.ok(learnedPage.cursor >= 1);
  };

  await runTask('train', 0, true);
  await runTask('train', 1, true);
  await runTask('eval', 0, true);
  await runTask('eval', 1, false);
  await runTask('eval', 2, true);
  await runTask('eval', 3, false);

  const exported = exportFileTrajectory(domain.snapshot());
  assert.equal(learned.currentState.verifiedGoals, exported.events.filter(event => event.outcome === 'goal-verified').length);
  assert.equal(learned.consume(journal).feeds.length, 0);
  assert.equal(exported.events.length, 6);
  assert.ok(exported.events.filter(event => event.receipt.context.phase === 'eval').every(event => event.receipt.behaviorProbabilities));
  const score = scoreFileTrajectory(exported, { minSamples: 4, minEss: 4, timeSplit: { trainUntil: 5000, evalFrom: 5000 } });
  assert.equal(score.identifiable, true, JSON.stringify(score));
  assert.equal(score.samples, 4);
  assert.equal(score.verifiedGoalCount, 2);
  assert.equal(score.weightedVerifiedChangeRate, 0.5);
  assert.ok(Math.abs(score.costs.total - 7.8) < 1e-12);
  assert.ok(Math.abs(score.realizedNet - 12.2) < 1e-12);
  assert.equal(score.ess, 4);
  const target = scoreFileTrajectory(exported, { targetAction: 'a', minEss: 4 });
  assert.equal(target.identifiable, true, JSON.stringify(target));
  assert.equal(target.weightedVerifiedChangeRate, 0.5);
  assert.ok(Math.abs(target.weightedMeanNet - 3.05) < 1e-12);
  assert.equal(target.support.minPropensity, Math.floor(19 * 2 ** 48 / 20) / 2 ** 48);
  const unobserved = scoreFileTrajectory(exported, { targetAction: 'b' });
  assert.equal(unobserved.reason, 'insufficient-effective-sample-size');
  assert.equal(unobserved.ess, 0);
  for (const law of [null, { none: 1 }, { none: 0, 'inspect:a': 1, 'inspect:b': 0 }]) {
    const saved = domain.snapshot();
    saved.records[2].information.decision.behaviorProbabilities = law;
    assert.equal(scoreFileTrajectory(exportFileTrajectory(saved), { targetAction: 'a' }).identifiable, false);
  }
  // The first two tasks fully support 'a'. The third action is determined by
  // a paid observation and puts zero mass on 'a', even with two prior hits.
  const observedRoot = path.join(root, 'observed');
  fs.mkdirSync(path.join(observedRoot, 'input'), { recursive: true });
  const put = (s, value) => fs.writeFileSync(path.join(observedRoot, 'input', s + '.txt'), value);
  put('a', 'initial'); put('b', 'initial');
  let clock = 1000;
  const deterministic = new FileChangeDomain({
    root: observedRoot, tenantId: 'observed', scopes: ['a', 'b'], seed: 3, mode: 'frozen',
    objective: 'change', forecast: 'task-window', byteChangeModel: 'joint-pair.v1',
    information: 'always', dispatchPolicy: 'observed-value', actionSampling: 'epsilon-uniform-48.v1',
    actionEntropy, now: () => clock,
  });
  for (const scope of ['a', 'a', 'b']) {
    const task = { id: 'observed-' + clock, phase: 'eval', windowStart: clock, windowEnd: clock + 1000, deadlineAt: clock + 2000 };
    await deterministic.plan(task);
    clock = task.windowEnd;
    put(scope, task.id);
    await deterministic.execute(task.id);
    clock = task.deadlineAt;
    deterministic.settle(task.id);
  }
  const observed = exportFileTrajectory(deterministic.snapshot());
  assert.deepEqual(observed.events.map(e => e.receipt.behaviorProbabilities.a), [1, 1, 0]);
  assert.equal(scoreFileTrajectory(observed).verifiedGoalCount, 3);
  assert.equal(scoreFileTrajectory(observed, { targetAction: 'a' }).reason, 'support-violation');
  assert.ok(score.byPolicyVersion && Object.keys(score.byPolicyVersion).length >= 1);
  assert.deepEqual(score.timeSplit, { ok: true, trainingSamples: 2, evaluationSamples: 4, trainUntil: 5000, evalFrom: 5000 });
  assert.equal(journal.records().length, 6);
  assert.deepEqual(runtime.sync(), []);

  // Use valid exports regenerated from a modified checkpoint. None of these
  // contradictions can be detected by checking the event chain alone.
  const accepted = [];
  for (const [name, change] of Object.entries({
    'attempt-never-dispatched': (_r, op) => { op.attempts[0].state = 'not-executed'; },
    'attempt-contradicts-handler': (_r, op) => { op.attempts[0].state = 'outcome-unknown'; },
    'attempt-clock': (_r, op) => { op.attempts[0].updatedAt = op.attempts[0].startedAt - 1; },
    'missing-reconciliation': (_r, op) => { delete op.reconciled; },
    'different-receipt': (_r, op) => { op.reconciled.receiptId = 'unrelated'; },
    'early-reconciliation': (r, op) => { op.reconciled.at = r.observation.at - 1; },
    'duplicate-attempt': (_r, op, s) => { s.operations.records[0].attempts[0].id = op.attempts[0].id; },
    'substituted-prior': r => { r.priorDecision.predictions.a = 0.001; },
    'substituted-action': r => { r.decision.predictions.a = 0.001; },
    'different-mode': r => { r.priorDecision.context.mode = 'frozen'; },
    'query-budget': r => { r.information.decision.budget.tokens = 1; },
    'different-target': r => {
      r.priorDecision.context.predictionTarget = r.decision.context.predictionTarget = 'predicted-whatever';
    },
    'invented-quota': r => {
      for (const d of [r.decision, r.priorDecision, r.information.decision]) d.context.resourceBudget.total = 1000;
    },
    'wrong-outcome': r => { r.verdict.status = 'goal-not-achieved'; },
  })) {
    const s = domain.snapshot(), record = s.records[2];
    change(record, s.operations.records.find(op => op.id === record.operationId), s);
    const altered = exportFileTrajectory(s);
    if (inspectTrajectoryOutcome(altered.events[2], altered.operations).ok) accepted.push(name);
  }
  for (const field of ['baselineDigest', 'observationDigest', 'artifactDigest']) {
    const copy = structuredClone(exported.events[2]);
    copy.evidence[field] = '0'.repeat(64);
    if (inspectTrajectoryOutcome(copy, exported.operations).ok) accepted.push(field);
  }
  assert.deepEqual(accepted, []);
  const noLedger = structuredClone(exported);
  delete noLedger.operations;
  assert.equal(scoreFileTrajectory(noLedger).reason, 'missing-operation-ledger');

  // Both files really changed and the manifest matches the bytes. The invalid
  // unit still fails the config goal, even with a well-formed export chain.
  const invalid = { id: 'eval-invalid', phase: 'eval', windowStart: now, windowEnd: now + 1000, deadlineAt: now + 2000 };
  await domain.plan(invalid);
  now = invalid.windowEnd;
  for (const scope of ['a', 'b']) {
    fs.writeFileSync(path.join(input, `${scope}.txt`), JSON.stringify({ schema: 'config.v1', revision: 9, unit: 's', value: 42 }));
  }
  await domain.execute(invalid.id);
  now = invalid.deadlineAt;
  const rejected = domain.settle(invalid.id);
  assert.equal(rejected.verdict.reason, 'configuration-schema-invalid');
  const invalidExport = exportFileTrajectory(domain.snapshot());
  const invalidScore = scoreFileTrajectory(invalidExport);
  assert.equal(invalidScore.samples, 5);
  assert.equal(invalidScore.verifiedGoalCount, 2, 'changed bytes alone do not establish a valid configuration');
  assert.ok(Math.abs(invalidScore.costs.total - (2 * 1.7 + 3 * 2.2)) < 1e-12);
  const failed = inspectTrajectoryOutcome(invalidExport.events.at(-1), invalidExport.operations);
  assert.equal(failed.goal, 0);
  assert.equal(failed.net, -2.2);
  assert.equal(failed.costs.failure, 0.5);

  // Human assertions neither override an independently measured failure nor
  // establish a label for a task without a business operation.
  const attest = (id, decisionId) => domain.recordHumanConfirmation(id, {
    id: 'claim-' + id, tenantId: 'trajectory-batch-tenant', decisionId, actorId: 'reviewer',
    evidence: 'manual review', claim: 'achieved',
  });
  attest(invalid.id, rejected.decision.id);
  const confirmed = exportFileTrajectory(domain.snapshot());
  assert.equal(confirmed.events.at(-1).outcome, 'manual-confirmed');
  assert.deepEqual(inspectTrajectoryOutcome(confirmed.events.at(-1), confirmed.operations), failed);
  const skipped = await domain.plan({ id: 'skipped', phase: 'eval', windowStart: now, windowEnd: now + 1000, deadlineAt: now + 2000 });
  attest('skipped', skipped.decision.id);
  now += 1000;
  domain.closeUnexecuted('skipped', 'withdrawn by host');
  const skippedExport = exportFileTrajectory(domain.snapshot());
  assert.deepEqual(inspectTrajectoryOutcome(skippedExport.events.at(-1), skippedExport.operations), { ok: false, reason: 'not-executed' });
  const skippedWithoutCost = structuredClone(skippedExport.events.at(-1));
  skippedWithoutCost.evidence.verdict.costs.total = 0;
  assert.equal(inspectTrajectoryOutcome(skippedWithoutCost, skippedExport.operations).reason, 'cost-mismatch');

  // The ordinary byte-change metric intentionally accepts the same invalid
  // config. Charge a paid inspection and late result read independently.
  const byteRoot = path.join(root, 'byte-domain');
  fs.mkdirSync(path.join(byteRoot, 'input'), { recursive: true });
  for (const scope of ['a', 'b']) fs.writeFileSync(path.join(byteRoot, 'input', `${scope}.txt`), 'initial');
  const bytes = new FileChangeDomain({
    root: byteRoot, scopes: ['a', 'b'], tenantId: 'byte-tenant', seed: 23, mode: 'full',
    objective: 'change', forecast: 'task-window', information: 'always',
    actionSampling: 'epsilon-uniform-48.v1', actionEntropy, resultQueryLimit: 1, now: () => now,
  });
  for (const [index, mode] of ['ordinary', 'prospective'].entries()) {
    const t = { id: 'byte-' + index, phase: 'eval', windowStart: now, windowEnd: now + 1000, deadlineAt: now + 2000 };
    const planned = await bytes.plan(t);
    now = t.windowEnd;
    for (const scope of ['a', 'b']) fs.writeFileSync(path.join(byteRoot, 'input', `${scope}.txt`),
      JSON.stringify({ schema: 'config.v1', revision: 9 + index, unit: 's', value: 42 }));
    await bytes.execute(t.id, mode);
    const manifest = bytes.artifactPath(planned.operationId);
    const original = fs.readFileSync(manifest);
    fs.unlinkSync(manifest);
    bytes.settle(t.id);
    const missing = exportFileTrajectory(bytes.snapshot());
    assert.deepEqual(inspectTrajectoryOutcome(missing.events.at(-1), missing.operations), { ok: false, reason: 'result-missing' });
    const censored = structuredClone(missing.events.at(-1));
    censored.evidence.verdict.costs.failure = 0.5;
    assert.equal(inspectTrajectoryOutcome(censored, missing.operations).reason, 'cost-mismatch');
    fs.writeFileSync(manifest, original);
    now = t.deadlineAt + index;
    bytes.reconcileResult(t.id, 'read-1');
    const capture = exportFileTrajectory(bytes.snapshot());
    const last = capture.events.at(-1);
    const result = inspectTrajectoryOutcome(last, capture.operations);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.goal, 1 - index);
    assert.equal(result.net, index ? -3 : 7.5);
    assert.deepEqual(result.costs, {
      reasoning: 0.2, waiting: 0.1, action: 1, verification: 0.8,
      failure: index * 0.5, information: 0.4, total: index ? 3 : 2.5,
    });
    for (const modify of [
      op => { op.attempts[0].id = 'different'; },
      op => { op.attempts[0].startedAt = t.windowStart; },
      op => { op.binding = 'wrong-tool'; },
    ]) {
      const ledger = structuredClone(capture.operations);
      modify(ledger.records.find(op => op.id === last.operationId));
      assert.deepEqual(inspectTrajectoryOutcome(last, ledger), { ok: false, reason: 'unbound-action-attempt' });
    }
    const spoofed = structuredClone(capture.operations);
    spoofed.records.find(op => op.id === last.evidence.queryOperationId).reconciled.receiptId = last.receipt.id;
    assert.deepEqual(inspectTrajectoryOutcome(last, spoofed), { ok: false, reason: 'unbound-information-attempt' });
    const shifted = structuredClone(last);
    shifted.receipt.predictions[shifted.evidence.raw.query.observation.scope] = 0;
    assert.equal(inspectTrajectoryOutcome(shifted, capture.operations).reason, 'unbound-information-attempt');
  }

  // Simulate losing the completion checkpoint after the actual file write.
  // An uncertain attempt can be resolved by the durable manifest
  // and a new operation-level verification. Do not credit the attempt itself.
  const crashRoot = path.join(root, 'restart');
  fs.mkdirSync(path.join(crashRoot, 'input'), { recursive: true });
  for (const scope of ['a', 'b']) fs.writeFileSync(path.join(crashRoot, 'input', scope + '.txt'), 'original');
  let fail = false;
  const config = {
    root: crashRoot, scopes: ['a', 'b'], tenantId: 'restart', seed: 11, mode: 'full', now: () => now,
    persist(s) {
      if (fail && s.operations.records.some(op => op.state === 'tool-completed')) throw Error('lost completion');
      fs.writeFileSync(path.join(crashRoot, 'state.json'), JSON.stringify(s));
    },
  };
  const first = new FileChangeDomain(config);
  const task = { id: 'lost', phase: 'eval', windowStart: now, windowEnd: now + 1000, deadlineAt: now + 2000 };
  const prepared = await first.plan(task);
  fs.writeFileSync(path.join(crashRoot, 'input', prepared.decision.chosenModel + '.txt'), 'modified');
  now = task.windowEnd;
  fail = true;
  await assert.rejects(first.execute(task.id));
  fail = false;
  const recovered = new FileChangeDomain(config);
  assert.equal(recovered.settle(task.id).verdict.goalAchieved, true);
  const restored = exportFileTrajectory(recovered.snapshot());
  assert.equal(restored.operations.records[0].attempts[0].state, 'outcome-unknown');
  assert.equal(restored.operations.records[0].state, 'goal-verified');
  assert.equal(restored.events[0].outcome, 'goal-verified');
  assert.equal(inspectTrajectoryOutcome(restored.events[0], restored.operations).goal, 1);
  console.log(JSON.stringify({ batch: true, outcomes, score }));
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
