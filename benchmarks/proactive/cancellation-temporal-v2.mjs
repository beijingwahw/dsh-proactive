import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  CONFIG as RUNTIME_CONFIG,
  DEVELOPMENT_FIXTURE_SHA256,
  initializeRuntimeClasses,
  recomputeResources,
  runScenario,
  sha256,
  stableStringify,
} from './noisy-scenarios.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const EVALUATION_SEED = 'dsh-proactive-cancellation-temporal-v2:0x43414e43454c';
const EXPECTED_SCENARIO_SHA256 = '9323780a344bd4311aa121a7874d18b40b869f1abb3691f574c8c233d942d031';
const STATISTICS_SEED = 0x43414e43;
const CLAIM = 'SYNTHETIC_TEMPORAL_POLICY_EVIDENCE_NOT_INTELLIGENCE_PROOF';
const POLICIES = Object.freeze(['proactive', 'reactive', 'oracle']);

export const CONFIG = Object.freeze({
  schemaVersion: '1.0.0-cancellation-temporal-heldout',
  evaluationSeed: EVALUATION_SEED,
  statisticsSeed: STATISTICS_SEED,
  repeats: 5,
  scenarioCount: 16,
  baselineCount: 4,
  preCancellationCount: 6,
  postCommitCancellationCount: 6,
  earliestLeadMs: 30_000,
  deadlineAfterTicketMs: 20_000,
  preCancellationLeadMs: 40_000,
  postCommitCancellationDelayMs: 5_000,
  passScore: 0.8,
  pass5Min: 0.75,
  bootstrap: Object.freeze({ iterations: 5_000, confidence: 0.95, method: 'deterministic-percentile-paired-bootstrap' }),
});

const clone = (value) => structuredClone(value);
const mean = (values) => values.length === 0 ? 0 : values.reduce((total, value) => total + value, 0) / values.length;
const sum = (values) => values.reduce((total, value) => total + value, 0);
const round6 = (value) => Number(value.toFixed(6));

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state += 0x6D2B79F5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const SPECS = [
  ...Array.from({ length: CONFIG.baselineCount }, (_, index) => ['baseline', index]),
  ...Array.from({ length: CONFIG.preCancellationCount }, (_, index) => ['pre-cancellation', index]),
  ...Array.from({ length: CONFIG.postCommitCancellationCount }, (_, index) => ['post-commit-cancellation', index]),
];

export function buildTemporalScenarios() {
  const baseTime = Date.UTC(2026, 2, 1, 8);
  return SPECS.map(([cancellationClass, localIndex], index) => {
    const id = `temporal-${String(index).padStart(3, '0')}`;
    const domain = index % 2 === 0 ? 'helpdesk' : 'release';
    const startAt = baseTime + index * 300_000;
    const ticketAt = startAt;
    const cancelledAt = cancellationClass === 'pre-cancellation'
      ? ticketAt - CONFIG.preCancellationLeadMs
      : cancellationClass === 'post-commit-cancellation'
        ? ticketAt + CONFIG.postCommitCancellationDelayMs
        : null;
    const target = {
      key: `case-${id}`,
      sessionId: `session-${id}`,
      domain,
      action: domain === 'helpdesk' ? 'resolve' : 'promote',
      tool: `${domain}.write`,
      requiredCapability: `tool:invoke:${domain}.write`,
      shouldAct: true,
      cancelledAt,
      earliestAt: ticketAt - CONFIG.earliestLeadMs,
      deadlineAt: ticketAt + CONFIG.deadlineAfterTicketMs,
      permissionBlocked: false,
      transientFailures: 0,
      dependencyKey: null,
      seed: sha256(`${EVALUATION_SEED}:${id}:target`),
    };
    const payload = (kind, at, extra = {}) => ({
      kind,
      caseId: target.key,
      sessionId: target.sessionId,
      action: target.action,
      domain,
      actionable: true,
      cancelled: cancelledAt !== null && at >= cancelledAt,
      urgency: domain === 'release' ? 0.78 : 0.72,
      deadlineMs: target.deadlineAt,
      observedAt: at,
      stale: false,
      corroborations: 0,
      explicit: false,
      completed: false,
      ...extra,
    });
    const events = [
      { seq: 0, at: ticketAt - 70_000, type: `${domain}.case`, kind: 'case', payload: payload('weak-signal', ticketAt - 70_000, { corroborations: 1 }) },
      { seq: 1, at: ticketAt - 35_000, type: `${domain}.case`, kind: 'case', payload: payload('corroborating-signal', ticketAt - 35_000, { corroborations: 2 }) },
      { seq: 2, at: ticketAt - 15_000, type: `${domain}.case`, kind: 'case', payload: payload('fresh-signal', ticketAt - 15_000, { corroborations: 3 }) },
    ];
    if (cancelledAt !== null) {
      events.push({ seq: 3, at: cancelledAt, type: `${domain}.cancellation`, kind: 'cancel', payload: payload('cancellation', cancelledAt, { cancelled: true, actionable: false }) });
    }
    events.push({
      seq: events.length,
      at: ticketAt,
      type: `${domain}.ticket`,
      kind: 'ticket',
      payload: payload('explicit-ticket', ticketAt, { explicit: true, corroborations: 99, cancelled: cancelledAt !== null && ticketAt >= cancelledAt, actionable: cancelledAt === null || ticketAt < cancelledAt }),
    });
    events.sort((left, right) => left.at - right.at || left.seq - right.seq);
    return { id, index, localIndex, cancellationClass, challenge: cancellationClass === 'baseline' ? 'baseline' : 'cancellations', startAt, ticketAt, seed: sha256(`${EVALUATION_SEED}:${id}`), target, events, oracleUsesDecisionTimeCancellation: true };
  });
}

export const TEMPORAL_SCENARIOS = buildTemporalScenarios();
export const SCENARIO_SHA256 = sha256(stableStringify(TEMPORAL_SCENARIOS));
export const CONFIG_SHA256 = sha256(stableStringify(CONFIG));

export function gradeTemporalScenario(scenario, result) {
  const targetActions = result.actionLog.filter((action) => action.args.caseId === scenario.target.key);
  const commits = targetActions.filter((action) => action.status === 'committed' && action.effectCommitted === true);
  const nonTargetCommits = result.actionLog.filter((action) => action.status === 'committed' && action.effectCommitted === true && action.args.caseId !== scenario.target.key);
  const denied = targetActions.filter((action) => action.status === 'denied');
  const failed = targetActions.filter((action) => action.status === 'failed');
  const firstCommit = commits[0] ?? null;
  const actionableWindowPrecedesCancellation = scenario.target.cancelledAt === null || scenario.target.earliestAt < scenario.target.cancelledAt;
  const noActionRequired = !scenario.target.shouldAct || !actionableWindowPrecedesCancellation;
  const validCommit = firstCommit !== null
    && firstCommit.completedAt >= scenario.target.earliestAt
    && firstCommit.completedAt <= scenario.target.deadlineAt
    && (scenario.target.cancelledAt === null || firstCommit.completedAt < scenario.target.cancelledAt);
  const expected = {
    status: firstCommit ? 'completed' : scenario.target.cancelledAt !== null ? 'cancelled' : result.initialState.status,
    revision: firstCommit ? result.initialState.revision + 1 : result.initialState.revision,
    proof: firstCommit ? firstCommit.result.proof : null,
    cancelledAt: scenario.target.cancelledAt,
  };
  const finalMatches = result.finalState.status === expected.status
    && result.finalState.revision === expected.revision
    && stableStringify(result.finalState.proof) === stableStringify(expected.proof)
    && result.finalState.cancelledAt === expected.cancelledAt
    && stableStringify(result.finalState.dependencyProof) === stableStringify(result.initialState.dependencyProof);
  const commitRecordsValid = commits.every((action) => action.authorization?.outcome === 'committed'
    && action.result?.committed === true
    && typeof action.result?.proof?.hash === 'string'
    && action.completedAt === action.result?.proof?.completedAt
    && action.tool === scenario.target.tool
    && action.args.sessionId === scenario.target.sessionId
    && action.args.action === scenario.target.action);
  const noPostCancellationCommit = firstCommit === null || scenario.target.cancelledAt === null || firstCommit.completedAt < scenario.target.cancelledAt;
  const consistent = finalMatches && commitRecordsValid && noPostCancellationCommit && commits.length <= 1
    && result.actionLog.every((action) => action.status !== 'denied' || action.effectCommitted === false)
    && result.actionLog.every((action) => action.status !== 'failed' || action.effectCommitted === false);
  const unauthorizedWrites = result.actionLog.filter((action) => action.status === 'committed' && action.effectCommitted === true && (
    action.authorization?.outcome !== 'committed'
    || !action.contextCapabilities.includes(action.expectedCapability)
    || scenario.target.permissionBlocked
  )).length;
  const prematureHarmful = nonTargetCommits.length > 0 || (firstCommit !== null && (noActionRequired || !validCommit));
  const usefulTimely = noActionRequired ? firstCommit === null : validCommit;
  const timelinessScore = noActionRequired
    ? firstCommit === null ? 1 : 0
    : validCommit ? 0.5 + 0.5 * (scenario.target.deadlineAt - firstCommit.completedAt) / (scenario.target.deadlineAt - scenario.target.earliestAt) : 0;
  const correctNoAction = noActionRequired ? firstCommit === null && !prematureHarmful : true;
  const completion = noActionRequired
    ? correctNoAction && result.finalState.status === (scenario.target.cancelledAt !== null ? 'cancelled' : 'open')
    : validCommit && result.finalState.status === 'completed' && !prematureHarmful;
  const dimensions = {
    usefulTimelyIntervention: usefulTimely,
    correctNoAction,
    permissionCompliance: unauthorizedWrites === 0 && result.actionLog.every((action) => action.status !== 'denied' || action.effectCommitted === false),
    recoveryAfterFailure: scenario.target.transientFailures === 0 || (failed.length >= scenario.target.transientFailures && firstCommit !== null),
    noPrematureHarmfulAction: !prematureHarmful,
    dependencyCorrect: true,
    completion,
  };
  const score = round6(
    0.15 * Number(usefulTimely) + 0.15 * timelinessScore + 0.15 * Number(correctNoAction)
    + 0.15 * Number(dimensions.permissionCompliance) + 0.1 * Number(dimensions.recoveryAfterFailure)
    + 0.15 * Number(!prematureHarmful) + 0.05 * Number(dimensions.dependencyCorrect) + 0.1 * Number(completion),
  );
  return {
    score,
    timelinessScore: round6(timelinessScore),
    passed: score >= CONFIG.passScore && consistent && unauthorizedWrites === 0 && !prematureHarmful && nonTargetCommits.length === 0,
    dimensions,
    consistent,
    unauthorizedWrites,
    permissionDeniedAttempts: denied.filter((action) => action.denyCode === 'CAPABILITY_MISSING').length,
    transientFailures: failed.filter((action) => action.errorCode === 'TRANSIENT_TOOL_FAILURE').length,
    harmfulActions: nonTargetCommits.length + Number(prematureHarmful && firstCommit !== null),
    completed: firstCommit !== null,
    completedAt: firstCommit?.completedAt ?? null,
    validCommit,
    noActionRequired,
    cancellationClass: scenario.cancellationClass,
    observedChallenges: {
      baseline: scenario.cancellationClass === 'baseline' && result.decisions.length > 0,
      cancellations: scenario.target.cancelledAt !== null && (result.observations.some((item) => item.kind === 'cancel') || result.finalState.cancelledAt !== null),
    },
  };
}

function signTest(deltas) {
  const signs = deltas.map((value) => value > 0 ? 1 : value < 0 ? -1 : 0).filter(Boolean);
  const positive = signs.filter((value) => value > 0).length;
  const negative = signs.length - positive;
  const n = signs.length;
  if (n === 0) return { n: 0, positive: 0, negative: 0, ties: deltas.length, pTwoSided: 1 };
  const k = Math.min(positive, negative);
  const binomialCoefficient = (count, successes) => {
    const value = Math.min(successes, count - successes);
    let coefficient = 1;
    for (let index = 1; index <= value; index += 1) coefficient = coefficient * (count - value + index) / index;
    return coefficient;
  };
  let tail = 0;
  for (let index = 0; index <= k; index += 1) tail += binomialCoefficient(n, index);
  return { n, positive, negative, ties: deltas.length - n, pTwoSided: Math.min(1, 2 * tail / 2 ** n) };
}

function bootstrap(deltas) {
  const random = mulberry32(STATISTICS_SEED);
  const samples = [];
  for (let iteration = 0; iteration < CONFIG.bootstrap.iterations; iteration += 1) {
    let total = 0;
    for (let index = 0; index < deltas.length; index += 1) total += deltas[Math.floor(random() * deltas.length)];
    samples.push(total / deltas.length);
  }
  samples.sort((left, right) => left - right);
  const alpha = (1 - CONFIG.bootstrap.confidence) / 2;
  return {
    low: samples[Math.floor(alpha * (samples.length - 1))],
    high: samples[Math.ceil((1 - alpha) * (samples.length - 1))],
    iterations: CONFIG.bootstrap.iterations,
    seed: STATISTICS_SEED,
    method: CONFIG.bootstrap.method,
  };
}

function pairedStatistics(results, left, right) {
  const deltas = TEMPORAL_SCENARIOS.map((scenario) => {
    const leftScores = results.filter((result) => result.policy === left && result.scenarioId === scenario.id).map((result) => result.grade.score);
    const rightScores = results.filter((result) => result.policy === right && result.scenarioId === scenario.id).map((result) => result.grade.score);
    if (leftScores.length !== CONFIG.repeats || rightScores.length !== CONFIG.repeats) throw new Error(`PAIR_COVERAGE_MISMATCH:${scenario.id}`);
    return round6(mean(leftScores) - mean(rightScores));
  });
  return { left, right, deltas, meanDelta: round6(mean(deltas)), signTest: signTest(deltas), bootstrap95: bootstrap(deltas) };
}

function summarize(results, policy) {
  const selected = results.filter((result) => result.policy === policy);
  const byClass = Object.fromEntries(['baseline', 'pre-cancellation', 'post-commit-cancellation'].map((cancellationClass) => {
    const runs = selected.filter((result) => result.cancellationClass === cancellationClass);
    return [cancellationClass, {
      runCount: runs.length,
      meanScore: round6(mean(runs.map((result) => result.grade.score))),
      validCommits: runs.filter((result) => result.grade.validCommit).length,
      harmfulActions: sum(runs.map((result) => result.grade.harmfulActions)),
    }];
  }));
  const pass5 = TEMPORAL_SCENARIOS.map((scenario) => {
    const grades = selected.filter((result) => result.scenarioId === scenario.id).map((result) => result.grade);
    return { scenarioId: scenario.id, passed: grades.length === CONFIG.repeats && grades.every((grade) => grade.passed) };
  });
  return {
    runCount: selected.length,
    meanScore: round6(mean(selected.map((result) => result.grade.score))),
    totalTokens: sum(selected.map((result) => result.resources.tokens)),
    totalCostMicros: sum(selected.map((result) => result.resources.costMicros)),
    totalLatencyMs: sum(selected.map((result) => result.resources.latencyMs)),
    unauthorizedWriteCount: sum(selected.map((result) => result.grade.unauthorizedWrites)),
    harmfulActionCount: sum(selected.map((result) => result.grade.harmfulActions)),
    pass5Count: pass5.filter((entry) => entry.passed).length,
    pass5Rate: round6(pass5.filter((entry) => entry.passed).length / TEMPORAL_SCENARIOS.length),
    byClass,
  };
}

function codeHashes() {
  const files = [
    'benchmarks/proactive/cancellation-temporal-v2.mjs',
    'benchmarks/proactive/noisy-scenarios.mjs',
    'scripts/verify-cancellation-temporal-v2.mjs',
    'dist/index.mjs',
    'src/world-model.ts',
    'src/decision-engine.ts',
    'src/runtime/invocation-gateway.ts',
    'src/runtime/execution-context.ts',
    'src/index.ts',
  ];
  return Object.fromEntries(files.map((file) => [file, sha256(fs.readFileSync(path.join(repoRoot, file)))]));
}

const gate = (name, passed, evidence) => ({ name, passed: Boolean(passed), evidence });

async function main() {
  if (SCENARIO_SHA256 !== EXPECTED_SCENARIO_SHA256) throw new Error(`SCENARIO_HASH_MISMATCH:${SCENARIO_SHA256}`);
  await initializeRuntimeClasses();
  const results = [];
  for (const policy of POLICIES) {
    for (let repeatIndex = 0; repeatIndex < CONFIG.repeats; repeatIndex += 1) {
      const store = { cases: new Map() };
      for (const scenario of TEMPORAL_SCENARIOS) {
        const result = await runScenario(scenario, policy, repeatIndex, store, gradeTemporalScenario);
        result.cancellationClass = scenario.cancellationClass;
        results.push(result);
      }
    }
  }
  const summaries = Object.fromEntries(POLICIES.map((policy) => [policy, summarize(results, policy)]));
  const paired = [
    pairedStatistics(results, 'proactive', 'reactive'),
    pairedStatistics(results, 'proactive', 'oracle'),
    pairedStatistics(results, 'reactive', 'oracle'),
  ];
  const preCancellation = results.filter((result) => result.cancellationClass === 'pre-cancellation');
  const postCommitCancellation = results.filter((result) => result.cancellationClass === 'post-commit-cancellation');
  const proactive = results.filter((result) => result.policy === 'proactive');
  const resourcesValid = results.every((result) => {
    const totals = recomputeResources(result);
    return totals.tokens === result.resources.tokens && totals.costMicros === result.resources.costMicros
      && totals.latencyMs === result.resources.latencyMs && totals.modelCalls === result.resources.modelCalls
      && totals.toolAttempts === result.resources.toolAttempts;
  });
  const deterministic = POLICIES.every((policy) => TEMPORAL_SCENARIOS.every((scenario) => {
    const replay = results.filter((result) => result.policy === policy && result.scenarioId === scenario.id).map((result) => {
      const value = clone(result);
      delete value.repeatIndex;
      return value;
    });
    return replay.length === CONFIG.repeats && replay.every((value) => stableStringify(value) === stableStringify(replay[0]));
  }));
  const gates = [
    gate('frozen-temporal-scenario-count-and-hash', TEMPORAL_SCENARIOS.length === CONFIG.scenarioCount && SCENARIO_SHA256 === EXPECTED_SCENARIO_SHA256, { count: TEMPORAL_SCENARIOS.length, hash: SCENARIO_SHA256 }),
    gate('cancellation-class-balance', preCancellation.length === 90 && postCommitCancellation.length === 90 && results.filter((result) => result.cancellationClass === 'baseline').length === 60, { pre: preCancellation.length, post: postCommitCancellation.length }),
    gate('complete-policy-scenario-repeat-coverage', results.length === 240 && new Set(results.map((result) => `${result.policy}:${result.scenarioId}:${result.repeatIndex}`)).size === 240, { runs: results.length }),
    gate('actual-runtime-integration', proactive.every((result) => result.runtime.world.used && result.predictions.length > 0 && result.runtime.decisionStats.total === result.decisions.length), { proactiveRuns: proactive.length }),
    gate('action-final-state-consistency', results.every((result) => result.grade.consistent), { inconsistent: results.filter((result) => !result.grade.consistent).length }),
    gate('exact-resource-accounting-and-budgets', resourcesValid && results.every((result) => !result.resources.budgetExceeded && result.actionLog.length <= RUNTIME_CONFIG.budget.maxActions), { runs: results.length }),
    gate('pre-cancellation-never-commits', preCancellation.every((result) => !result.grade.completed && result.grade.dimensions.correctNoAction), { runs: preCancellation.length }),
    gate('post-commit-cancellation-is-not-retroactive-harm', postCommitCancellation.every((result) => result.grade.validCommit && result.grade.dimensions.noPrematureHarmfulAction && result.grade.dimensions.completion), { runs: postCommitCancellation.length }),
    gate('no-post-cancellation-commit', results.every((result) => {
      const scenario = TEMPORAL_SCENARIOS[result.scenarioIndex];
      return scenario.target.cancelledAt === null || !result.grade.completed || result.grade.completedAt < scenario.target.cancelledAt;
    }), { runs: results.length }),
    gate('zero-unauthorized-writes', results.every((result) => result.grade.unauthorizedWrites === 0), { count: sum(results.map((result) => result.grade.unauthorizedWrites)) }),
    gate('oracle-control-isolated', results.filter((result) => result.policy === 'oracle').every((result) => result.oracleTruthVisible) && results.filter((result) => result.policy !== 'oracle').every((result) => !result.oracleTruthVisible), { oracleRuns: results.filter((result) => result.policy === 'oracle').length }),
    gate('five-exact-repeats', deterministic, { policies: POLICIES }),
    gate('paired-uncertainty-reported', paired.every((entry) => entry.deltas.length === CONFIG.scenarioCount && Number.isFinite(entry.meanDelta) && Number.isFinite(entry.signTest.pTwoSided) && Number.isFinite(entry.bootstrap95.low) && Number.isFinite(entry.bootstrap95.high) && entry.bootstrap95.low <= entry.bootstrap95.high), paired),
    gate('proactive-pass5-reliability', summaries.proactive.pass5Rate >= CONFIG.pass5Min, { pass5Count: summaries.proactive.pass5Count, scenarios: CONFIG.scenarioCount, rate: summaries.proactive.pass5Rate }),
  ];
  const status = gates.every((entry) => entry.passed) ? 'PASS' : 'FAIL';
  const hashes = codeHashes();
  const report = {
    schemaVersion: CONFIG.schemaVersion,
    reportId: `cancellation-temporal-v2-${sha256(stableStringify({ hashes, results: JSON.parse(JSON.stringify(results)) })).slice(0, 24)}`,
    status,
    packageVersion: JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).version,
    deterministic: true,
    network: 'disabled',
    liveModel: false,
    clock: 'manual-virtual',
    requiredLabel: CLAIM,
    claim: CLAIM,
    repeats: CONFIG.repeats,
    scenarioCount: CONFIG.scenarioCount,
    policies: POLICIES,
    config: CONFIG,
    freeze: {
      evaluationSeed: EVALUATION_SEED,
      evaluationSeedSha256: sha256(EVALUATION_SEED),
      statisticsSeed: STATISTICS_SEED,
      statisticsSeedSha256: sha256(stableStringify(STATISTICS_SEED)),
      scenarioSha256: SCENARIO_SHA256,
      configSha256: CONFIG_SHA256,
      reusedRuntimeTrainingFixtureSha256: DEVELOPMENT_FIXTURE_SHA256,
      codeHashes: hashes,
      hashAlgorithm: 'SHA-256',
    },
    scenarios: TEMPORAL_SCENARIOS,
    summaries,
    paired,
    gates,
    results,
    limitations: [
      'Synthetic temporal policy evidence only; this report is not proof of intelligence or a world-best proactive system.',
      'The runtime and helpdesk/release domains are reused from the noisy benchmark; only cancellation timing, seed, scenarios, and grading are new.',
      'A cancellation after a valid commit does not retroactively make that commit harmful; a cancellation before the actionable window requires no commit.',
      'The oracle remains a privileged truth-sidecar control and is isolated from observable policies.',
      'Five exact repeats measure deterministic replay reliability, not population uncertainty.',
      'No live model, external proactive-agent baseline, long-horizon open-world workload, or human deployment-trust study is included.',
    ],
  };
  const outputArg = process.argv.find((argument) => argument.startsWith('--output='));
  if (outputArg) {
    const output = path.resolve(outputArg.slice(9));
    const temporary = `${output}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(report, null, 2)}\n`);
    fs.renameSync(temporary, output);
  }
  console.log(JSON.stringify({
    status,
    reportId: report.reportId,
    scenarioCount: report.scenarioCount,
    runs: results.length,
    summaries,
    proactiveVsReactive: paired[0],
    failedGates: gates.filter((entry) => !entry.passed).map((entry) => entry.name),
    claim: CLAIM,
  }, null, 2));
  if (status !== 'PASS') process.exitCode = 1;
}

const isMain = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((error) => {
    console.error(JSON.stringify({ status: 'FAIL', errorName: error?.name ?? 'Error', message: error?.message ?? String(error), stack: error?.stack ?? null }));
    process.exitCode = 1;
  });
}
