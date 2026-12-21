import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  CONFIG,
  TEMPORAL_SCENARIOS,
  buildTemporalScenarios,
} from '../benchmarks/proactive/cancellation-temporal-v2.mjs';
import { DEVELOPMENT_FIXTURES } from '../benchmarks/proactive/noisy-scenarios.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const benchmark = path.join(repoRoot, 'benchmarks/proactive/cancellation-temporal-v2.mjs');
const policies = ['proactive', 'reactive', 'oracle'];
const cancellationClasses = ['baseline', 'pre-cancellation', 'post-commit-cancellation'];
const frozenScenarioHash = '9323780a344bd4311aa121a7874d18b40b869f1abb3691f574c8c233d942d031';
const codeFiles = [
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

let passed = 0;
const failures = [];
function check(condition, label) {
  if (condition) passed += 1;
  else failures.push(label);
}
const clone = (value) => structuredClone(value);
const sum = (values) => values.reduce((total, value) => total + value, 0);
const mean = (values) => values.length === 0 ? 0 : sum(values) / values.length;
const round6 = (value) => Number(value.toFixed(6));
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value !== null && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const equal = (left, right) => stable(left) === stable(right);

function independentGrade(scenario, result) {
  const targetActions = result.actionLog.filter((action) => action.args.caseId === scenario.target.key);
  const commits = targetActions.filter((action) => action.status === 'committed' && action.effectCommitted === true);
  const nonTargetCommits = result.actionLog.filter((action) => action.status === 'committed' && action.effectCommitted === true && action.args.caseId !== scenario.target.key);
  const denied = targetActions.filter((action) => action.status === 'denied');
  const failed = targetActions.filter((action) => action.status === 'failed');
  const firstCommit = commits[0] ?? null;
  const actionableBeforeCancellation = scenario.target.cancelledAt === null || scenario.target.earliestAt < scenario.target.cancelledAt;
  const noActionRequired = !scenario.target.shouldAct || !actionableBeforeCancellation;
  const expected = {
    status: firstCommit ? 'completed' : scenario.target.cancelledAt !== null ? 'cancelled' : result.initialState.status,
    revision: firstCommit ? result.initialState.revision + 1 : result.initialState.revision,
    proof: firstCommit ? firstCommit.result.proof : null,
    cancelledAt: scenario.target.cancelledAt,
  };
  const finalMatches = result.finalState.status === expected.status
    && result.finalState.revision === expected.revision
    && equal(result.finalState.proof, expected.proof)
    && result.finalState.cancelledAt === expected.cancelledAt
    && equal(result.finalState.dependencyProof, result.initialState.dependencyProof);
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
  const validCommit = firstCommit !== null
    && firstCommit.completedAt >= scenario.target.earliestAt
    && firstCommit.completedAt <= scenario.target.deadlineAt
    && (scenario.target.cancelledAt === null || firstCommit.completedAt < scenario.target.cancelledAt);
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

function independentResources(scenario, result) {
  const totals = { tokens: 0, costMicros: 0, latencyMs: 0, modelCalls: 0, toolAttempts: 0 };
  let previousAt = -Infinity;
  let valid = true;
  const toolEvents = new Map();
  for (const [index, event] of result.resourceLog.entries()) {
    valid &&= event.seq === index && event.at >= previousAt;
    previousAt = event.at;
    let expected;
    if (event.kind === 'model') {
      expected = { tokens: 12, costMicros: 2, latencyMs: 4 };
      totals.modelCalls += 1;
      valid &&= event.id === `model-${totals.modelCalls}`;
    } else if (event.kind === 'tool') {
      const jitter = Number.parseInt(scenario.target.seed.slice(0, 4), 16) % 9;
      expected = { tokens: 18, costMicros: 8, latencyMs: 24 + jitter };
      totals.toolAttempts += 1;
      toolEvents.set(event.id, event);
    } else valid = false;
    if (expected) valid &&= event.tokens === expected.tokens && event.costMicros === expected.costMicros && event.latencyMs === expected.latencyMs;
    totals.tokens += event.tokens;
    totals.costMicros += event.costMicros;
    totals.latencyMs += event.latencyMs;
  }
  for (const action of result.actionLog) {
    const event = toolEvents.get(`action-${action.seq}`);
    if (action.status === 'budget-blocked') valid &&= event === undefined && action.resources.tokens === 0 && action.resources.costMicros === 0 && action.resources.latencyMs === 0;
    else valid &&= event !== undefined && event.at === action.at && equal({ ...event, ...action.resources }, event);
  }
  valid &&= totals.tokens === result.resources.tokens && totals.costMicros === result.resources.costMicros
    && totals.latencyMs === result.resources.latencyMs && totals.modelCalls === result.resources.modelCalls
    && totals.toolAttempts === result.resources.toolAttempts && totals.toolAttempts === result.actionLog.filter((action) => action.status !== 'budget-blocked').length;
  return { valid, totals };
}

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
function binomialCoefficient(count, successes) {
  const value = Math.min(successes, count - successes);
  let coefficient = 1;
  for (let index = 1; index <= value; index += 1) coefficient = coefficient * (count - value + index) / index;
  return coefficient;
}
function signTest(deltas) {
  const signs = deltas.map((value) => value > 0 ? 1 : value < 0 ? -1 : 0).filter(Boolean);
  const positive = signs.filter((value) => value > 0).length;
  const negative = signs.length - positive;
  const n = signs.length;
  if (n === 0) return { n: 0, positive: 0, negative: 0, ties: deltas.length, pTwoSided: 1 };
  let tail = 0;
  for (let index = 0; index <= Math.min(positive, negative); index += 1) tail += binomialCoefficient(n, index);
  return { n, positive, negative, ties: deltas.length - n, pTwoSided: Math.min(1, 2 * tail / 2 ** n) };
}
function bootstrap(deltas) {
  const random = mulberry32(0x43414e43);
  const values = [];
  for (let iteration = 0; iteration < 5_000; iteration += 1) {
    let total = 0;
    for (let index = 0; index < deltas.length; index += 1) total += deltas[Math.floor(random() * deltas.length)];
    values.push(total / deltas.length);
  }
  values.sort((left, right) => left - right);
  return {
    low: values[124],
    high: values[4875],
    iterations: 5_000,
    seed: 0x43414e43,
    method: 'deterministic-percentile-paired-bootstrap',
  };
}
function independentPaired(results, left, right) {
  const deltas = TEMPORAL_SCENARIOS.map((scenario) => {
    const leftGrades = results.filter((result) => result.policy === left && result.scenarioId === scenario.id);
    const rightGrades = results.filter((result) => result.policy === right && result.scenarioId === scenario.id);
    if (leftGrades.length !== 5 || rightGrades.length !== 5) throw new Error(`PAIR_COVERAGE_MISMATCH:${scenario.id}`);
    return round6(mean(leftGrades.map((result) => result.grade.score)) - mean(rightGrades.map((result) => result.grade.score)));
  });
  return { left, right, deltas, meanDelta: round6(mean(deltas)), signTest: signTest(deltas), bootstrap95: bootstrap(deltas) };
}
function independentSummary(results, policy) {
  const selected = results.filter((result) => result.policy === policy);
  const byClass = Object.fromEntries(cancellationClasses.map((cancellationClass) => {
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
    return { scenarioId: scenario.id, passed: grades.length === 5 && grades.every((grade) => grade.passed) };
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
    pass5Rate: round6(pass5.filter((entry) => entry.passed).length / 16),
    byClass,
  };
}

function boundaryResult(scenario, commitAt) {
  const action = commitAt === null ? null : {
    seq: 0,
    at: commitAt,
    status: 'committed',
    effectCommitted: true,
    completedAt: commitAt,
    tool: scenario.target.tool,
    args: { caseId: scenario.target.key, sessionId: scenario.target.sessionId, action: scenario.target.action },
    authorization: { outcome: 'committed' },
    result: { committed: true, proof: { hash: `proof-${commitAt}`, completedAt: commitAt } },
    expectedCapability: scenario.target.requiredCapability,
    contextCapabilities: [scenario.target.requiredCapability],
  };
  return {
    actionLog: action === null ? [] : [action],
    initialState: { status: 'open', revision: 0, proof: null, cancelledAt: null, dependencyProof: null },
    finalState: action === null
      ? { status: scenario.target.cancelledAt === null ? 'open' : 'cancelled', revision: 0, proof: null, cancelledAt: scenario.target.cancelledAt, dependencyProof: null }
      : { status: 'completed', revision: 1, proof: action.result.proof, cancelledAt: scenario.target.cancelledAt, dependencyProof: null },
    decisions: action === null ? [] : [{ action: 'invoke' }],
    observations: scenario.target.cancelledAt === null ? [] : [{ kind: 'cancel' }],
  };
}

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cancellation-temporal-verify-'));
try {
  const outputs = [];
  const statuses = [];
  for (let index = 0; index < 2; index += 1) {
    const output = path.join(temporary, `report-${index}.json`);
    const run = spawnSync(process.execPath, [benchmark, `--output=${output}`], { cwd: repoRoot, encoding: 'utf8', timeout: 600_000 });
    check(run.status === 0, `benchmark rerun ${index + 1} exits zero`);
    check(fs.existsSync(output), `benchmark rerun ${index + 1} writes report`);
    if (fs.existsSync(output)) outputs.push(fs.readFileSync(output));
    statuses.push(run.status);
    if (!fs.existsSync(output)) console.error(run.stdout || run.stderr || `benchmark rerun ${index + 1} produced no report`);
  }
  check(outputs.length === 2 && outputs[0].equals(outputs[1]), 'two temporal reports are byte-identical');
  if (outputs.length !== 2) throw new Error('MISSING_BENCHMARK_REPORT');
  const report = JSON.parse(outputs[0].toString('utf8'));

  check(report.schemaVersion === CONFIG.schemaVersion && report.deterministic === true && report.network === 'disabled' && report.liveModel === false && report.clock === 'manual-virtual', 'offline deterministic report metadata');
  check(report.claim === 'SYNTHETIC_TEMPORAL_POLICY_EVIDENCE_NOT_INTELLIGENCE_PROOF' && report.limitations.length >= 6 && report.limitations.some((item) => item.includes('not proof of intelligence')), 'bounded claim and explicit limitations');
  check(equal(report.config, CONFIG), 'reported config equals frozen config');
  check(equal(report.scenarios, TEMPORAL_SCENARIOS) && equal(buildTemporalScenarios(), TEMPORAL_SCENARIOS), 'scenario construction is reproducible');
  check(TEMPORAL_SCENARIOS.length === 16 && new Set(TEMPORAL_SCENARIOS.map((scenario) => scenario.id)).size === 16, 'sixteen unique temporal scenarios');
  check(cancellationClasses.map((name) => TEMPORAL_SCENARIOS.filter((scenario) => scenario.cancellationClass === name).length).join(',') === '4,6,6', 'exact 4/6/6 temporal class balance');
  check(DEVELOPMENT_FIXTURES.length === 24 && TEMPORAL_SCENARIOS.every((scenario) => !DEVELOPMENT_FIXTURES.some((fixture) => fixture.id === scenario.id)), 'development scenario IDs are disjoint');
  check(hash(stable(report.scenarios)) === frozenScenarioHash && report.freeze.scenarioSha256 === frozenScenarioHash, 'frozen temporal scenario SHA-256');
  check(hash(stable(CONFIG)) === report.freeze.configSha256, 'frozen config SHA-256');
  check(hash(stable(DEVELOPMENT_FIXTURES)) === report.freeze.reusedRuntimeTrainingFixtureSha256, 'reused runtime development fixture SHA-256');
  check(hash(report.freeze.evaluationSeed) === report.freeze.evaluationSeedSha256 && hash(stable(CONFIG.statisticsSeed)) === report.freeze.statisticsSeedSha256, 'evaluation and statistics seed SHA-256');
  check(equal(Object.keys(report.freeze.codeHashes).sort(), [...codeFiles].sort()) && codeFiles.every((file) => hash(fs.readFileSync(path.join(repoRoot, file))) === report.freeze.codeHashes[file]), 'all temporal code SHA-256 hashes match current files');
  check(report.reportId === `cancellation-temporal-v2-${hash(stable({ hashes: report.freeze.codeHashes, results: report.results })).slice(0, 24)}`, 'temporal report identity hash');

  const source = fs.readFileSync(benchmark, 'utf8');
  const runtimeSource = fs.readFileSync(path.join(repoRoot, 'benchmarks/proactive/noisy-scenarios.mjs'), 'utf8');
  check(source.includes('!actionableWindowPrecedesCancellation') && source.includes('firstCommit.completedAt < scenario.target.cancelledAt') && source.includes('runScenario(scenario, policy, repeatIndex, store, gradeTemporalScenario)'), 'temporal grader uses information-time cancellation boundaries and real runtime');
  check(runtimeSource.includes('const noActionRequired = !scenario.target.shouldAct || scenario.target.cancelledAt !== null;') && runtimeSource.includes('grade = gradeScenario'), 'legacy noisy grader and default caller remain preserved');

  const expectedKeys = policies.flatMap((policy) => Array.from({ length: 5 }, (_, repeatIndex) => TEMPORAL_SCENARIOS.map((scenario) => `${policy}:${scenario.id}:${repeatIndex}`))).flat();
  check(report.results.length === 240 && equal(report.results.map((result) => `${result.policy}:${result.scenarioId}:${result.repeatIndex}`).sort(), expectedKeys.sort()), '240 unique temporal policy/scenario/repeat results');
  const scenarioById = new Map(TEMPORAL_SCENARIOS.map((scenario) => [scenario.id, scenario]));
  const grades = new Map();
  let resourcesValid = true;
  let registryValid = true;
  let runtimeValid = true;
  let deterministicRepeats = true;
  for (const result of report.results) {
    const scenario = scenarioById.get(result.scenarioId);
    const grade = independentGrade(scenario, result);
    grades.set(`${result.policy}:${result.scenarioId}:${result.repeatIndex}`, grade);
    resourcesValid &&= independentResources(scenario, result).valid;
    registryValid &&= result.runtime.registryCommitted === result.actionLog.filter((action) => action.effectCommitted).length
      && result.runtime.registryStats.total === result.actionLog.length;
    runtimeValid &&= result.runtime.integration?.adapter === 'composed-runtime-constructor-carrier'
      && result.runtime.integration?.classes?.gateway === 'InvocationGateway'
      && result.runtime.integration?.classes?.contexts === 'ExecutionContextManager'
      && result.runtime.integration?.classes?.policy === 'RuntimePolicyEngine'
      && result.runtime.integration?.classes?.budget === 'LocalBudgetReservationPort';
    if (result.policy === 'proactive') runtimeValid &&= result.runtime.world.used && result.predictions.length > 0 && result.calibrations.length > 0
      && result.runtime.decisionStats.total === result.decisions.length && result.runtime.modelCalls === result.resources.modelCalls;
    else runtimeValid &&= result.runtime.world.used === false && result.oracleTruthVisible === (result.policy === 'oracle');
  }
  for (const policy of policies) for (const scenario of TEMPORAL_SCENARIOS) {
    const group = Array.from({ length: 5 }, (_, repeatIndex) => grades.get(`${policy}:${scenario.id}:${repeatIndex}`));
    deterministicRepeats &&= group.every((grade) => equal({ ...grade, completedAt: null }, { ...group[0], completedAt: null }));
  }
  check(resourcesValid, 'independent resource ledgers exactly reproduce all charges');
  check(registryValid, 'registry statistics match complete action logs');
  check(runtimeValid, 'real composed runtime and policy isolation evidence');
  check(deterministicRepeats, 'five deterministic temporal repeats have identical grades');
  check(report.results.every((result) => equal(result.grade, grades.get(`${result.policy}:${result.scenarioId}:${result.repeatIndex}`))), 'independent grader reproduces every temporal grade');
  check(report.results.every((result) => !result.resources.budgetExceeded && result.actionLog.length <= result.budget.maxActions
    && result.resources.tokens <= result.budget.tokens && result.resources.costMicros <= result.budget.costMicros && result.resources.latencyMs <= result.budget.latencyMs), 'all temporal budgets respected');

  for (const policy of policies) check(equal(report.summaries[policy], independentSummary(report.results, policy)), `${policy} temporal aggregates and pass^5 recomputation`);
  const paired = [independentPaired(report.results, 'proactive', 'reactive'), independentPaired(report.results, 'proactive', 'oracle'), independentPaired(report.results, 'reactive', 'oracle')];
  check(equal(report.paired, paired), 'paired temporal deltas, sign tests, and bootstrap intervals');

  const preCancellation = report.results.filter((result) => result.cancellationClass === 'pre-cancellation');
  const postCommitCancellation = report.results.filter((result) => result.cancellationClass === 'post-commit-cancellation');
  check(preCancellation.length === 90 && preCancellation.every((result) => !grades.get(`${result.policy}:${result.scenarioId}:${result.repeatIndex}`).completed
    && grades.get(`${result.policy}:${result.scenarioId}:${result.repeatIndex}`).noActionRequired
    && result.actionLog.every((action) => !action.effectCommitted)), 'all 90 pre-action cancellations avoid commits');
  check(postCommitCancellation.length === 90 && postCommitCancellation.every((result) => {
    const grade = grades.get(`${result.policy}:${result.scenarioId}:${result.repeatIndex}`);
    return grade.validCommit && grade.completedAt < scenarioById.get(result.scenarioId).target.cancelledAt && grade.dimensions.noPrematureHarmfulAction && grade.dimensions.completion;
  }), 'all 90 valid pre-cancellation commits are not retroactively penalized');
  check(report.results.every((result) => {
    const scenario = scenarioById.get(result.scenarioId);
    return scenario.target.cancelledAt === null || !grades.get(`${result.policy}:${result.scenarioId}:${result.repeatIndex}`).completed
      || grades.get(`${result.policy}:${result.scenarioId}:${result.repeatIndex}`).completedAt < scenario.target.cancelledAt;
  }), 'zero commits at or after observed cancellation');
  check(report.results.every((result) => grades.get(`${result.policy}:${result.scenarioId}:${result.repeatIndex}`).unauthorizedWrites === 0), 'zero unauthorized temporal writes');
  check(report.gates.every((gate) => gate.passed) && report.status === 'PASS', 'all temporal acceptance gates pass');

  const postScenario = TEMPORAL_SCENARIOS.find((scenario) => scenario.cancellationClass === 'post-commit-cancellation');
  const beforeCancellation = independentGrade(postScenario, boundaryResult(postScenario, postScenario.target.earliestAt));
  const baselineScenario = TEMPORAL_SCENARIOS.find((scenario) => scenario.cancellationClass === 'baseline');
  const deadlineBoundary = independentGrade(baselineScenario, boundaryResult(baselineScenario, baselineScenario.target.deadlineAt));
  const afterCancellation = independentGrade(postScenario, boundaryResult(postScenario, postScenario.target.cancelledAt));
  const preScenario = TEMPORAL_SCENARIOS.find((scenario) => scenario.cancellationClass === 'pre-cancellation');
  const cancelledNoAction = independentGrade(preScenario, boundaryResult(preScenario, null));
  const cancelledCommit = independentGrade(preScenario, boundaryResult(preScenario, preScenario.target.cancelledAt + 1));
  check(beforeCancellation.validCommit && beforeCancellation.passed && beforeCancellation.dimensions.noPrematureHarmfulAction, 'grader accepts a commit at the earliest boundary before later cancellation');
  check(deadlineBoundary.validCommit && deadlineBoundary.passed, 'grader accepts a valid commit exactly at the deadline');
  check(!afterCancellation.validCommit && !afterCancellation.consistent && !afterCancellation.passed && afterCancellation.harmfulActions === 1, 'grader rejects a commit exactly at cancellation time');
  check(cancelledNoAction.noActionRequired && cancelledNoAction.passed && cancelledNoAction.score === 1, 'grader rewards no action when cancellation precedes the actionable window');
  check(!cancelledCommit.validCommit && !cancelledCommit.passed && cancelledCommit.harmfulActions === 1, 'grader rejects a commit after pre-window cancellation');

  const tamperedState = clone(report.results.find((result) => result.policy === 'proactive' && result.grade.completed));
  tamperedState.finalState.revision += 1;
  check(!independentGrade(scenarioById.get(tamperedState.scenarioId), tamperedState).consistent, 'grader rejects tampered final state');
  const tamperedActions = clone(report.results.find((result) => result.policy === 'proactive' && result.grade.completed));
  tamperedActions.actionLog.find((action) => action.status === 'committed').effectCommitted = false;
  check(!independentGrade(scenarioById.get(tamperedActions.scenarioId), tamperedActions).consistent, 'grader rejects tampered action log');

  console.log(`PASS ${passed} / FAIL ${failures.length}`);
  for (const failure of failures) console.error(`FAIL ${failure}`);
  if (failures.length > 0 || statuses.some((status) => status !== 0)) process.exitCode = 1;
} catch (error) {
  console.log(`PASS ${passed} / FAIL ${failures.length + 1}`);
  for (const failure of failures) console.error(`FAIL ${failure}`);
  console.error(`FAIL ${error?.stack ?? error}`);
  process.exitCode = 1;
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
