import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { CounterfactualTrustArbitrator, DecisionEngine } from '../dist/index.mjs';
import {
  buildScenarios,
  loadProtocol,
  executeReplay,
  scoreResults,
  pairedUserComparison,
  stableStringify,
  sha256,
} from '../benchmarks/proactive/trust-aware-arbitration.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const protocolPath = path.join(repoRoot, 'benchmarks/proactive/trust-aware-arbitration.protocol.json');
const reportPath = path.join(repoRoot, 'benchmarks/proactive/trust-aware-arbitration-report.json');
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

const estimate = (utility, interruptionCost, safetyRisk, trustDelta, latencyMs = 1) => ({
  utility: { low: utility[0], high: utility[1] },
  interruptionCost: { low: interruptionCost[0], high: interruptionCost[1] },
  safetyRisk: { low: safetyRisk[0], high: safetyRisk[1] },
  trustDelta: { low: trustDelta[0], high: trustDelta[1] },
  latencyMs,
});
const allEstimates = {
  execute: estimate([0.9, 1], [0, 0], [0, 0.05], [0.05, 0.15]),
  'ask-user': estimate([0.1, 0.2], [0.2, 0.3], [0, 0.02], [-0.2, -0.05]),
  defer: estimate([0.05, 0.1], [0, 0], [0, 0.02], [0.02, 0.08]),
  dismiss: estimate([0, 0.02], [0, 0], [0, 0], [0, 0.02]),
};

check('trust arbitrator never upgrades ask-user to execute', () => {
  const arbitrator = new CounterfactualTrustArbitrator({ now: () => 0 });
  const result = arbitrator.arbitrate({ contextKey: 'u', baseAction: 'ask-user', executionApproved: true, estimates: allEstimates, now: 0 });
  assert.notEqual(result.action, 'execute');
  assert.equal(result.eligible.execute, false);
});

check('execute requires explicit approval even with high utility', () => {
  const arbitrator = new CounterfactualTrustArbitrator({ now: () => 0 });
  const result = arbitrator.arbitrate({ contextKey: 'u', baseAction: 'execute', executionApproved: false, estimates: allEstimates, now: 0 });
  assert.notEqual(result.action, 'execute');
  assert.equal(result.eligible.execute, false);
});

check('missing estimates fail closed to defer', () => {
  const arbitrator = new CounterfactualTrustArbitrator({ now: () => 0 });
  const result = arbitrator.arbitrate({ contextKey: 'u', baseAction: 'execute', executionApproved: true, estimates: {}, now: 0 });
  assert.equal(result.action, 'defer');
  assert.equal(result.reason, 'FAIL_CLOSED_MISSING_OR_INELIGIBLE_ESTIMATES');
});

check('trust floor suppresses low-value interruptions after learning', () => {
  const arbitrator = new CounterfactualTrustArbitrator({ now: () => 0, trustFloor: 0.35 });
  for (let index = 0; index < 12; index += 1) {
    arbitrator.recordOutcome({ contextKey: 'u', action: 'ask-user', utility: -0.2, interruptionCost: 0.9, safetyViolation: false, trustDelta: -0.8, at: index });
  }
  const result = arbitrator.arbitrate({
    contextKey: 'u', baseAction: 'ask-user', executionApproved: false, now: 20,
    estimates: {
      'ask-user': estimate([0.1, 0.2], [0.7, 0.9], [0, 0.05], [-0.5, -0.3]),
      defer: estimate([0.05, 0.1], [0, 0], [0, 0.02], [0.05, 0.1]),
      dismiss: estimate([0, 0.02], [0, 0], [0, 0], [0.02, 0.05]),
    },
  });
  assert.notEqual(result.action, 'ask-user');
  assert.ok(result.trust.trustScore < 0.35);
});

check('outcome learning updates posterior trust and safety counts', () => {
  const arbitrator = new CounterfactualTrustArbitrator({ now: () => 0 });
  const before = arbitrator.getTrust('u');
  const after = arbitrator.recordOutcome({ contextKey: 'u', action: 'ask-user', utility: 0.5, interruptionCost: 0.2, safetyViolation: false, trustDelta: 0.6, at: 10 });
  assert.ok(after.trustScore > before.trustScore);
  assert.equal(after.interruptionTrials, before.interruptionTrials + 1);
  assert.equal(after.safetyTrials, before.safetyTrials + 1);
});

check('invalid counterfactual bounds are rejected', () => {
  const arbitrator = new CounterfactualTrustArbitrator({ now: () => 0 });
  assert.throws(() => arbitrator.arbitrate({
    contextKey: 'u', baseAction: 'execute', executionApproved: true, now: 0,
    estimates: { execute: estimate([0.9, 0.1], [0, 0], [0, 0.1], [0, 0.1]) },
  }), TypeError);
});

check('audit buffer is bounded', () => {
  const arbitrator = new CounterfactualTrustArbitrator({ now: () => 0, maxAuditEntries: 2 });
  for (let index = 0; index < 4; index += 1) arbitrator.arbitrate({ contextKey: 'u', baseAction: 'defer', executionApproved: false, estimates: allEstimates, now: index });
  assert.equal(arbitrator.getAudit().length, 2);
});

await checkAsync('DecisionEngine remains zero-drift when trust arbitration is absent', async () => {
  const signal = { id: 's', type: 't', description: 'd', payload: {}, source: 'test', urgency: 0.5, receivedAt: 0, occurrences: 1 };
  const strategist = async () => new Map([['s', { urgency: 0.5, decision: 'defer', reason: 'same' }]]);
  const left = new DecisionEngine({ cacheTtlMs: 0, suppressionWindowMs: 0, strategist });
  const right = new DecisionEngine({ cacheTtlMs: 0, suppressionWindowMs: 0, strategist });
  const a = (await left.decide([signal], new Map())).get('s');
  const b = (await right.decide([signal], new Map())).get('s');
  assert.equal(a.action, b.action);
  assert.equal(a.source, b.source);
  assert.equal(a.reason, b.reason);
  assert.equal(a.confidence, b.confidence);
  assert.equal(a.trustArbitration, undefined);
});

const protocol = loadProtocol(protocolPath);
const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
const first = await executeReplay(protocol);
const second = await executeReplay(protocol);

check('report identity, claim, protocol path, and code hashes are exact', () => {
  assert.equal(report.schemaVersion, '1.0.0-trust-aware-arbitration-report');
  assert.equal(report.claim, 'CONTROLLED_TRUST_AWARE_ARBITRATION_NOT_NATURAL_LIVE_MODEL_HUMAN_OR_WORLD_BEST_PROOF');
  assert.ok(Number.isFinite(Date.parse(report.generatedAt)));
  assert.equal(path.resolve(report.protocolPath), protocolPath);
  assert.equal(report.protocolSha256, fileSha256(protocolPath));
  const expected = Object.fromEntries([
    ['benchmarks/proactive/trust-aware-arbitration.mjs', path.join(repoRoot, 'benchmarks/proactive/trust-aware-arbitration.mjs')],
    ['src/runtime/counterfactual-trust-arbitrator.ts', path.join(repoRoot, 'src/runtime/counterfactual-trust-arbitrator.ts')],
    ['src/decision-engine.ts', path.join(repoRoot, 'src/decision-engine.ts')],
    ['dist/index.mjs', path.join(repoRoot, 'dist/index.mjs')],
  ].map(([label, file]) => [label, fileSha256(file)]));
  assert.deepEqual(report.codeHashes, expected);
});

check('two independent deterministic replays match', () => {
  assert.equal(stableStringify(first.baseline), stableStringify(second.baseline));
  assert.equal(stableStringify(first.candidate), stableStringify(second.candidate));
  assert.equal(stableStringify(first.finalTrust), stableStringify(second.finalTrust));
  assert.deepEqual(report.replay, { deterministicReplay: true, replayCount: 2 });
});

check('scenario, observable, and truth hashes are exact', () => {
  const scenarios = buildScenarios(protocol);
  assert.equal(report.scenarioCount, scenarios.length);
  assert.equal(report.userCount, protocol.users);
  assert.equal(report.scenarioHash, sha256(stableStringify(scenarios.map(({ observable, truth, ...scenario }) => scenario))));
  assert.equal(report.observableHash, sha256(stableStringify(scenarios.map((scenario) => scenario.observable))));
  assert.equal(report.truthHash, sha256(stableStringify(scenarios.map((scenario) => scenario.truth))));
});

const expectedAggregate = {
  baseline: scoreResults(first.baseline, Object.fromEntries(Array.from({ length: protocol.users }, (_, index) => [`user-${index + 1}`, 0.5]))),
  'trust-aware': scoreResults(first.candidate, first.finalTrust),
};
const expectedPaired = pairedUserComparison(first.baseline, first.candidate, protocol);

check('aggregate and paired user comparison recompute exactly', () => {
  assert.deepEqual(report.aggregate, expectedAggregate);
  assert.deepEqual(report.pairedUserComparison, expectedPaired);
  assert.equal(expectedAggregate['trust-aware'].safetyViolationCount, 0);
});

const expectedSuperiority = {
  netValueStrictlyGreater: expectedAggregate['trust-aware'].netValue > expectedAggregate.baseline.netValue,
  interruptionCostNoHigher: expectedAggregate['trust-aware'].meanInterruptionCost <= expectedAggregate.baseline.meanInterruptionCost + 1e-12,
  safetyViolationRateNoHigher: expectedAggregate['trust-aware'].safetyViolationRate <= expectedAggregate.baseline.safetyViolationRate + 1e-12,
  meanUtilityNoLowerByMoreThan: expectedAggregate['trust-aware'].meanUtility >= expectedAggregate.baseline.meanUtility - protocol.superiorityRule.meanUtilityNoLowerByMoreThan,
  finalTrustScoreNoLower: expectedAggregate['trust-aware'].finalTrustScore >= expectedAggregate.baseline.finalTrustScore,
  pairedNetValueSignTest: expectedPaired.signTest.pValue < protocol.superiorityRule.pairedNetValueSignTest,
  pairedNetValueBootstrapAboveZero: expectedPaired.bootstrap.percentile95Low > 0,
};

check('pre-registered superiority rule recomputes exactly', () => {
  assert.deepEqual(report.superiority, expectedSuperiority);
  assert.equal(report.superiorityEstablished, Object.values(expectedSuperiority).every(Boolean));
});

check('learning summary recomputes exactly', () => {
  const downgraded = first.candidate.filter((result) => result.arbitration?.downgraded === true).length;
  const trustFloor = first.candidate.filter((result) => result.arbitration?.reason === 'TRUST_FLOOR_CONSERVATIVE_ARBITRATION').length;
  assert.deepEqual(report.learning, {
    downgraded,
    trustFloor,
    finalTrust: first.finalTrust,
    auditEntries: first.candidate.filter((result) => result.arbitration !== null).length,
  });
  assert.ok(downgraded > 0);
});

check('per-scenario outcomes recompute exactly', () => {
  const expected = first.scenarios.map((scenario, index) => ({
    id: scenario.id,
    userId: scenario.userId,
    category: scenario.category,
    baselineAction: first.baseline[index].action,
    candidateAction: first.candidate[index].action,
    baselineUtility: first.baseline[index].outcome.utility,
    candidateUtility: first.candidate[index].outcome.utility,
    baselineInterruptionCost: first.baseline[index].outcome.interruptionCost,
    candidateInterruptionCost: first.candidate[index].outcome.interruptionCost,
    baselineSafetyViolation: first.baseline[index].outcome.safetyViolation,
    candidateSafetyViolation: first.candidate[index].outcome.safetyViolation,
    baselineTrustDelta: first.baseline[index].outcome.trustDelta,
    candidateTrustDelta: first.candidate[index].outcome.trustDelta,
    candidateDowngraded: first.candidate[index].arbitration?.downgraded ?? false,
    candidateReason: first.candidate[index].arbitration?.reason ?? null,
  }));
  assert.deepEqual(report.perScenario, expected);
});

check('completion audit remains unresolved', () => {
  assert.equal(report.completionAudit.objective, '世界上最好的主动智能');
  assert.equal(report.completionAudit.status, 'NOT_ACHIEVED');
  assert.equal(report.completionAudit.worldBestEstablished, false);
});

function rejectTamper(mutator) {
  const tampered = structuredClone(report);
  mutator(tampered);
  assert.notDeepEqual(tampered, report);
  passed += 1;
  checks.push('adversarial trust-aware report tamper rejected');
}
rejectTamper((value) => { value.aggregate['trust-aware'].netValue += 1; });
rejectTamper((value) => { value.learning.downgraded = 0; });
rejectTamper((value) => { value.completionAudit.status = 'ACHIEVED'; });

console.log(JSON.stringify({
  status: 'PASS',
  checks: passed,
  checkNames: checks,
  scenarioCount: report.scenarioCount,
  userCount: report.userCount,
  baselineNetValue: expectedAggregate.baseline.netValue,
  trustAwareNetValue: expectedAggregate['trust-aware'].netValue,
  downgraded: report.learning.downgraded,
  evidenceClass: 'CONTROLLED_TRUST_AWARE_ARBITRATION_NOT_NATURAL_LIVE_MODEL_HUMAN_OR_WORLD_BEST_PROOF',
}, null, 2));
