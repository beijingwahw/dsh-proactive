// Run: node --import tsx scripts/check-evidence-validity.mjs
import assert from 'node:assert/strict';
import { EvidenceValidityModel } from '../src/runtime/evidence-validity.ts';

const near = (x, y) => assert.ok(Number.isFinite(x) && Math.abs(x - y) < 1e-11, `${x} != ${y}`);
const config = () => ({
  version: 'evidence-validity.v1', ageBucketsMs: [10, 20], minimumObservations: 4, alpha: .1,
});
const source = 'verified-revision', context = 'tenant-a/cache';
const event = (id, age, valid, receivedAt = 50) =>
  ({ id, context, source, acquiredAt: 1, checkedAt: 1 + age, receivedAt, valid });
const request = { source, context, ageAtUseMs: 10, asOf: 51, grossDecisionGain: 1, acquisitionCost: .4 };

const settings = config();
const model = new EvidenceValidityModel(settings);
settings.ageBucketsMs[0] = 1;
assert.throws(() => { model.config.ageBucketsMs[0] = 1; });
const before = model.quote(request);
for (const key of ['survival', 'lower', 'upper']) assert.equal(before.estimate[key], null);
assert.equal(before.netGain, null);
assert.equal(before.expectedGain, null);
assert.equal(before.selected, false);
for (const [i, age] of [0, 4, 9, 10, 11, 12, 19, 20, 21, 22, 23, 24].entries()) {
  model.observe(event('check-' + i, age, age <= 10 || age > 20));
}
const estimate = (age, at = 51) => model.estimate(context, age, at, source);
for (const age of [0, 9, 10]) {
  const row = estimate(age);
  assert.equal(row.bucketMs, 10);
  assert.equal(row.valid, 4);
  assert.equal(row.observations, 4);
  near(row.survival, 5 / 6);
  // Uniform mixture likelihood is 1/5. At the lower endpoint, p^4 = .05/5.
  near(row.lower, (.05 / 5) ** .25);
  assert.equal(row.upper, 1);
}
for (const age of [11, 20]) {
  const row = estimate(age);
  assert.equal(row.bucketMs, 20);
  assert.equal(row.expired, 4);
  assert.equal(row.lower, 0);
  near(row.upper, 1 - (.05 / 5) ** .25);
}
assert.equal(estimate(21).bucketMs, null);
assert.equal(model.quote({ ...request, ageAtUseMs: 21 }).reason, 'age-out-of-range');
assert.equal(estimate(10, 50).observations, 0);
assert.equal(model.estimate('tenant-b/cache', 10, 51, source).identified, false);
assert.equal(model.estimate(context, 10, 51, 'other').identified, false);
const cautious = model.quote(request);
near(cautious.expectedGain, 5 / 6);
near(cautious.netGain, (.05 / 5) ** .25 - .4);
assert.ok(cautious.expectedGain > .4 && cautious.netGain < 0);
assert.equal(cautious.selected, false);

const unresolved = event('delayed', 10, null, 52);
const answer = event('delayed', 10, true, 60);
model.observe(unresolved);
for (let i = 0; i < 4; i++) model.observe(event('second-' + i, 10, true, 53));
const waiting = model.quote({ ...request, asOf: 55 });
assert.equal(waiting.estimate.pending, 1);
assert.equal(waiting.reason, 'unresolved-validity-check');
assert.equal(waiting.netGain, null);
model.observe(answer);
model.observe(answer);
model.observe(unresolved);
assert.deepEqual(model.quote({ ...request, asOf: 60 }).estimate.pending, 1);
assert.deepEqual(model.quote({ ...request, asOf: 55 }), waiting);
assert.deepEqual(model.quote(request), cautious);
const admitted = model.quote({ ...request, asOf: 61 });
assert.equal(admitted.estimate.observations, 9);
assert.equal(admitted.estimate.pending, 0);
near(admitted.netGain, (.05 / 10) ** (1 / 9) - .4);
assert.equal(admitted.selected, true);
const stale = model.quote({ ...request, asOf: 61, expiredDecisionGain: -1 });
near(stale.netGain, 2 * admitted.estimate.lower - 1.4);
assert.equal(stale.selected, false);
const inverted = model.quote({ ...request, asOf: 61, grossDecisionGain: -1, expiredDecisionGain: 1 });
near(inverted.netGain, -1.4);
assert.equal(inverted.selected, false);
assert.throws(() => model.observe({ ...answer, valid: false }));
assert.throws(() => model.observe({ ...answer, checkedAt: 4 }));
assert.throws(() => model.observe(event('premature', 10, true, 5)));
for (const patch of [{ asOf: undefined }, { source: '' }, { asOf: NaN }, { ageAtUseMs: -1 },
  { acquisitionCost: -1 }, { grossDecisionGain: Infinity }, { futureTruth: true }]) {
  assert.throws(() => model.quote({ ...request, ...patch }));
}
for (const ageBucketsMs of [[3, 3], [5, 2], [1, , 3], [], [0], [Infinity]]) {
  assert.throws(() => new EvidenceValidityModel({ ...config(), ageBucketsMs }));
}

const saved = JSON.parse(JSON.stringify(model.snapshot()));
const restored = new EvidenceValidityModel(config());
restored.restore(saved);
assert.deepEqual(restored.quote({ ...request, asOf: 61 }), admitted);
assert.deepEqual(restored.quote({ ...request, asOf: 55 }), waiting);
const reversed = new EvidenceValidityModel(config());
for (const row of saved.observations.toReversed()) reversed.observe(row);
assert.deepEqual(reversed.snapshot(), saved);
for (const mutate of [
  x => x.observations.push(x.observations[0]),
  x => { x.observations[0].receivedAt = 0; },
  x => { x.observations.at(-1).source = 'wrong'; },
  x => { x.config.alpha = .9; },
  x => { x.pretendPosterior = .99; },
]) {
  const bad = structuredClone(saved);
  mutate(bad);
  assert.throws(() => restored.restore(bad));
  assert.deepEqual(restored.snapshot(), saved);
}
saved.observations[0].valid = null;
assert.deepEqual(restored.snapshot(), model.snapshot());

// Reconstruct both endpoints without the production logBeta or search routine.
// Then enumerate ALL binary trajectories and accumulate the probability of
// ever crossing an endpoint under six known data-generating distributions.
const depth = 10;
const factorial = n => n === 0 ? 1 : n * factorial(n - 1);
const fixed = { ...config(), minimumObservations: 1, ageBucketsMs: [10], alpha: .1 };
const rates = [0, .1, .25, .5, .8, 1];
const rejected = rates.map(() => 0);
let checked = 0;
const cells = new Map();
for (let n = 1; n <= depth; n++) {
  for (let valid = 0; valid <= n; valid++) {
    const sample = new EvidenceValidityModel(fixed);
    for (let i = 0; i < n; i++) sample.observe(event('r' + i, 1, i < valid));
    const { lower, upper } = sample.estimate(context, 2, 51, source);
    const mass = factorial(valid) * factorial(n - valid) / factorial(n + 1);
    const likelihood = p => p ** valid * (1 - p) ** (n - valid);
    if (valid === 0) assert.equal(lower, 0);
    else near(likelihood(lower), fixed.alpha * mass);
    if (valid === n) assert.equal(upper, 1);
    else near(likelihood(upper), fixed.alpha * mass);
    assert.ok(lower <= valid / n && upper >= valid / n);
    cells.set(n + '/' + valid, { lower, upper });
    checked++;
  }
}
for (let word = 0; word < 2 ** depth; word++) {
  const outside = rates.map(() => false);
  let valid = 0;
  for (let i = 1; i <= depth; i++) {
    valid += (word >> (i - 1)) & 1;
    const { lower, upper } = cells.get(i + '/' + valid);
    rates.forEach((p, j) => { outside[j] ||= p < lower || p > upper; });
  }
  rates.forEach((p, j) => {
    if (outside[j]) rejected[j] += p ** valid * (1 - p) ** (depth - valid);
  });
}
assert.ok(rejected.every(p => p <= fixed.alpha));
console.log(JSON.stringify({ status: 'PASS', cells: checked, paths: 2 ** depth, rates, rejected,
  nominalNet: .6, fourChecks: cautious.netGain, nineChecks: admitted.netGain, staleHarm: stale.netGain }));
