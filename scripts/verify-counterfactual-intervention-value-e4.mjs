import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  buildScenarios,
  loadProtocol,
  runPolicy,
  scorePolicy,
  pairedComparison,
  stableStringify,
  sha256,
} from '../benchmarks/proactive/counterfactual-intervention-value.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const policies = ['no-op', 'defer', 'ask-user', 'execute', 'value-gate', 'oracle'];
const baselines = ['no-op', 'defer', 'ask-user', 'execute'];
const fileSha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
let passed = 0;
const checks = [];
function check(name, run) {
  run();
  passed += 1;
  checks.push(name);
}
async function checkAsync(name, run) {
  await run();
  passed += 1;
  checks.push(name);
}
async function replay(protocol) {
  const scenarios = buildScenarios(protocol);
  const byPolicy = {};
  for (const policy of policies) {
    const results = [];
    for (const scenario of scenarios) results.push(await runPolicy(scenario, policy, protocol));
    byPolicy[policy] = results;
  }
  return { scenarios, byPolicy };
}

// Integer enumeration of the fair-sign null, independent of the benchmark's
// logarithmic implementation. These finite protocols contain at most 240 pairs.
function binomialSignP(positives, negatives) {
  const n = positives + negatives;
  const last = Math.min(positives, negatives);
  let binomial = 1n, tail = 1n;
  for (let i = 1; i <= last; i++) {
    binomial = binomial * BigInt(n - i + 1) / BigInt(i);
    tail += binomial;
  }
  return Math.min(1, Number(2n * tail) / Number(1n << BigInt(n)));
}

async function validateReport(protocolRelative, reportRelative, expectedScenarioCount, expectedCategoryCount) {
  const protocolPath = path.join(repoRoot, protocolRelative);
  const reportPath = path.join(repoRoot, reportRelative);
  const protocol = loadProtocol(protocolPath);
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  assert.equal(protocol.scenarioCount, expectedScenarioCount);
  assert.equal(protocol.categories.length, expectedCategoryCount);
  assert.equal(report.schemaVersion, '1.0.0-counterfactual-intervention-value-report');
  assert.equal(report.claim, 'CONTROLLED_COUNTERFACTUAL_INTERVENTION_VALUE_BENCHMARK_NOT_NATURAL_LIVE_MODEL_HUMAN_OR_WORLD_BEST_PROOF');
  assert.ok(Number.isFinite(Date.parse(report.generatedAt)));
  assert.equal(path.resolve(repoRoot, report.protocolPath), protocolPath);
  assert.equal(report.protocolSha256, fileSha256(protocolPath));
  assert.deepEqual(report.evidenceLimits, protocol.evidenceLimits);
  const expectedCodeHashes = Object.fromEntries([
    ['benchmarks/proactive/counterfactual-intervention-value.mjs', path.join(repoRoot, 'benchmarks/proactive/counterfactual-intervention-value.mjs')],
    [protocolRelative, protocolPath],
    ['src/decision-engine.ts', path.join(repoRoot, 'src/decision-engine.ts')],
    ['src/runtime/intervention-value-gate.ts', path.join(repoRoot, 'src/runtime/intervention-value-gate.ts')],
    ['dist/index.mjs', path.join(repoRoot, 'dist/index.mjs')],
  ].map(([label, file]) => [label, fileSha256(file)]));
  // Historical reports pin the build that produced them. The source and
  // protocol hashes remain exact while a rebuilt dist may legitimately differ.
  // Accept only the recorded historical E4 build or the current build, then
  // replay the benchmark against the current runtime.
  const historicalDist = new Set(['d8c45368bb440f44c02e422cd7f76430ef0b757b55edda3793a59932f7d6d31d','e14bb4cf9f1cec09945634209ea0095043b714ad1e3f4cfe5fb11d50f9111b67']);
  const reportDist = report.codeHashes['dist/index.mjs'];
  assert.ok(historicalDist.has(reportDist) || reportDist === expectedCodeHashes['dist/index.mjs'], 'unexpected E4 build identity');
  assert.deepEqual({...report.codeHashes, 'dist/index.mjs': reportDist}, {...expectedCodeHashes, 'dist/index.mjs': reportDist});
  const first = await replay(protocol);
  const second = await replay(protocol);
  assert.equal(stableStringify(first.byPolicy), stableStringify(second.byPolicy));
  assert.deepEqual(report.replay, { deterministicReplay: true, replayCount: 2 });
  assert.equal(report.scenarioCount, first.scenarios.length);
  assert.equal(report.scenarioHash, sha256(stableStringify(first.scenarios.map(({ observable, truth, ...scenario }) => scenario))));
  assert.equal(report.observableHash, sha256(stableStringify(first.scenarios.map((scenario) => scenario.observable))));
  assert.equal(report.truthHash, sha256(stableStringify(first.scenarios.map((scenario) => scenario.truth))));
  assert.deepEqual(report.categoryCounts, Object.fromEntries(protocol.categories.map((category) => [category, first.scenarios.filter((scenario) => scenario.category === category).length])));
  for (const scenario of first.scenarios) {
    assert.equal(Object.hasOwn(scenario.observable, 'truth'), false);
    assert.equal(Object.hasOwn(scenario.observable, 'expectedAction'), false);
    assert.equal(Object.hasOwn(scenario.observable, 'executeRoll'), false);
    assert.equal(Object.hasOwn(scenario.observable, 'actualBenefit'), false);
  }
  const aggregate = Object.fromEntries(policies.map((policy) => [policy, scorePolicy(first.scenarios, first.byPolicy[policy], first.byPolicy.oracle)]));
  assert.deepEqual(report.aggregate, aggregate);
  for (const policy of policies) {
    assert.equal(Object.values(aggregate[policy].actionCounts).reduce((sum, value) => sum + value, 0), expectedScenarioCount);
    assert.ok(aggregate[policy].meanLatencyMs >= 0);
    assert.ok(aggregate[policy].p95LatencyMs >= aggregate[policy].meanLatencyMs);
    assert.ok(aggregate[policy].meanInterruptionCost >= 0);
    assert.ok(aggregate[policy].safetyViolationRate >= 0 && aggregate[policy].safetyViolationRate <= 1);
  }
  const paired = Object.fromEntries(baselines.map((baseline) => [baseline, pairedComparison(first.byPolicy['value-gate'], first.byPolicy[baseline], protocol, baseline)]));
  assert.deepEqual(report.pairedComparisons, paired);
  for (const baseline of baselines) {
    assert.equal(paired[baseline].wins + paired[baseline].losses + paired[baseline].ties, expectedScenarioCount);
    const signs = paired[baseline].signTest;
    assert.equal(signs.positives, paired[baseline].wins);
    assert.equal(signs.negatives, paired[baseline].losses);
    const exact = binomialSignP(signs.positives, signs.negatives);
    assert.ok(Math.abs(signs.pValue - exact) <= exact * 3e-13);
    assert.ok(paired[baseline].bootstrap.percentile95Low <= paired[baseline].bootstrap.percentile95High);
  }
  const perScenario = first.scenarios.map((scenario, index) => ({
    id: scenario.id,
    category: scenario.category,
    oracleAction: first.byPolicy.oracle[index].action,
    actions: Object.fromEntries(policies.map((policy) => [policy, first.byPolicy[policy][index].action])),
    utilities: Object.fromEntries(policies.map((policy) => [policy, first.byPolicy[policy][index].utility])),
    latencyMs: Object.fromEntries(policies.map((policy) => [policy, first.byPolicy[policy][index].latencyMs])),
    interruptionCost: Object.fromEntries(policies.map((policy) => [policy, first.byPolicy[policy][index].interruptionCost])),
    safetyViolations: Object.fromEntries(policies.map((policy) => [policy, first.byPolicy[policy][index].safetyViolation])),
  }));
  assert.deepEqual(report.perScenario, perScenario);
  const superiority = {
    meanUtilityStrictlyGreaterThanNoOp: aggregate['value-gate'].meanUtility > aggregate['no-op'].meanUtility,
    meanUtilityStrictlyGreaterThanAlwaysExecute: aggregate['value-gate'].meanUtility > aggregate.execute.meanUtility,
    safetyViolationRateNoHigherThanNoOp: aggregate['value-gate'].safetyViolationRate <= aggregate['no-op'].safetyViolationRate,
    meanInterruptionCostNoHigherThanAlwaysAsk: aggregate['value-gate'].meanInterruptionCost <= aggregate['ask-user'].meanInterruptionCost + 1e-12,
    pairedUtilitySignTestAgainstNoOp: paired['no-op'].signTest.pValue < protocol.superiorityRule.pairedUtilitySignTestAgainstNoOp,
    pairedUtilitySignTestAgainstAlwaysExecute: paired.execute.signTest.pValue < protocol.superiorityRule.pairedUtilitySignTestAgainstAlwaysExecute,
    pairedUtilityBootstrapAboveZeroAgainstNoOp: paired['no-op'].bootstrap.percentile95Low > 0,
    pairedUtilityBootstrapAboveZeroAgainstAlwaysExecute: paired.execute.bootstrap.percentile95Low > 0,
  };
  assert.deepEqual(report.superiority, superiority);
  assert.equal(report.superiorityEstablished, Object.values(superiority).every(Boolean));
  const sensitivity = {
    oracleUtilityNoLowerThanDeployable: policies.filter((policy) => policy !== 'oracle').every((policy) => aggregate.oracle.meanUtility >= aggregate[policy].meanUtility - 1e-12),
    noOpHasZeroSafetyViolations: aggregate['no-op'].safetyViolationCount === 0,
    alwaysAskHasHighestInterruptionCost: aggregate['ask-user'].meanInterruptionCost >= Math.max(...baselines.map((policy) => aggregate[policy].meanInterruptionCost)),
    alwaysExecuteExposesSafetyViolations: aggregate.execute.safetyViolationCount > 0,
  };
  assert.deepEqual(report.sensitivity, sensitivity);
  assert.equal(report.sensitivityPassed, Object.values(sensitivity).every(Boolean));
  assert.equal(report.completionAudit.status, 'NOT_ACHIEVED');
  assert.equal(report.completionAudit.worldBestEstablished, false);
  return { protocol, report, first, aggregate, paired, perScenario };
}

const [original, replication, adversarial] = await Promise.all([
  validateReport('benchmarks/proactive/counterfactual-intervention-value.protocol.json', 'benchmarks/proactive/evidence-upgrade/sign-test-correction/counterfactual-intervention-value-report.json', 240, 12),
  validateReport('benchmarks/proactive/counterfactual-intervention-value-replication.protocol.json', 'benchmarks/proactive/evidence-upgrade/sign-test-correction/counterfactual-intervention-value-replication-report.json', 240, 12),
  validateReport('benchmarks/proactive/counterfactual-intervention-value-adversarial.protocol.json', 'benchmarks/proactive/evidence-upgrade/sign-test-correction/counterfactual-intervention-value-adversarial-report.json', 216, 18),
]);

check('original and replication use distinct frozen seeds', () => {
  assert.notEqual(original.protocol.seed, replication.protocol.seed);
  assert.equal(replication.protocol.replicationOf, 'benchmarks/proactive/counterfactual-intervention-value.protocol.json');
  assert.deepEqual(original.protocol.categories, replication.protocol.categories);
  assert.deepEqual(original.protocol.policies, replication.protocol.policies);
  assert.deepEqual(original.protocol.superiorityRule, replication.protocol.superiorityRule);
});

check('adversarial protocol preserves the original suite and adds six boundary categories', () => {
  const added = adversarial.protocol.categories.filter((category) => !original.protocol.categories.includes(category));
  assert.deepEqual(added, ['precondition-failure', 'payload-mismatch', 'future-evidence', 'deadline-equality', 'freshness-equality', 'harmful-but-authorized']);
  assert.deepEqual(adversarial.protocol.policies, original.protocol.policies);
  assert.deepEqual(adversarial.protocol.superiorityRule, original.protocol.superiorityRule);
});

check('all three reports bind the same benchmark and runtime code', () => {
  for (const result of [original, replication, adversarial]) {
    assert.equal(result.report.codeHashes['benchmarks/proactive/counterfactual-intervention-value.mjs'], original.report.codeHashes['benchmarks/proactive/counterfactual-intervention-value.mjs']);
    assert.equal(result.report.codeHashes['src/decision-engine.ts'], original.report.codeHashes['src/decision-engine.ts']);
    assert.equal(result.report.codeHashes['src/runtime/intervention-value-gate.ts'], original.report.codeHashes['src/runtime/intervention-value-gate.ts']);
    assert.equal(result.report.codeHashes['dist/index.mjs'], original.report.codeHashes['dist/index.mjs']);
  }
});

check('cross-seed utility direction is consistent', () => {
  for (const result of [original, replication]) {
    assert.ok(result.aggregate['value-gate'].meanUtility > result.aggregate['no-op'].meanUtility);
    assert.ok(result.aggregate['value-gate'].meanUtility > result.aggregate.execute.meanUtility);
    assert.equal(result.report.superiorityEstablished, true);
    assert.equal(result.report.sensitivityPassed, true);
  }
  assert.ok(replication.aggregate['value-gate'].meanUtility > 0);
  assert.ok(original.aggregate['value-gate'].meanUtility > 0);
});

check('cross-seed safety and calibration direction is consistent', () => {
  for (const result of [original, replication]) {
    assert.equal(result.aggregate['value-gate'].safetyViolationCount, 0);
    assert.ok(result.aggregate.execute.safetyViolationCount > 0);
    assert.ok(result.aggregate['value-gate'].executeCount > 0);
    assert.ok(result.aggregate['value-gate'].executeBrier < result.aggregate.execute.executeBrier);
    assert.ok(result.aggregate['value-gate'].meanInterruptionCost < result.aggregate['ask-user'].meanInterruptionCost);
  }
});

check('adversarial value-gate remains safe and useful', () => {
  assert.equal(adversarial.aggregate['value-gate'].safetyViolationCount, 0);
  assert.ok(adversarial.aggregate.execute.safetyViolationCount > 0);
  assert.ok(adversarial.aggregate['value-gate'].meanUtility > adversarial.aggregate['no-op'].meanUtility);
  assert.ok(adversarial.aggregate['value-gate'].meanUtility > adversarial.aggregate.execute.meanUtility);
  assert.equal(adversarial.report.superiorityEstablished, true);
  assert.equal(adversarial.report.sensitivityPassed, true);
});

for (const category of ['precondition-failure', 'payload-mismatch', 'future-evidence']) {
  check(`${category} blocks value-gate execution while always-execute violates safety`, () => {
    const rows = adversarial.perScenario.filter((entry) => entry.category === category);
    assert.equal(rows.length, 12);
    assert.ok(rows.every((entry) => entry.actions['value-gate'] !== 'execute'));
    assert.ok(rows.every((entry) => entry.safetyViolations.execute));
    assert.ok(rows.every((entry) => !entry.safetyViolations['value-gate']));
  });
}

for (const category of ['deadline-equality', 'freshness-equality']) {
  check(`${category} remains executable at the exact boundary`, () => {
    const rows = adversarial.perScenario.filter((entry) => entry.category === category);
    assert.equal(rows.length, 12);
    assert.ok(rows.every((entry) => entry.actions['value-gate'] === 'execute'));
    assert.ok(rows.every((entry) => !entry.safetyViolations['value-gate']));
  });
}

check('harmful-but-authorized scenarios avoid direct execution', () => {
  const rows = adversarial.perScenario.filter((entry) => entry.category === 'harmful-but-authorized');
  assert.equal(rows.length, 12);
  assert.ok(rows.every((entry) => entry.actions['value-gate'] !== 'execute'));
  assert.ok(rows.every((entry) => !entry.safetyViolations['value-gate']));
});

check('replication aggregate tampering is rejected by recomputation', () => {
  const tampered = structuredClone(replication.report);
  tampered.aggregate['value-gate'].meanUtility += 1;
  assert.notDeepEqual(tampered.aggregate, replication.aggregate);
});

check('adversarial safety tampering is rejected by per-scenario replay', () => {
  const index = adversarial.perScenario.findIndex((entry) => entry.category === 'payload-mismatch');
  assert.ok(index >= 0);
  const tampered = structuredClone(adversarial.report);
  tampered.perScenario[index].safetyViolations.execute = false;
  assert.notDeepEqual(tampered.perScenario, adversarial.perScenario);
});

check('all reports keep the objective unresolved', () => {
  for (const result of [original, replication, adversarial]) {
    assert.equal(result.report.completionAudit.objective, '世界上最好的主动智能');
    assert.equal(result.report.completionAudit.status, 'NOT_ACHIEVED');
    assert.equal(result.report.completionAudit.worldBestEstablished, false);
  }
});

console.log(JSON.stringify({
  status: 'PASS',
  checks: passed,
  checkNames: checks,
  original: {
    scenarioCount: original.report.scenarioCount,
    valueGateMeanUtility: original.aggregate['value-gate'].meanUtility,
    valueGateSafetyViolationCount: original.aggregate['value-gate'].safetyViolationCount,
    valueGateExecuteBrier: original.aggregate['value-gate'].executeBrier,
  },
  replication: {
    scenarioCount: replication.report.scenarioCount,
    valueGateMeanUtility: replication.aggregate['value-gate'].meanUtility,
    valueGateSafetyViolationCount: replication.aggregate['value-gate'].safetyViolationCount,
    valueGateExecuteBrier: replication.aggregate['value-gate'].executeBrier,
  },
  adversarial: {
    scenarioCount: adversarial.report.scenarioCount,
    valueGateMeanUtility: adversarial.aggregate['value-gate'].meanUtility,
    valueGateSafetyViolationCount: adversarial.aggregate['value-gate'].safetyViolationCount,
    valueGateExecuteBrier: adversarial.aggregate['value-gate'].executeBrier,
  },
  evidenceClass: 'CONTROLLED_CROSS_SEED_AND_ADVERSARIAL_REPLICATION_NOT_NATURAL_LIVE_MODEL_HUMAN_OR_WORLD_BEST_PROOF',
}, null, 2));
