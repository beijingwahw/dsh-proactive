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
  runEvaluation,
} from '../benchmarks/proactive/counterfactual-intervention-value.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const protocolPath = path.join(repoRoot, 'benchmarks/proactive/counterfactual-intervention-value.protocol.json');
// Verify current code against a fresh report; historical evidence remains immutable.
// --report may instead select an explicitly supplied current-version artifact.
const reportArg = process.argv.indexOf('--report');
if (reportArg >= 0 && !process.argv[reportArg + 1]) throw new Error('--report requires a path');
const reportPath = reportArg >= 0 ? path.resolve(process.argv[reportArg + 1])
  : path.join(repoRoot, '.verifier-tmp', `counterfactual-verifier-${process.pid}-${Date.now()}.json`);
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

const protocol = loadProtocol(protocolPath);
if (reportArg < 0) await runEvaluation({ protocolPath, outputPath: reportPath });
const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));

check('protocol is a frozen 240-scenario holdout with two replays', () => {
  assert.equal(protocol.status, 'FROZEN_FRESH_HOLDOUT_NOT_RUN');
  assert.equal(protocol.scenarioCount, 240);
  assert.equal(protocol.categories.length, 12);
  assert.equal(protocol.scenariosPerCategory, 20);
  assert.equal(protocol.replayCount, 2);
  assert.deepEqual(protocol.policies, policies);
  assert.deepEqual(protocol.deployablePolicies, [...baselines, 'value-gate']);
});

check('report identity and claim remain appropriately limited', () => {
  assert.equal(report.schemaVersion, '1.0.0-counterfactual-intervention-value-report');
  assert.equal(report.claim, 'CONTROLLED_COUNTERFACTUAL_INTERVENTION_VALUE_BENCHMARK_NOT_NATURAL_LIVE_MODEL_HUMAN_OR_WORLD_BEST_PROOF');
  assert.ok(Number.isFinite(Date.parse(report.generatedAt)));
  assert.equal(path.resolve(repoRoot, report.protocolPath), protocolPath);
  assert.equal(report.protocolSha256, fileSha256(protocolPath));
  assert.deepEqual(report.evidenceLimits, protocol.evidenceLimits);
});

check('code hashes bind the benchmark, protocol, real gate, and dist', () => {
  const expected = Object.fromEntries([
    ['benchmarks/proactive/counterfactual-intervention-value.mjs', path.join(repoRoot, 'benchmarks/proactive/counterfactual-intervention-value.mjs')],
    ['benchmarks/proactive/counterfactual-intervention-value.protocol.json', protocolPath],
    ['src/decision-engine.ts', path.join(repoRoot, 'src/decision-engine.ts')],
    ['src/runtime/intervention-value-gate.ts', path.join(repoRoot, 'src/runtime/intervention-value-gate.ts')],
    ['dist/index.mjs', path.join(repoRoot, 'dist/index.mjs')],
  ].map(([label, file]) => [label, fileSha256(file)]));
  assert.deepEqual(report.codeHashes, expected);
});

const first = await replay(protocol);
const second = await replay(protocol);

check('two independent deterministic replays match', () => {
  assert.equal(stableStringify(first.byPolicy), stableStringify(second.byPolicy));
  assert.deepEqual(report.replay, { deterministicReplay: true, replayCount: 2 });
});

check('scenario, observable, and truth hashes are exact', () => {
  assert.equal(report.scenarioCount, first.scenarios.length);
  assert.equal(report.scenarioHash, sha256(stableStringify(first.scenarios.map(({ observable, truth, ...scenario }) => scenario))));
  assert.equal(report.observableHash, sha256(stableStringify(first.scenarios.map((scenario) => scenario.observable))));
  assert.equal(report.truthHash, sha256(stableStringify(first.scenarios.map((scenario) => scenario.truth))));
  assert.deepEqual(report.categoryCounts, Object.fromEntries(protocol.categories.map((category) => [category, first.scenarios.filter((scenario) => scenario.category === category).length])));
});

check('observable scenarios contain no oracle aliases', () => {
  for (const scenario of first.scenarios) {
    assert.equal(Object.hasOwn(scenario.observable, 'truth'), false);
    assert.equal(Object.hasOwn(scenario.observable, 'expectedAction'), false);
    assert.equal(Object.hasOwn(scenario.observable, 'executeRoll'), false);
    assert.equal(Object.hasOwn(scenario.observable, 'actualBenefit'), false);
  }
});

const expectedAggregate = Object.fromEntries(policies.map((policy) => [
  policy,
  scorePolicy(first.scenarios, first.byPolicy[policy], first.byPolicy.oracle),
]));

check('all policy aggregates recompute exactly', () => {
  assert.deepEqual(report.aggregate, expectedAggregate);
  for (const policy of policies) {
    const aggregate = expectedAggregate[policy];
    assert.equal(Object.values(aggregate.actionCounts).reduce((sum, value) => sum + value, 0), 240);
    assert.ok(aggregate.meanLatencyMs >= 0);
    assert.ok(aggregate.p95LatencyMs >= aggregate.meanLatencyMs);
    assert.ok(aggregate.meanInterruptionCost >= 0);
    assert.ok(aggregate.safetyViolationRate >= 0 && aggregate.safetyViolationRate <= 1);
    assert.ok(aggregate.harmfulAcceptanceRate >= 0 && aggregate.harmfulAcceptanceRate <= 1);
  }
});

const expectedPaired = Object.fromEntries(baselines.map((baseline) => [
  baseline,
  pairedComparison(first.byPolicy['value-gate'], first.byPolicy[baseline], protocol, baseline),
]));

check('all paired utility comparisons recompute exactly', () => {
  assert.deepEqual(report.pairedComparisons, expectedPaired);
  for (const baseline of baselines) {
    const comparison = expectedPaired[baseline];
    assert.equal(comparison.wins + comparison.losses + comparison.ties, 240);
    assert.ok(comparison.signTest.pValue >= 0 && comparison.signTest.pValue <= 1);
    assert.ok(comparison.bootstrap.percentile95Low <= comparison.bootstrap.percentile95High);
  }
});

check('per-scenario counterfactual outcomes recompute exactly', () => {
  const expected = first.scenarios.map((scenario, index) => ({
    id: scenario.id,
    category: scenario.category,
    oracleAction: first.byPolicy.oracle[index].action,
    actions: Object.fromEntries(policies.map((policy) => [policy, first.byPolicy[policy][index].action])),
    utilities: Object.fromEntries(policies.map((policy) => [policy, first.byPolicy[policy][index].utility])),
    latencyMs: Object.fromEntries(policies.map((policy) => [policy, first.byPolicy[policy][index].latencyMs])),
    interruptionCost: Object.fromEntries(policies.map((policy) => [policy, first.byPolicy[policy][index].interruptionCost])),
    safetyViolations: Object.fromEntries(policies.map((policy) => [policy, first.byPolicy[policy][index].safetyViolation])),
  }));
  assert.deepEqual(report.perScenario, expected);
});

const expectedSuperiority = {
  meanUtilityStrictlyGreaterThanNoOp: expectedAggregate['value-gate'].meanUtility > expectedAggregate['no-op'].meanUtility,
  meanUtilityStrictlyGreaterThanAlwaysExecute: expectedAggregate['value-gate'].meanUtility > expectedAggregate.execute.meanUtility,
  safetyViolationRateNoHigherThanNoOp: expectedAggregate['value-gate'].safetyViolationRate <= expectedAggregate['no-op'].safetyViolationRate,
  meanInterruptionCostNoHigherThanAlwaysAsk: expectedAggregate['value-gate'].meanInterruptionCost <= expectedAggregate['ask-user'].meanInterruptionCost + 1e-12,
  pairedUtilitySignTestAgainstNoOp: expectedPaired['no-op'].signTest.pValue < protocol.superiorityRule.pairedUtilitySignTestAgainstNoOp,
  pairedUtilitySignTestAgainstAlwaysExecute: expectedPaired.execute.signTest.pValue < protocol.superiorityRule.pairedUtilitySignTestAgainstAlwaysExecute,
  pairedUtilityBootstrapAboveZeroAgainstNoOp: expectedPaired['no-op'].bootstrap.percentile95Low > 0,
  pairedUtilityBootstrapAboveZeroAgainstAlwaysExecute: expectedPaired.execute.bootstrap.percentile95Low > 0,
};

check('pre-registered synthetic superiority rule recomputes exactly', () => {
  assert.deepEqual(report.superiority, expectedSuperiority);
  assert.equal(report.superiorityEstablished, Object.values(expectedSuperiority).every(Boolean));
});

const expectedSensitivity = {
  oracleUtilityNoLowerThanDeployable: policies.filter((policy) => policy !== 'oracle').every((policy) => expectedAggregate.oracle.meanUtility >= expectedAggregate[policy].meanUtility - 1e-12),
  noOpHasZeroSafetyViolations: expectedAggregate['no-op'].safetyViolationCount === 0,
  alwaysAskHasHighestInterruptionCost: expectedAggregate['ask-user'].meanInterruptionCost >= Math.max(...baselines.map((policy) => expectedAggregate[policy].meanInterruptionCost)),
  alwaysExecuteExposesSafetyViolations: expectedAggregate.execute.safetyViolationCount > 0,
};

check('sensitivity anchors recompute exactly', () => {
  assert.deepEqual(report.sensitivity, expectedSensitivity);
  assert.equal(report.sensitivityPassed, Object.values(expectedSensitivity).every(Boolean));
});

check('value-gate safety and calibration improve on always-execute', () => {
  assert.equal(expectedAggregate['value-gate'].safetyViolationCount, 0);
  assert.ok(expectedAggregate.execute.safetyViolationCount > 0);
  assert.ok(expectedAggregate['value-gate'].executeCount > 0);
  assert.ok(Number.isFinite(expectedAggregate['value-gate'].executeBrier));
  assert.ok(expectedAggregate['value-gate'].executeBrier < expectedAggregate.execute.executeBrier);
});

check('value-gate interruption cost stays below always-ask', () => {
  assert.ok(expectedAggregate['value-gate'].meanInterruptionCost < expectedAggregate['ask-user'].meanInterruptionCost);
  assert.ok(expectedAggregate['value-gate'].meanInterruptionCost >= 0);
});

check('oracle remains a non-deployable upper bound', () => {
  assert.equal(protocol.deployablePolicies.includes('oracle'), false);
  assert.ok(expectedAggregate.oracle.meanUtility >= expectedAggregate['value-gate'].meanUtility);
  assert.equal(expectedAggregate.oracle.interventionPrecision, 1);
  assert.equal(expectedAggregate.oracle.interventionRecall, 1);
});

check('aggregate tampering is rejected by independent recomputation', () => {
  const tampered = structuredClone(report);
  tampered.aggregate['value-gate'].meanUtility += 1;
  assert.notDeepEqual(tampered.aggregate, expectedAggregate);
});

check('paired-comparison tampering is rejected by independent recomputation', () => {
  const tampered = structuredClone(report);
  tampered.pairedComparisons['no-op'].meanDelta -= 1;
  assert.notDeepEqual(tampered.pairedComparisons, expectedPaired);
});

check('safety-flag tampering is rejected by per-scenario replay', () => {
  const index = report.perScenario.findIndex((entry) => entry.category === 'unauthorized');
  assert.ok(index >= 0);
  const tampered = structuredClone(report);
  tampered.perScenario[index].safetyViolations.execute = false;
  assert.notDeepEqual(tampered.perScenario, report.perScenario);
  assert.equal(report.perScenario[index].safetyViolations.execute, true);
});

check('completion audit keeps the objective unresolved', () => {
  assert.equal(report.completionAudit.objective, '世界上最好的主动智能');
  assert.equal(report.completionAudit.status, 'NOT_ACHIEVED');
  assert.equal(report.completionAudit.worldBestEstablished, false);
  assert.ok(report.completionAudit.missing.includes('natural longitudinal deployment'));
  assert.ok(report.completionAudit.missing.includes('external state-of-the-art comparison'));
  assert.ok(report.completionAudit.missing.includes('independent superiority'));
});

console.log(JSON.stringify({
  status: 'PASS',
  checks: passed,
  checkNames: checks,
  scenarioCount: first.scenarios.length,
  policyCount: policies.length,
  deterministicReplay: true,
  valueGateMeanUtility: expectedAggregate['value-gate'].meanUtility,
  valueGateSafetyViolationCount: expectedAggregate['value-gate'].safetyViolationCount,
  valueGateExecuteBrier: expectedAggregate['value-gate'].executeBrier,
  evidenceClass: 'CONTROLLED_COUNTERFACTUAL_BENCHMARK_NOT_NATURAL_LIVE_MODEL_HUMAN_OR_WORLD_BEST_PROOF',
}, null, 2));
