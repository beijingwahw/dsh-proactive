// Independent analytic counterexamples. Run: node --import tsx scripts/verify-evidence-numerics.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { pomdpConsult } from '../src/engines-frontier/autonomy25.ts';
import { beliefTreeEvaluate } from '../src/core/pomdp-planning.ts';
import { evaluateInterventionValue } from '../src/runtime/intervention-value-gate.ts';

const results = [];
function check(name, body) {
  try { body(); results.push({ name, passed: true }); }
  catch (error) { results.push({ name, passed: false, error: error.message }); }
}
function near(actual, expected) { assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < 1e-10, `${actual} != ${expected}`); }
function model(rewards, gamma = 0.5) {
  const nS = rewards.length, nA = rewards[0].length;
  return { states: rewards.map((_, i) => `s${i}`), actions: rewards[0].map((_, i) => `a${i}`), observations: ['blind'],
    rewards, gamma, transitions: rewards.map((_, s) => Array.from({ length: nA }, () => Array.from({ length: nS }, (_, t) => +(s === t)))),
    O: Array.from({ length: nA }, () => rewards.map(() => [1])) };
}
check('Q[state][action]: two states / three actions, H=1 has value 6', () => {
  const m = model([[2, 0, -10], [0, 8, -10]]);
  const v = pomdpConsult(m, [0.25, 0.75], { horizon: 1 });
  assert.ok(v);
  near(v.beliefValue, 6); near(v.qmdpUpper, 6); near(v.infoGap, 0);
});
check('negative rewards: H=2 value and upper both -1.5, not infinite-horizon -2', () => {
  const m = model([[-1]]);
  const v = pomdpConsult(m, [1], { horizon: 2 });
  assert.ok(v); near(v.beliefValue, -1.5); near(v.qmdpUpper, -1.5); near(v.infoGap, 0);
});
check('bounds enclose independently enumerated belief-tree values for same horizon', () => {
  for (const rewards of [[[2, -4], [-3, 1]], [[-2, -1], [-1, -3]], [[0, 5], [1, 0]]]) {
    for (const horizon of [1, 2, 3]) {
      const m = model(rewards, 0.8), b = [0.3, 0.7];
      const exact = beliefTreeEvaluate(m, b, horizon), v = pomdpConsult(m, b, { horizon });
      assert.ok(v && v.beliefValue <= exact + 1e-10 && v.qmdpUpper >= exact - 1e-10);
    }
  }
});
check('invalid belief cannot produce a certified interval', () => {
  assert.equal(pomdpConsult(model([[1], [2]]), [2, -1]), undefined);
  assert.equal(pomdpConsult(model([[1], [2]]), [0.2, 0.2]), undefined);
});
check('negative interval utility uses HIGH availability for worst case', () => {
  const arm = { probability: { low: 0.1, high: 0.7 }, benefit: 1, prematureHarm: 0.8, actionCost: 0.05,
    availability: { low: 0.2, high: 0.9 }, durationMs: 0 };
  const value = { schemaVersion: 1, arms: Object.fromEntries(['execute', 'defer', 'dismiss', 'ask-user'].map(a => [a, { ...arm }])) };
  const audit = evaluateInterventionValue(value, { now: 0 });
  const corners = [0.1, 0.7].flatMap(p => [0.2, 0.9].map(a => a * (p - 0.8) - 0.05));
  near(audit.scores.execute, Math.min(...corners)); near(audit.scores.execute, -0.68);
});
for (const file of ['counterfactual-intervention-value', 'clarification-timing']) {
  // Exercise the actual private scorer without invoking its CLI or regenerating historical evidence.
  const source = fs.readFileSync(new URL(`../benchmarks/proactive/${file}.mjs`, import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('function exactTwoSidedSignTest('), source.indexOf('\nfunction percentileBootstrap('));
  const score = vm.runInNewContext(`${body}; exactTwoSidedSignTest`);
  for (const n of [3, 4, 20]) check(`${file}: ${n} wins has exact p=2/2^n`, () => near(score(Array(n).fill(1)).pValue, 2 / 2 ** n));
  check(`${file}: exhaustive null sample space n=8, 7 wins`, () => {
    let extreme = 0;
    for (let mask = 0; mask < 256; mask++) {
      const heads = mask.toString(2).replaceAll('0', '').length;
      if (heads <= 1 || heads >= 7) extreme++;
    }
    near(score([1, 1, 1, 1, 1, 1, 1, -1]).pValue, extreme / 256);
    near(score([0, 0]).pValue, 1);
  });
}
for (const result of results) console.log(`${result.passed ? 'PASS' : 'FAIL'} ${result.name}${result.error ? `: ${result.error}` : ''}`);
const reportIndex = process.argv.indexOf('--report');
if (reportIndex >= 0) fs.writeFileSync(process.argv[reportIndex + 1], JSON.stringify({ suite: 'analytic-mechanism-counterexamples', results }, null, 2));
if (results.some(result => !result.passed)) process.exitCode = 1;
