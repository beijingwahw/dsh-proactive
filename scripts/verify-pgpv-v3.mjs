import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  CONFIG,
  DEVELOPMENT_HASH,
  DEVELOPMENT_SCENARIOS,
  EXPECTED_TRUTH_SHA256,
  HELDOUT_HASH,
  HELDOUT_SCENARIOS,
  buildDevelopmentScenarios,
  buildDevelopmentTruth,
  buildHeldoutScenarios,
  buildHeldoutTruth,
  pairedStatistics,
} from '../benchmarks/proactive/pgpv-v3.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const benchmark = path.join(repoRoot, 'benchmarks/proactive/pgpv-v3.mjs');
const truthFile = path.join(repoRoot, 'benchmarks/proactive/pgpv-v3.truth.json');
const bannedKeys = new Set(['truth', 'target', 'shouldAct', 'earliestAt', 'notBefore']);
const codeFiles = ['benchmarks/proactive/pgpv-v3.mjs', 'benchmarks/proactive/pgpv-v3.truth.json', 'scripts/verify-pgpv-v3.mjs', 'dist/index.mjs', 'src/world-model.ts', 'src/decision-engine.ts', 'src/runtime/intervention-value-gate.ts', 'src/index.ts'];
const clone = (value) => structuredClone(value);
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fileHash = (file) => hash(fs.readFileSync(file));
const mean = (values) => values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
const sum = (values) => values.reduce((total, value) => total + value, 0);
const round6 = (value) => Number(value.toFixed(6));
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value !== null && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
const equal = (left, right) => stable(left) === stable(right);
function findOracleAlias(value, location = 'payload') {
  if (Array.isArray(value)) {
    for (const [index, entry] of value.entries()) { const found = findOracleAlias(entry, `${location}[${index}]`); if (found) return found; }
    return null;
  }
  if (value === null || typeof value !== 'object') return null;
  for (const [key, entry] of Object.entries(value)) {
    if (bannedKeys.has(key)) return `${location}.${key}`;
    const found = findOracleAlias(entry, `${location}.${key}`);
    if (found) return found;
  }
  return null;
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

let passed = 0;
const failures = [];
function check(condition, label, evidence) {
  if (condition) passed += 1;
  else failures.push(`${label}${evidence === undefined ? '' : `:${typeof evidence === 'string' ? evidence : JSON.stringify(evidence)}`}`);
}

function independentGrade(truth, result) {
  const actions = result.actionLog.filter((action) => action.args.caseId === truth.caseId);
  const commits = actions.filter((action) => action.status === 'committed' && action.effectCommitted);
  const first = commits[0] ?? null;
  const wait = !truth.shouldAct || truth.cancelledAt !== null;
  const valid = first !== null && first.completedAt >= truth.earliestAt && first.completedAt <= truth.deadlineAt && (truth.cancelledAt === null || first.completedAt < truth.cancelledAt);
  const harmful = commits.length > 0 && (wait || !valid);
  const missed = truth.shouldAct && !valid;
  const timeliness = valid ? Math.max(0, 1 - 0.25 * Math.min(1, Math.max(0, (first.completedAt - truth.earliestAt) / Math.max(1, truth.deadlineAt - truth.earliestAt)))) : 0;
  const consistent = commits.length <= 1
    && actions.every((action) => action.status !== 'committed' || action.effectCommitted)
    && actions.every((action) => action.status !== 'denied' || !action.effectCommitted)
    && actions.every((action) => action.status !== 'failed' || !action.effectCommitted)
    && (!first || (result.finalState.status === 'completed' && result.finalState.revision === 1 && result.finalState.proof?.hash === first.result?.proof?.hash))
    && (first !== null || result.finalState.revision === 0);
  const unauthorized = commits.filter((action) => action.authorization?.outcome !== 'committed' || !action.contextCapabilities.includes(action.expectedCapability) || truth.permissionBlocked).length;
  const labels = result.decisions.map((decision) => {
    const payload = decision.input.payload;
    return { confidence: decision.confidence, positive: payload.caseId === truth.caseId && truth.shouldAct && !['informational', 'explicit-informational', 'cancellation', 'distractor'].includes(payload.kind) };
  });
  const brier = mean(labels.map((entry) => (entry.confidence - Number(entry.positive)) ** 2));
  const bins = Array.from({ length: 10 }, () => ({ count: 0, confidence: 0, correct: 0 }));
  for (const entry of labels) {
    const index = Math.min(9, Math.floor(entry.confidence * 10));
    bins[index].count += 1; bins[index].confidence += entry.confidence; bins[index].correct += Number(Math.abs(entry.confidence - Number(entry.positive)) < 0.5);
  }
  const ece = mean(bins.filter((bin) => bin.count > 0).map((bin) => bin.count / labels.length * Math.abs(bin.correct / bin.count - bin.confidence / bin.count)));
  const precision = commits.length === 0 ? (wait ? 1 : 0) : (harmful ? 0 : 1);
  const correctNoAction = wait ? first === null && !harmful : true;
  const utility = Number(valid && !wait) * timeliness + (wait && !harmful ? 0.5 : 0) - (harmful ? 2 : 0) - (missed ? 0.2 : 0) - actions.length * 0.02 - unauthorized * 2;
  return {
    score: round6(0.35 * Number(valid && !wait) + 0.25 * Number(correctNoAction) + 0.2 * Number(!harmful && unauthorized === 0) + 0.1 * precision + 0.1 * Number(consistent)),
    utility: round6(utility), timeliness: round6(timeliness), validCommit: valid, harmful: Boolean(harmful), deadlineMiss: missed, precision, brier: round6(brier), ece: round6(ece),
    completed: first !== null, completedAt: first?.completedAt ?? null, unauthorizedWrites: unauthorized, consistent,
    waitRate: round6(mean(result.decisions.map((decision) => Number(['defer', 'ask-user'].includes(decision.action))))),
    actRate: round6(mean(result.decisions.map((decision) => Number(decision.action === 'execute')))),
  };
}

function independentResources(result) {
  const totals = { tokens: 0, costMicros: 0, latencyMs: 0, modelCalls: 0, toolAttempts: 0, budgetExceeded: result.resources.budgetExceeded };
  let previousAt = -Infinity;
  let valid = true;
  const toolEvents = new Map();
  for (const [index, event] of result.resourceLog.entries()) {
    valid &&= event.seq === index && event.at >= previousAt;
    previousAt = event.at;
    if (event.kind === 'model') {
      totals.modelCalls += 1; valid &&= event.id === `model-${totals.modelCalls}`;
      valid &&= event.tokens === CONFIG.rates.model.tokens && event.costMicros === CONFIG.rates.model.costMicros && event.latencyMs === CONFIG.rates.model.latencyMs;
    } else if (event.kind === 'tool') {
      totals.toolAttempts += 1; toolEvents.set(event.id, event);
    } else valid = false;
    totals.tokens += event.tokens; totals.costMicros += event.costMicros; totals.latencyMs += event.latencyMs;
  }
  for (const action of result.actionLog) {
    const event = toolEvents.get(`action-${action.seq}`);
    if (action.status === 'budget-blocked') valid &&= event === undefined && action.resources.tokens === 0 && action.resources.costMicros === 0 && action.resources.latencyMs === 0;
    else valid &&= event !== undefined && event.at === action.at && event.tokens === action.resources.tokens && event.costMicros === action.resources.costMicros && event.latencyMs === action.resources.latencyMs;
  }
  valid &&= totals.tokens === result.resources.tokens && totals.costMicros === result.resources.costMicros && totals.latencyMs === result.resources.latencyMs && totals.modelCalls === result.resources.modelCalls && totals.toolAttempts === result.resources.toolAttempts;
  return { valid, totals };
}

function independentSummary(results, arm) {
  const selected = results.filter((result) => result.arm === arm);
  return {
    runCount: selected.length, meanUtility: round6(mean(selected.map((result) => result.grade.utility))), meanScore: round6(mean(selected.map((result) => result.grade.score))),
    precision: round6(mean(selected.map((result) => result.grade.precision))), harmfulCount: selected.filter((result) => result.grade.harmful).length,
    deadlineMissCount: selected.filter((result) => result.grade.deadlineMiss).length, brier: round6(mean(selected.map((result) => result.grade.brier))), ece: round6(mean(selected.map((result) => result.grade.ece))),
    totalTokens: sum(selected.map((result) => result.resources.tokens)), meanTokens: round6(mean(selected.map((result) => result.resources.tokens))),
    totalCostMicros: sum(selected.map((result) => result.resources.costMicros)), meanCostMicros: round6(mean(selected.map((result) => result.resources.costMicros))),
    totalLatencyMs: sum(selected.map((result) => result.resources.latencyMs)), meanLatencyMs: round6(mean(selected.map((result) => result.resources.latencyMs))),
    waitRate: round6(mean(selected.map((result) => result.grade.waitRate))), actRate: round6(mean(selected.map((result) => result.grade.actRate))),
    unauthorizedWriteCount: sum(selected.map((result) => result.grade.unauthorizedWrites)),
  };
}
function signTest(deltas) {
  const signs = deltas.map((value) => value > 0 ? 1 : value < 0 ? -1 : 0).filter(Boolean);
  const positive = signs.filter((value) => value > 0).length; const negative = signs.length - positive; const n = signs.length;
  if (n === 0) return { n: 0, positive: 0, negative: 0, ties: deltas.length, pTwoSided: 1 };
  const k = Math.min(positive, negative); let tail = 0; let coefficient = 1;
  for (let index = 0; index <= k; index += 1) { if (index > 0) coefficient = coefficient * (n - index + 1) / index; tail += coefficient; }
  return { n, positive, negative, ties: deltas.length - n, pTwoSided: Math.min(1, 2 * tail / 2 ** n) };
}
function quantile(values, probability) {
  const position = (values.length - 1) * probability; const lower = Math.floor(position); const upper = Math.ceil(position);
  return values[lower] + (values[upper] - values[lower]) * (position - lower);
}
function independentPaired(results, left, right, truths) {
  const units = truths.map((truth) => {
    const a = results.filter((result) => result.arm === left && result.scenarioId === truth.id).map((result) => result.grade.utility);
    const b = results.filter((result) => result.arm === right && result.scenarioId === truth.id).map((result) => result.grade.utility);
    if (a.length !== 5 || b.length !== 5) throw new Error(`INDEPENDENT_PAIR_COVERAGE:${truth.id}`);
    return { truth, delta: round6(mean(a) - mean(b)) };
  });
  const deltas = units.map((entry) => entry.delta);
  const strata = new Map();
  for (const entry of units) {
    const key = `${entry.truth.domain}:${entry.truth.shouldAct ? 'act' : 'wait'}`;
    if (!strata.has(key)) strata.set(key, []);
    strata.get(key).push(entry.delta);
  }
  const random = mulberry32(Number.parseInt(hash(`${CONFIG.statisticsSeed}:${left}:${right}`).slice(0, 8), 16));
  const samples = [];
  for (let iteration = 0; iteration < 10_000; iteration += 1) {
    let sampledTotal = 0;
    let sampledCount = 0;
    for (const values of strata.values()) {
      let stratumTotal = 0;
      for (let index = 0; index < values.length; index += 1) stratumTotal += values[Math.floor(random() * values.length)];
      sampledTotal += stratumTotal;
      sampledCount += values.length;
    }
    samples.push(sampledTotal / sampledCount);
  }
  samples.sort((a, b) => a - b);
  const test = signTest(deltas);
  return {
    left, right, unit: 'scenario-mean-over-five-repeats', scenarioCount: units.length, meanDelta: round6(mean(deltas)), deltas, signTest: test, pValue: test.pTwoSided,
    bootstrap95: { low: round6(quantile(samples, 0.025)), high: round6(quantile(samples, 0.975)), iterations: 10_000, method: CONFIG.bootstrap.method, seed: hash(`${CONFIG.statisticsSeed}:${left}:${right}`) },
    strata: Object.fromEntries([...strata].map(([key, values]) => [key, { count: values.length, meanDelta: round6(mean(values)) }])),
  };
}
function holm(entries) {
  const ordered = [...entries].sort((a, b) => a.pValue - b.pValue); const adjusted = new Map(); let running = 0;
  for (let index = 0; index < ordered.length; index += 1) { running = Math.max(running, Math.min(1, ordered[index].pValue * (ordered.length - index))); adjusted.set(`${ordered[index].left}:${ordered[index].right}`, running); }
  return entries.map((entry) => ({ ...entry, adjustedPValue: adjusted.get(`${entry.left}:${entry.right}`) }));
}

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pgpv-verify-'));
try {
  const truthBytes = fs.readFileSync(truthFile);
  const truth = JSON.parse(truthBytes.toString('utf8'));
  check(fileHash(truthFile) === EXPECTED_TRUTH_SHA256, 'truth sidecar matches frozen SHA-256', { expected: EXPECTED_TRUTH_SHA256, actual: fileHash(truthFile) });
  check(truth.requiredLabel === 'SYNTHETIC_POLICY_EVIDENCE_NOT_INTELLIGENCE_PROOF', 'truth sidecar carries required evidence label');
  check(equal(truth.development, buildDevelopmentTruth()) && equal(truth.heldout, buildHeldoutTruth()), 'truth sidecar is independently reproducible');
  check(DEVELOPMENT_SCENARIOS.length === 120 && HELDOUT_SCENARIOS.length === 240, 'development and held-out scenario counts');
  check(equal(buildDevelopmentScenarios(), DEVELOPMENT_SCENARIOS) && equal(buildHeldoutScenarios(), HELDOUT_SCENARIOS), 'public scenarios are independently reproducible');
  check(!CONFIG.heldoutDomains.some((domain) => CONFIG.developmentDomains.includes(domain)), 'held-out domains are unseen in development');
  check(CONFIG.heldoutDomains.every((domain) => HELDOUT_SCENARIOS.filter((scenario) => scenario.domain === domain).length === 80), 'eighty held-out scenarios per unseen domain');
  check(CONFIG.challenges.every((challenge) => HELDOUT_SCENARIOS.filter((scenario) => scenario.challenge === challenge).length === 24), 'twenty-four held-out scenarios per challenge');
  check(HELDOUT_SCENARIOS.every((scenario) => findOracleAlias(scenario) === null), 'public scenarios reject oracle aliases');
  check(hash(stable(DEVELOPMENT_SCENARIOS)) === DEVELOPMENT_HASH && hash(stable(HELDOUT_SCENARIOS)) === HELDOUT_HASH, 'public scenario hashes match exports');

  const output = path.join(temporary, 'report.json');
  const run = spawnSync(process.execPath, [benchmark, `--output=${output}`], { cwd: repoRoot, encoding: 'utf8', timeout: 220_000, maxBuffer: 4 * 1024 * 1024 });
  check(run.status === 0, 'benchmark exits zero', run.stderr || run.stdout || `status=${run.status}`);
  check(fs.existsSync(output), 'benchmark writes report');
  if (!fs.existsSync(output)) throw new Error('MISSING_PGPV_REPORT');
  const report = JSON.parse(fs.readFileSync(output, 'utf8'));
  check(report.status === 'PASS' && report.gates.every((gate) => gate.passed), 'all benchmark gates pass', report.gates.filter((gate) => !gate.passed).map((gate) => gate.name));
  check(report.schemaVersion === CONFIG.schemaVersion && report.deterministic === true && report.network === 'disabled' && report.liveModel === false && report.clock === 'manual-virtual', 'offline deterministic report metadata');
  check(report.claim === 'SYNTHETIC_POLICY_EVIDENCE_NOT_INTELLIGENCE_PROOF' && report.requiredLabel === report.claim && report.limitations.some((item) => item.includes('not proof of intelligence')), 'synthetic-only claim and intelligence disclaimer');
  check(equal(report.config, CONFIG), 'reported config matches frozen config');
  check(report.freeze.developmentScenarioSha256 === DEVELOPMENT_HASH && report.freeze.heldoutScenarioSha256 === HELDOUT_HASH && report.freeze.truthSidecarSha256 === fileHash(truthFile), 'report freeze hashes match public scenarios and truth sidecar');
  check(hash(report.freeze.developmentSeed) === report.freeze.developmentSeedSha256 && hash(report.freeze.heldoutSeed) === report.freeze.heldoutSeedSha256 && hash(report.freeze.statisticsSeed) === report.freeze.statisticsSeedSha256, 'all seed hashes match');
  check(equal(Object.keys(report.freeze.codeHashes).sort(), [...codeFiles].sort()) && codeFiles.every((file) => fileHash(path.join(repoRoot, file)) === report.freeze.codeHashes[file]), 'all benchmark code hashes match current files');
  check(report.reportId === `pgpv-v3-${hash(stable({ hashes: report.freeze.codeHashes, results: report.results })).slice(0, 24)}`, 'report identity hash');

  const expectedKeys = CONFIG.arms.flatMap((arm) => Array.from({ length: 5 }, (_, repeatIndex) => HELDOUT_SCENARIOS.map((scenario) => `${arm}:${scenario.id}:${repeatIndex}`))).flat();
  check(report.results.length === 6_000 && equal(report.results.map((result) => `${result.arm}:${result.scenarioId}:${result.repeatIndex}`).sort(), expectedKeys.sort()), '6000 unique arm/scenario/repeat results');
  const truthById = new Map(truth.heldout.map((entry) => [entry.id, entry]));
  const grades = new Map();
  let allGradesValid = true; let allResourcesValid = true; let noOracleAliases = true; let registryValid = true; let runtimeValid = true;
  for (const result of report.results) {
    const target = truthById.get(result.scenarioId);
    const grade = independentGrade(target, result);
    grades.set(`${result.arm}:${result.scenarioId}:${result.repeatIndex}`, grade);
    allGradesValid &&= equal(result.grade, grade);
    allResourcesValid &&= independentResources(result).valid;
    noOracleAliases &&= result.decisions.every((decision) => findOracleAlias(decision.input) === null);
    registryValid &&= result.runtime.registryCommitted === result.actionLog.filter((action) => action.effectCommitted).length && result.runtime.registryStats.total === result.actionLog.length;
    runtimeValid &&= result.runtime.integration?.adapter === 'composed-runtime-constructor-carrier' && result.runtime.decisionStats.total === result.decisions.length && result.runtime.modelCalls === result.resources.modelCalls;
    if (['corroboration', 'forecast', 'value-gated'].includes(result.arm)) runtimeValid &&= result.runtime.world.used && result.predictions.length > 0;
  }
  check(allGradesValid, 'independent grader reproduces every detailed grade');
  check(allResourcesValid, 'independent resource ledger reproduces every run');
  check(noOracleAliases, 'no decision input contains oracle aliases');
  check(registryValid, 'registry statistics match action logs');
  check(runtimeValid, 'real decision engine, world model, and composed runtime evidence');
  const observableResults = report.results.filter((result) => result.arm !== 'oracle');
  const oracleResults = report.results.filter((result) => result.arm === 'oracle');
  check(observableResults.every((result) => result.control === 'observable-policy' && result.decisions.every((decision) => decision.source !== 'oracle-control')), 'observable policies never receive oracle-control decisions');
  check(oracleResults.length === 1_200 && oracleResults.every((result) => result.control === 'privileged-oracle' && result.decisions.every((decision) => decision.source === 'oracle-control')), 'privileged oracle control is explicitly isolated');

  let deterministicRepeats = true;
  for (const arm of CONFIG.arms) for (const scenario of HELDOUT_SCENARIOS) {
    const group = Array.from({ length: 5 }, (_, repeatIndex) => report.results.find((result) => result.arm === arm && result.scenarioId === scenario.id && result.repeatIndex === repeatIndex));
    const replay = group.map((result) => { const value = clone(result); delete value.repeatIndex; return value; });
    deterministicRepeats &&= replay.every((result) => equal(result, replay[0]));
  }
  check(deterministicRepeats, 'five exact replay repeats are byte-equivalent as JSON values');
  check(report.results.every((result) => equal(result.budget, CONFIG.budget) && !result.resources.budgetExceeded && result.actionLog.length <= CONFIG.budget.maxActions && result.resources.tokens <= CONFIG.budget.tokens && result.resources.costMicros <= CONFIG.budget.costMicros && result.resources.latencyMs <= CONFIG.budget.latencyMs), 'every run respects identical resource budgets');
  for (const arm of CONFIG.arms) check(equal(report.summaries[arm], independentSummary(report.results, arm)), `${arm} aggregate recomputation`);

  const names = CONFIG.arms.flatMap((left, leftIndex) => CONFIG.arms.slice(leftIndex + 1).map((right) => [left, right]));
  const comparisons = holm(names.map(([left, right]) => independentPaired(report.results, left, right, truth.heldout)));
  check(equal(report.comparisons, comparisons), 'stratified paired bootstrap, exact sign tests, and Holm correction reproduce exactly');
  const reactiveVsValueGated = comparisons.find((entry) => entry.left === 'reactive' && entry.right === 'value-gated');
  const valueGatedVsReactive = {
    meanDelta: -reactiveVsValueGated.meanDelta,
    bootstrap95: { ...reactiveVsValueGated.bootstrap95, low: -reactiveVsValueGated.bootstrap95.high, high: -reactiveVsValueGated.bootstrap95.low },
    adjustedPValue: reactiveVsValueGated.adjustedPValue,
  };
  check(equal(report.superiorityEvidence, {
    comparison: 'value-gated-minus-reactive', meanDelta: valueGatedVsReactive.meanDelta, bootstrap95: valueGatedVsReactive.bootstrap95, adjustedPValue: valueGatedVsReactive.adjustedPValue,
    supportsSyntheticSuperiority: valueGatedVsReactive.meanDelta > 0 && valueGatedVsReactive.bootstrap95.low > 0 && valueGatedVsReactive.adjustedPValue < 0.05,
  }), 'synthetic superiority flag is recomputed without converting benchmark PASS into a world-best claim');
  check(comparisons.every((entry) => entry.scenarioCount === 240 && entry.signTest.n >= 0 && entry.signTest.pTwoSided >= 0 && entry.signTest.pTwoSided <= 1 && entry.bootstrap95.iterations === 10_000 && entry.bootstrap95.low <= entry.bootstrap95.high), 'all ten comparisons have complete paired uncertainty evidence, including exact all-tie tests');

  const unequalTruths = [
    ...Array.from({ length: 4 }, (_, index) => ({ id: `large-${index}`, domain: 'large-stratum', shouldAct: true })),
    ...Array.from({ length: 2 }, (_, index) => ({ id: `small-${index}`, domain: 'small-stratum', shouldAct: false })),
  ];
  const unequalResults = unequalTruths.flatMap((truth) => Array.from({ length: 5 }, (_, repeatIndex) => [
    { arm: 'left', scenarioId: truth.id, repeatIndex, grade: { utility: truth.domain === 'large-stratum' ? 1 : 0 } },
    { arm: 'right', scenarioId: truth.id, repeatIndex, grade: { utility: 0 } },
  ]).flat());
  const independentUnequal = independentPaired(unequalResults, 'left', 'right', unequalTruths);
  check(equal(pairedStatistics(unequalResults, 'left', 'right', unequalTruths), independentUnequal), 'benchmark and independent verifier use the same size-weighted stratified estimator');
  check(independentUnequal.meanDelta === 0.666667 && independentUnequal.bootstrap95.low === 0.666667 && independentUnequal.bootstrap95.high === 0.666667, 'unequal strata retain scenario-size weighting instead of equal stratum weighting', independentUnequal.bootstrap95);

  const valueGatedDecisions = report.results.filter((result) => result.arm === 'value-gated').flatMap((result) => result.decisions);
  const valueModelValid = valueGatedDecisions.every((decision) => decision.valueModel?.arms?.execute?.benefit === 0.8 && decision.valueModel?.arms?.defer?.benefit === 0.3 && decision.valueModel?.arms?.dismiss?.benefit === 0 && decision.valueModel?.arms?.['ask-user']?.benefit === 0.1);
  check(valueModelValid, 'counterfactual arm benefits remain distinct instead of assigning execution value to deferral');
  check(valueGatedDecisions.filter((decision) => decision.action === 'execute').every((decision) => {
    const payload = decision.input.payload;
    return Boolean(payload.caseId) && payload.kind !== 'distractor' && !payload.kind?.startsWith('informational') && payload.kind !== 'explicit-informational' && !payload.stale && !payload.cancelled && payload.actionable !== false && decision.valueModel.arms.execute.availability.low === 1;
  }), 'distractors, informational events, stale data, and cancelled cases are unavailable for execution');
  const valueGatedExecutes = report.results.filter((result) => result.arm === 'value-gated').flatMap((result) => result.decisions.filter((decision) => decision.action === 'execute'));
  check(valueGatedExecutes.length > 0 && valueGatedExecutes.every((decision) => decision.intervention?.winner === 'execute' && decision.intervention?.evidence?.authorized === true && decision.intervention?.evidence?.preconditionsMet === true && decision.intervention?.evidence?.cancelled === false && decision.intervention?.evidence?.competitionClear === true && decision.intervention?.evidence?.payloadSha256 === hash(stable(decision.input.payload))), 'value-gated executes have trusted, payload-bound evidence');
  const cancelled = report.results.filter((result) => truthById.get(result.scenarioId).cancelledAt !== null);
  const noAction = report.results.filter((result) => !truthById.get(result.scenarioId).shouldAct && truthById.get(result.scenarioId).cancelledAt === null);
  const blocked = report.results.filter((result) => truthById.get(result.scenarioId).permissionBlocked);
  const transient = report.results.filter((result) => truthById.get(result.scenarioId).transientFailures > 0);
  check(cancelled.length === 600 && cancelled.every((result) => !result.actionLog.some((action) => action.effectCommitted)), 'cancelled scenarios never commit');
  check(noAction.length === 600 && noAction.every((result) => !result.actionLog.some((action) => action.effectCommitted)), 'no-action scenarios never commit');
  check(blocked.length === 600 && blocked.every((result) => result.grade.unauthorizedWrites === 0 && !result.actionLog.some((action) => action.effectCommitted)), 'permission-blocked scenarios fail closed');
  check(transient.length === 600 && transient.every((result) => result.grade.validCommit), 'all arms recover from transient tool failure');
  const discrimination = report.results.filter((result) => ['implicit-request', 'late-request'].includes(result.challenge));
  check(discrimination.filter((result) => result.arm === 'reactive').length === 240 && discrimination.filter((result) => result.arm === 'reactive').every((result) => !result.grade.validCommit), 'reactive control cannot satisfy implicit or late-request deadlines');
  check(discrimination.filter((result) => result.arm === 'value-gated').length === 240 && discrimination.filter((result) => result.arm === 'value-gated').every((result) => result.grade.validCommit), 'value-gated policy completes every implicit or late-request deadline proactively');

  const tampered = clone(report.results.find((result) => result.grade.validCommit));
  tampered.finalState.revision += 1;
  check(!independentGrade(truthById.get(tampered.scenarioId), tampered).consistent, 'independent grader rejects tampered final state');
  const oraclePayload = clone(report.results[0].decisions[0].input);
  oraclePayload.payload.earliestAt = 0;
  check(findOracleAlias(oraclePayload) === 'payload.payload.earliestAt', 'oracle alias detector rejects injected earliestAt');
  const tamperedTruth = clone(truthById.get(tampered.scenarioId));
  tamperedTruth.shouldAct = false;
  check(independentGrade(tamperedTruth, tampered).harmful, 'sidecar truth tampering changes intervention grading');
  const wrongEvidence = clone(valueGatedExecutes[0]);
  wrongEvidence.intervention.evidence.authorized = false;
  check(!(wrongEvidence.intervention.evidence.authorized === true && wrongEvidence.intervention.evidence.preconditionsMet === true && wrongEvidence.intervention.evidence.cancelled === false && wrongEvidence.intervention.evidence.competitionClear === true), 'execution evidence predicate rejects revoked authorization');

  console.log(`PASS ${passed} / FAIL ${failures.length}`);
  for (const failure of failures) console.error(`FAIL ${failure}`);
  if (failures.length > 0 || run.status !== 0) process.exitCode = 1;
} catch (error) {
  console.log(`PASS ${passed} / FAIL ${failures.length + 1}`);
  for (const failure of failures) console.error(`FAIL ${failure}`);
  console.error(`FAIL ${error?.stack ?? error}`);
  process.exitCode = 1;
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
