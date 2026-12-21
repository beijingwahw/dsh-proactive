// 运行：node --import tsx scripts/verify-differential-privacy.mjs
import assert from 'node:assert/strict';
import {
  PrivacyAccountant,
  dpValue,
  gaussianNoise,
  gaussianRdpEpsilon,
  laplaceNoise,
  perturbNumbers,
} from '../src/core/differential-privacy.ts';

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

const finite = (value) => typeof value === 'number' && Number.isFinite(value);

test('deterministic Laplace fixture produces finite non-zero noise', () => {
  const noise = laplaceNoise(2, () => 0.25);
  assert.ok(finite(noise));
  assert.notEqual(noise, 0);
  assert.ok(Math.abs(noise + 2 * Math.log(2)) < 1e-12);
});

test('dpValue rejects invalid privacy parameters instead of returning raw or NaN', () => {
  assert.throws(() => dpValue(10, 0, 1, () => 0.25));
  assert.throws(() => dpValue(Number.NaN, 1, 1, () => 0.25));
  assert.throws(() => dpValue(10, 1, -1, () => 0.25));
  assert.throws(() => laplaceNoise(1, () => Number.NaN));
  assert.throws(() => gaussianNoise(() => Number.POSITIVE_INFINITY));
});

test('repeated allocation is conserved and refuses after the registered limit', () => {
  const accountant = new PrivacyAccountant({ epsilon: 1 }, () => 0.25);
  let released = 0;
  for (let i = 0; i < 100; i += 1) {
    const value = accountant.laplace(100, 1, 'probe');
    if (value === undefined) break;
    assert.ok(finite(value));
    released += 1;
  }
  const status = accountant.status();
  assert.equal(released, 13);
  assert.equal(status.releases.length, 13);
  assert.ok(status.epsilonSpent <= 1);
  assert.equal(status.lastFailure, 'BUDGET_EXHAUSTED');
});

test('Laplace noise failure does not consume budget or append a release', () => {
  let fail = true;
  const accountant = new PrivacyAccountant({ epsilon: 2 }, () => {
    if (fail) throw new Error('synthetic rng failure');
    return 0.25;
  });
  assert.equal(accountant.laplace(123456789, 1, 'failure'), undefined);
  const failedStatus = accountant.status();
  assert.equal(failedStatus.epsilonSpent, 0);
  assert.equal(failedStatus.releases.length, 0);
  assert.equal(failedStatus.lastFailure, 'NOISE_FAILED');
  fail = false;
  assert.ok(finite(accountant.laplace(123456789, 1, 'recovery')));
  assert.equal(accountant.status().epsilonSpent, 1);
  assert.equal(accountant.status().releases.length, 1);
});

test('Gaussian noise failure is atomic and never returns the raw vector', () => {
  const accountant = new PrivacyAccountant({ epsilon: 2 }, () => { throw new Error('synthetic rng failure'); });
  assert.equal(accountant.gaussianRdp([101, 202, 303], 1, 'vector'), undefined);
  assert.equal(accountant.status().epsilonSpent, 0);
  assert.equal(accountant.status().releases.length, 0);
  assert.equal(accountant.status().lastFailure, 'NOISE_FAILED');
});

test('Gaussian deterministic fixture adds finite non-zero noise', () => {
  const draws = [0.5, 0];
  const accountant = new PrivacyAccountant({ epsilon: 2 }, () => draws.shift() ?? 0);
  const noisy = accountant.gaussianRdp([0, 1], 1, 'vector');
  assert.ok(Array.isArray(noisy));
  assert.ok(noisy.every(finite));
  assert.notEqual(noisy[0], 0);
  assert.equal(accountant.status().releases.length, 1);
});

test('invalid input refuses before allocation', () => {
  const accountant = new PrivacyAccountant({ epsilon: 2 }, () => 0.25);
  assert.equal(accountant.laplace(Number.NaN, 1, 'invalid'), undefined);
  assert.equal(accountant.gaussianRdp([1, Number.POSITIVE_INFINITY], 1, 'invalid'), undefined);
  assert.equal(accountant.status().epsilonSpent, 0);
  assert.equal(accountant.status().releases.length, 0);
  assert.equal(accountant.status().lastFailure, 'INVALID_INPUT');
});

test('reentrant allocation cannot double-spend the same budget', () => {
  let nested;
  let nestedStatus;
  let accountant;
  accountant = new PrivacyAccountant({ epsilon: 2 }, () => {
    nested = accountant.laplace(9, 1, 'nested');
    nestedStatus = accountant.status();
    return 0.25;
  });
  const outer = accountant.laplace(10, 1, 'outer');
  assert.ok(finite(outer));
  assert.equal(nested, undefined);
  assert.equal(nestedStatus.lastFailure, 'ALLOCATION_BUSY');
  assert.equal(accountant.status().epsilonSpent, 1);
  assert.equal(accountant.status().releases.length, 1);
});

test('exhausted perturbation redacts every bounded numeric field', () => {
  const accountant = new PrivacyAccountant({ epsilon: 1e-6 }, () => 0.25);
  const out = perturbNumbers({ score: 87654321, count: 13579, timestamp: 42, keyVersion: 7 }, accountant);
  assert.equal(out.score, null);
  assert.equal(out.count, null);
  assert.equal(out.timestamp, 42);
  assert.equal(out.keyVersion, 7);
  assert.equal(accountant.status().lastFailure, 'BUDGET_EXHAUSTED');
});

test('noise failure redacts values rather than echoing raw input', () => {
  const accountant = new PrivacyAccountant({ epsilon: 2 }, () => { throw new Error('synthetic rng failure'); });
  const out = perturbNumbers({ score: 87654321, nested: { amount: 97531 } }, accountant);
  assert.equal(out.score, null);
  assert.equal(out.nested.amount, null);
  assert.equal(accountant.status().epsilonSpent, 0);
});

test('field cap redacts the uncovered suffix', () => {
  const accountant = new PrivacyAccountant({ epsilon: 3 }, () => 0.25);
  const out = perturbNumbers({ first: 111, second: 222, third: 333 }, accountant, 1);
  assert.ok(finite(out.first));
  assert.notEqual(out.first, 111);
  assert.equal(out.second, null);
  assert.equal(out.third, null);
});

test('counts are perturbed instead of being treated as safe metadata', () => {
  const accountant = new PrivacyAccountant({ epsilon: 3 }, () => 0.25);
  const out = perturbNumbers({ count: 777, totalTokens: 888 }, accountant);
  assert.notEqual(out.count, 777);
  assert.notEqual(out.totalTokens, 888);
});

test('non-finite and cyclic values fail closed', () => {
  const accountant = new PrivacyAccountant({ epsilon: 3 }, () => 0.25);
  const cyclic = { score: 111, bad: Number.NaN };
  cyclic.self = cyclic;
  const out = perturbNumbers(cyclic, accountant);
  assert.equal(out.bad, null);
  assert.equal(out.self, null);
  assert.doesNotThrow(() => JSON.stringify(out));
});

test('status snapshots do not expose mutable release records', () => {
  const accountant = new PrivacyAccountant({ epsilon: 2 }, () => 0.25);
  accountant.laplace(1, 1, 'snapshot');
  const status = accountant.status();
  status.releases[0].tag = 'mutated';
  assert.notEqual(accountant.status().releases[0].tag, 'mutated');
});

test('invalid accountant configuration is rejected', () => {
  assert.throws(() => new PrivacyAccountant({ epsilon: -1 }));
  assert.throws(() => new PrivacyAccountant({ delta: 1 }));
  assert.throws(() => new PrivacyAccountant({ epsilon: Number.NaN }));
});

test('Gaussian RDP conversion remains finite for the hardened path', () => {
  const result = gaussianRdpEpsilon(2, 1, 1e-6);
  assert.ok(finite(result.epsilon));
  assert.ok(finite(result.optimalOrder));
  assert.ok(result.epsilon <= result.fixedOrderEpsilon);
});

console.log(JSON.stringify({ suite: 'verify-differential-privacy', passed, failed }));
process.exitCode = failed === 0 ? 0 : 1;
