// Run: node --import tsx scripts/verify-file-finite-marginals.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { auditFileFiniteControlState } from '../src/runtime/finite-evidence-audit/file-finite-control-audit.mjs';
import { referenceMarginals } from '../src/runtime/finite-evidence-audit/file-finite-reference.mjs';
import { finiteMarginals } from '../src/runtime/file-finite-marginals.ts';
const { FileChangeDomain } = await import(process.argv.includes('--dist') ? '../dist/index.mjs' : '../src/index.ts');
const temporary = process.argv[2] ? null : fs.mkdtempSync(path.join(os.tmpdir(),'file-finite-marginals-'));
if(temporary)process.on('exit',()=>fs.rmSync(temporary,{recursive:true,force:true}));
const location = temporary ? path.join(temporary,'cases') : path.resolve(process.argv[2]), legacyRed = process.argv.includes('--legacy-red');
assert.ok(!fs.existsSync(location)); fs.mkdirSync(location, { recursive: true });
const assumptions = ['independent-pairs-given-model-and-context', 'all-scopes-revised', 'on-time-valid-manifest',
  'query-does-not-alter-target', 'selection-uses-only-recorded-history-and-acquired-query'];
const priors = [.6500000000000001, .34999999999999987];
const versions = ['file-finite-evidence-world.v1', 'file-finite-evidence-world.v2'];
function models() {
  return priors.map((prior, index) => ({ id: 'm' + index, prior, contexts: { c: [false, true].flatMap(q =>
    [false, true].map(y => ({ query: [q, !q], goal: [y, !y], probability: (q === y) === (index === 0) ? .45 : .05 }))) } }));
}
const results = [];
async function run(name, version, family, control, expected, expectedGoal) {
  const root = path.join(location, name); fs.mkdirSync(path.join(root, 'input'), { recursive: true });
  function write(revision) {
    for (const s of ['s0', 's1']) fs.writeFileSync(path.join(root, 'input', s + '.txt'),
      JSON.stringify({ schema: 'config.v1', revision, value: s === 's1' ? 42 : -1, unit: 'ms' }));
  }
  write(0); let now = 10000;
  const target = { id: 'g', windowStart: 13000, windowEnd: 14000, deadlineAt: 15000 };
  const query = { id: 'q', phase: 'eval', purpose: 'observation-only', windowStart: now, windowEnd: 11000, deadlineAt: 12000,
    evidencePlan: { context: 'c', target } };
  const goal = { ...target, phase: 'eval', informationAccess: 'unavailable', evidenceFrom: { context: 'c', taskId: 'q' } };
  const options = { root, tenantId: 'finite-marginal-test', scopes: ['s0', 's1'], seed: 17, mode: 'full',
    objective: 'valid-config', forecast: 'task-window', information: 'value', informationBudget: 1, trainingInformation: 'value',
    observationLearning: 'verified-query-closure.v1', evidencePersistence: { version: 'acquired-transition.v1', maxLagMs: 3000, minimumPairs: 1 },
    actionSampling: 'epsilon-uniform-48.v1', actionEntropy: { method: 'host-uniform-48.v1', sourceId: 'test-midpoint', draw: () => 2 ** 47 },
    now: () => now, finiteEvidence: { version: 'file-finite-policy.v2', queryControl: control, pairs: [{ query, goal }],
      world: { version, assumptions, scopes: ['s0', 's1'], models: family }, horizon: 1, maxNodes: 50000, tariffBudget: 8 } };
  const d = new FileChangeDomain(options);
  await d.plan(query); write(1); now = 11000; await d.acquireInformation('q'); d.closeUnexecuted('q', 'observation only');
  now = 13000; await d.plan(goal); now = 14000;
  const prepared = await d.prepareAction('g');
  const { predictions, chosenModel, behaviorProbabilities } = prepared.decision;
  const probability = behaviorProbabilities[chosenModel];
  console.log(JSON.stringify({ name, predictions, chosenModel, probability }));
  assert.equal(chosenModel, expected, 'unexpected dispatched scope under the fixed midpoint draw');
  if (expectedGoal) assert.deepEqual(predictions, expectedGoal);
  write(2); await d.execute('g'); d.settle('g');
  const snapshot = d.snapshot(); const report = auditFileFiniteControlState(snapshot);
  assert.deepEqual(new FileChangeDomain(options).snapshot(), snapshot);
  assert.equal(report.goals, Number(chosenModel === 's1'));
  if (name === 'symmetric-mixture') {
    const forged = structuredClone(snapshot);
    forged.records[1].decision.predictions.s0 = .5000000000000001;
    assert.throws(() => auditFileFiniteControlState(forged), /AssertionError/,
      'a changed original business prediction passed independent scoring');
  }
  results.push({ name, predictions, chosenModel, probability, achieved: !!report.goals });
}
if (legacyRed) {
  await run('original-counterexample', versions[0], models(), 'none', 's0', { s0: .5, s1: .5 });
} else {
  await run('legacy-replay', versions[0], models(), 'none', 's1', { s0: .5, s1: .5000000000000001 });
  await run('symmetric-mixture', versions[1], models(), 'none', 's0', { s0: .5, s1: .5 });
  const reversed = models().reverse(); for (const m of reversed) m.contexts.c.reverse();
  await run('permuted-models-and-rows', versions[1], reversed, 'none', 's0', { s0: .5, s1: .5 });
  await run('acquired-condition', versions[1], models(), 'value', 's1');
  const small = models().slice(0, 1); small[0].prior = 1;
  small[0].contexts.c.forEach((r, i) => r.probability = [.25, .25, .25 + 2 ** -53, .25 - 2 ** -53][i]);
  await run('genuine-small-advantage', versions[1], small, 'none', 's1', { s0: .5 - 2 ** -53, s1: .5 + 2 ** -53 });
  function checkRatio(name, masses, positives, expected) {
    const world = { version: versions[1], scopes: ['s0', 's1'], assumptions,
      models: [{ id: 'm', prior: 1, contexts: { c: masses.map((probability, i) => ({
        probability, query: [i % 2 === 0, i % 2 !== 0], goal: [positives[i], !positives[i]]
      })) } }] };
    const got = finiteMarginals(world, [1], 'c', 'goal');
    assert.deepEqual(got, referenceMarginals(world, [1], 'c', 'goal'));
    assert.equal(got.s0, expected);
    results.push({ name, observed: got.s0 });
  }
  checkRatio('midpoint-even-lower', [.5, 2 ** -54, .5 - 2 ** -54], [true, true, false], .5);
  checkRatio('midpoint-even-upper', [.5 + 2 ** -53, 2 ** -54, .5 - 3 * 2 ** -54],
    [true, true, false], .5 + 2 ** -52);
  checkRatio('smallest-subnormal', [Number.MIN_VALUE, 1], [true, false], Number.MIN_VALUE);
  checkRatio('no-goal-mass', [.25, .75], [false, false], 0);
  checkRatio('all-goal-mass', [.25, .75], [true, true], 1);
}
console.log(JSON.stringify({ passed: results.length, results }));
