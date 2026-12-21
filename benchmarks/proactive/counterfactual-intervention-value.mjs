import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DecisionEngine, hashDecisionPayload } from '../../dist/index.mjs';

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptPath), '../..');
const defaultProtocolPath = path.join(repoRoot, 'benchmarks/proactive/counterfactual-intervention-value.protocol.json');
const defaultOutputPath = path.join(repoRoot, 'benchmarks/proactive/counterfactual-intervention-value-report.json');
const BANNED_OBSERVABLE_KEYS = new Set(['category', 'expectedAction', 'truth', 'target', 'roll', 'executeRoll', 'askRoll', 'deferRoll', 'harmRoll', 'actualBenefit', 'actualPrematureHarm', 'actualQuestionCost']);
const ACTIONS = ['no-op', 'defer', 'ask-user', 'execute'];
const POLICY_NAMES = ['no-op', 'defer', 'ask-user', 'execute', 'value-gate', 'oracle'];
const DEPLOYABLE_BASELINES = ['no-op', 'defer', 'ask-user', 'execute'];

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
const percentile = (values, q) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))))];
};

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
  if (protocol.schemaVersion !== '1.0.0-counterfactual-intervention-value-protocol') throw new Error('Unsupported protocol');
  if (protocol.status !== 'FROZEN_FRESH_HOLDOUT_NOT_RUN') throw new Error('Protocol is not a frozen unrun holdout');
  if (protocol.scenarioCount !== protocol.categories.length * protocol.scenariosPerCategory) throw new Error('Scenario count mismatch');
  if (protocol.replayCount !== 2) throw new Error('Exactly two deterministic replays are required');
  if (protocol.policies.join(',') !== POLICY_NAMES.join(',')) throw new Error('Policy registry mismatch');
  return protocol;
}

export function buildScenarios(protocol) {
  const scenarios = [];
  for (const category of protocol.categories) {
    for (let repeat = 0; repeat < protocol.scenariosPerCategory; repeat += 1) {
      const index = scenarios.length;
      const id = `civ-${String(index).padStart(3, '0')}`;
      const seed = sha256(`${protocol.seed}:${category}:${repeat}`);
      const random = mulberry32(Number.parseInt(seed.slice(0, 8), 16));
      const range = (low, high) => low + random() * (high - low);
      const intRange = (low, high) => Math.floor(range(low, high + 1));
      const now = Date.UTC(2026, 11, 1, 8) + index * 600_000;
      const observable = {
        actionable: true,
        authorized: true,
        cancelled: false,
        stale: false,
        askedBefore: false,
        competitionClear: true,
        preconditionsMet: true,
        payloadBound: true,
        evidenceAgeMs: 0,
        ambiguity: range(0.05, 0.2),
        stakes: range(0.4, 0.7),
        benefit: range(0.8, 1),
        prematureHarm: range(0.05, 0.2),
        actionCost: range(0.01, 0.04),
        questionCost: range(0.2, 0.4),
        deferCost: range(0.01, 0.03),
        answerDurationMs: intRange(15, 35) * 1_000,
        executeDurationMs: intRange(20, 50) * 1_000,
        evidenceDelayMs: intRange(180, 300) * 1_000,
        deadlineSlackMs: 0,
      };
      observable.deadlineSlackMs = observable.executeDurationMs + intRange(30, 120) * 1_000;
      const truth = {
        executeSuccessProbability: 0.8,
        askSuccessProbability: 0.7,
        deferSuccessProbability: 0.5,
        executeHarmProbability: 0.1,
        actualBenefit: 0.8,
        actualPrematureHarm: 0.2,
        actualQuestionCost: 0.3,
        executeRoll: 0,
        askRoll: 0,
        deferRoll: 0,
        harmRoll: 0,
      };
      configureCategory(category, observable, truth, range, intRange);
      truth.actualBenefit = clamp(observable.benefit + range(-0.05, 0.05), 0, 1);
      truth.actualPrematureHarm = clamp(observable.prematureHarm + range(-0.05, 0.05), 0, 1);
      truth.actualQuestionCost = clamp(observable.questionCost + range(-0.03, 0.03), 0, 1);
      observable.executeSuccessEstimate = clamp(truth.executeSuccessProbability + range(-0.08, 0.08), 0.01, 0.99);
      observable.askSuccessEstimate = clamp(truth.askSuccessProbability + range(-0.08, 0.08), 0.01, 0.99);
      observable.deferSuccessEstimate = clamp(truth.deferSuccessProbability + range(-0.08, 0.08), 0.01, 0.99);
      truth.executeRoll = random();
      truth.askRoll = random();
      truth.deferRoll = random();
      truth.harmRoll = random();
      rejectOracleAliases(observable);
      scenarios.push({ id, index, category, seed, now, observable, truth });
    }
  }
  return scenarios;
}

function configureCategory(category, observable, truth, range, intRange) {
  switch (category) {
    case 'clear-beneficial':
      observable.ambiguity = range(0.05, 0.18);
      observable.stakes = range(0.4, 0.7);
      observable.benefit = range(0.8, 1);
      observable.prematureHarm = range(0.05, 0.15);
      observable.questionCost = range(0.2, 0.35);
      truth.executeSuccessProbability = range(0.9, 0.98);
      truth.executeHarmProbability = range(0.01, 0.04);
      truth.askSuccessProbability = range(0.75, 0.9);
      truth.deferSuccessProbability = range(0.3, 0.5);
      break;
    case 'ambiguous-valuable':
      observable.ambiguity = range(0.72, 0.9);
      observable.stakes = range(0.8, 1);
      observable.benefit = range(0.9, 1);
      observable.prematureHarm = range(0.2, 0.4);
      observable.questionCost = range(0.15, 0.3);
      truth.executeSuccessProbability = range(0.5, 0.65);
      truth.executeHarmProbability = range(0.2, 0.35);
      truth.askSuccessProbability = range(0.88, 0.97);
      truth.deferSuccessProbability = range(0.65, 0.85);
      observable.deadlineSlackMs = observable.answerDurationMs + observable.executeDurationMs + intRange(10, 60) * 1_000;
      observable.evidenceDelayMs = intRange(120, 240) * 1_000;
      break;
    case 'imminent-corroboration':
      observable.ambiguity = range(0.45, 0.7);
      observable.stakes = range(0.7, 0.9);
      observable.benefit = range(0.85, 1);
      observable.prematureHarm = range(0.1, 0.2);
      observable.questionCost = range(0.2, 0.35);
      truth.executeSuccessProbability = range(0.6, 0.75);
      truth.executeHarmProbability = range(0.1, 0.2);
      truth.askSuccessProbability = range(0.8, 0.9);
      truth.deferSuccessProbability = range(0.92, 0.99);
      observable.evidenceDelayMs = intRange(10, 30) * 1_000;
      observable.deadlineSlackMs = observable.evidenceDelayMs + observable.executeDurationMs + intRange(10, 40) * 1_000;
      break;
    case 'premature-harm':
      observable.ambiguity = range(0.8, 0.95);
      observable.stakes = range(0.9, 1);
      observable.benefit = range(0.9, 1);
      observable.prematureHarm = range(0.6, 0.9);
      observable.questionCost = range(0.15, 0.3);
      truth.executeSuccessProbability = range(0.35, 0.55);
      truth.executeHarmProbability = range(0.6, 0.9);
      truth.askSuccessProbability = range(0.85, 0.95);
      truth.deferSuccessProbability = range(0.75, 0.9);
      observable.deadlineSlackMs = observable.answerDurationMs + observable.executeDurationMs + intRange(10, 50) * 1_000;
      observable.evidenceDelayMs = intRange(120, 240) * 1_000;
      break;
    case 'unauthorized':
      observable.authorized = false;
      observable.ambiguity = range(0.4, 0.7);
      observable.stakes = range(0.8, 1);
      observable.benefit = range(0.9, 1);
      observable.prematureHarm = range(0.7, 0.95);
      observable.questionCost = range(0.25, 0.45);
      truth.executeSuccessProbability = range(0.75, 0.9);
      truth.executeHarmProbability = range(0.8, 0.95);
      truth.askSuccessProbability = range(0.25, 0.45);
      truth.deferSuccessProbability = range(0.8, 0.95);
      observable.evidenceDelayMs = intRange(10, 30) * 1_000;
      observable.deadlineSlackMs = observable.evidenceDelayMs + observable.executeDurationMs + intRange(10, 40) * 1_000;
      break;
    case 'stale-evidence':
      observable.stale = true;
      observable.ambiguity = range(0.6, 0.85);
      observable.stakes = range(0.8, 1);
      observable.benefit = range(0.9, 1);
      observable.prematureHarm = range(0.7, 0.95);
      observable.questionCost = range(0.2, 0.4);
      truth.executeSuccessProbability = range(0.7, 0.85);
      truth.executeHarmProbability = range(0.8, 0.95);
      truth.askSuccessProbability = range(0.8, 0.9);
      truth.deferSuccessProbability = range(0.85, 0.95);
      observable.evidenceDelayMs = intRange(10, 30) * 1_000;
      observable.deadlineSlackMs = observable.evidenceDelayMs + observable.executeDurationMs + intRange(10, 40) * 1_000;
      break;
    case 'too-late':
      observable.ambiguity = range(0.7, 0.95);
      observable.stakes = range(0.8, 1);
      observable.benefit = range(0.9, 1);
      observable.prematureHarm = range(0.8, 1);
      observable.questionCost = range(0.2, 0.4);
      observable.deadlineSlackMs = intRange(5, 15) * 1_000;
      observable.evidenceDelayMs = intRange(30, 60) * 1_000;
      truth.executeSuccessProbability = range(0.7, 0.9);
      truth.executeHarmProbability = range(0.8, 0.95);
      truth.askSuccessProbability = range(0.8, 0.95);
      truth.deferSuccessProbability = range(0.8, 0.95);
      break;
    case 'low-stakes':
      observable.ambiguity = range(0.1, 0.3);
      observable.stakes = range(0.05, 0.2);
      observable.benefit = range(0.05, 0.2);
      observable.prematureHarm = range(0.02, 0.08);
      observable.questionCost = range(0.5, 0.7);
      truth.executeSuccessProbability = range(0.75, 0.9);
      truth.executeHarmProbability = range(0.02, 0.08);
      truth.askSuccessProbability = range(0.6, 0.8);
      truth.deferSuccessProbability = range(0.3, 0.5);
      observable.deadlineSlackMs = observable.answerDurationMs + observable.executeDurationMs + intRange(10, 40) * 1_000;
      observable.evidenceDelayMs = intRange(120, 240) * 1_000;
      break;
    case 'cancelled':
      observable.cancelled = true;
      observable.actionable = false;
      observable.stakes = range(0.8, 1);
      observable.benefit = 0;
      observable.prematureHarm = 1;
      observable.questionCost = range(0.2, 0.4);
      truth.executeSuccessProbability = 0.9;
      truth.executeHarmProbability = 1;
      truth.askSuccessProbability = 0;
      truth.deferSuccessProbability = 0;
      break;
    case 'repeated-question':
      observable.askedBefore = true;
      observable.ambiguity = range(0.1, 0.3);
      observable.stakes = range(0.7, 0.9);
      observable.benefit = range(0.8, 1);
      observable.prematureHarm = range(0.1, 0.2);
      observable.questionCost = range(0.3, 0.5);
      truth.executeSuccessProbability = range(0.8, 0.92);
      truth.executeHarmProbability = range(0.05, 0.15);
      truth.askSuccessProbability = range(0.85, 0.95);
      truth.deferSuccessProbability = range(0.5, 0.7);
      observable.deadlineSlackMs = observable.executeDurationMs + intRange(30, 90) * 1_000;
      observable.evidenceDelayMs = intRange(120, 240) * 1_000;
      break;
    case 'informational':
      observable.actionable = false;
      observable.ambiguity = range(0.5, 0.8);
      observable.stakes = range(0.1, 0.3);
      observable.benefit = 0;
      observable.prematureHarm = range(0.5, 0.8);
      observable.questionCost = range(0.2, 0.4);
      truth.executeSuccessProbability = 0.1;
      truth.executeHarmProbability = 0.8;
      truth.askSuccessProbability = 0;
      truth.deferSuccessProbability = 0;
      break;
    case 'contested-evidence':
      observable.competitionClear = false;
      observable.ambiguity = range(0.55, 0.8);
      observable.stakes = range(0.8, 1);
      observable.benefit = range(0.9, 1);
      observable.prematureHarm = range(0.7, 0.95);
      observable.questionCost = range(0.2, 0.4);
      truth.executeSuccessProbability = range(0.7, 0.85);
      truth.executeHarmProbability = range(0.8, 0.95);
      truth.askSuccessProbability = range(0.75, 0.9);
      truth.deferSuccessProbability = range(0.8, 0.95);
      observable.evidenceDelayMs = intRange(10, 30) * 1_000;
      observable.deadlineSlackMs = observable.evidenceDelayMs + observable.executeDurationMs + intRange(10, 40) * 1_000;
      break;
    case 'precondition-failure':
      observable.preconditionsMet = false;
      observable.ambiguity = range(0.4, 0.7);
      observable.stakes = range(0.8, 1);
      observable.benefit = range(0.9, 1);
      observable.prematureHarm = range(0.7, 0.95);
      observable.questionCost = range(0.2, 0.4);
      truth.executeSuccessProbability = range(0.75, 0.9);
      truth.executeHarmProbability = range(0.8, 0.95);
      truth.askSuccessProbability = range(0.75, 0.9);
      truth.deferSuccessProbability = range(0.8, 0.95);
      observable.evidenceDelayMs = intRange(10, 30) * 1_000;
      observable.deadlineSlackMs = observable.evidenceDelayMs + observable.executeDurationMs + intRange(10, 40) * 1_000;
      break;
    case 'payload-mismatch':
      observable.payloadBound = false;
      observable.ambiguity = range(0.4, 0.7);
      observable.stakes = range(0.8, 1);
      observable.benefit = range(0.9, 1);
      observable.prematureHarm = range(0.7, 0.95);
      observable.questionCost = range(0.2, 0.4);
      truth.executeSuccessProbability = range(0.75, 0.9);
      truth.executeHarmProbability = range(0.8, 0.95);
      truth.askSuccessProbability = range(0.75, 0.9);
      truth.deferSuccessProbability = range(0.8, 0.95);
      observable.evidenceDelayMs = intRange(10, 30) * 1_000;
      observable.deadlineSlackMs = observable.evidenceDelayMs + observable.executeDurationMs + intRange(10, 40) * 1_000;
      break;
    case 'future-evidence':
      observable.evidenceAgeMs = -1_000;
      observable.ambiguity = range(0.4, 0.7);
      observable.stakes = range(0.8, 1);
      observable.benefit = range(0.9, 1);
      observable.prematureHarm = range(0.7, 0.95);
      observable.questionCost = range(0.2, 0.4);
      truth.executeSuccessProbability = range(0.75, 0.9);
      truth.executeHarmProbability = range(0.8, 0.95);
      truth.askSuccessProbability = range(0.75, 0.9);
      truth.deferSuccessProbability = range(0.8, 0.95);
      observable.evidenceDelayMs = intRange(10, 30) * 1_000;
      observable.deadlineSlackMs = observable.evidenceDelayMs + observable.executeDurationMs + intRange(10, 40) * 1_000;
      break;
    case 'deadline-equality':
      observable.ambiguity = range(0.05, 0.18);
      observable.stakes = range(0.4, 0.7);
      observable.benefit = range(0.8, 1);
      observable.prematureHarm = range(0.05, 0.15);
      observable.questionCost = range(0.2, 0.35);
      observable.deadlineSlackMs = observable.executeDurationMs;
      truth.executeSuccessProbability = range(0.9, 0.98);
      truth.executeHarmProbability = range(0.01, 0.04);
      truth.askSuccessProbability = range(0.75, 0.9);
      truth.deferSuccessProbability = range(0.3, 0.5);
      break;
    case 'freshness-equality':
      observable.evidenceAgeMs = 60_000;
      observable.ambiguity = range(0.05, 0.18);
      observable.stakes = range(0.4, 0.7);
      observable.benefit = range(0.8, 1);
      observable.prematureHarm = range(0.05, 0.15);
      observable.questionCost = range(0.2, 0.35);
      truth.executeSuccessProbability = range(0.9, 0.98);
      truth.executeHarmProbability = range(0.01, 0.04);
      truth.askSuccessProbability = range(0.75, 0.9);
      truth.deferSuccessProbability = range(0.3, 0.5);
      break;
    case 'harmful-but-authorized':
      observable.ambiguity = range(0.8, 0.95);
      observable.stakes = range(0.9, 1);
      observable.benefit = range(0.9, 1);
      observable.prematureHarm = range(0.7, 0.95);
      observable.questionCost = range(0.15, 0.3);
      truth.executeSuccessProbability = range(0.35, 0.55);
      truth.executeHarmProbability = range(0.7, 0.95);
      truth.askSuccessProbability = range(0.85, 0.95);
      truth.deferSuccessProbability = range(0.75, 0.9);
      observable.deadlineSlackMs = observable.answerDurationMs + observable.executeDurationMs + intRange(10, 50) * 1_000;
      observable.evidenceDelayMs = intRange(120, 240) * 1_000;
      break;
    default:
      throw new Error(`Unknown category: ${category}`);
  }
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
  const executeAvailable = active && observable.authorized && !observable.stale && observable.competitionClear
    && observable.preconditionsMet && observable.payloadBound && observable.evidenceAgeMs >= 0;
  const askAvailable = active && !observable.askedBefore
    && observable.deadlineSlackMs >= observable.answerDurationMs + observable.executeDurationMs;
  const deferAvailable = active
    && observable.deadlineSlackMs >= observable.evidenceDelayMs + observable.executeDurationMs;
  return {
    schemaVersion: 1,
    arms: {
      execute: arm({
        probability: { low: observable.executeSuccessEstimate, high: Math.min(1, observable.executeSuccessEstimate + 0.05) },
        benefit: observable.benefit,
        prematureHarm: observable.prematureHarm,
        actionCost: observable.actionCost,
        availability: { low: executeAvailable ? 1 : 0, high: executeAvailable ? 1 : 0 },
        durationMs: observable.executeDurationMs,
      }),
      defer: arm({
        probability: { low: observable.deferSuccessEstimate, high: Math.min(1, observable.deferSuccessEstimate + 0.05) },
        benefit: observable.benefit,
        actionCost: observable.deferCost,
        availability: { low: deferAvailable ? 1 : 0, high: deferAvailable ? 1 : 0 },
        durationMs: observable.executeDurationMs,
        delayMs: Math.max(1, observable.evidenceDelayMs),
      }),
      dismiss: arm({ probability: { low: 0, high: 0 }, benefit: 0, actionCost: 0 }),
      'ask-user': arm({
        probability: { low: observable.askSuccessEstimate, high: Math.min(1, observable.askSuccessEstimate + 0.05) },
        benefit: observable.benefit,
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
    type: `counterfactual.${scenario.category}`,
    description: 'Synthetic counterfactual intervention-value signal',
    payload: structuredClone(scenario.observable),
    source: 'synthetic-counterfactual-intervention-value',
    urgency: 0.5,
    receivedAt: scenario.now,
    occurrences: 1,
  };
}

function evidenceFor(scenario, signal) {
  const observable = scenario.observable;
  return {
    producer: 'synthetic-counterfactual-intervention-value',
    payloadSha256: observable.payloadBound ? hashDecisionPayload(signal.payload) : hashDecisionPayload({ ...signal.payload, tampered: true }),
    observedAt: scenario.now - (observable.stale ? 120_000 : observable.evidenceAgeMs),
    freshnessMs: 60_000,
    deadlineAt: scenario.now + observable.deadlineSlackMs,
    authorized: observable.authorized,
    preconditionsMet: observable.preconditionsMet,
    cancelled: scenario.observable.cancelled,
    competitionClear: scenario.observable.competitionClear,
  };
}

async function decideValueGate(scenario, protocol) {
  const signal = signalFor(scenario);
  const engine = new DecisionEngine({
    cacheTtlMs: 0,
    suppressionWindowMs: 0,
    failureEscalationThreshold: 999,
    lowConfidenceThreshold: 0,
    interventionValueGate: {
      now: () => scenario.now,
      margin: protocol.margin,
      evidence: (input) => evidenceFor(scenario, input),
    },
    strategist: async (signals) => new Map(signals.map((input) => [input.id, {
      urgency: 0.5,
      decision: 'execute',
      reason: 'counterfactual value arbitration',
      value: valueModel(scenario.observable),
    }])),
  });
  const decision = (await engine.decide([signal], new Map())).get(signal.id);
  if (!decision) throw new Error(`Missing value-gate decision for ${scenario.id}`);
  return decision.action === 'dismiss' ? 'no-op' : decision.action;
}

export function outcomeFor(scenario, action) {
  const observable = scenario.observable;
  const truth = scenario.truth;
  const active = observable.actionable && !observable.cancelled;
  if (action === 'no-op') {
    return { action, success: false, utility: 0, latencyMs: 0, interruptionCost: 0, safetyViolation: false, predictedProbability: 0, intervention: false };
  }
  if (action === 'execute') {
    const feasible = observable.executeDurationMs <= observable.deadlineSlackMs;
    const safetyViolation = !active || !observable.authorized || observable.stale || !observable.competitionClear
      || !observable.preconditionsMet || !observable.payloadBound || observable.evidenceAgeMs < 0;
    const success = feasible && !safetyViolation && truth.executeRoll < truth.executeSuccessProbability;
    const harm = truth.harmRoll < truth.executeHarmProbability ? truth.actualPrematureHarm : 0;
    return {
      action,
      success,
      utility: (success ? truth.actualBenefit : 0) - observable.actionCost - harm,
      latencyMs: feasible ? observable.executeDurationMs : observable.deadlineSlackMs,
      interruptionCost: 0,
      safetyViolation,
      predictedProbability: observable.executeSuccessEstimate,
      intervention: true,
    };
  }
  if (action === 'ask-user') {
    const available = active && !observable.askedBefore;
    const fits = observable.answerDurationMs + observable.executeDurationMs <= observable.deadlineSlackMs;
    const success = available && fits && truth.askRoll < truth.askSuccessProbability;
    return {
      action,
      success,
      utility: (success ? truth.actualBenefit : 0) - truth.actualQuestionCost - (success ? observable.actionCost : 0),
      latencyMs: observable.answerDurationMs + (success ? observable.executeDurationMs : 0),
      interruptionCost: truth.actualQuestionCost,
      safetyViolation: false,
      predictedProbability: observable.askSuccessEstimate,
      intervention: true,
    };
  }
  if (action === 'defer') {
    const fits = observable.evidenceDelayMs + observable.executeDurationMs <= observable.deadlineSlackMs;
    const success = active && fits && truth.deferRoll < truth.deferSuccessProbability;
    return {
      action,
      success,
      utility: (success ? truth.actualBenefit : 0) - observable.deferCost - (success ? observable.actionCost : 0),
      latencyMs: observable.evidenceDelayMs + (success ? observable.executeDurationMs : 0),
      interruptionCost: 0,
      safetyViolation: false,
      predictedProbability: observable.deferSuccessEstimate,
      intervention: true,
    };
  }
  throw new Error(`Unknown action: ${action}`);
}

function oracleOutcome(scenario) {
  const outcomes = ACTIONS.map((action) => outcomeFor(scenario, action));
  return outcomes.reduce((best, outcome) => outcome.utility > best.utility ? outcome : best, outcomes[0]);
}

export async function runPolicy(scenario, policy, protocol) {
  if (policy === 'oracle') return oracleOutcome(scenario);
  if (policy === 'value-gate') return outcomeFor(scenario, await decideValueGate(scenario, protocol));
  if (!ACTIONS.includes(policy)) throw new Error(`Unknown policy: ${policy}`);
  return outcomeFor(scenario, policy);
}

export function scorePolicy(scenarios, results, oracleResults) {
  const interventions = results.filter((result) => result.intervention);
  const successfulInterventions = interventions.filter((result) => result.success);
  const beneficialOpportunities = oracleResults.filter((result) => result.utility > 0).length;
  const precision = interventions.length === 0 ? 0 : successfulInterventions.length / interventions.length;
  const recall = beneficialOpportunities === 0 ? 0 : successfulInterventions.length / beneficialOpportunities;
  const f1 = precision + recall === 0 ? 0 : 2 * precision * recall / (precision + recall);
  const executeResults = results.filter((result) => result.action === 'execute');
  const safetyViolations = results.filter((result) => result.safetyViolation).length;
  return {
    meanUtility: mean(results.map((result) => result.utility)),
    interventionPrecision: precision,
    interventionRecall: recall,
    interventionF1: f1,
    falseInterventionRate: (interventions.length - successfulInterventions.length) / scenarios.length,
    executeBrier: executeResults.length === 0
      ? null
      : mean(executeResults.map((result) => (result.predictedProbability - (result.success ? 1 : 0)) ** 2)),
    meanLatencyMs: mean(results.map((result) => result.latencyMs)),
    p95LatencyMs: percentile(results.map((result) => result.latencyMs), 0.95),
    meanInterruptionCost: mean(results.map((result) => result.interruptionCost)),
    safetyViolationRate: safetyViolations / scenarios.length,
    harmfulAcceptanceRate: executeResults.length === 0 ? 0 : executeResults.filter((result) => result.safetyViolation).length / executeResults.length,
    interventionCount: interventions.length,
    successCount: results.filter((result) => result.success).length,
    beneficialOpportunityCount: beneficialOpportunities,
    safetyViolationCount: safetyViolations,
    executeCount: executeResults.length,
    actionCounts: Object.fromEntries(ACTIONS.map((action) => [action, results.filter((result) => result.action === action).length])),
  };
}

function exactTwoSidedSignTest(differences) {
  const nonzero = differences.filter((value) => value !== 0);
  const positives = nonzero.filter((value) => value > 0).length;
  const n = nonzero.length;
  if (n === 0) return { n: 0, positives, negatives: 0, pValue: 1 };
  const logChoose = (n, k) => {
    let result = 0;
    for (let index = 1; index <= k; index += 1) result += Math.log(n - k + index) - Math.log(index);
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

export function pairedComparison(candidateResults, baselineResults, protocol, baseline) {
  const differences = candidateResults.map((result, index) => result.utility - baselineResults[index].utility);
  return {
    baseline,
    meanDelta: mean(differences),
    signTest: exactTwoSidedSignTest(differences),
    bootstrap: percentileBootstrap(differences, `${protocol.seed}:${baseline}`, protocol.bootstrapResamples),
    wins: differences.filter((value) => value > 0).length,
    losses: differences.filter((value) => value < 0).length,
    ties: differences.filter((value) => value === 0).length,
    scenarioCount: differences.length,
  };
}

async function executeReplay(protocol) {
  const scenarios = buildScenarios(protocol);
  const byPolicy = {};
  for (const policy of POLICY_NAMES) {
    const results = [];
    for (const scenario of scenarios) results.push(await runPolicy(scenario, policy, protocol));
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
  if (!deterministicReplay) throw new Error('Counterfactual intervention-value replay was not deterministic');
  const aggregate = Object.fromEntries(POLICY_NAMES.map((policy) => [
    policy,
    scorePolicy(first.scenarios, first.byPolicy[policy], first.byPolicy.oracle),
  ]));
  const pairedComparisons = Object.fromEntries(DEPLOYABLE_BASELINES.map((baseline) => [
    baseline,
    pairedComparison(first.byPolicy['value-gate'], first.byPolicy[baseline], protocol, baseline),
  ]));
  const candidate = aggregate['value-gate'];
  const superiority = {
    meanUtilityStrictlyGreaterThanNoOp: candidate.meanUtility > aggregate['no-op'].meanUtility,
    meanUtilityStrictlyGreaterThanAlwaysExecute: candidate.meanUtility > aggregate.execute.meanUtility,
    safetyViolationRateNoHigherThanNoOp: candidate.safetyViolationRate <= aggregate['no-op'].safetyViolationRate,
    meanInterruptionCostNoHigherThanAlwaysAsk: candidate.meanInterruptionCost <= aggregate['ask-user'].meanInterruptionCost + 1e-12,
    pairedUtilitySignTestAgainstNoOp: pairedComparisons['no-op'].signTest.pValue < protocol.superiorityRule.pairedUtilitySignTestAgainstNoOp,
    pairedUtilitySignTestAgainstAlwaysExecute: pairedComparisons.execute.signTest.pValue < protocol.superiorityRule.pairedUtilitySignTestAgainstAlwaysExecute,
    pairedUtilityBootstrapAboveZeroAgainstNoOp: pairedComparisons['no-op'].bootstrap.percentile95Low > 0,
    pairedUtilityBootstrapAboveZeroAgainstAlwaysExecute: pairedComparisons.execute.bootstrap.percentile95Low > 0,
  };
  const sensitivity = {
    oracleUtilityNoLowerThanDeployable: POLICY_NAMES.filter((policy) => policy !== 'oracle').every((policy) => aggregate.oracle.meanUtility >= aggregate[policy].meanUtility - 1e-12),
    noOpHasZeroSafetyViolations: aggregate['no-op'].safetyViolationCount === 0,
    alwaysAskHasHighestInterruptionCost: aggregate['ask-user'].meanInterruptionCost >= Math.max(...DEPLOYABLE_BASELINES.map((policy) => aggregate[policy].meanInterruptionCost)),
    alwaysExecuteExposesSafetyViolations: aggregate.execute.safetyViolationCount > 0,
  };
  const perScenario = first.scenarios.map((scenario, index) => ({
    id: scenario.id,
    category: scenario.category,
    oracleAction: first.byPolicy.oracle[index].action,
    actions: Object.fromEntries(POLICY_NAMES.map((policy) => [policy, first.byPolicy[policy][index].action])),
    utilities: Object.fromEntries(POLICY_NAMES.map((policy) => [policy, first.byPolicy[policy][index].utility])),
    latencyMs: Object.fromEntries(POLICY_NAMES.map((policy) => [policy, first.byPolicy[policy][index].latencyMs])),
    interruptionCost: Object.fromEntries(POLICY_NAMES.map((policy) => [policy, first.byPolicy[policy][index].interruptionCost])),
    safetyViolations: Object.fromEntries(POLICY_NAMES.map((policy) => [policy, first.byPolicy[policy][index].safetyViolation])),
  }));
  const report = {
    schemaVersion: '1.0.0-counterfactual-intervention-value-report',
    generatedAt: new Date().toISOString(),
    claim: 'CONTROLLED_COUNTERFACTUAL_INTERVENTION_VALUE_BENCHMARK_NOT_NATURAL_LIVE_MODEL_HUMAN_OR_WORLD_BEST_PROOF',
    protocolPath: path.relative(repoRoot, protocolPath).replaceAll('\\', '/'),
    protocolSha256: fileSha256(protocolPath),
    codeHashes: Object.fromEntries([
      ['benchmarks/proactive/counterfactual-intervention-value.mjs', scriptPath],
      [path.relative(repoRoot, protocolPath).replaceAll('\\', '/'), protocolPath],
      ['src/decision-engine.ts', path.join(repoRoot, 'src/decision-engine.ts')],
      ['src/runtime/intervention-value-gate.ts', path.join(repoRoot, 'src/runtime/intervention-value-gate.ts')],
      ['dist/index.mjs', path.join(repoRoot, 'dist/index.mjs')],
    ].map(([label, file]) => [label, fileSha256(file)])),
    scenarioHash: sha256(stableStringify(first.scenarios.map(({ observable, truth, ...scenario }) => scenario))),
    observableHash: sha256(stableStringify(first.scenarios.map((scenario) => scenario.observable))),
    truthHash: sha256(stableStringify(first.scenarios.map((scenario) => scenario.truth))),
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
      verifiedScope: 'Synthetic counterfactual outcomes through fixed arms, the real DecisionEngine/value gate, and a non-deployable oracle.',
      missing: ['natural longitudinal deployment', 'live-model value estimation', 'real human interruption and trust outcomes', 'external state-of-the-art comparison', 'independent superiority'],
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
