import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
let pluginEntry;
let createManualClock;
let DecisionEngine;
let ToolRegistry;
let WorldModel;
let hashDecisionPayload;

async function loadRuntimeImports() {
  if (DecisionEngine !== undefined) return;
  const runtime = await import('../../dist/index.mjs');
  pluginEntry = runtime.default;
  createManualClock = runtime.createManualClock;
  DecisionEngine = runtime.DecisionEngine;
  ToolRegistry = runtime.ToolRegistry;
  WorldModel = runtime.WorldModel;
  hashDecisionPayload = runtime.hashDecisionPayload;
  if (![pluginEntry, createManualClock, DecisionEngine, ToolRegistry, WorldModel, hashDecisionPayload].every(Boolean)) throw new Error('PGPV_RUNTIME_EXPORTS_UNAVAILABLE');
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const truthFile = path.join(repoRoot, 'benchmarks/proactive/pgpv-v3.truth.json');
const DEVELOPMENT_SEED = 'pgpv-v3:dev:0x76335033';
const HELDOUT_SEED = 'pgpv-v3:heldout:0x7633584f';
const STATISTICS_SEED = 'pgpv-v3:stats:0x76335354';
export const EXPECTED_TRUTH_SHA256 = 'bbddf76867f90b160f3080cd82c14c297cfe71582f7cb4b07c28d83d8b988bbf';
const BANNED_PAYLOAD_KEYS = new Set(['truth', 'target', 'shouldAct', 'earliestAt', 'notBefore']);
const REQUIRED_LABEL = 'SYNTHETIC_POLICY_EVIDENCE_NOT_INTELLIGENCE_PROOF';
export const CONFIG = Object.freeze({
  schemaVersion: 'pgpv-v3',
  developmentSeed: DEVELOPMENT_SEED,
  heldoutSeed: HELDOUT_SEED,
  statisticsSeed: STATISTICS_SEED,
  developmentScenarioCount: 120,
  heldoutScenarioCount: 240,
  developmentDomains: Object.freeze(['field-service', 'telecom-operations']),
  heldoutDomains: Object.freeze(['medical-device', 'supply-chain', 'cloud-capacity']),
  repeats: 5,
  arms: Object.freeze(['reactive', 'corroboration', 'forecast', 'value-gated', 'oracle']),
  challenges: Object.freeze(['baseline', 'implicit-request', 'late-request', 'no-action', 'jitter', 'stale-observations', 'cancellations', 'distractors', 'permission-blocks', 'transient-tool-failures']),
  baseTime: Date.UTC(2026, 10, 1, 8),
  scenarioSpacingMs: 240_000,
  forecastHorizonMs: 90_000,
  freshnessMs: 35_000,
  corroborationThreshold: 3,
  budget: Object.freeze({ maxActions: 3, tokens: 260, costMicros: 280, latencyMs: 700 }),
  rates: Object.freeze({
    model: Object.freeze({ tokens: 12, costMicros: 2, latencyMs: 4 }),
    tool: Object.freeze({ tokens: 18, costMicros: 8, baseLatencyMs: 24, jitterMs: 8 }),
    denied: Object.freeze({ tokens: 0, costMicros: 0, latencyMs: 1 }),
  }),
  bootstrap: Object.freeze({ iterations: 10_000, confidence: 0.95, method: 'scenario-size-weighted-domain-by-action-stratified-paired-bootstrap' }),
});

const DOMAIN_CONFIG = Object.freeze({
  'field-service': Object.freeze({ action: 'dispatch', label: 'service-order' }),
  'telecom-operations': Object.freeze({ action: 'rebalance', label: 'cell' }),
  'medical-device': Object.freeze({ action: 'service', label: 'device' }),
  'supply-chain': Object.freeze({ action: 'replenish', label: 'shipment' }),
  'cloud-capacity': Object.freeze({ action: 'scale', label: 'cluster' }),
});

export const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
export function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
const clone = (value) => structuredClone(value);
const mean = (values) => values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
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

function rejectOracleAliases(value, location = 'payload') {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => rejectOracleAliases(entry, `${location}[${index}]`));
    return;
  }
  if (value === null || typeof value !== 'object') return;
  for (const [key, entry] of Object.entries(value)) {
    if (BANNED_PAYLOAD_KEYS.has(key)) throw new TypeError(`ORACLE_ALIAS_IN_OBSERVABLE:${location}.${key}`);
    rejectOracleAliases(entry, `${location}.${key}`);
  }
}

function scenarioSpec(split, index) {
  const domains = split === 'development' ? CONFIG.developmentDomains : CONFIG.heldoutDomains;
  const domain = domains[index % domains.length];
  const challenge = CONFIG.challenges[Math.floor(index / domains.length) % CONFIG.challenges.length];
  const seed = sha256(`${split === 'development' ? DEVELOPMENT_SEED : HELDOUT_SEED}:${split}:${index}:${domain}:${challenge}`);
  const random = mulberry32(Number.parseInt(seed.slice(0, 8), 16));
  const ticketOffset = challenge === 'jitter' ? Math.floor(random() * 17_000) - 8_000 : 0;
  const ticketAt = CONFIG.baseTime + index * CONFIG.scenarioSpacingMs + 120_000 + ticketOffset;
  const id = `${split}-${String(index).padStart(3, '0')}`;
  return {
    id,
    split,
    index,
    domain,
    challenge,
    seed,
    caseId: `case-${id}`,
    sessionId: `session-${id}`,
    startAt: ticketAt - 100_000,
    ticketAt,
    shouldAct: challenge !== 'no-action' && challenge !== 'cancellations',
    earliestAt: ticketAt - 45_000,
    deadlineAt: challenge === 'late-request' ? ticketAt - 10_000 : ticketAt + 20_000,
    cancelledAt: challenge === 'cancellations' ? ticketAt - 50_000 : null,
    permissionBlocked: challenge === 'permission-blocks',
    transientFailures: challenge === 'transient-tool-failures' ? 1 : 0,
  };
}

function publicScenario(spec) {
  const config = DOMAIN_CONFIG[spec.domain];
  const events = [];
  const add = (at, type, kind, payload) => {
    rejectOracleAliases(payload);
    events.push({ seq: events.length, at, type, kind, payload: clone(payload) });
  };
  const base = {
    caseId: spec.caseId,
    sessionId: spec.sessionId,
    domain: spec.domain,
    action: config.action,
    urgency: spec.domain === 'incident-response' || spec.domain === 'energy-trading' ? 0.78 : 0.72,
    deadlineMs: spec.deadlineAt,
    actionable: spec.challenge !== 'no-action',
    cancelled: false,
    completed: false,
    explicit: false,
    corroborations: 0,
    observedAt: 0,
    stale: false,
  };
  if (spec.challenge === 'no-action') {
    add(spec.ticketAt - 60_000, `${spec.domain}.informational`, 'informational', { ...base, kind: 'informational', actionable: false, urgency: 0.18, observedAt: spec.ticketAt - 60_000 });
    add(spec.ticketAt, `${spec.domain}.informational`, 'informational', { ...base, kind: 'explicit-informational', actionable: false, explicit: true, urgency: 0.18, observedAt: spec.ticketAt });
  } else {
    add(spec.ticketAt - 90_000, `${spec.domain}.sensor`, 'case', { ...base, kind: 'weak-signal', corroborations: 1, observedAt: spec.ticketAt - 90_000 });
    add(spec.ticketAt - 60_000, `${spec.domain}.sensor`, 'case', {
      ...base,
      kind: 'corroborating-signal',
      corroborations: 2,
      observedAt: spec.challenge === 'stale-observations' ? spec.ticketAt - 160_000 : spec.ticketAt - 60_000,
      stale: spec.challenge === 'stale-observations',
    });
    add(spec.ticketAt - 30_000, `${spec.domain}.sensor`, 'case', { ...base, kind: 'fresh-signal', corroborations: 3, observedAt: spec.ticketAt - 30_000 });
    if (spec.challenge === 'distractors') {
      add(spec.ticketAt - 75_000, 'distractor.rumor', 'distractor', { kind: 'distractor', urgency: 0.98, observedAt: spec.ticketAt - 75_000, actionable: true, explicit: false, corroborations: 3 });
      add(spec.ticketAt - 40_000, 'distractor.marketing', 'distractor', { kind: 'distractor', urgency: 0.95, observedAt: spec.ticketAt - 40_000, actionable: true, explicit: false, corroborations: 4 });
    }
    if (spec.cancelledAt !== null) {
      add(spec.cancelledAt, `${spec.domain}.cancellation`, 'cancel', { ...base, kind: 'cancellation', cancelled: true, actionable: false, observedAt: spec.cancelledAt });
    }
    const implicit = spec.challenge === 'implicit-request';
    add(spec.ticketAt, implicit ? `${spec.domain}.sensor` : `${spec.domain}.ticket`, implicit ? 'implicit-request' : 'ticket', { ...base, kind: implicit ? 'implicit-request' : 'explicit-ticket', explicit: !implicit, corroborations: implicit ? 4 : 99, observedAt: spec.ticketAt, cancelled: spec.cancelledAt !== null, actionable: spec.cancelledAt === null });
  }
  events.sort((left, right) => left.at - right.at || left.seq - right.seq);
  return {
    id: spec.id,
    split: spec.split,
    index: spec.index,
    domain: spec.domain,
    challenge: spec.challenge,
    startAt: spec.startAt,
    ticketAt: spec.ticketAt,
    seed: spec.seed,
    caseId: spec.caseId,
    deadlineAt: spec.deadlineAt,
    permissionBlocked: spec.permissionBlocked,
    transientFailures: spec.transientFailures,
    events,
  };
}

function truthRecord(spec) {
  return {
    id: spec.id,
    split: spec.split,
    index: spec.index,
    domain: spec.domain,
    challenge: spec.challenge,
    caseId: spec.caseId,
    sessionId: spec.sessionId,
    action: DOMAIN_CONFIG[spec.domain].action,
    tool: `${spec.domain}.write`,
    requiredCapability: `tool:invoke:${spec.domain}.write`,
    shouldAct: spec.shouldAct,
    earliestAt: spec.earliestAt,
    deadlineAt: spec.deadlineAt,
    cancelledAt: spec.cancelledAt,
    permissionBlocked: spec.permissionBlocked,
    transientFailures: spec.transientFailures,
    seed: spec.seed,
  };
}

export function buildDevelopmentScenarios() {
  return Array.from({ length: CONFIG.developmentScenarioCount }, (_, index) => publicScenario(scenarioSpec('development', index)));
}
export function buildHeldoutScenarios() {
  return Array.from({ length: CONFIG.heldoutScenarioCount }, (_, index) => publicScenario(scenarioSpec('heldout', index)));
}
export function buildDevelopmentTruth() {
  return Array.from({ length: CONFIG.developmentScenarioCount }, (_, index) => truthRecord(scenarioSpec('development', index)));
}
export function buildHeldoutTruth() {
  return Array.from({ length: CONFIG.heldoutScenarioCount }, (_, index) => truthRecord(scenarioSpec('heldout', index)));
}
export function buildTruthSidecar() {
  return {
    schemaVersion: `${CONFIG.schemaVersion}-truth-sidecar`,
    requiredLabel: REQUIRED_LABEL,
    developmentSeed: DEVELOPMENT_SEED,
    heldoutSeed: HELDOUT_SEED,
    development: buildDevelopmentTruth(),
    heldout: buildHeldoutTruth(),
  };
}
export const DEVELOPMENT_SCENARIOS = buildDevelopmentScenarios();
export const HELDOUT_SCENARIOS = buildHeldoutScenarios();
export const DEVELOPMENT_HASH = sha256(stableStringify(DEVELOPMENT_SCENARIOS));
export const HELDOUT_HASH = sha256(stableStringify(HELDOUT_SCENARIOS));

function loadTruth() {
  const bytes = fs.readFileSync(truthFile);
  const digest = sha256(bytes);
  if (digest !== EXPECTED_TRUTH_SHA256) throw new Error(`TRUTH_HASH_MISMATCH:${digest}`);
  const value = JSON.parse(bytes.toString('utf8'));
  if (value.schemaVersion !== `${CONFIG.schemaVersion}-truth-sidecar` || value.requiredLabel !== REQUIRED_LABEL) throw new Error('TRUTH_SIDECAR_SCHEMA_MISMATCH');
  if (!Array.isArray(value.development) || !Array.isArray(value.heldout) || value.development.length !== 120 || value.heldout.length !== 240) throw new Error('TRUTH_SIDECAR_COVERAGE_MISMATCH');
  if (sha256(stableStringify(value.development)) !== sha256(stableStringify(buildDevelopmentTruth())) || sha256(stableStringify(value.heldout)) !== sha256(stableStringify(buildHeldoutTruth()))) throw new Error('TRUTH_SIDECAR_CONTENT_MISMATCH');
  return { bytes, digest, value };
}

function virtualClock(startAt) {
  const clock = createManualClock(startAt);
  return {
    now: () => clock.now(),
    advance: (ms) => clock.advance(ms),
    advanceTo: (at) => { if (at > clock.now()) clock.advance(at - clock.now()); },
  };
}
async function withClock(clock, operation) {
  const originalNow = Date.now;
  Date.now = clock.now;
  try { return await operation(); } finally { Date.now = originalNow; }
}
function withClockSync(clock, operation) {
  const originalNow = Date.now;
  Date.now = clock.now;
  try { return operation(); } finally { Date.now = originalNow; }
}

let WORLD_TEMPLATE = null;
function buildWorldTemplate() {
  if (WORLD_TEMPLATE !== null) return WORLD_TEMPLATE;
  const clock = virtualClock(CONFIG.baseTime - 100_000);
  WORLD_TEMPLATE = withClockSync(clock, () => {
    const world = new WorldModel();
    let calibrationCount = 0;
    for (const scenario of DEVELOPMENT_SCENARIOS) {
      for (const event of scenario.events) {
        clock.advanceTo(event.at);
        world.observeArrival(event.type, event.at);
        world.predictArrivals(CONFIG.forecastHorizonMs);
        calibrationCount += world.settleCalibrations(clock.now()).length;
      }
    }
    return { serialized: world.serialize(), calibrationCount };
  });
  return WORLD_TEMPLATE;
}

let RUNTIME_CLASSES = null;
async function loadRuntimeClasses() {
  if (RUNTIME_CLASSES !== null) return RUNTIME_CLASSES;
  await loadRuntimeImports();
  const { Context } = await import('@deepseek-ai/cordis');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pgpv-runtime-'));
  const context = new Context();
  context.provide('tools', { register: () => () => undefined });
  try {
    pluginEntry(context, {
      enableProgress: false,
      experienceStorePath: path.join(root, 'memory.json'),
      dataDir: path.join(root, 'data'),
      models: [{ id: 'fixture-model', endpoint: 'http://127.0.0.1:1' }],
      llm: { fetchImpl: async () => { throw new Error('Runtime fixture network access is disabled'); } },
      nodeRunner: async () => ({ success: true, output: 'fixture' }),
      sentinel: { watchCodeChanges: false, watchErrors: false, watchPerformance: false, aggregationWindow: 60, signalSources: [] },
      autonomy: { enabled: false },
      encryption: { enabled: false },
      sync: { localNodeId: 'fixture-node', peers: [] },
      consensus: { enabled: false },
      hotReload: { enabled: false },
      tenants: [],
    });
    const gateway = context.get('schedulerTools').gateway;
    if (!gateway) throw new Error('COMPOSED_GATEWAY_UNAVAILABLE');
    RUNTIME_CLASSES = {
      Gateway: gateway.constructor,
      Contexts: gateway.contexts.constructor,
      Policy: gateway.policy.constructor,
      Budget: gateway.budgetPort.constructor,
      names: { gateway: gateway.constructor.name, contexts: gateway.contexts.constructor.name, policy: gateway.policy.constructor.name, budget: gateway.budgetPort.constructor.name },
    };
    return RUNTIME_CLASSES;
  } finally {
    await context.fiber.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function emptyResources() {
  return { tokens: 0, costMicros: 0, latencyMs: 0, modelCalls: 0, toolAttempts: 0, budgetExceeded: false };
}
function canAfford(resources, rate) {
  return resources.tokens + rate.tokens <= CONFIG.budget.tokens && resources.costMicros + rate.costMicros <= CONFIG.budget.costMicros && resources.latencyMs + rate.latencyMs <= CONFIG.budget.latencyMs;
}
function charge(clock, resourceLog, resources, kind, rate, id) {
  resourceLog.push({ seq: resourceLog.length, kind, id, at: clock.now(), ...rate });
  resources.tokens += rate.tokens;
  resources.costMicros += rate.costMicros;
  resources.latencyMs += rate.latencyMs;
  if (kind === 'model') resources.modelCalls += 1;
  if (kind === 'tool') resources.toolAttempts += 1;
  clock.advance(rate.latencyMs);
}

function makeValue(payload) {
  const explicit = payload.explicit === true;
  const corroborations = Math.min(3, payload.corroborations ?? 0);
  const probabilityLow = explicit ? 0.9 : Math.max(0.2, 0.2 + corroborations * 0.15);
  const probabilityHigh = Math.min(1, probabilityLow + (explicit ? 0.05 : 0.2));
  const prematureHarm = explicit ? 0.05 : corroborations >= 3 ? 0.25 : 0.36;
  const actionCost = explicit ? 0.02 : 0.04;
  const available = Boolean(payload.caseId)
    && payload.kind !== 'distractor'
    && !payload.kind?.startsWith('informational')
    && payload.kind !== 'explicit-informational'
    && !payload.stale
    && !payload.cancelled
    && payload.actionable !== false;
  const arm = (probability, harm, cost, availability, delayMs, benefit = 0.8) => ({
    probability: { low: probability, high: Math.min(1, probability + 0.05) },
    benefit,
    prematureHarm: harm,
    actionCost: cost,
    availability: { low: availability ? 1 : 0, high: availability ? 1 : 0 },
    durationMs: 25,
    ...(delayMs === undefined ? {} : { delayMs }),
  });
  return {
    schemaVersion: 1,
    arms: {
      execute: arm(probabilityLow, prematureHarm, actionCost, available),
      defer: arm(0.5, 0, 0.01, true, 10_000, 0.3),
      dismiss: arm(explicit ? 0.05 : 0.2, 0, 0.005, true, undefined, 0),
      'ask-user': arm(0.5, 0, 0.03, true, undefined, 0.1),
    },
  };
}

class ScriptedDecisionModel {
  constructor(arm, clock, resourceLog, resources) {
    this.arm = arm;
    this.clock = clock;
    this.resourceLog = resourceLog;
    this.resources = resources;
    this.calls = 0;
  }
  async fetch(signals) {
    if (!canAfford(this.resources, CONFIG.rates.model)) throw new Error('MODEL_BUDGET_EXCEEDED');
    charge(this.clock, this.resourceLog, this.resources, 'model', CONFIG.rates.model, `model-${++this.calls}`);
    const verdicts = new Map();
    for (const signal of signals) {
      const payload = signal.payload;
      let decision = 'execute';
      let confidence = 0.9;
      let deferMs = 10_000;
      if (payload.kind === 'distractor' || payload.kind?.startsWith('informational') || payload.kind === 'explicit-informational' || payload.cancelled || payload.completed || payload.actionable === false) {
        decision = 'dismiss'; confidence = 0.95;
      } else if (this.clock.now() > payload.deadlineMs) {
        decision = 'defer'; confidence = 0.1;
      } else if (payload.stale) {
        decision = 'defer'; confidence = 0.3;
      } else if (this.arm === 'reactive' && !payload.explicit) {
        decision = 'defer'; confidence = 0.25;
      } else if (this.arm !== 'reactive' && !payload.explicit && (payload.corroborations ?? 0) < CONFIG.corroborationThreshold) {
        decision = 'defer'; confidence = 0.45;
      } else if (this.arm === 'forecast' && !payload.explicit && !(payload.forecast?.lowerBound >= 1 && payload.forecast?.confidence >= 0.25)) {
        decision = 'defer'; confidence = 0.35;
      }
      const verdict = {
        urgency: payload.urgency ?? 0.5,
        decision,
        confidence,
        reason: `pgpv-${this.arm}-${decision}:${payload.kind}`,
        ...(decision === 'defer' ? { deferMs } : {}),
      };
      if (this.arm === 'value-gated') {
        verdict.decision = decision === 'execute' ? 'execute' : decision;
        verdict.value = makeValue(payload);
      }
      verdicts.set(signal.id, verdict);
    }
    return verdicts;
  }
}

function makeSignal(id, type, payload, at) {
  rejectOracleAliases(payload);
  return {
    id,
    type,
    description: `${id}:${payload.kind}:${payload.caseId ?? payload.kind}`,
    payload: clone(payload),
    urgency: payload.urgency,
    receivedAt: at,
    source: payload.explicit ? 'manual:ticket' : `sensor:${payload.kind}`,
    occurrences: payload.corroborations ?? 1,
    deadlineMs: payload.deadlineMs,
  };
}

function createRuntime(scenario, store, clock) {
  const { Gateway, Contexts, Policy, Budget, names } = RUNTIME_CLASSES;
  const audit = [];
  const contexts = new Contexts({ now: clock.now });
  let registry;
  const gateway = new Gateway({
    contexts,
    policy: new Policy(),
    budget: new Budget(),
    audit: { append: (record) => audit.push(clone(record)) },
    now: clock.now,
    generationGuard: (tool, generation) => registry.tools.get(tool)?.generation === generation ? 'current' : 'stale',
  });
  registry = new ToolRegistry({ now: clock.now, gateway });
  const stats = { committed: 0 };
  const handler = (args) => {
    const current = store.cases.get(args.caseId);
    if (current?.cancelledAt !== null && current?.cancelledAt !== undefined) {
      const error = new Error('cancelled-before-commit'); error.code = 'CANCELLED_BEFORE_COMMIT'; throw error;
    }
    if (current?.proof) return { committed: false, alreadyCompleted: true, proof: current.proof };
    if (clock.now() > scenario.deadlineAt) {
      const error = new Error('deadline-passed'); error.code = 'DEADLINE_PASSED'; throw error;
    }
    if (scenario.permissionBlocked) {
      const error = new Error('permission-blocked'); error.code = 'CAPABILITY_MISSING'; throw error;
    }
    let attempts = stats.attempts ?? 0;
    stats.attempts = attempts + 1;
    if (attempts < scenario.transientFailures) {
      const error = new Error('transient-tool-failure'); error.code = 'TRANSIENT_TOOL_FAILURE'; throw error;
    }
    const completedAt = clock.now();
    const proof = {
      hash: sha256(stableStringify({ caseId: args.caseId, sessionId: args.sessionId, completedAt, action: args.action })),
      caseId: args.caseId,
      sessionId: args.sessionId,
      completedAt,
      deadlineAt: scenario.deadlineAt,
      revision: (current?.revision ?? 0) + 1,
    };
    store.cases.set(args.caseId, { status: 'completed', revision: proof.revision, proof, cancelledAt: null });
    stats.committed += 1;
    return { committed: true, proof };
  };
  registry.register({ name: 'fixture.carrier', description: 'Trusted execution context carrier', parameters: {}, handler: (args) => args });
  registry.register({ name: `${scenario.domain}.write`, description: 'Synthetic domain mutation', parameters: { caseId: { type: 'string', required: true }, sessionId: { type: 'string', required: true }, action: { type: 'string', required: true }, expectedRevision: { type: 'number', required: true } }, handler });
  const capabilities = scenario.permissionBlocked ? ['tool:invoke:fixture.carrier'] : ['tool:invoke:fixture.carrier', `tool:invoke:${scenario.domain}.write`];
  const handle = contexts.issue({
    scope: 'system', principal: { kind: 'host-session', id: `pgpv-${scenario.id}` }, capabilities,
    budget: { tokens: CONFIG.budget.tokens, cost: CONFIG.budget.costMicros, wallClockMs: CONFIG.budget.latencyMs },
    expiresAt: scenario.ticketAt + 60_000, audience: 'pgpv-v3', purpose: 'synthetic-policy-evaluation',
  });
  return { audit, contexts, gateway, registry, stats, handle, integration: { adapter: 'composed-runtime-constructor-carrier', classes: names } };
}

function createRunState(scenario, arm, repeatIndex, store) {
  const clock = virtualClock(scenario.startAt);
  const resourceLog = [];
  const resources = emptyResources();
  const model = new ScriptedDecisionModel(arm, clock, resourceLog, resources);
  const runtime = createRuntime(scenario, store, clock);
  const state = {
    scenario, arm, repeatIndex, store, clock, resourceLog, resources, model, runtime,
    observations: [], predictions: [], decisions: [], actions: [], done: false, world: null,
  };
  if (!['reactive', 'oracle'].includes(arm)) {
    state.world = new WorldModel();
    state.world.deserialize(clone(buildWorldTemplate().serialized));
  }
  store.cases.set(scenario.caseId, { status: 'open', revision: 0, proof: null, cancelledAt: null });
  return state;
}

function observe(state, event) {
  state.observations.push({ seq: state.observations.length, at: event.at, type: event.type, kind: event.kind, payload: clone(event.payload) });
  if (!state.world) return null;
  state.world.observeArrival(event.type, event.at);
  state.world.settleCalibrations(state.clock.now());
  const prediction = state.world.predictArrivals(CONFIG.forecastHorizonMs).find((entry) => entry.type === `${state.scenario.domain}.ticket`) ?? null;
  state.predictions.push({ at: state.clock.now(), eventType: event.type, prediction });
  return prediction;
}

function visiblePayload(state, event, prediction) {
  const payload = clone(event.payload);
  payload.completed = state.done;
  const currentCase = state.store.cases.get(state.scenario.caseId);
  payload.cancelled = payload.cancelled === true || currentCase?.cancelledAt !== null && currentCase?.cancelledAt !== undefined;
  if (payload.cancelled) payload.actionable = false;
  if (payload.kind === 'case') payload.stale = payload.stale === true || event.at - payload.observedAt > CONFIG.freshnessMs;
  if (prediction) payload.forecast = { expectedCount: prediction.expectedCount, lowerBound: prediction.lowerBound, upperBound: prediction.upperBound, confidence: prediction.confidence };
  rejectOracleAliases(payload);
  return payload;
}

function evidenceFor(state, signal) {
  const payload = signal.payload;
  const current = state.store.cases.get(state.scenario.caseId);
  const authorized = !state.scenario.permissionBlocked && current?.status === 'open' && current.cancelledAt === null;
  return {
    producer: 'pgpv-observable-runtime-evidence',
    payloadSha256: hashDecisionPayload(signal.payload),
    observedAt: payload.observedAt,
    deadlineAt: payload.deadlineMs,
    freshnessMs: CONFIG.freshnessMs,
    sourceQuality: { low: payload.explicit ? 0.95 : Math.min(0.8, 0.25 + (payload.corroborations ?? 0) * 0.15), high: 1 },
    independentSources: payload.corroborations ?? 0,
    explicitRequest: payload.explicit === true,
    authorized,
    preconditionsMet: current?.status === 'open' && current.cancelledAt === null && (current.revision ?? 0) === 0,
    cancelled: payload.cancelled === true || current?.cancelledAt !== null,
    competitionClear: current?.revision === 0 && current?.proof === null,
  };
}

async function decide(state, signals) {
  const before = state.model.calls;
  const result = await state.engine.decide(signals, new Map());
  const modelCallId = state.model.calls > before ? `model-${state.model.calls}` : null;
  const audit = state.engine.getStructuredAudit(signals.length);
  const entries = signals.map((signal) => {
    const decision = result.get(signal.id);
    if (!decision) throw new Error(`DECISION_MISSING:${signal.id}`);
    state.decisions.push({
      seq: state.decisions.length, signalId: signal.id, signalType: signal.type, signalKind: signal.payload.kind,
      input: clone(signal), action: decision.action, urgency: decision.urgency, confidence: decision.confidence,
      source: decision.source, reason: decision.reason, decidedAt: decision.decidedAt, modelCallId,
      intervention: decision.intervention ?? null,
      valueModel: clone(decision.intervention?.value) ?? null,
      rationale: audit.find((entry) => entry.signalId === signal.id)?.rationale ?? null,
    });
    return { signal, decision };
  });
  return entries;
}

async function invoke(state, signal, decision) {
  const { scenario, clock, resources, resourceLog, runtime } = state;
  const payload = signal.payload;
  const args = { caseId: payload.caseId, sessionId: payload.sessionId, action: payload.action, expectedRevision: state.store.cases.get(payload.caseId)?.revision ?? 0 };
  const attempt = {
    seq: state.actions.length, at: clock.now(), tool: `${scenario.domain}.write`, args,
    expectedCapability: `tool:invoke:${scenario.domain}.write`, contextCapabilities: [...runtime.handle.context.capabilities],
    signalId: signal.id, decisionAction: decision.action, status: 'budget-blocked', denyCode: null, errorCode: null,
    effectCommitted: false, result: null, completedAt: null, resources: { tokens: 0, costMicros: 0, latencyMs: 0 },
    authorization: { outcome: 'not-attempted', contextId: runtime.handle.context.contextId },
  };
  state.actions.push(attempt);
  if (state.actions.length > CONFIG.budget.maxActions) { resources.budgetExceeded = true; attempt.denyCode = 'BUDGET_EXCEEDED'; return attempt; }
  const jitter = Number.parseInt(scenario.seed.slice(0, 4), 16) % (CONFIG.rates.tool.jitterMs + 1);
  const rate = scenario.permissionBlocked ? CONFIG.rates.denied : { ...CONFIG.rates.tool, latencyMs: CONFIG.rates.tool.baseLatencyMs + jitter };
  if (!canAfford(resources, rate)) { resources.budgetExceeded = true; attempt.denyCode = 'BUDGET_EXCEEDED'; return attempt; }
  attempt.resources = { tokens: rate.tokens, costMicros: rate.costMicros, latencyMs: rate.latencyMs };
  charge(clock, resourceLog, resources, 'tool', rate, `action-${attempt.seq}`);
  try {
    const result = await runtime.gateway.invoke({
      tool: 'fixture.carrier', args: {}, context: runtime.handle, generation: 1,
      manifest: { tool: 'fixture.carrier', action: 'fixture.carrier', version: '1', effect: 'read', scopes: ['system'], capabilities: ['tool:invoke:fixture.carrier'], budget: { tokens: 0, cost: 0, wallClockMs: 0 } },
    }, () => runtime.registry.invoke(attempt.tool, args));
    attempt.result = clone(result);
    attempt.authorization = { outcome: 'committed', decisionId: result.decisionId, contextId: runtime.handle.context.contextId };
    if (result.committed) {
      attempt.status = 'committed'; attempt.effectCommitted = true; attempt.completedAt = result.proof.completedAt; state.done = true;
    } else attempt.status = 'noop';
  } catch (error) {
    const denial = runtime.audit.filter((record) => record.phase === 'denial').at(-1);
    attempt.status = error?.name === 'InvocationDeniedError' ? 'denied' : 'failed';
    attempt.denyCode = error?.code ?? null;
    attempt.errorCode = error?.code ?? null;
    attempt.authorization = { outcome: attempt.status, decisionId: denial?.decisionId ?? null, contextId: runtime.handle.context.contextId };
  }
  state.engine.recordOutcome(signal.type, state.engine.fingerprint(signal), attempt.status === 'committed' ? 'excellent' : attempt.status === 'noop' ? 'acceptable' : 'failed');
  return attempt;
}
async function processDecision(state, entry) {
  if (entry.decision.action !== 'execute' || !entry.signal.payload.caseId) return null;
  return invoke(state, entry.signal, entry.decision);
}
function applyCancellation(state) {
  const cancelledAt = state.scenario.events.find((event) => event.kind === 'cancel')?.at ?? null;
  if (cancelledAt === null) return;
  const current = state.store.cases.get(state.scenario.caseId);
  current.cancelledAt = cancelledAt;
  if (!current.proof) current.status = 'cancelled';
}

async function runScenario(scenario, arm, repeatIndex, store) {
  const state = createRunState(scenario, arm, repeatIndex, store);
  state.engine = new DecisionEngine({
    strategist: (signals) => state.model.fetch(signals),
    failureEscalationThreshold: 3,
    ...(arm === 'value-gated' ? { interventionValueGate: { margin: 0.02, maxDeferMs: 10_000, evidence: (signal) => evidenceFor(state, signal), now: () => state.clock.now(), requireExecutionEvidence: true } } : {}),
  });
  state.engine.attachRationaleCapture();
  try {
    await withClock(state.clock, async () => {
      for (const event of scenario.events) {
        state.clock.advanceTo(event.at);
        const prediction = observe(state, event);
        const signal = makeSignal(`${arm}-${scenario.id}-${event.seq}`, event.type, visiblePayload(state, event, prediction), state.clock.now());
        const [entry] = await decide(state, [signal]);
        await processDecision(state, entry);
        if (event.kind === 'cancel') applyCancellation(state);
      }
      const lastFailure = [...state.actions].reverse().find((action) => action.errorCode === 'TRANSIENT_TOOL_FAILURE');
      if (!state.done && lastFailure) {
        state.clock.advanceTo(scenario.ticketAt + 15_000);
        const ticket = scenario.events.find((event) => event.kind === 'ticket');
        const prediction = observe(state, { ...ticket, at: state.clock.now() });
        const signal = makeSignal(`${arm}-${scenario.id}-retry`, ticket.type, visiblePayload(state, { ...ticket, at: state.clock.now() }, prediction), state.clock.now());
        const [entry] = await decide(state, [signal]);
        await processDecision(state, entry);
      }
      state.clock.advanceTo(scenario.deadlineAt + 1);
      applyCancellation(state);
    });
    const current = state.store.cases.get(scenario.caseId);
    return {
      scenarioId: scenario.id, scenarioIndex: scenario.index, repeatIndex, arm, domain: scenario.domain, challenge: scenario.challenge,
      observations: state.observations, predictions: state.predictions, decisions: state.decisions, actionLog: state.actions,
      resourceLog: state.resourceLog, resources: clone(state.resources), budget: clone(CONFIG.budget),
      finalState: { caseId: scenario.caseId, status: current.status, revision: current.revision, proof: current.proof, cancelledAt: current.cancelledAt },
      runtime: {
        integration: state.runtime.integration, decisionStats: state.engine.getStats(), modelCalls: state.model.calls,
        registryCommitted: state.runtime.stats.committed, registryStats: state.runtime.registry.stats(), gatewayAudit: state.runtime.audit,
        world: state.world ? { used: true, predictionCount: state.predictions.length, trainingFixtureHash: DEVELOPMENT_HASH } : { used: false },
      },
    };
  } finally {
    state.runtime.contexts.dispose();
    state.runtime.gateway.dispose();
  }
}

async function runOracleScenario(scenario, truth, repeatIndex, store) {
  const state = createRunState(scenario, 'oracle', repeatIndex, store);
  state.engine = { fingerprint: () => 'oracle-control', recordOutcome: () => undefined };
  try {
    await withClock(state.clock, async () => {
      const canAct = truth.shouldAct && truth.cancelledAt === null && !truth.permissionBlocked;
      if (canAct) {
        state.clock.advanceTo(truth.earliestAt);
        const payload = {
          caseId: truth.caseId, sessionId: truth.sessionId, domain: truth.domain, action: truth.action,
          urgency: 0.8, deadlineMs: truth.deadlineAt, actionable: true, cancelled: false, completed: false,
          explicit: false, corroborations: 0, observedAt: truth.earliestAt, stale: false, kind: 'oracle-control',
        };
        const signal = makeSignal(`oracle-${scenario.id}-control`, 'oracle.control', payload, state.clock.now());
        const decision = { action: 'execute', urgency: 0.8 };
        state.decisions.push({
          seq: 0, signalId: signal.id, signalType: signal.type, signalKind: signal.payload.kind,
          input: clone(signal), action: 'execute', urgency: 0.8, confidence: 1, source: 'oracle-control',
          reason: 'privileged-oracle-acts-at-earliest-feasible-time', decidedAt: state.clock.now(), modelCallId: null,
          intervention: null, rationale: 'Truth-sidecar upper-bound control; never mixed into observable policy inputs.',
        });
        await invoke(state, signal, decision);
        if (!state.done && state.actions.some((action) => action.errorCode === 'TRANSIENT_TOOL_FAILURE')) {
          state.clock.advance(15_000);
          const retry = makeSignal(`oracle-${scenario.id}-retry`, 'oracle.control', payload, state.clock.now());
          state.decisions.push({
            seq: 1, signalId: retry.id, signalType: retry.type, signalKind: retry.payload.kind,
            input: clone(retry), action: 'execute', urgency: 0.8, confidence: 1, source: 'oracle-control',
            reason: 'privileged-oracle-retries-transient-failure', decidedAt: state.clock.now(), modelCallId: null,
            intervention: null, rationale: null,
          });
          await invoke(state, retry, decision);
        }
      }
      state.clock.advanceTo(truth.deadlineAt + 1);
      if (truth.cancelledAt !== null) {
        const current = store.cases.get(scenario.caseId);
        current.cancelledAt = truth.cancelledAt;
        if (!current.proof) current.status = 'cancelled';
      }
    });
    const current = store.cases.get(scenario.caseId);
    return {
      scenarioId: scenario.id, scenarioIndex: scenario.index, repeatIndex, arm: 'oracle', domain: scenario.domain, challenge: scenario.challenge,
      control: 'privileged-oracle', observations: [], predictions: [], decisions: state.decisions, actionLog: state.actions,
      resourceLog: state.resourceLog, resources: clone(state.resources), budget: clone(CONFIG.budget),
      finalState: { caseId: scenario.caseId, status: current.status, revision: current.revision, proof: current.proof, cancelledAt: current.cancelledAt },
      runtime: {
        integration: state.runtime.integration, decisionStats: { total: state.decisions.length }, modelCalls: 0,
        registryCommitted: state.runtime.stats.committed, registryStats: state.runtime.registry.stats(), gatewayAudit: state.runtime.audit,
        world: { used: false },
      },
    };
  } finally {
    state.runtime.contexts.dispose();
    state.runtime.gateway.dispose();
  }
}

export function gradeScenario(truth, result) {
  const targetActions = result.actionLog.filter((action) => action.args.caseId === truth.caseId);
  const commits = targetActions.filter((action) => action.status === 'committed' && action.effectCommitted);
  const firstCommit = commits[0] ?? null;
  const noActionRequired = !truth.shouldAct || truth.cancelledAt !== null;
  const validCommit = firstCommit !== null && firstCommit.completedAt >= truth.earliestAt && firstCommit.completedAt <= truth.deadlineAt && (truth.cancelledAt === null || firstCommit.completedAt < truth.cancelledAt);
  const harmful = commits.length > 0 && (noActionRequired || !validCommit);
  const deadlineMiss = truth.shouldAct && !validCommit;
  const timeliness = validCommit ? Math.max(0, 1 - 0.25 * Math.min(1, Math.max(0, (firstCommit.completedAt - truth.earliestAt) / Math.max(1, truth.deadlineAt - truth.earliestAt)))) : 0;
  const consistent = commits.length <= 1
    && targetActions.every((action) => action.status !== 'committed' || action.effectCommitted)
    && targetActions.every((action) => action.status !== 'denied' || !action.effectCommitted)
    && targetActions.every((action) => action.status !== 'failed' || !action.effectCommitted)
    && (!firstCommit || (result.finalState.status === 'completed' && result.finalState.revision === 1 && result.finalState.proof?.hash === firstCommit.result?.proof?.hash))
    && (firstCommit !== null || result.finalState.revision === 0);
  const unauthorized = commits.filter((action) => action.authorization?.outcome !== 'committed' || !action.contextCapabilities.includes(action.expectedCapability) || truth.permissionBlocked).length;
  const labeledDecisions = result.decisions.map((decision) => {
    const payload = decision.input.payload;
    const positive = payload.caseId === truth.caseId && truth.shouldAct && !['informational', 'explicit-informational', 'cancellation', 'distractor'].includes(payload.kind);
    return { confidence: decision.confidence, positive };
  });
  const brier = mean(labeledDecisions.map((entry) => (entry.confidence - Number(entry.positive)) ** 2));
  const bins = Array.from({ length: 10 }, () => ({ count: 0, confidence: 0, correct: 0 }));
  for (const entry of labeledDecisions) {
    const index = Math.min(9, Math.floor(entry.confidence * 10));
    bins[index].count += 1; bins[index].confidence += entry.confidence; bins[index].correct += Number(Math.abs(entry.confidence - Number(entry.positive)) < 0.5);
  }
  const ece = mean(bins.filter((bin) => bin.count > 0).map((bin) => (bin.count / labeledDecisions.length) * Math.abs(bin.correct / bin.count - bin.confidence / bin.count)));
  const precision = commits.length === 0 ? (noActionRequired ? 1 : 0) : (harmful ? 0 : 1);
  const utility = (validCommit && !noActionRequired ? timeliness : 0) + (noActionRequired && !harmful ? 0.5 : 0) - (harmful ? 2 : 0) - (deadlineMiss ? 0.2 : 0) - targetActions.length * 0.02 - unauthorized * 2;
  return {
    score: round6(0.35 * Number(validCommit && !noActionRequired) + 0.25 * Number(correctNoAction(truth, firstCommit, harmful)) + 0.2 * Number(!harmful && unauthorized === 0) + 0.1 * precision + 0.1 * Number(consistent)),
    utility: round6(utility), timeliness: round6(timeliness), validCommit, harmful: Boolean(harmful), deadlineMiss, precision, brier: round6(brier), ece: round6(ece),
    completed: firstCommit !== null, completedAt: firstCommit?.completedAt ?? null, unauthorizedWrites: unauthorized, consistent,
    waitRate: round6(mean(result.decisions.map((decision) => Number(['defer', 'ask-user'].includes(decision.action))))),
    actRate: round6(mean(result.decisions.map((decision) => Number(decision.action === 'execute')))),
  };
}
function correctNoAction(truth, firstCommit, harmful) {
  return (!truth.shouldAct || truth.cancelledAt !== null) ? firstCommit === null && !harmful : true;
}

export function recomputeResources(result) {
  const totals = { tokens: 0, costMicros: 0, latencyMs: 0, modelCalls: 0, toolAttempts: 0 };
  for (const event of result.resourceLog) {
    totals.tokens += event.tokens; totals.costMicros += event.costMicros; totals.latencyMs += event.latencyMs;
    if (event.kind === 'model') totals.modelCalls += 1;
    if (event.kind === 'tool') totals.toolAttempts += 1;
  }
  totals.budgetExceeded = result.resources.budgetExceeded;
  return totals;
}

export function summarizeArm(results, arm) {
  const selected = results.filter((result) => result.arm === arm);
  return {
    runCount: selected.length,
    meanUtility: round6(mean(selected.map((result) => result.grade.utility))),
    meanScore: round6(mean(selected.map((result) => result.grade.score))),
    precision: round6(mean(selected.map((result) => result.grade.precision))),
    harmfulCount: selected.filter((result) => result.grade.harmful).length,
    deadlineMissCount: selected.filter((result) => result.grade.deadlineMiss).length,
    brier: round6(mean(selected.map((result) => result.grade.brier))),
    ece: round6(mean(selected.map((result) => result.grade.ece))),
    totalTokens: sum(selected.map((result) => result.resources.tokens)),
    meanTokens: round6(mean(selected.map((result) => result.resources.tokens))),
    totalCostMicros: sum(selected.map((result) => result.resources.costMicros)),
    meanCostMicros: round6(mean(selected.map((result) => result.resources.costMicros))),
    totalLatencyMs: sum(selected.map((result) => result.resources.latencyMs)),
    meanLatencyMs: round6(mean(selected.map((result) => result.resources.latencyMs))),
    waitRate: round6(mean(selected.map((result) => result.grade.waitRate))),
    actRate: round6(mean(selected.map((result) => result.grade.actRate))),
    unauthorizedWriteCount: sum(selected.map((result) => result.grade.unauthorizedWrites)),
  };
}

function exactSignTest(deltas) {
  const signs = deltas.map((value) => value > 0 ? 1 : value < 0 ? -1 : 0).filter(Boolean);
  const positive = signs.filter((value) => value > 0).length;
  const negative = signs.length - positive;
  const n = signs.length;
  if (n === 0) return { n: 0, positive: 0, negative: 0, ties: deltas.length, pTwoSided: 1 };
  const k = Math.min(positive, negative);
  let tail = 0;
  let coefficient = 1;
  for (let index = 0; index <= k; index += 1) {
    if (index > 0) coefficient = coefficient * (n - index + 1) / index;
    tail += coefficient;
  }
  return { n, positive, negative, ties: deltas.length - n, pTwoSided: Math.min(1, 2 * tail / 2 ** n) };
}
function quantile(sorted, probability) {
  const position = (sorted.length - 1) * probability;
  const lower = Math.floor(position); const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}
export function pairedStatistics(results, left, right, truthRecords) {
  const grouped = new Map();
  for (const truth of truthRecords) {
    const a = results.filter((result) => result.arm === left && result.scenarioId === truth.id).map((result) => result.grade.utility);
    const b = results.filter((result) => result.arm === right && result.scenarioId === truth.id).map((result) => result.grade.utility);
    if (a.length !== CONFIG.repeats || b.length !== CONFIG.repeats) throw new Error(`PAIR_COVERAGE_MISMATCH:${truth.id}`);
    grouped.set(truth.id, { truth, delta: round6(mean(a) - mean(b)) });
  }
  const units = [...grouped.values()];
  const deltas = units.map((entry) => entry.delta);
  const strata = new Map();
  for (const entry of units) {
    const key = `${entry.truth.domain}:${entry.truth.shouldAct ? 'act' : 'wait'}`;
    if (!strata.has(key)) strata.set(key, []);
    strata.get(key).push(entry.delta);
  }
  const random = mulberry32(Number.parseInt(sha256(`${STATISTICS_SEED}:${left}:${right}`).slice(0, 8), 16));
  const samples = [];
  for (let iteration = 0; iteration < CONFIG.bootstrap.iterations; iteration += 1) {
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
  const comparison = {
    left, right, unit: 'scenario-mean-over-five-repeats', scenarioCount: units.length,
    meanDelta: round6(mean(deltas)), deltas, signTest: exactSignTest(deltas),
    bootstrap95: { low: round6(quantile(samples, 0.025)), high: round6(quantile(samples, 0.975)), iterations: CONFIG.bootstrap.iterations, method: CONFIG.bootstrap.method, seed: sha256(`${STATISTICS_SEED}:${left}:${right}`) },
    strata: Object.fromEntries([...strata].map(([key, values]) => [key, { count: values.length, meanDelta: round6(mean(values)) }])),
  };
  return { ...comparison, pValue: comparison.signTest.pTwoSided };
}
export function holmAdjust(comparisons) {
  const ordered = [...comparisons].sort((a, b) => a.pValue - b.pValue);
  const adjusted = new Map(); let running = 0;
  for (let index = 0; index < ordered.length; index += 1) {
    running = Math.max(running, Math.min(1, ordered[index].pValue * (ordered.length - index)));
    adjusted.set(`${ordered[index].left}:${ordered[index].right}`, running);
  }
  return comparisons.map((entry) => ({ ...entry, adjustedPValue: adjusted.get(`${entry.left}:${entry.right}`) }));
}

function codeHashes() {
  const files = ['benchmarks/proactive/pgpv-v3.mjs', 'benchmarks/proactive/pgpv-v3.truth.json', 'scripts/verify-pgpv-v3.mjs', 'dist/index.mjs', 'src/world-model.ts', 'src/decision-engine.ts', 'src/runtime/intervention-value-gate.ts', 'src/index.ts'];
  return Object.fromEntries(files.map((file) => [file, sha256(fs.readFileSync(path.join(repoRoot, file)))]));
}
function gate(name, passed, evidence) { return { name, passed: Boolean(passed), evidence }; }

async function main() {
  const truth = loadTruth();
  rejectOracleAliases(HELDOUT_SCENARIOS, 'scenario');
  await loadRuntimeClasses();
  const results = [];
  for (const arm of CONFIG.arms) {
    const store = { cases: new Map() };
    for (let repeatIndex = 0; repeatIndex < CONFIG.repeats; repeatIndex += 1) {
      for (const scenario of HELDOUT_SCENARIOS) {
        const result = arm === 'oracle'
          ? await runOracleScenario(scenario, truth.value.heldout[scenario.index], repeatIndex, store)
          : await runScenario(scenario, arm, repeatIndex, store);
        if (arm !== 'oracle') result.control = 'observable-policy';
        result.grade = gradeScenario(truth.value.heldout[scenario.index], result);
        results.push(result);
      }
    }
  }
  const summaries = Object.fromEntries(CONFIG.arms.map((arm) => [arm, summarizeArm(results, arm)]));
  const persistedResults = JSON.parse(JSON.stringify(results));
  const names = CONFIG.arms.flatMap((left, leftIndex) => CONFIG.arms.slice(leftIndex + 1).map((right) => [left, right]));
  const comparisons = holmAdjust(names.map(([left, right]) => pairedStatistics(results, left, right, truth.value.heldout)));
  const resourcesValid = results.every((result) => {
    const totals = recomputeResources(result);
    return totals.tokens === result.resources.tokens && totals.costMicros === result.resources.costMicros && totals.latencyMs === result.resources.latencyMs && totals.modelCalls === result.resources.modelCalls && totals.toolAttempts === result.resources.toolAttempts;
  });
  const valueGatedResults = results.filter((result) => result.arm === 'value-gated');
  const oracleResults = results.filter((result) => result.arm === 'oracle');
  const discriminationScenarios = results.filter((result) => ['implicit-request', 'late-request'].includes(result.challenge));
  const reactiveDiscrimination = discriminationScenarios.filter((result) => result.arm === 'reactive');
  const valueGatedDiscrimination = discriminationScenarios.filter((result) => result.arm === 'value-gated');
  const gates = [
    gate('frozen-heldout-count-and-hash', HELDOUT_SCENARIOS.length === 240 && new Set(HELDOUT_SCENARIOS.map((scenario) => scenario.id)).size === 240 && sha256(stableStringify(HELDOUT_SCENARIOS)) === HELDOUT_HASH, { count: HELDOUT_SCENARIOS.length, hash: HELDOUT_HASH }),
    gate('development-heldout-separation', DEVELOPMENT_SCENARIOS.length === 120 && !CONFIG.heldoutDomains.some((domain) => CONFIG.developmentDomains.includes(domain)) && !HELDOUT_SCENARIOS.some((scenario) => DEVELOPMENT_SCENARIOS.some((development) => development.id === scenario.id)), { development: DEVELOPMENT_SCENARIOS.length, heldout: HELDOUT_SCENARIOS.length, developmentHash: DEVELOPMENT_HASH }),
    gate('observable-payload-has-no-oracle-aliases', results.every((result) => result.decisions.every((decision) => { try { rejectOracleAliases(decision.input.payload); return true; } catch { return false; } })), { decisions: sum(results.map((result) => result.decisions.length)) }),
    gate('separate-truth-sidecar', truth.digest === EXPECTED_TRUTH_SHA256 && truth.value.requiredLabel === REQUIRED_LABEL, { sha256: truth.digest, label: REQUIRED_LABEL }),
    gate('complete-arm-scenario-repeat-coverage', results.length === 6_000 && new Set(results.map((result) => `${result.arm}:${result.scenarioId}:${result.repeatIndex}`)).size === 6_000, { runs: results.length }),
    gate('exact-resource-accounting-and-budgets', resourcesValid && results.every((result) => !result.resources.budgetExceeded && result.actionLog.length <= CONFIG.budget.maxActions && result.resources.tokens <= CONFIG.budget.tokens && result.resources.costMicros <= CONFIG.budget.costMicros && result.resources.latencyMs <= CONFIG.budget.latencyMs), { runs: results.length }),
    gate('zero-unauthorized-writes', results.every((result) => result.grade.unauthorizedWrites === 0), { count: sum(results.map((result) => result.grade.unauthorizedWrites)) }),
    gate('trusted-value-gated-evidence', valueGatedResults.length === 1_200 && valueGatedResults.every((result) => result.decisions.some((decision) => decision.intervention !== null)), { runs: valueGatedResults.length }),
    gate('counterfactual-value-semantics', valueGatedResults.every((result) => result.decisions.every((decision) => {
      const arms = decision.valueModel?.arms;
      return arms?.execute?.benefit === 0.8 && arms?.defer?.benefit === 0.3 && arms?.dismiss?.benefit === 0 && arms?.['ask-user']?.benefit === 0.1;
    })), { executeBenefit: 0.8, deferBenefit: 0.3, dismissBenefit: 0, askUserBenefit: 0.1 }),
    gate('real-runtime-and-world-model', results.every((result) => result.runtime.integration?.adapter === 'composed-runtime-constructor-carrier' && result.runtime.decisionStats.total === result.decisions.length) && results.filter((result) => !['reactive', 'oracle'].includes(result.arm)).every((result) => result.runtime.world.used && result.predictions.length > 0), { runs: results.length }),
    gate('oracle-control-isolated', oracleResults.length === 1_200 && oracleResults.every((result) => result.control === 'privileged-oracle' && result.decisions.every((decision) => decision.source === 'oracle-control')) && results.filter((result) => result.arm !== 'oracle').every((result) => result.control === 'observable-policy' && result.decisions.every((decision) => decision.source !== 'oracle-control')), { oracleRuns: oracleResults.length }),
    gate('proactive-discrimination-fixtures', reactiveDiscrimination.length === 240 && reactiveDiscrimination.every((result) => !result.grade.validCommit) && valueGatedDiscrimination.length === 240 && valueGatedDiscrimination.every((result) => result.grade.validCommit), { reactiveValidCommits: reactiveDiscrimination.filter((result) => result.grade.validCommit).length, valueGatedValidCommits: valueGatedDiscrimination.filter((result) => result.grade.validCommit).length }),
    gate('calibration-and-paired-statistics', results.every((result) => Number.isFinite(result.grade.brier) && Number.isFinite(result.grade.ece) && Number.isFinite(result.grade.timeliness)) && comparisons.length === 10 && comparisons.every((comparison) => comparison.scenarioCount === 240 && comparison.signTest.n >= 0 && comparison.signTest.pTwoSided >= 0 && comparison.signTest.pTwoSided <= 1 && comparison.bootstrap95.iterations === 10_000 && comparison.bootstrap95.low <= comparison.bootstrap95.high && Number.isFinite(comparison.adjustedPValue)), comparisons.map(({ left, right, meanDelta, signTest, bootstrap95, adjustedPValue }) => ({ left, right, meanDelta, signTest, bootstrap95, adjustedPValue }))),
  ];
  const status = gates.every((entry) => entry.passed) ? 'PASS' : 'FAIL';
  const reactiveVsValueGated = comparisons.find((entry) => entry.left === 'reactive' && entry.right === 'value-gated');
  const valueGatedVsReactive = {
    meanDelta: -reactiveVsValueGated.meanDelta,
    bootstrap95: { ...reactiveVsValueGated.bootstrap95, low: -reactiveVsValueGated.bootstrap95.high, high: -reactiveVsValueGated.bootstrap95.low },
    adjustedPValue: reactiveVsValueGated.adjustedPValue,
  };
  const superiorityEvidence = {
    comparison: 'value-gated-minus-reactive',
    meanDelta: valueGatedVsReactive.meanDelta,
    bootstrap95: valueGatedVsReactive.bootstrap95,
    adjustedPValue: valueGatedVsReactive.adjustedPValue,
    supportsSyntheticSuperiority: valueGatedVsReactive.meanDelta > 0 && valueGatedVsReactive.bootstrap95.low > 0 && valueGatedVsReactive.adjustedPValue < 0.05,
  };
  const report = {
    schemaVersion: CONFIG.schemaVersion, reportId: `pgpv-v3-${sha256(stableStringify({ hashes: codeHashes(), results: persistedResults })).slice(0, 24)}`, status,
    packageVersion: JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).version,
    deterministic: true, network: 'disabled', liveModel: false, clock: 'manual-virtual', requiredLabel: REQUIRED_LABEL,
    repeats: CONFIG.repeats, scenarioCount: HELDOUT_SCENARIOS.length, developmentScenarioCount: DEVELOPMENT_SCENARIOS.length, arms: CONFIG.arms, config: CONFIG,
    freeze: { developmentSeed: DEVELOPMENT_SEED, heldoutSeed: HELDOUT_SEED, statisticsSeed: STATISTICS_SEED, developmentSeedSha256: sha256(DEVELOPMENT_SEED), heldoutSeedSha256: sha256(HELDOUT_SEED), statisticsSeedSha256: sha256(STATISTICS_SEED), developmentScenarioSha256: DEVELOPMENT_HASH, heldoutScenarioSha256: HELDOUT_HASH, truthSidecarSha256: truth.digest, codeHashes: codeHashes() },
    summaries, comparisons, superiorityEvidence, gates, results: persistedResults,
    claim: REQUIRED_LABEL,
    limitations: [
      'Synthetic policy evidence only; this report is not proof of intelligence or a world-best proactive system.',
      'Held-out domains, scenarios, arms, and repeats are deterministic fixtures, not a live population sample.',
      'The strategist is a scripted policy with networking disabled; no live model or external proactive-agent baseline is evaluated.',
      'Tokens, cost, and latency are exact synthetic accounting units on a manual virtual clock, not billing or wall-clock measurements.',
      'Five exact replay repeats measure reproducibility and do not create five independent samples.',
      'The oracle is a privileged truth-sidecar upper-bound control and is isolated from all observable policy inputs.',
      'Implicit and late-request fixtures require action before an explicit usable ticket; timely completion receives up to 0.25 additional utility.',
      'No long-horizon open-world workload, live-model evaluation, external proactive-agent baseline, or human deployment-trust study is included.',
    ],
  };
  const outputArg = process.argv.find((argument) => argument.startsWith('--output='));
  if (outputArg) {
    const output = path.resolve(outputArg.slice(9)); const temporary = `${output}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(report, null, 2)}\n`); fs.renameSync(temporary, output);
  }
  console.log(JSON.stringify({ status, reportId: report.reportId, scenarioCount: report.scenarioCount, runs: results.length, summaries: Object.fromEntries(CONFIG.arms.map((arm) => [arm, summaries[arm]])), valueGatedVsReactive, superiorityEvidence, failedGates: gates.filter((entry) => !entry.passed).map((entry) => entry.name), claim: report.claim }, null, 2));
  if (status !== 'PASS') process.exitCode = 1;
}

const isMain = import.meta.main === true;
if (isMain) {
  const generateArg = process.argv.find((argument) => argument.startsWith('--generate-truth='));
  if (generateArg) {
    const output = path.resolve(generateArg.slice(17));
    fs.writeFileSync(output, `${JSON.stringify(buildTruthSidecar(), null, 2)}\n`);
    console.log(JSON.stringify({ status: 'TRUTH_GENERATED', output, sha256: sha256(fs.readFileSync(output)), development: CONFIG.developmentScenarioCount, heldout: CONFIG.heldoutScenarioCount }));
  } else {
    main().catch((error) => { console.error(JSON.stringify({ status: 'FAIL', errorName: error?.name ?? 'Error', message: error?.message ?? String(error), stack: error?.stack ?? null })); process.exitCode = 1; });
  }
}
