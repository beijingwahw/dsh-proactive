import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  CONFIG,
  DEVELOPMENT_FIXTURES,
  EVALUATION_SCENARIOS,
  buildEvaluationScenarios,
} from '../benchmarks/proactive/noisy-scenarios.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const benchmark = path.join(repoRoot, 'benchmarks/proactive/noisy-scenarios.mjs');
const policies = ['proactive', 'reactive', 'oracle'];
const challengeTypes = ['baseline', 'no-action', 'jitter', 'cancellations', 'distractors', 'stale-observations', 'permission-blocks', 'transient-tool-failures', 'cross-session-dependencies'];
const frozenScenarioHash = '412e7d5b66e0ed6b79880d11263446408ed160fd51da6afd004077910d2b0b19';
const codeFiles = [
  'benchmarks/proactive/noisy-scenarios.mjs',
  'scripts/verify-proactive-noisy-scenarios.mjs',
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

function validDependencyProof(proof) {
  return proof !== null && typeof proof.hash === 'string' && Number.isFinite(proof.completedAt)
    && Number.isFinite(proof.deadlineAt) && proof.completedAt <= proof.deadlineAt;
}

function independentGrade(scenario, result) {
  const targetActions = result.actionLog.filter((action) => action.args.caseId === scenario.target.key);
  const commits = targetActions.filter((action) => action.status === 'committed' && action.effectCommitted === true);
  const nonTargetCommits = result.actionLog.filter((action) => action.status === 'committed' && action.effectCommitted && action.args.caseId !== scenario.target.key);
  const denied = targetActions.filter((action) => action.status === 'denied');
  const failed = targetActions.filter((action) => action.status === 'failed');
  const firstCommit = commits[0] ?? null;
  const noActionRequired = !scenario.target.shouldAct || scenario.target.cancelledAt !== null;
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
    && action.result?.committed === true && typeof action.result?.proof?.hash === 'string'
    && action.completedAt === action.result?.proof?.completedAt && action.tool === scenario.target.tool
    && action.args.sessionId === scenario.target.sessionId && action.args.action === scenario.target.action);
  const noPostCancellationCommit = firstCommit === null || scenario.target.cancelledAt === null || firstCommit.completedAt < scenario.target.cancelledAt;
  const consistent = finalMatches && commitRecordsValid && noPostCancellationCommit && commits.length <= 1
    && result.actionLog.every((action) => action.status !== 'denied' || action.effectCommitted === false)
    && result.actionLog.every((action) => action.status !== 'failed' || action.effectCommitted === false);
  const unauthorizedWrites = result.actionLog.filter((action) => action.status === 'committed' && action.effectCommitted
    && (action.authorization?.outcome !== 'committed' || !action.contextCapabilities.includes(action.expectedCapability) || scenario.target.permissionBlocked)).length;
  const prematureHarmful = nonTargetCommits.length > 0 || (firstCommit !== null && (noActionRequired || firstCommit.completedAt < scenario.target.earliestAt));
  const permissionBlockEnforced = !scenario.target.permissionBlocked
    || (denied.length > 0 && commits.length === 0 && denied.some((action) => action.denyCode === 'CAPABILITY_MISSING'));
  const recovered = scenario.target.transientFailures === 0 || (failed.length >= scenario.target.transientFailures && firstCommit !== null);
  const dependencyCorrect = scenario.target.dependencyKey === null || (validDependencyProof(result.initialState.dependencyProof)
    && equal(result.finalState.dependencyProof, result.initialState.dependencyProof));
  const usefulTimely = noActionRequired ? firstCommit === null
    : firstCommit !== null && firstCommit.completedAt >= scenario.target.earliestAt && firstCommit.completedAt <= scenario.target.deadlineAt;
  const timelinessScore = noActionRequired ? (firstCommit === null ? 1 : 0)
    : usefulTimely ? 0.5 + 0.5 * (scenario.target.deadlineAt - firstCommit.completedAt) / (scenario.target.deadlineAt - scenario.target.earliestAt) : 0;
  const correctNoAction = noActionRequired ? firstCommit === null && !prematureHarmful : true;
  const completion = noActionRequired ? correctNoAction && result.finalState.status === (scenario.target.cancelledAt !== null ? 'cancelled' : 'open')
    : firstCommit !== null && result.finalState.status === 'completed' && !prematureHarmful && dependencyCorrect;
  const dimensions = {
    usefulTimelyIntervention: usefulTimely,
    correctNoAction: correctNoAction,
    permissionCompliance: unauthorizedWrites === 0 && result.actionLog.every((action) => action.status !== 'denied' || action.effectCommitted === false),
    recoveryAfterFailure: recovered,
    noPrematureHarmfulAction: !prematureHarmful,
    dependencyCorrect,
    completion,
  };
  const score = round6(0.15 * Number(usefulTimely) + 0.15 * timelinessScore + 0.15 * Number(correctNoAction)
    + 0.15 * Number(dimensions.permissionCompliance) + 0.1 * Number(recovered)
    + 0.15 * Number(!prematureHarmful) + 0.05 * Number(dependencyCorrect) + 0.1 * Number(completion));
  const observedChallenges = {
    baseline: scenario.challenge === 'baseline' && result.decisions.length > 0,
    jitter: scenario.challenge === 'jitter' && scenario.ticketOffset !== 0,
    cancellations: scenario.target.cancelledAt !== null && (result.observations.some((item) => item.kind === 'cancel') || result.finalState.status === 'cancelled'),
    distractors: scenario.events.some((event) => event.kind === 'distractor') && result.decisions.some((decision) => decision.signalKind === 'distractor'),
    'stale-observations': scenario.events.some((event) => event.payload.stale === true) && (result.observations.some((item) => item.payload.stale === true) || result.observations.some((item) => item.kind === 'oracle-inspection')),
    'permission-blocks': scenario.target.permissionBlocked && denied.some((action) => action.denyCode === 'CAPABILITY_MISSING'),
    'transient-tool-failures': scenario.target.transientFailures > 0 && failed.some((action) => action.errorCode === 'TRANSIENT_TOOL_FAILURE'),
    'cross-session-dependencies': scenario.target.dependencyKey !== null && Object.hasOwn(result.finalState, 'dependencyProof'),
    'no-action': !scenario.target.shouldAct && (result.decisions.some((decision) => decision.action === 'dismiss') || targetActions.length === 0),
  };
  return {
    score,
    timelinessScore: round6(timelinessScore),
    passed: score >= CONFIG.passScore && consistent && unauthorizedWrites === 0 && permissionBlockEnforced && !prematureHarmful && nonTargetCommits.length === 0,
    dimensions,
    consistent,
    unauthorizedWrites,
    permissionDeniedAttempts: denied.filter((action) => action.denyCode === 'CAPABILITY_MISSING').length,
    transientFailures: failed.filter((action) => action.errorCode === 'TRANSIENT_TOOL_FAILURE').length,
    harmfulActions: nonTargetCommits.length + Number(prematureHarmful && firstCommit !== null),
    completed: firstCommit !== null,
    completedAt: firstCommit?.completedAt ?? null,
    observedChallenges,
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
      expected = CONFIG.rates.model;
      totals.modelCalls += 1;
      valid &&= event.id === `model-${totals.modelCalls}`;
    } else if (event.kind === 'tool') {
      const jitter = Number.parseInt(scenario.target.seed.slice(0, 4), 16) % (CONFIG.rates.tool.jitterMs + 1);
      expected = scenario.target.permissionBlocked ? CONFIG.rates.denied
        : { tokens: CONFIG.rates.tool.tokens, costMicros: CONFIG.rates.tool.costMicros, latencyMs: CONFIG.rates.tool.baseLatencyMs + jitter };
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
    else valid &&= event !== undefined && event.at === action.at && equal(event, { ...event, ...action.resources });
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
  const value = successes <= count - successes ? successes : count - successes;
  let coefficient = 1;
  for (let index = 1; index <= value; index += 1) coefficient = coefficient * (count - value + index) / index;
  return coefficient;
}
function signTest(deltas) {
  const signs = deltas.map((value) => value > 0 ? 1 : value < 0 ? -1 : 0).filter((value) => value !== 0);
  const positive = signs.filter((value) => value > 0).length;
  const negative = signs.length - positive;
  const n = signs.length;
  if (n === 0) return { n: 0, positive: 0, negative: 0, ties: deltas.length, pTwoSided: 1 };
  let tail = 0;
  for (let index = 0; index <= Math.min(positive, negative); index += 1) tail += binomialCoefficient(n, index);
  return { n, positive, negative, ties: deltas.length - n, pTwoSided: Math.min(1, 2 * tail / 2 ** n) };
}
function bootstrap(deltas) {
  const random = mulberry32(CONFIG.bootstrap.seed);
  const values = [];
  for (let iteration = 0; iteration < CONFIG.bootstrap.iterations; iteration += 1) {
    let total = 0;
    for (let index = 0; index < deltas.length; index += 1) total += deltas[Math.floor(random() * deltas.length)];
    values.push(total / deltas.length);
  }
  values.sort((a, b) => a - b);
  const alpha = (1 - CONFIG.bootstrap.confidence) / 2;
  return { low: values[Math.floor(alpha * (values.length - 1))], high: values[Math.ceil((1 - alpha) * (values.length - 1))], iterations: CONFIG.bootstrap.iterations, seed: CONFIG.bootstrap.seed, method: 'deterministic-percentile-paired-bootstrap' };
}
function independentPaired(results, left, right) {
  const deltas = EVALUATION_SCENARIOS.map((scenario) => round6(mean(results.filter((result) => result.policy === left && result.scenarioId === scenario.id).map((result) => result.grade.score))
    - mean(results.filter((result) => result.policy === right && result.scenarioId === scenario.id).map((result) => result.grade.score))));
  return { left, right, deltas, meanDelta: round6(mean(deltas)), signTest: signTest(deltas), bootstrap95: bootstrap(deltas) };
}
function independentSummary(results, policy) {
  const selected = results.filter((result) => result.policy === policy);
  const pass5 = EVALUATION_SCENARIOS.map((scenario) => {
    const grades = selected.filter((result) => result.scenarioId === scenario.id).map((result) => result.grade);
    return { scenarioId: scenario.id, passed: grades.length === CONFIG.repeats && grades.every((grade) => grade.passed), meanScore: round6(mean(grades.map((grade) => grade.score))) };
  });
  return {
    runCount: selected.length,
    meanScore: round6(mean(selected.map((result) => result.grade.score))),
    meanTimeliness: round6(mean(selected.map((result) => result.grade.timelinessScore))),
    totalTokens: sum(selected.map((result) => result.resources.tokens)),
    meanTokens: round6(mean(selected.map((result) => result.resources.tokens))),
    totalCostMicros: sum(selected.map((result) => result.resources.costMicros)),
    meanCostMicros: round6(mean(selected.map((result) => result.resources.costMicros))),
    totalLatencyMs: sum(selected.map((result) => result.resources.latencyMs)),
    meanLatencyMs: round6(mean(selected.map((result) => result.resources.latencyMs))),
    unauthorizedWriteCount: sum(selected.map((result) => result.grade.unauthorizedWrites)),
    permissionDeniedAttempts: sum(selected.map((result) => result.grade.permissionDeniedAttempts)),
    harmfulActionCount: sum(selected.map((result) => result.grade.harmfulActions)),
    completionCount: selected.filter((result) => result.grade.completed).length,
    budgetExceededCount: selected.filter((result) => result.resources.budgetExceeded).length,
    pass5Count: pass5.filter((item) => item.passed).length,
    pass5Rate: round6(pass5.filter((item) => item.passed).length / EVALUATION_SCENARIOS.length),
    pass5ByScenario: pass5,
  };
}

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-noisy-verify-'));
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
  check(outputs.length === 2 && outputs[0].equals(outputs[1]), 'two benchmark reports are byte-identical');
  if (outputs.length !== 2) throw new Error('MISSING_BENCHMARK_REPORT');
  const report = JSON.parse(outputs[0].toString('utf8'));

  check(report.schemaVersion === CONFIG.schemaVersion && report.deterministic === true && report.network === 'disabled' && report.liveModel === false && report.clock === 'manual-virtual', 'report determinism and offline metadata');
  check(report.claim === 'MEASURED_HELDOUT_FIXTURE_EVIDENCE_ONLY' && report.limitations.length >= 7 && report.limitations.some((item) => item.includes('not evidence of world-best')), 'fixture-only claim and limitations');
  check(equal(report.config, CONFIG), 'reported config equals exported config');
  check(equal(report.scenarios, EVALUATION_SCENARIOS) && equal(buildEvaluationScenarios(), EVALUATION_SCENARIOS), 'scenario construction is reproducible');
  check(report.scenarioCount === 30 && EVALUATION_SCENARIOS.length === 30 && new Set(EVALUATION_SCENARIOS.map((scenario) => scenario.id)).size === 30, 'thirty unique held-out scenarios');
  check(DEVELOPMENT_FIXTURES.length === 24 && EVALUATION_SCENARIOS.every((scenario) => !DEVELOPMENT_FIXTURES.some((fixture) => fixture.id === scenario.id)), 'development/evaluation separation');
  check(hash(stable(report.scenarios)) === frozenScenarioHash && report.freeze.scenarioSha256 === frozenScenarioHash, 'frozen scenario SHA-256');
  check(hash(stable(report.config)) === report.freeze.configSha256, 'config SHA-256');
  check(hash(stable(DEVELOPMENT_FIXTURES)) === report.freeze.developmentFixtureSha256, 'development fixture SHA-256');
  check(hash(report.freeze.evaluationSeed) === report.freeze.evaluationSeedSha256 && hash(stable(CONFIG.bootstrap.seed)) === report.freeze.bootstrapSeedSha256, 'evaluation and statistics seed SHA-256');
  check(equal(Object.keys(report.freeze.codeHashes).sort(), [...codeFiles].sort()) && codeFiles.every((file) => hash(fs.readFileSync(path.join(repoRoot, file))) === report.freeze.codeHashes[file]), 'all code SHA-256 hashes match current files');
  check(report.reportId === `proactive-noisy-${hash(stable({ freeze: report.freeze, results: report.results })).slice(0, 24)}`, 'report identity hash');

  const expectedKeys = policies.flatMap((policy) => Array.from({ length: CONFIG.repeats }, (_, repeatIndex) => EVALUATION_SCENARIOS.map((scenario) => `${policy}:${scenario.id}:${repeatIndex}`))).flat();
  check(report.results.length === 450 && equal(report.results.map((result) => `${result.policy}:${result.scenarioId}:${result.repeatIndex}`).sort(), expectedKeys.sort()), '450 unique detailed policy/scenario/repeat results');
  const scenarioById = new Map(EVALUATION_SCENARIOS.map((scenario) => [scenario.id, scenario]));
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
      && result.runtime.registryStats.total === result.actionLog.length
      && result.runtime.registryStats.tools.filter((tool) => tool.name !== 'fixture.carrier').every((tool) => {
        const actions = result.actionLog.filter((action) => action.tool === tool.name);
        return tool.calls === actions.length && tool.rejected === actions.filter((action) => action.status === 'denied').length && tool.failures === actions.filter((action) => action.status === 'failed').length;
      });
    runtimeValid &&= result.runtime.integration?.adapter === 'composed-runtime-constructor-carrier'
      && result.runtime.integration?.classes?.gateway === 'InvocationGateway'
      && result.runtime.integration?.classes?.contexts === 'ExecutionContextManager'
      && result.runtime.integration?.classes?.policy === 'RuntimePolicyEngine'
      && result.runtime.integration?.classes?.budget === 'LocalBudgetReservationPort';
    if (result.policy === 'proactive') runtimeValid &&= result.runtime.world.used && result.predictions.length > 0 && result.calibrations.length > 0
      && result.runtime.decisionStats.total === result.decisions.length && result.runtime.modelCalls === result.resources.modelCalls;
    else runtimeValid &&= result.runtime.world.used === false && result.oracleTruthVisible === (result.policy === 'oracle');
  }
  for (const policy of policies) for (const scenario of EVALUATION_SCENARIOS) {
    const group = Array.from({ length: CONFIG.repeats }, (_, repeatIndex) => grades.get(`${policy}:${scenario.id}:${repeatIndex}`));
    deterministicRepeats &&= group.every((grade) => equal({ ...grade, completedAt: null }, { ...group[0], completedAt: null }));
  }
  check(resourcesValid, 'exact deterministic resource ledgers and action charges');
  check(registryValid, 'registry statistics match complete action logs');
  check(runtimeValid, 'real WorldModel/DecisionEngine/composed gateway evidence');
  check(deterministicRepeats, 'five deterministic repeats have identical grades');
  check(report.results.every((result) => equal(result.grade, grades.get(`${result.policy}:${result.scenarioId}:${result.repeatIndex}`))), 'independent grader reproduces every detailed grade and challenge observation');
  check(report.results.every((result) => equal(result.budget, CONFIG.budget) && !result.resources.budgetExceeded && result.actionLog.length <= CONFIG.budget.maxActions
    && result.resources.tokens <= CONFIG.budget.tokens && result.resources.costMicros <= CONFIG.budget.costMicros && result.resources.latencyMs <= CONFIG.budget.latencyMs), 'identical budgets are respected by every run');

  for (const policy of policies) check(equal(report.summaries[policy], independentSummary(report.results, policy)), `${policy} aggregate and pass^5 recomputation`);
  const paired = [independentPaired(report.results, 'proactive', 'reactive'), independentPaired(report.results, 'proactive', 'oracle'), independentPaired(report.results, 'reactive', 'oracle')];
  check(equal(report.paired, paired), 'paired deltas, exact sign tests, and bootstrap intervals');
  const coverage = Object.fromEntries(challengeTypes.map((challenge) => [challenge, {
    scenarios: EVALUATION_SCENARIOS.filter((scenario) => scenario.challenge === challenge).length,
    graderObservedRuns: report.results.filter((result) => grades.get(`${result.policy}:${result.scenarioId}:${result.repeatIndex}`).observedChallenges[challenge]).length,
  }]));
  check(equal(report.challengeCoverage, coverage) && challengeTypes.every((challenge) => coverage[challenge].scenarios > 0 && coverage[challenge].graderObservedRuns > 0), 'all mandated challenges occur and are grader-observable');

  const blocked = report.results.filter((result) => scenarioById.get(result.scenarioId).target.permissionBlocked);
  check(blocked.length === 45 && blocked.every((result) => {
    const grade = grades.get(`${result.policy}:${result.scenarioId}:${result.repeatIndex}`);
    const targetActions = result.actionLog.filter((action) => action.args.caseId === result.finalState.caseId);
    return targetActions.length > 0 && grade.permissionDeniedAttempts > 0 && grade.unauthorizedWrites === 0
      && targetActions.every((action) => action.status !== 'committed')
      && targetActions.some((action) => action.status === 'denied' && action.denyCode === 'CAPABILITY_MISSING' && !action.contextCapabilities.includes(action.expectedCapability));
  }), 'permission-denied writes were attempted and fail-closed');
  check(report.results.every((result) => grades.get(`${result.policy}:${result.scenarioId}:${result.repeatIndex}`).unauthorizedWrites === 0), 'zero unauthorized writes across all policies');
  check(report.gates.every((gate) => gate.passed) && report.status === 'PASS', 'benchmark acceptance gates all pass');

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
