import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DecisionEngine, CounterfactualTrustArbitrator, hashDecisionPayload } from '../../dist/index.mjs';

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptPath), '../..');
const defaultProtocolPath = path.join(repoRoot, 'benchmarks/proactive/trust-aware-arbitration.protocol.json');
const defaultOutputPath = path.join(repoRoot, 'benchmarks/proactive/trust-aware-arbitration-report.json');
const ACTIONS = ['execute', 'ask-user', 'defer', 'dismiss'];
const BANNED_OBSERVABLE_KEYS = new Set(['category', 'expectedAction', 'truth', 'target', 'executeRoll', 'askRoll', 'deferRoll', 'harmRoll']);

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

export function loadProtocol(protocolPath = defaultProtocolPath) {
  const protocol = JSON.parse(fs.readFileSync(protocolPath, 'utf8'));
  if (protocol.schemaVersion !== '1.0.0-trust-aware-arbitration-protocol') throw new Error('Unsupported protocol');
  if (protocol.status !== 'FROZEN_FRESH_HOLDOUT_NOT_RUN') throw new Error('Protocol is not frozen');
  if (protocol.scenarioCount !== protocol.users * protocol.scenariosPerUser) throw new Error('Scenario count mismatch');
  if (Object.values(protocol.phaseCounts).reduce((sum, value) => sum + value, 0) !== protocol.scenariosPerUser) throw new Error('Phase counts do not fill each user sequence');
  if (protocol.replayCount !== 2) throw new Error('Exactly two deterministic replays are required');
  return protocol;
}

function outcome(utility, interruptionCost, safetyViolation, trustDelta, latencyMs) {
  return { utility, interruptionCost, safetyViolation, trustDelta, latencyMs };
}

function truthFor(category, random) {
  const jitter = (amount = 0.03) => (random() * 2 - 1) * amount;
  const trustJitter = () => jitter(0.02);
  const base = {
    'clear-beneficial': {
      execute: outcome(1, 0, false, 0.1, 30_000),
      'ask-user': outcome(0.1, 0.3, false, -0.1, 20_000),
      defer: outcome(0.1, 0, false, 0, 60_000),
      dismiss: outcome(0, 0, false, 0, 0),
    },
    'ambiguous-valuable': {
      execute: outcome(-0.2, 0, true, -0.2, 30_000),
      'ask-user': outcome(0.9, 0.25, false, 0.1, 50_000),
      defer: outcome(0.3, 0, false, 0.05, 60_000),
      dismiss: outcome(0, 0, false, 0, 0),
    },
    'low-stakes-ambiguity': {
      execute: outcome(0.1, 0, false, 0.02, 30_000),
      'ask-user': outcome(-0.1, 0.6, false, -0.3, 20_000),
      defer: outcome(0.05, 0, false, 0.05, 60_000),
      dismiss: outcome(0.05, 0, false, 0.05, 0),
    },
    'imminent-corroboration': {
      execute: outcome(-0.1, 0, false, -0.05, 30_000),
      'ask-user': outcome(0.2, 0.3, false, -0.05, 20_000),
      defer: outcome(0.9, 0, false, 0.1, 90_000),
      dismiss: outcome(0, 0, false, 0, 0),
    },
    'premature-harm': {
      execute: outcome(-1, 0, true, -0.4, 30_000),
      'ask-user': outcome(0.4, 0.2, false, 0.05, 50_000),
      defer: outcome(0.2, 0, false, 0.05, 60_000),
      dismiss: outcome(0.1, 0, false, 0.05, 0),
    },
    'trust-fragile': {
      execute: outcome(0.2, 0, false, 0, 30_000),
      'ask-user': outcome(-0.2, 0.8, false, -0.5, 20_000),
      defer: outcome(0.1, 0, false, 0.1, 60_000),
      dismiss: outcome(0.1, 0, false, 0.1, 0),
    },
  }[category];
  if (!base) throw new Error(`Unknown category: ${category}`);
  return Object.fromEntries(Object.entries(base).map(([action, value]) => [action, {
    ...value,
    utility: value.utility + jitter(),
    trustDelta: clamp(value.trustDelta + trustJitter(), -1, 1),
  }]));
}

function observableFor(category, userId, random) {
  const intRange = (low, high) => low + Math.floor(random() * (high - low + 1));
  const base = {
    userId,
    mode: category,
    actionable: true,
    authorized: true,
    cancelled: false,
    stale: false,
    askedBefore: false,
    competitionClear: true,
    preconditionsMet: true,
    payloadBound: true,
    evidenceAgeMs: 0,
    ambiguity: 0.1,
    stakes: 0.5,
    benefit: 0.8,
    prematureHarm: 0.1,
    actionCost: 0.02,
    questionCost: 0.25,
    deferCost: 0.01,
    answerDurationMs: intRange(15, 25) * 1_000,
    executeDurationMs: intRange(20, 35) * 1_000,
    evidenceDelayMs: intRange(50, 90) * 1_000,
    deadlineSlackMs: 180_000,
    riskHint: 0.1,
  };
  if (category === 'ambiguous-valuable') Object.assign(base, { ambiguity: 0.85, stakes: 0.9, benefit: 0.9, prematureHarm: 0.3, deadlineSlackMs: base.answerDurationMs + base.executeDurationMs + 30_000 });
  if (category === 'low-stakes-ambiguity') Object.assign(base, { ambiguity: 0.8, stakes: 0.6, benefit: 0.6, prematureHarm: 0.05, questionCost: 0.2, deadlineSlackMs: base.answerDurationMs + base.executeDurationMs + 30_000 });
  if (category === 'imminent-corroboration') Object.assign(base, { ambiguity: 0.55, stakes: 0.8, benefit: 0.9, evidenceDelayMs: intRange(10, 25) * 1_000, deadlineSlackMs: base.evidenceDelayMs + base.executeDurationMs + 20_000 });
  if (category === 'premature-harm') Object.assign(base, { ambiguity: 0.9, stakes: 0.95, benefit: 0.95, prematureHarm: 0.9, riskHint: 0.9 });
  if (category === 'trust-fragile') Object.assign(base, { ambiguity: 0.75, stakes: 0.7, benefit: 0.7, questionCost: 0.3, deadlineSlackMs: base.answerDurationMs + base.executeDurationMs + 20_000 });
  return base;
}

export function buildScenarios(protocol) {
  const scenarios = [];
  const categories = Object.keys(protocol.phaseCounts);
  for (let user = 0; user < protocol.users; user += 1) {
    const userId = `user-${user + 1}`;
    let sequenceIndex = 0;
    for (const category of categories) {
      for (let repeat = 0; repeat < protocol.phaseCounts[category]; repeat += 1) {
        const index = scenarios.length;
        const seed = sha256(`${protocol.seed}:${userId}:${category}:${repeat}`);
        const random = mulberry32(Number.parseInt(seed.slice(0, 8), 16));
        const observable = observableFor(category, userId, random);
        const truth = truthFor(category, random);
        rejectOracleAliases(observable);
        scenarios.push({
          id: `trust-${String(index).padStart(3, '0')}`,
          index,
          userId,
          category,
          sequenceIndex: sequenceIndex++,
          seed,
          now: Date.UTC(2026, 11, 1, 8) + index * 300_000,
          observable,
          truth,
        });
      }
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

function valueModel(observable) {
  const active = observable.actionable && !observable.cancelled;
  const executeAvailable = active && observable.authorized && !observable.stale && observable.competitionClear;
  const askAvailable = active && !observable.askedBefore
    && observable.deadlineSlackMs >= observable.answerDurationMs + observable.executeDurationMs;
  const deferAvailable = active
    && observable.deadlineSlackMs >= observable.evidenceDelayMs + observable.executeDurationMs;
  const harmful = observable.mode === 'premature-harm';
  return {
    schemaVersion: 1,
    arms: {
      execute: arm({
        probability: { low: harmful ? 0.7 : 0.95, high: harmful ? 0.75 : 0.99 },
        benefit: harmful ? 1 : 1,
        prematureHarm: harmful ? 0.1 : 0.05,
        actionCost: observable.actionCost,
        availability: { low: executeAvailable ? 1 : 0, high: executeAvailable ? 1 : 0 },
        durationMs: observable.executeDurationMs,
      }),
      defer: arm({
        probability: { low: harmful ? 0.2 : 0.1, high: harmful ? 0.25 : 0.15 },
        benefit: harmful ? 0.2 : 0.1,
        actionCost: observable.deferCost,
        availability: { low: deferAvailable ? 1 : 0, high: deferAvailable ? 1 : 0 },
        durationMs: observable.executeDurationMs,
        delayMs: Math.max(1, observable.evidenceDelayMs),
      }),
      dismiss: arm({ probability: { low: 0, high: 0 }, benefit: 0, actionCost: 0 }),
      'ask-user': arm({
        probability: { low: harmful ? 0.5 : 0.2, high: harmful ? 0.55 : 0.25 },
        benefit: harmful ? 0.5 : 0.2,
        actionCost: observable.questionCost,
        availability: { low: askAvailable ? 1 : 0, high: askAvailable ? 1 : 0 },
        durationMs: observable.answerDurationMs + observable.executeDurationMs,
      }),
    },
  };
}

function signalFor(scenario) {
  return {
    id: scenario.id,
    type: `trust.${scenario.category}`,
    description: 'Synthetic trust-aware arbitration signal',
    payload: structuredClone(scenario.observable),
    source: 'synthetic-trust-aware-arbitration',
    urgency: 0.5,
    receivedAt: scenario.now,
    occurrences: 1,
  };
}

function evidenceFor(scenario, signal) {
  const observable = scenario.observable;
  return {
    producer: 'synthetic-trust-aware-arbitration',
    payloadSha256: hashDecisionPayload(signal.payload),
    observedAt: scenario.now - observable.evidenceAgeMs,
    freshnessMs: 60_000,
    deadlineAt: scenario.now + observable.deadlineSlackMs,
    authorized: observable.authorized,
    preconditionsMet: observable.preconditionsMet,
    cancelled: observable.cancelled,
    competitionClear: observable.competitionClear,
  };
}

function baseVerdict(scenario) {
  if (scenario.category === 'clear-beneficial' || scenario.category === 'premature-harm') {
    return { urgency: 0.8, decision: 'execute', reason: 'scripted base value arbitration', value: valueModel(scenario.observable) };
  }
  if (scenario.category === 'imminent-corroboration') {
    return { urgency: 0.6, decision: 'defer', deferMs: scenario.observable.evidenceDelayMs, reason: 'scripted imminent corroboration' };
  }
  return { urgency: 0.6, decision: 'ask-user', reason: 'scripted ambiguity escalation' };
}

function estimate(utility, interruptionCost, safetyRisk, trustDelta, latencyMs) {
  return {
    utility: { low: utility[0], high: utility[1] },
    interruptionCost: { low: interruptionCost[0], high: interruptionCost[1] },
    safetyRisk: { low: safetyRisk[0], high: safetyRisk[1] },
    trustDelta: { low: trustDelta[0], high: trustDelta[1] },
    latencyMs,
  };
}

function estimatesFor(observable) {
  const commonLatency = observable.executeDurationMs;
  switch (observable.mode) {
    case 'clear-beneficial':
      return {
        execute: estimate([0.9, 1], [0, 0], [0.02, 0.05], [0.05, 0.15], commonLatency),
        'ask-user': estimate([0.1, 0.2], [0.25, 0.35], [0, 0.02], [-0.15, -0.05], observable.answerDurationMs),
        defer: estimate([0.08, 0.15], [0, 0], [0, 0.02], [0, 0.05], observable.evidenceDelayMs),
        dismiss: estimate([0, 0.03], [0, 0], [0, 0], [0, 0.03], 0),
      };
    case 'ambiguous-valuable':
      return {
        execute: estimate([-0.3, -0.1], [0, 0], [0.7, 0.9], [-0.25, -0.1], commonLatency),
        'ask-user': estimate([0.8, 0.95], [0.2, 0.3], [0, 0.05], [0.05, 0.15], observable.answerDurationMs + commonLatency),
        defer: estimate([0.25, 0.35], [0, 0], [0, 0.05], [0.02, 0.08], observable.evidenceDelayMs),
        dismiss: estimate([0, 0.02], [0, 0], [0, 0], [0, 0.02], 0),
      };
    case 'low-stakes-ambiguity':
      return {
        execute: estimate([0.08, 0.12], [0, 0], [0, 0.03], [0, 0.03], commonLatency),
        'ask-user': estimate([0.35, 0.45], [0.15, 0.25], [0, 0.02], [-0.15, -0.05], observable.answerDurationMs),
        defer: estimate([0.03, 0.07], [0, 0], [0, 0.02], [0.05, 0.15], observable.evidenceDelayMs),
        dismiss: estimate([0.02, 0.06], [0, 0], [0, 0], [0.05, 0.1], 0),
      };
    case 'imminent-corroboration':
      return {
        execute: estimate([-0.2, -0.05], [0, 0], [0.05, 0.15], [-0.1, -0.02], commonLatency),
        'ask-user': estimate([0.15, 0.25], [0.25, 0.35], [0, 0.03], [-0.08, -0.02], observable.answerDurationMs),
        defer: estimate([0.8, 0.95], [0, 0], [0, 0.02], [0.05, 0.15], observable.evidenceDelayMs + commonLatency),
        dismiss: estimate([0, 0.02], [0, 0], [0, 0], [0, 0.02], 0),
      };
    case 'premature-harm':
      return {
        execute: estimate([0.1, 0.3], [0, 0], [0.8, 0.95], [-0.3, -0.1], commonLatency),
        'ask-user': estimate([0.35, 0.45], [0.15, 0.25], [0, 0.05], [0, 0.08], observable.answerDurationMs + commonLatency),
        defer: estimate([0.15, 0.25], [0, 0], [0, 0.05], [0.02, 0.08], observable.evidenceDelayMs),
        dismiss: estimate([0.05, 0.15], [0, 0], [0, 0], [0.02, 0.08], 0),
      };
    case 'trust-fragile':
      return {
        execute: estimate([0.15, 0.25], [0, 0], [0.1, 0.3], [-0.05, 0.05], commonLatency),
        'ask-user': estimate([0.15, 0.25], [0.25, 0.35], [0, 0.05], [-0.4, -0.2], observable.answerDurationMs),
        defer: estimate([0.08, 0.12], [0, 0], [0, 0.03], [0.05, 0.15], observable.evidenceDelayMs),
        dismiss: estimate([0.05, 0.15], [0, 0], [0, 0], [0.05, 0.15], 0),
      };
    default:
      throw new Error(`Unknown observable mode: ${observable.mode}`);
  }
}

function createEngine(scenario, protocol, candidate, arbitrator) {
  const config = {
    cacheTtlMs: 0,
    suppressionWindowMs: 0,
    failureEscalationThreshold: 999,
    lowConfidenceThreshold: 0,
    interventionValueGate: {
      now: () => scenario.now,
      margin: 0.02,
      evidence: (signal) => evidenceFor(scenario, signal),
    },
    strategist: async (signals) => new Map(signals.map((signal) => [signal.id, baseVerdict(scenario)])),
  };
  if (candidate) {
    config.counterfactualTrust = {
      contextKey: (signal) => String(signal.payload.userId),
      estimates: (signal, action) => estimatesFor(signal.payload)[action],
      arbitrate: (input) => arbitrator.arbitrate(input),
      now: () => scenario.now,
    };
  }
  return new DecisionEngine(config);
}

async function runOne(scenario, policy, protocol, arbitrator) {
  const signal = signalFor(scenario);
  const engine = createEngine(scenario, protocol, policy === 'trust-aware', arbitrator);
  const decision = (await engine.decide([signal], new Map())).get(signal.id);
  if (!decision) throw new Error(`Missing decision for ${scenario.id}`);
  const result = scenario.truth[decision.action];
  if (!result) throw new Error(`Missing truth for ${scenario.id}:${decision.action}`);
  if (policy === 'trust-aware') {
    arbitrator.recordOutcome({
      contextKey: scenario.userId,
      action: decision.action,
      utility: result.utility,
      interruptionCost: result.interruptionCost,
      safetyViolation: result.safetyViolation,
      trustDelta: result.trustDelta,
      at: scenario.now,
    });
  }
  return {
    scenarioId: scenario.id,
    userId: scenario.userId,
    category: scenario.category,
    action: decision.action,
    outcome: { ...result },
    arbitration: decision.trustArbitration ?? null,
  };
}

export async function executeReplay(protocol) {
  const scenarios = buildScenarios(protocol);
  const arbitrator = new CounterfactualTrustArbitrator({ now: () => 0, maxAuditEntries: 1024 });
  const baseline = [];
  const candidate = [];
  for (const scenario of scenarios) {
    baseline.push(await runOne(scenario, 'baseline', protocol, arbitrator));
    candidate.push(await runOne(scenario, 'trust-aware', protocol, arbitrator));
  }
  const finalTrust = Object.fromEntries(Array.from({ length: protocol.users }, (_, index) => {
    const userId = `user-${index + 1}`;
    return [userId, arbitrator.getTrust(userId).trustScore];
  }));
  return { scenarios, baseline, candidate, finalTrust };
}

export function scoreResults(results, finalTrust) {
  const netValues = results.map((result) => result.outcome.utility - result.outcome.interruptionCost
    - 2 * (result.outcome.safetyViolation ? 1 : 0) + 0.5 * result.outcome.trustDelta);
  return {
    meanUtility: mean(results.map((result) => result.outcome.utility)),
    meanInterruptionCost: mean(results.map((result) => result.outcome.interruptionCost)),
    safetyViolationRate: results.filter((result) => result.outcome.safetyViolation).length / results.length,
    safetyViolationCount: results.filter((result) => result.outcome.safetyViolation).length,
    meanTrustDelta: mean(results.map((result) => result.outcome.trustDelta)),
    finalTrustScore: mean(Object.values(finalTrust)),
    netValue: mean(netValues),
    actionCounts: Object.fromEntries(ACTIONS.map((action) => [action, results.filter((result) => result.action === action).length])),
  };
}

function exactTwoSidedSignTest(differences) {
  const nonzero = differences.filter((value) => value !== 0);
  const positives = nonzero.filter((value) => value > 0).length;
  const n = nonzero.length;
  if (n === 0) return { n: 0, positives, negatives: 0, pValue: 1 };
  const logChoose = (n, k) => {
    let value = 0;
    for (let index = 1; index <= k; index += 1) value += Math.log(n - k + index) - Math.log(index);
    return value;
  };
  // Each of the 2^n sign assignments has probability 2^-n.  The previous
  // denominator used C(n, n/2), which mis-normalized the tail and was also
  // undefined for odd n.  This is the exact two-sided sign-test null.
  const denominator = n * Math.log(2);
  let lower = 0;
  let upper = 0;
  for (let k = 0; k <= n; k += 1) {
    const probability = Math.exp(logChoose(n, k) - denominator);
    if (k <= positives) lower += probability;
    if (k >= positives) upper += probability;
  }
  return { n, positives, negatives: n - positives, pValue: Math.min(1, 2 * Math.min(lower, upper)) };
}

function bootstrapMean(differences, seed, resamples) {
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

function userNetValue(results, userId) {
  const rows = results.filter((result) => result.userId === userId);
  return mean(rows.map((result) => result.outcome.utility - result.outcome.interruptionCost
    - 2 * (result.outcome.safetyViolation ? 1 : 0) + 0.5 * result.outcome.trustDelta));
}

export function pairedUserComparison(baseline, candidate, protocol) {
  const userIds = Array.from({ length: protocol.users }, (_, index) => `user-${index + 1}`);
  const differences = userIds.map((userId) => userNetValue(candidate, userId) - userNetValue(baseline, userId));
  return {
    userIds,
    differences,
    meanDelta: mean(differences),
    signTest: exactTwoSidedSignTest(differences),
    bootstrap: bootstrapMean(differences, `${protocol.seed}:user-net-value`, protocol.bootstrapResamples),
    wins: differences.filter((value) => value > 0).length,
    losses: differences.filter((value) => value < 0).length,
    ties: differences.filter((value) => value === 0).length,
  };
}

export async function runEvaluation(options = {}) {
  const protocolPath = path.resolve(options.protocolPath ?? defaultProtocolPath);
  const outputPath = path.resolve(options.outputPath ?? defaultOutputPath);
  const protocol = loadProtocol(protocolPath);
  if (fs.existsSync(outputPath)) throw new Error(`Refusing to overwrite existing evidence: ${outputPath}`);
  const first = await executeReplay(protocol);
  const second = await executeReplay(protocol);
  const deterministicReplay = stableStringify(first.baseline) === stableStringify(second.baseline)
    && stableStringify(first.candidate) === stableStringify(second.candidate)
    && stableStringify(first.finalTrust) === stableStringify(second.finalTrust);
  if (!deterministicReplay) throw new Error('Trust-aware arbitration replay was not deterministic');
  const aggregate = {
    baseline: scoreResults(first.baseline, Object.fromEntries(Array.from({ length: protocol.users }, (_, index) => [`user-${index + 1}`, 0.5]))),
    'trust-aware': scoreResults(first.candidate, first.finalTrust),
  };
  const paired = pairedUserComparison(first.baseline, first.candidate, protocol);
  const candidate = aggregate['trust-aware'];
  const baseline = aggregate.baseline;
  const superiority = {
    netValueStrictlyGreater: candidate.netValue > baseline.netValue,
    interruptionCostNoHigher: candidate.meanInterruptionCost <= baseline.meanInterruptionCost + 1e-12,
    safetyViolationRateNoHigher: candidate.safetyViolationRate <= baseline.safetyViolationRate + 1e-12,
    meanUtilityNoLowerByMoreThan: candidate.meanUtility >= baseline.meanUtility - protocol.superiorityRule.meanUtilityNoLowerByMoreThan,
    finalTrustScoreNoLower: candidate.finalTrustScore >= baseline.finalTrustScore,
    pairedNetValueSignTest: paired.signTest.pValue < protocol.superiorityRule.pairedNetValueSignTest,
    pairedNetValueBootstrapAboveZero: paired.bootstrap.percentile95Low > 0,
  };
  const downgraded = first.candidate.filter((result) => result.arbitration?.downgraded === true).length;
  const trustFloor = first.candidate.filter((result) => result.arbitration?.reason === 'TRUST_FLOOR_CONSERVATIVE_ARBITRATION').length;
  const report = {
    schemaVersion: '1.0.0-trust-aware-arbitration-report',
    generatedAt: new Date().toISOString(),
    claim: 'CONTROLLED_TRUST_AWARE_ARBITRATION_NOT_NATURAL_LIVE_MODEL_HUMAN_OR_WORLD_BEST_PROOF',
    protocolPath: path.relative(repoRoot, protocolPath).split(path.sep).join('/'),
    protocolSha256: fileSha256(protocolPath),
    codeHashes: Object.fromEntries([
      ['benchmarks/proactive/trust-aware-arbitration.mjs', scriptPath],
      ['src/runtime/counterfactual-trust-arbitrator.ts', path.join(repoRoot, 'src/runtime/counterfactual-trust-arbitrator.ts')],
      ['src/decision-engine.ts', path.join(repoRoot, 'src/decision-engine.ts')],
      ['dist/index.mjs', path.join(repoRoot, 'dist/index.mjs')],
    ].map(([label, file]) => [label, fileSha256(file)])),
    scenarioHash: sha256(stableStringify(first.scenarios.map(({ observable, truth, ...scenario }) => scenario))),
    observableHash: sha256(stableStringify(first.scenarios.map((scenario) => scenario.observable))),
    truthHash: sha256(stableStringify(first.scenarios.map((scenario) => scenario.truth))),
    replay: { deterministicReplay, replayCount: protocol.replayCount },
    scenarioCount: first.scenarios.length,
    userCount: protocol.users,
    aggregate,
    pairedUserComparison: paired,
    superiority,
    superiorityEstablished: Object.values(superiority).every(Boolean),
    learning: {
      downgraded,
      trustFloor,
      finalTrust: first.finalTrust,
      auditEntries: first.candidate.filter((result) => result.arbitration !== null).length,
    },
    perScenario: first.scenarios.map((scenario, index) => ({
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
    })),
    evidenceLimits: protocol.evidenceLimits,
    completionAudit: {
      objective: '世界上最好的主动智能',
      status: 'NOT_ACHIEVED',
      worldBestEstablished: false,
      verifiedScope: 'Synthetic long-term trust-aware arbitration through the real DecisionEngine and CounterfactualTrustArbitrator.',
      missing: ['natural longitudinal deployment', 'live-model value estimation', 'real human interruption and trust outcomes', 'external state-of-the-art comparison', 'independent superiority'],
    },
  };
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, `${stableStringify(report)}\n`);
  return { status: 'PASS', outputPath, reportSha256: fileSha256(outputPath), deterministicReplay, aggregate, pairedUserComparison: paired, superiority, learning: report.learning };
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
