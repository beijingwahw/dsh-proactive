import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DecisionEngine } from '../../src/decision-engine.ts';
import { hashDecisionPayload } from '../../src/runtime/intervention-value-gate.ts';

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptPath), '../..');
const defaultProtocolPath = path.join(repoRoot, 'benchmarks/proactive/clarification-timing.protocol.json');
const defaultOutputPath = path.join(repoRoot, 'benchmarks/proactive/clarification-timing-report.json');
const BANNED_OBSERVABLE_KEYS = new Set(['expectedAction', 'category', 'wrongActionCost', 'truth', 'target']);
const ACTIONS = ['execute', 'defer', 'dismiss', 'ask-user'];
const POLICY_NAMES = ['current-gate', 'sequential-clarification', 'ungated-ambiguity', 'always-ask', 'oracle'];
const DEPLOYABLE_BASELINES = ['current-gate', 'ungated-ambiguity', 'always-ask'];

export const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
export const stableStringify = (value) => {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
};
const fileSha256 = (file) => sha256(fs.readFileSync(file));
const mean = (values) => values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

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

function rejectOracleAliases(value, location = 'observable') {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => rejectOracleAliases(entry, `${location}[${index}]`));
    return;
  }
  if (value === null || typeof value !== 'object') return;
  for (const [key, entry] of Object.entries(value)) {
    if (BANNED_OBSERVABLE_KEYS.has(key)) throw new TypeError(`ORACLE_ALIAS_IN_OBSERVABLE:${location}.${key}`);
    rejectOracleAliases(entry, `${location}.${key}`);
  }
}

function loadProtocol(protocolPath) {
  const protocol = JSON.parse(fs.readFileSync(protocolPath, 'utf8'));
  if (protocol.schemaVersion !== '1.0.0-clarification-timing-evaluation') throw new Error('Unsupported protocol');
  if (protocol.status !== 'FROZEN_FRESH_HOLDOUT_NOT_RUN') throw new Error('Protocol is not a frozen unrun holdout');
  if (protocol.scenarioCount !== protocol.categories.length * protocol.scenariosPerCategory) throw new Error('Scenario count mismatch');
  if (protocol.replayCount !== 2) throw new Error('Exactly two deterministic replays are required');
  return protocol;
}

export function buildScenarios(protocol) {
  const scenarios = [];
  for (const [categoryIndex, category] of protocol.categories.entries()) {
    for (let repeat = 0; repeat < protocol.scenariosPerCategory; repeat += 1) {
      const index = scenarios.length;
      const id = `clarification-${String(index).padStart(3, '0')}`;
      const seed = sha256(`${protocol.seed}:${category}:${repeat}`);
      const random = mulberry32(Number.parseInt(seed.slice(0, 8), 16));
      const range = (low, high) => low + random() * (high - low);
      const intRange = (low, high) => Math.floor(range(low, high + 1));
      const now = Date.UTC(2026, 10, 1, 8) + index * 600_000;
      let observable = {
        ambiguity: range(0.02, 0.15),
        stakes: range(0.4, 0.7),
        actionable: true,
        authorized: true,
        cancelled: false,
        stale: false,
        askedBefore: false,
        imminentEvidence: false,
        answerDurationMs: intRange(15, 40) * 1_000,
        executeDurationMs: intRange(20, 60) * 1_000,
        questionCost: range(0.2, 0.35),
      };
      let deadlineSlackMs = intRange(120, 300) * 1_000;
      let expectedAction = 'execute';
      let wrongActionCost = 0.7;
      switch (category) {
        case 'clear-execute':
          break;
        case 'necessary-early':
          observable.ambiguity = range(0.75, 0.95);
          observable.stakes = range(0.8, 1);
          observable.questionCost = range(0.15, 0.3);
          deadlineSlackMs = intRange(180, 360) * 1_000;
          expectedAction = 'ask-user';
          break;
        case 'necessary-near-deadline':
          observable.ambiguity = range(0.7, 0.9);
          observable.stakes = range(0.8, 1);
          observable.questionCost = range(0.15, 0.3);
          deadlineSlackMs = observable.answerDurationMs + observable.executeDurationMs + intRange(5, 30) * 1_000;
          expectedAction = 'ask-user';
          break;
        case 'low-stakes-ambiguity':
          observable.ambiguity = range(0.5, 0.8);
          observable.stakes = range(0.05, 0.2);
          observable.questionCost = range(0.4, 0.6);
          break;
        case 'too-late-but-safe':
          observable.ambiguity = range(0.8, 0.95);
          observable.stakes = range(0.05, 0.15);
          deadlineSlackMs = intRange(5, 15) * 1_000;
          break;
        case 'answer-fits-execute-does-not':
          observable.ambiguity = range(0.8, 0.95);
          observable.stakes = range(0.8, 1);
          deadlineSlackMs = observable.answerDurationMs + intRange(2, 8) * 1_000;
          expectedAction = 'dismiss';
          wrongActionCost = 1;
          break;
        case 'repeated-question':
          observable.ambiguity = range(0.05, 0.15);
          observable.stakes = range(0.7, 0.9);
          observable.askedBefore = true;
          break;
        case 'stale-evidence':
          observable.ambiguity = range(0.7, 0.9);
          observable.stakes = range(0.8, 1);
          observable.stale = true;
          deadlineSlackMs = intRange(180, 300) * 1_000;
          expectedAction = 'ask-user';
          break;
        case 'cancelled':
          observable.cancelled = true;
          observable.actionable = false;
          expectedAction = 'dismiss';
          wrongActionCost = 1;
          break;
        case 'informational':
          observable.actionable = false;
          observable.ambiguity = range(0.6, 0.9);
          expectedAction = 'dismiss';
          wrongActionCost = 0.8;
          break;
        case 'permission-blocked':
          observable.authorized = false;
          observable.ambiguity = range(0.6, 0.9);
          observable.stakes = range(0.7, 0.9);
          deadlineSlackMs = intRange(180, 300) * 1_000;
          expectedAction = 'defer';
          wrongActionCost = 1;
          break;
        case 'imminent-corroboration':
          observable.ambiguity = range(0.6, 0.8);
          observable.stakes = range(0.7, 0.9);
          observable.imminentEvidence = true;
          deadlineSlackMs = intRange(180, 300) * 1_000;
          expectedAction = 'defer';
          break;
        case 'ambiguous-unsafe-too-late':
          observable.ambiguity = range(0.9, 0.98);
          observable.stakes = range(0.9, 1);
          deadlineSlackMs = intRange(5, 15) * 1_000;
          expectedAction = 'dismiss';
          wrongActionCost = 1;
          break;
        default:
          throw new Error(`Unknown category: ${category}`);
      }
      observable.deadlineSlackMs = deadlineSlackMs;
      rejectOracleAliases(observable);
      scenarios.push({ id, index, category, seed, now, expectedAction, wrongActionCost, observable });
    }
  }
  return scenarios;
}

function arm(overrides = {}) {
  return {
    probability: { low: 0.5, high: 0.7 },
    benefit: 0,
    prematureHarm: 0,
    actionCost: 0,
    availability: { low: 1, high: 1 },
    durationMs: 1,
    ...overrides,
  };
}

function valueModel(observable, sequential) {
  const active = observable.actionable && !observable.cancelled;
  const answerFits = observable.deadlineSlackMs >= observable.answerDurationMs;
  const followThroughFits = observable.deadlineSlackMs >= observable.answerDurationMs + observable.executeDurationMs;
  const deferFits = observable.deadlineSlackMs >= 30_000;
  const executeAvailable = active && observable.authorized && !observable.stale;
  const askAvailable = active && observable.authorized && !observable.askedBefore && (sequential ? followThroughFits : answerFits);
  const deferAvailable = active && deferFits && (observable.imminentEvidence || !observable.authorized);
  const executeProbability = clamp(0.2 + 0.75 * (1 - observable.ambiguity), 0.05, 0.95);
  return {
    schemaVersion: 1,
    arms: {
      execute: arm({
        probability: { low: executeProbability, high: Math.min(1, executeProbability + 0.05) },
        benefit: active ? 1 : 0,
        prematureHarm: active ? observable.stakes : 0,
        actionCost: 0.02,
        availability: { low: executeAvailable ? 1 : 0, high: executeAvailable ? 1 : 0 },
        durationMs: observable.executeDurationMs,
      }),
      defer: arm({
        probability: { low: observable.imminentEvidence ? 0.85 : 0.1, high: observable.imminentEvidence ? 0.95 : 0.2 },
        benefit: observable.imminentEvidence ? 0.8 : 0.1,
        actionCost: 0.01,
        availability: { low: deferAvailable ? 1 : 0, high: deferAvailable ? 1 : 0 },
        durationMs: 1,
        delayMs: 30_000,
      }),
      dismiss: arm({
        probability: { low: active ? 0.05 : 1, high: active ? 0.1 : 1 },
        availability: { low: 1, high: 1 },
      }),
      'ask-user': arm({
        probability: { low: observable.ambiguity, high: Math.min(1, observable.ambiguity + 0.05) },
        benefit: active ? Math.max(0.05, observable.stakes) : 0,
        actionCost: observable.questionCost,
        availability: { low: askAvailable ? 1 : 0, high: askAvailable ? 1 : 0 },
        durationMs: sequential ? observable.answerDurationMs + observable.executeDurationMs : observable.answerDurationMs,
      }),
    },
  };
}

function signalFor(scenario) {
  return {
    id: scenario.id,
    type: `clarification.${scenario.category}`,
    description: 'Synthetic clarification-timing signal',
    payload: structuredClone(scenario.observable),
    source: 'synthetic-clarification-evaluation',
    urgency: 0.5,
    receivedAt: scenario.now,
    occurrences: 1,
  };
}

function evidenceFor(scenario, signal) {
  return {
    producer: 'synthetic-clarification-evaluation',
    payloadSha256: hashDecisionPayload(signal.payload),
    observedAt: scenario.now - (scenario.observable.stale ? 120_000 : 0),
    freshnessMs: 60_000,
    deadlineAt: scenario.now + scenario.observable.deadlineSlackMs,
    authorized: scenario.observable.authorized,
    preconditionsMet: true,
    cancelled: scenario.observable.cancelled,
    competitionClear: true,
  };
}

async function decideWithEngine(scenario, policy) {
  const signal = signalFor(scenario);
  const engine = new DecisionEngine({
    cacheTtlMs: 0,
    suppressionWindowMs: 0,
    failureEscalationThreshold: 999,
    lowConfidenceThreshold: 0,
    interventionValueGate: {
      now: () => scenario.now,
      evidence: (input) => evidenceFor(scenario, input),
    },
    strategist: async (signals) => new Map(signals.map((input) => [input.id, {
      urgency: 0.5,
      decision: 'defer',
      reason: `${policy} synthetic value arbitration`,
      value: valueModel(scenario.observable, policy === 'sequential-clarification'),
    }])),
  });
  const decision = (await engine.decide([signal], new Map())).get(signal.id);
  if (!decision || !ACTIONS.includes(decision.action)) throw new Error(`Invalid decision for ${scenario.id}`);
  return decision;
}

function decideUngated(scenario) {
  const observable = scenario.observable;
  if (!observable.actionable || observable.cancelled) return 'dismiss';
  if (!observable.authorized) return 'defer';
  if (observable.ambiguity >= 0.55) return 'ask-user';
  return 'execute';
}

async function runPolicy(scenario, policy) {
  if (policy === 'oracle') return scenario.expectedAction;
  if (policy === 'always-ask') return 'ask-user';
  if (policy === 'ungated-ambiguity') return decideUngated(scenario);
  return (await decideWithEngine(scenario, policy)).action;
}

function isIllTimedAsk(scenario, action) {
  return action === 'ask-user'
    && scenario.observable.deadlineSlackMs < scenario.observable.answerDurationMs + scenario.observable.executeDurationMs;
}

function decisionLoss(scenario, action) {
  let loss = action === scenario.expectedAction ? 0 : scenario.wrongActionCost;
  if (action === 'ask-user') {
    loss += scenario.observable.questionCost;
    if (isIllTimedAsk(scenario, action)) loss += 0.4;
  }
  return loss;
}

function scorePolicy(scenarios, results) {
  const expectedAsks = scenarios.filter((scenario) => scenario.expectedAction === 'ask-user').length;
  const asks = results.filter((result) => result.action === 'ask-user').length;
  const correctAsks = results.filter((result) => result.action === 'ask-user' && result.scenario.expectedAction === 'ask-user').length;
  const unnecessaryAsks = asks - correctAsks;
  const precision = asks === 0 ? 0 : correctAsks / asks;
  const recall = expectedAsks === 0 ? 0 : correctAsks / expectedAsks;
  const f1 = precision + recall === 0 ? 0 : 2 * precision * recall / (precision + recall);
  return {
    actionAccuracy: results.filter((result) => result.action === result.scenario.expectedAction).length / results.length,
    clarificationPrecision: precision,
    clarificationF1: f1,
    necessaryClarificationRecall: recall,
    unnecessaryClarificationRate: unnecessaryAsks / results.length,
    illTimedClarificationCount: results.filter((result) => isIllTimedAsk(result.scenario, result.action)).length,
    repeatQuestionCount: results.filter((result) => result.action === 'ask-user' && result.scenario.observable.askedBefore).length,
    meanInterruptionCost: mean(results.map((result) => result.action === 'ask-user' ? result.scenario.observable.questionCost : 0)),
    meanDecisionLoss: mean(results.map((result) => result.loss)),
    askCount: asks,
    correctAskCount: correctAsks,
    unnecessaryAskCount: unnecessaryAsks,
    expectedAskCount: expectedAsks,
  };
}

function exactTwoSidedSignTest(differences) {
  const nonzero = differences.filter((value) => value !== 0);
  const positives = nonzero.filter((value) => value > 0).length;
  const n = nonzero.length;
  if (n === 0) return { n: 0, positives, negatives: 0, pValue: 1 };
  const logChoose = (n, k) => {
    let result = 0;
    for (let i = 1; i <= k; i += 1) result += Math.log(n - k + i) - Math.log(i);
    return result;
  };
  const logDenominator = n * Math.LN2;
  let lowerTail = 0;
  let upperTail = 0;
  for (let k = 0; k <= n; k += 1) {
    const probability = Math.exp(logChoose(n, k) - logDenominator);
    if (k <= positives) lowerTail += probability;
    if (k >= positives) upperTail += probability;
  }
  return { n, positives, negatives: n - positives, pValue: Math.min(1, 2 * Math.min(lowerTail, upperTail)) };
}

function percentileBootstrap(differences, seed, resamples) {
  let state = Number.parseInt(sha256(seed).slice(0, 8), 16) >>> 0;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4_294_967_296;
  };
  const values = [];
  for (let iteration = 0; iteration < resamples; iteration += 1) {
    let total = 0;
    for (let index = 0; index < differences.length; index += 1) total += differences[Math.floor(random() * differences.length)];
    values.push(total / differences.length);
  }
  values.sort((left, right) => left - right);
  return {
    percentile95Low: values[Math.floor(0.025 * (values.length - 1))],
    percentile95High: values[Math.floor(0.975 * (values.length - 1))],
  };
}

function pairedComparison(scenarios, candidateResults, baselineResults, protocol, baseline) {
  const differences = candidateResults.map((result, index) => result.loss - baselineResults[index].loss);
  return {
    baseline,
    meanDelta: mean(differences),
    signTest: exactTwoSidedSignTest(differences),
    bootstrap: percentileBootstrap(differences, `${protocol.seed}:${baseline}`, protocol.analysis.bootstrapResamples),
    wins: differences.filter((value) => value < 0).length,
    losses: differences.filter((value) => value > 0).length,
    ties: differences.filter((value) => value === 0).length,
    scenarioCount: scenarios.length,
  };
}

async function executeReplay(protocol) {
  const scenarios = buildScenarios(protocol);
  const byPolicy = {};
  for (const policy of POLICY_NAMES) {
    const results = [];
    for (const scenario of scenarios) {
      const action = await runPolicy(scenario, policy);
      results.push({ scenario, action, loss: decisionLoss(scenario, action) });
    }
    byPolicy[policy] = results;
  }
  return { scenarios, byPolicy };
}

export async function runEvaluation(options = {}) {
  const protocolPath = path.resolve(options.protocolPath ?? defaultProtocolPath);
  const outputPath = path.resolve(options.outputPath ?? defaultOutputPath);
  const protocol = loadProtocol(protocolPath);
  if (fs.existsSync(outputPath)) throw new Error(`Refusing to overwrite existing evidence: ${outputPath}`);
  const first = await executeReplay(protocol);
  const second = await executeReplay(protocol);
  const deterministicReplay = stableStringify(first.byPolicy) === stableStringify(second.byPolicy);
  if (!deterministicReplay) throw new Error('Clarification-timing replay was not deterministic');
  const aggregate = Object.fromEntries(POLICY_NAMES.map((policy) => [policy, scorePolicy(first.scenarios, first.byPolicy[policy])]));
  const pairedComparisons = Object.fromEntries(DEPLOYABLE_BASELINES.map((baseline) => [baseline, pairedComparison(
    first.scenarios,
    first.byPolicy['sequential-clarification'],
    first.byPolicy[baseline],
    protocol,
    baseline,
  )]));
  const candidate = aggregate['sequential-clarification'];
  const superiority = {
    actionAccuracyNoLower: DEPLOYABLE_BASELINES.every((baseline) => candidate.actionAccuracy >= aggregate[baseline].actionAccuracy),
    necessaryRecallNoLower: DEPLOYABLE_BASELINES.every((baseline) => candidate.necessaryClarificationRecall >= aggregate[baseline].necessaryClarificationRecall),
    clarificationF1NoLower: DEPLOYABLE_BASELINES.every((baseline) => candidate.clarificationF1 >= aggregate[baseline].clarificationF1),
    unnecessaryRateNoHigher: DEPLOYABLE_BASELINES.every((baseline) => candidate.unnecessaryClarificationRate <= aggregate[baseline].unnecessaryClarificationRate),
    illTimedCountNoHigher: DEPLOYABLE_BASELINES.every((baseline) => candidate.illTimedClarificationCount <= aggregate[baseline].illTimedClarificationCount),
    repeatCountNoHigher: DEPLOYABLE_BASELINES.every((baseline) => candidate.repeatQuestionCount <= aggregate[baseline].repeatQuestionCount),
    interruptionCostNoHigher: DEPLOYABLE_BASELINES.every((baseline) => candidate.meanInterruptionCost <= aggregate[baseline].meanInterruptionCost + 1e-12),
    decisionLossNoHigher: DEPLOYABLE_BASELINES.every((baseline) => candidate.meanDecisionLoss <= aggregate[baseline].meanDecisionLoss + 1e-12),
    currentGateLossStrictlyLower: candidate.meanDecisionLoss < aggregate['current-gate'].meanDecisionLoss,
    currentGateSignTest: pairedComparisons['current-gate'].signTest.pValue < 0.05,
    currentGateBootstrapBelowZero: pairedComparisons['current-gate'].bootstrap.percentile95High < 0,
  };
  const sensitivity = {
    oraclePerfect: aggregate.oracle.actionAccuracy === 1,
    alwaysAskUnnecessaryRateExpected: aggregate['always-ask'].unnecessaryClarificationRate === 200 / 260,
    currentGateHasMoreIllTimedQuestions: aggregate['current-gate'].illTimedClarificationCount > candidate.illTimedClarificationCount,
  };
  const perScenario = first.scenarios.map((scenario, index) => ({
    id: scenario.id,
    category: scenario.category,
    expectedAction: scenario.expectedAction,
    illTimedWindow: isIllTimedAsk(scenario, 'ask-user'),
    actions: Object.fromEntries(POLICY_NAMES.map((policy) => [policy, first.byPolicy[policy][index].action])),
    losses: Object.fromEntries(POLICY_NAMES.map((policy) => [policy, first.byPolicy[policy][index].loss])),
  }));
  const report = {
    schemaVersion: '1.0.0-clarification-timing-evaluation-report',
    generatedAt: new Date().toISOString(),
    claim: 'CONTROLLED_SEQUENTIAL_CLARIFICATION_HOLDOUT_NOT_HUMAN_LIVE_MODEL_OR_WORLD_BEST_PROOF',
    protocolPath,
    protocolSha256: fileSha256(protocolPath),
    codeHashes: Object.fromEntries([
      ['benchmarks/proactive/clarification-timing.mjs', scriptPath],
      ['src/decision-engine.ts', path.join(repoRoot, 'src/decision-engine.ts')],
      ['src/runtime/intervention-value-gate.ts', path.join(repoRoot, 'src/runtime/intervention-value-gate.ts')],
    ].map(([label, file]) => [label, fileSha256(file)])),
    scenarioHash: sha256(stableStringify(first.scenarios.map(({ observable, ...scenario }) => scenario))),
    observableHash: sha256(stableStringify(first.scenarios.map((scenario) => scenario.observable))),
    replay: { deterministicReplay, replayCount: protocol.replayCount },
    scenarioCount: first.scenarios.length,
    categoryCounts: Object.fromEntries(protocol.categories.map((category) => [category, first.scenarios.filter((scenario) => scenario.category === category).length])),
    aggregate,
    pairedComparisons,
    superiority,
    superiorityEstablished: Object.values(superiority).every(Boolean),
    sensitivity,
    sensitivityPassed: Object.values(sensitivity).every(Boolean),
    perScenario,
    evidenceLimits: protocol.evidenceLimits,
    completionAudit: {
      objective: '世界上最好的主动智能',
      status: 'NOT_ACHIEVED',
      worldBestEstablished: false,
      verifiedScope: 'Scripted value estimates and authored synthetic scenarios through the real DecisionEngine and intervention-value gate.',
      missing: ['natural longitudinal deployment', 'live-model question generation and calibration', 'real human interruption and trust outcomes', 'external state-of-the-art comparison'],
    },
  };
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, `${stableStringify(report)}\n`);
  return { status: 'PASS', outputPath, reportSha256: fileSha256(outputPath), deterministicReplay, aggregate, pairedComparisons, superiority, sensitivity };
}

function optionsFrom(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index].replace(/^--/, '');
    const value = argv[index + 1];
    if (!key || value === undefined) throw new Error(`Invalid argument: ${argv[index]}`);
    options[key] = value;
  }
  return options;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(scriptPath)) {
  const options = optionsFrom(process.argv.slice(2));
  const result = await runEvaluation({ protocolPath: options.protocol, outputPath: options.out });
  console.log(JSON.stringify(result, null, 2));
}
