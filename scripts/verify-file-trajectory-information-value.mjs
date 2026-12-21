import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { FileChangeDomain } from '../src/runtime/file-change-domain.ts';
import { exportFileTrajectory } from '../src/runtime/file-trajectory-bridge.ts';
import { FileTrajectoryJournal } from '../src/runtime/file-trajectory-journal.ts';
import { FileTrajectoryRuntime } from '../src/runtime/file-trajectory-runtime.ts';
import { scoreFileInformationValue, scoreFileInformationRandomizedValue } from './score-file-trajectory.mjs';

const canonical = value => {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') return Number.isFinite(value) ? (Object.is(value, -0) ? '-0' : String(value)) : 'null';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value !== 'object') return 'null';
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
};
const digest = value => crypto.createHash('sha256').update(canonical(value)).digest('hex');
const rehash = exported => {
  let previous = '0'.repeat(64);
  for (const event of exported.events) {
    event.previousHash = previous;
    const { hash: ignored, ...body } = event;
    event.hash = digest(body);
    previous = event.hash;
  }
  exported.head = previous;
};

const scratch = path.join(process.cwd(), '.verifier-tmp'); fs.mkdirSync(scratch, { recursive: true });
const root = fs.mkdtempSync(path.join(scratch, 'file-trajectory-information-'));
try {
  const input = path.join(root, 'input'); fs.mkdirSync(input);
  const write = (scope, revision, value) => fs.writeFileSync(path.join(input, `${scope}.txt`), JSON.stringify({ schema: 'config.v1', revision, unit: 'ms', value }));
  write('a', 0, 0); write('b', 0, 0);
  let now = 1000;
  const actionEntropy = { method: 'host-uniform-48.v1', sourceId: 'trajectory-information.v1', draw: (id, stage) => {
    let value = 0; for (const character of `${id}:${stage}`) value = (value * 131 + character.charCodeAt(0)) % 2 ** 48; return value;
  } };
  const domain = new FileChangeDomain({ root, scopes: ['a', 'b'], tenantId: 'trajectory-information-tenant', seed: 29, mode: 'full', objective: 'valid-config', forecast: 'task-window', information: 'value', actionSampling: 'epsilon-uniform-48.v1', actionEntropy, now: () => now });
  const journal = new FileTrajectoryJournal({ tenantId: 'trajectory-information-tenant' });
  const runtime = new FileTrajectoryRuntime(() => domain.snapshot(), journal);
  for (let index = 0; index < 4; index += 1) {
    const task = { id: `eval-${index}`, phase: 'eval', windowStart: now, windowEnd: now + 1000, deadlineAt: now + 2000 };
    const planned = await domain.plan(task);
    assert.match(planned.information.decision.chosenModel, /^inspect:/);
    now = task.windowEnd;
    write('a', index + 1, 40 + index); write('b', index + 1, 80 + index);
    await domain.execute(task.id);
    now = task.deadlineAt;
    const settled = domain.settle(task.id);
    assert.equal(settled.information?.observation?.qualifies, true);
    runtime.sync();
  }
  const exported = exportFileTrajectory(domain.snapshot());
  const score = scoreFileInformationValue(exported, { minSamples: 4 });
  assert.equal(score.identifiable, true, JSON.stringify(score));
  assert.equal(score.samples, 4);
  assert.equal(score.queryLabelRate, 1);
  assert.equal(score.meanActionDelta, 0);
  assert.equal(score.meanNetDecisionValue, -0.4);
  assert.equal(score.totalInformationCost, 1.6);
  assert.equal(score.unit, 'work-credit');
  assert.equal(score.policyEffectIdentifiable, false);
  assert.equal(scoreFileInformationValue(exported,{minSamples:5}).reason,'insufficient-query-samples');
  // Vary only the provisional draw. It is independent of the action-stage
  // draw, and cannot change the same-draw reference or query credit.
  const alternate=structuredClone(exported);
  for(const event of alternate.events){
    const prior=event.originalReceipt;
    prior.chosenModel=prior.chosenModel==='a'?'b':'a';
    prior.context.actionRandomization.numerator=prior.chosenModel==='a'?0:2**48-1;
  }
  rehash(alternate);
  assert.deepEqual(scoreFileInformationValue(alternate,{minSamples:4}),score);
  assert.equal(journal.records().length, 4);
  assert.deepEqual(runtime.sync(), []);
  // This deterministic replay exercises assignment and scoring. A logged
  // host draw by itself does not certify an externally randomized experiment.
  const randomRoot = fs.mkdtempSync(path.join(scratch, 'file-trajectory-information-randomized-'));
  try {
    const randomInput = path.join(randomRoot, 'input'); fs.mkdirSync(randomInput);
    const randomWrite = (scope, revision, value) => fs.writeFileSync(path.join(randomInput, `${scope}.txt`), JSON.stringify({ schema: 'config.v1', revision, unit: 'ms', value }));
    randomWrite('a', 0, 0); randomWrite('b', 0, 0);
    let randomNow = 1000;
    const entropy = { method: 'host-uniform-48.v1', sourceId: 'trajectory-information-randomized.v1', draw: (id, stage) => {
      let value = 0; for (const character of `${id}:${stage}`) value = (value * 131 + character.charCodeAt(0)) % 2 ** 48; return value;
    } };
    const randomized = new FileChangeDomain({ root: randomRoot, scopes: ['a', 'b'], tenantId: 'trajectory-information-randomized-tenant', seed: 31, mode: 'frozen', objective: 'valid-config', forecast: 'task-window', information: 'randomized', trainingInformation: 'always', actionSampling: 'epsilon-uniform-48.v1', informationEntropy: entropy, actionEntropy: { ...entropy, sourceId: 'trajectory-information-randomized-action.v1' }, now: () => randomNow });
    for (let index = 0; index < 8; index += 1) {
      const task = { id: `randomized-train-${index}`, phase: 'train', windowStart: randomNow, windowEnd: randomNow + 1000, deadlineAt: randomNow + 2000 };
      await randomized.plan(task); randomNow = task.windowEnd;
      randomWrite('a', index + 1, 42); randomWrite('b', index + 1, -1);
      await randomized.execute(task.id); randomNow = task.deadlineAt; randomized.settle(task.id);
    }
    for (let index = 0; index < 64; index += 1) {
      const task = { id: `randomized-eval-${index}`, phase: 'eval', windowStart: randomNow, windowEnd: randomNow + 1000, deadlineAt: randomNow + 2000 };
      await randomized.plan(task); randomNow = task.windowEnd;
      randomWrite('a', index + 16, -1); randomWrite('b', index + 16, 42);
      await randomized.execute(task.id); randomNow = task.deadlineAt; randomized.settle(task.id);
    }
    const replay = exportFileTrajectory(randomized.snapshot());
    const randomizedScore = scoreFileInformationRandomizedValue(replay, { minPerArm: 8 });
    assert.equal(randomizedScore.identifiable, true, JSON.stringify(randomizedScore));
    assert.equal(randomizedScore.design, 'host-randomized-information.v1');
    assert.equal(randomizedScore.samples, 64);
    assert.equal(randomizedScore.treated + randomizedScore.control, 64);
    assert.equal(randomizedScore.policyEffect.identifiable, false);
    assert.equal(randomizedScore.policyEffect.reason, 'randomization-receipt-needs-external-anchor');
    assert.deepEqual([randomizedScore.treated, randomizedScore.control], [38, 26]);
    assert.equal(randomizedScore.policyEffect.armDifference.verifiedGoalRate, 23 / 38);
    const treatedNet = (23 * 7.9 - 15 * 2.6) / 38;
    assert.ok(Math.abs(randomizedScore.arms.treated.netDecisionValue - treatedNet) < 1e-12);
    assert.ok(Math.abs(randomizedScore.arms.control.netDecisionValue + 2.2) < 1e-12);
    assert.ok(Math.abs(randomizedScore.policyEffect.armDifference.netDecisionValue - (treatedNet + 2.2)) < 1e-12);
    // These forgeries keep the existing choice and use valid, exact integer
    // epsilon cells. Only the frozen forecasts and earlier law contradict them.
    const flipPreferred = receipt => {
      const grid = 2 ** 48;
      const preferred = receipt.context.actionDistribution.preferred === 'a' ? 'b' : 'a';
      const a = Math.floor((preferred === 'a' ? 19 : 1) * grid / 20);
      Object.assign(receipt.context.actionDistribution, { preferred, thresholds: { a, b: grid } });
      receipt.behaviorProbabilities = { a: a / grid, b: 1 - a / grid };
      receipt.context.actionRandomization.numerator = receipt.chosenModel === 'a' ? 0 : grid - 1;
    };
    const accepted = [];
    for (const [name, forge] of Object.entries({
      'different-control-law': control => flipPreferred(control.receipt),
      'different-prior-and-control-law': control => {
        flipPreferred(control.originalReceipt);
        flipPreferred(control.receipt);
      },
      'different-post-query-law': (_control, treated) => flipPreferred(treated.receipt),
      'misstated-action-grid': control => { control.receipt.context.actionDistribution.thresholds.a += 1; },
      'hidden-action-law': control => {
        for (const d of [control.originalReceipt, control.receipt]) {
          for (const key of ['actionSampling', 'actionEntropy', 'actionDistribution', 'actionRandomization']) delete d.context[key];
        }
      },
      'wrong-inspection-lottery': control => {
        const p = control.queryReceipt.behaviorProbabilities;
        [p['inspect:a'], p['inspect:b']] = [p['inspect:b'], p['inspect:a']];
      },
      'unknown-inspection-forecast': control => { delete control.queryReceipt.predictions['inspect:a']; },
      'falsified-inspection-gain': control => { control.queryReceipt.context.predictedGain['inspect:a'] += 1; },
    })) {
      const copy = structuredClone(replay);
      const rows = copy.events.filter(event => event.receipt.context.phase === 'eval');
      forge(rows.find(e => e.queryReceipt.chosenModel === 'none'), rows.find(e => e.queryReceipt.chosenModel !== 'none'));
      rehash(copy);
      if (scoreFileInformationRandomizedValue(copy).identifiable) accepted.push(name);
    }
    for (const [name, options] of Object.entries({
      'invalid-arm-minimum': { minPerArm: NaN },
      'infinite-benefit': { benefit: Infinity },
      'invalid-time-split': { timeSplit: { trainUntil: 16999, evalFrom: 17000 } },
    })) if (scoreFileInformationRandomizedValue(replay, options).identifiable) accepted.push(name);
    assert.deepEqual(accepted, []);
    // No extra result queries are authorized in this run.
    assert.equal(randomizedScore.policyEffect.returnBounds.lower, -10.9);
    assert.equal(randomizedScore.policyEffect.returnBounds.upper, 10.1);
    // Increasing the result-query allowance changes possible returns only.
    // No actual read occurred, so realized costs and contrasts stay fixed.
    const allowance = structuredClone(replay);
    for (const event of allowance.events) {
      for (const d of [event.receipt, event.originalReceipt, event.queryReceipt]) {
        Object.assign(d.context.resourceBudget, { resultQueries: 2, total: 2.2 + 0.4 + 2 * 0.4 });
      }
    }
    rehash(allowance);
    const expanded = scoreFileInformationRandomizedValue(allowance);
    assert.equal(expanded.identifiable, true, expanded.reason);
    assert.deepEqual(expanded.policyEffect.armDifference, randomizedScore.policyEffect.armDifference);
    assert.ok(Math.abs(expanded.policyEffect.returnBounds.lower + 11.7) < 1e-12);
    assert.ok(Math.abs(expanded.policyEffect.returnBounds.upper - 10.9) < 1e-12);
    // A self-consistent hash chain with a falsified observation must still be
    // rejected by the independent scorer because the manifest and ledger no
    // longer bind the result to the executed operation.
    const tampered = JSON.parse(JSON.stringify(exportFileTrajectory(randomized.snapshot())));
    const tamperedEvent = tampered.events.find(event => event.receipt?.context?.phase === 'eval' && event.receipt?.chosenModel !== 'none');
    assert.ok(tamperedEvent);
    const tamperedScope = tamperedEvent.receipt.chosenModel;
    const tamperedBytes = Buffer.from(JSON.stringify({ schema: 'config.v1', revision: 999, unit: 'ms', value: 999 }), 'utf8').toString('base64');
    tamperedEvent.evidence.raw.observation.files[tamperedScope] = tamperedBytes;
    rehash(tampered);
    const tamperedScore = scoreFileInformationRandomizedValue(tampered, { minPerArm: 8 });
    assert.equal(tamperedScore.identifiable, false, JSON.stringify(tamperedScore));
    assert.match(tamperedScore.reason, /cost-mismatch|invalid-artifact|unbound|randomized-outcome-mismatch/);
    console.log(JSON.stringify({ informationValue: true, score, randomizedInformationValue: randomizedScore }));
  } finally {
    fs.rmSync(randomRoot, { recursive: true, force: true });
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
