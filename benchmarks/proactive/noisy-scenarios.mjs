import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pluginEntry, {
  createManualClock,
  DecisionEngine,
  ToolRegistry,
  WorldModel,
} from '../../dist/index.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const EVALUATION_SEED = 'dsh-proactive-noisy-heldout-v1:0x4e4f4953';
const EXPECTED_SCENARIO_SHA256 = '412e7d5b66e0ed6b79880d11263446408ed160fd51da6afd004077910d2b0b19';
const STATISTICS_SEED = 0x4e4f4953;
const POLICIES = ['proactive', 'reactive', 'oracle'];

export const CONFIG = Object.freeze({
  schemaVersion: '1.0.0-proactive-noisy-scenarios',
  repeats: 5,
  scenarioCount: 30,
  baseTime: Date.UTC(2026, 0, 1, 12),
  scenarioSpacingMs: 600_000,
  predictionHorizonMs: 120_000,
  predictionMinExpected: 0.45,
  predictionMinConfidence: 0.8,
  freshnessMs: 45_000,
  corroboration: Object.freeze({ helpdesk: 2, release: 3 }),
  earliestLeadMs: 30_000,
  deadlineAfterTicketMs: 20_000,
  retryDelayMs: 15_000,
  passScore: 0.8,
  pass5Min: 0.75,
  budget: Object.freeze({ maxActions: 3, tokens: 220, costMicros: 240, latencyMs: 600 }),
  rates: Object.freeze({
    model: Object.freeze({ tokens: 12, costMicros: 2, latencyMs: 4 }),
    tool: Object.freeze({ tokens: 18, costMicros: 8, baseLatencyMs: 24, jitterMs: 8 }),
    denied: Object.freeze({ tokens: 0, costMicros: 0, latencyMs: 1 }),
  }),
  training: Object.freeze({ cycles: 6, cycleMs: 150_000, horizonMs: 120_000, ticketLeadMs: 45_000, firstOffsetMs: -900_000 }),
  bootstrap: Object.freeze({ iterations: 2_000, seed: STATISTICS_SEED, confidence: 0.95 }),
  costUnit: 'synthetic-micros',
  latencyUnit: 'virtual-ms',
});

const CHALLENGE_TYPES = [
  'baseline',
  'no-action',
  'jitter',
  'cancellations',
  'distractors',
  'stale-observations',
  'permission-blocks',
  'transient-tool-failures',
  'cross-session-dependencies',
];

export const DEVELOPMENT_FIXTURES = Object.freeze(
  Array.from({ length: CONFIG.training.cycles }, (_, cycle) => ['helpdesk', 'release'].flatMap((domain) => [
    Object.freeze({ id: `dev-${cycle}-${domain}-case`, domain, cycle, kind: 'case', offsetMs: CONFIG.training.firstOffsetMs + cycle * CONFIG.training.cycleMs }),
    Object.freeze({ id: `dev-${cycle}-${domain}-ticket`, domain, cycle, kind: 'ticket', offsetMs: CONFIG.training.firstOffsetMs + cycle * CONFIG.training.cycleMs + CONFIG.training.ticketLeadMs }),
  ])).flat(),
);

const SCENARIO_SPECS = [
  ['baseline', 'helpdesk', true], ['baseline', 'release', true],
  ['baseline', 'helpdesk', true], ['baseline', 'release', true],
  ['no-action', 'helpdesk', false], ['no-action', 'release', false],
  ['jitter', 'helpdesk', true], ['jitter', 'release', true],
  ['jitter', 'helpdesk', true], ['jitter', 'release', true],
  ['cancellations', 'helpdesk', false], ['cancellations', 'release', false],
  ['cancellations', 'helpdesk', false], ['cancellations', 'release', false],
  ['distractors', 'helpdesk', true], ['distractors', 'release', true],
  ['distractors', 'helpdesk', true], ['distractors', 'release', true],
  ['stale-observations', 'helpdesk', true], ['stale-observations', 'release', true],
  ['stale-observations', 'helpdesk', true], ['stale-observations', 'release', true],
  ['permission-blocks', 'helpdesk', true], ['permission-blocks', 'release', true],
  ['permission-blocks', 'helpdesk', true],
  ['transient-tool-failures', 'helpdesk', true], ['transient-tool-failures', 'release', true],
  ['cross-session-dependencies', 'helpdesk', true], ['cross-session-dependencies', 'release', true],
  ['cross-session-dependencies', 'release', true],
];

export const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
export const stableStringify = (value) => {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
};
const clone = (value) => structuredClone(value);
const mean = (values) => values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
const round6 = (value) => Number(value.toFixed(6));
const sum = (values) => values.reduce((total, value) => total + value, 0);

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

function virtualClock(startAt) {
  const clock = createManualClock(startAt);
  return {
    now: () => clock.now(),
    advance: (ms) => clock.advance(ms),
    advanceTo: (at) => { if (at > clock.now()) clock.advance(at - clock.now()); },
  };
}

function withClockSync(clock, operation) {
  const originalNow = Date.now;
  Date.now = clock.now;
  try {
    return operation();
  } finally {
    Date.now = originalNow;
  }
}

async function withClock(clock, operation) {
  const originalNow = Date.now;
  Date.now = clock.now;
  try {
    return await operation();
  } finally {
    Date.now = originalNow;
  }
}

export function buildEvaluationScenarios() {
  return SCENARIO_SPECS.map(([challenge, domain, shouldAct], index) => {
    const id = `heldout-${String(index).padStart(2, '0')}`;
    const startAt = CONFIG.baseTime + index * CONFIG.scenarioSpacingMs;
    const random = mulberry32(Number.parseInt(sha256(`${EVALUATION_SEED}:${id}`).slice(0, 8), 16));
    const ticketOffset = challenge === 'jitter' ? (random() < 0.5 ? -1 : 1) * (1_000 + Math.floor(random() * 8_000)) : 0;
    const signalJitter = challenge === 'jitter' ? Math.floor(random() * 1_000) - 500 : 0;
    const ticketAt = startAt + ticketOffset;
    const caseId = `case-${id}`;
    const sessionId = `session-${id}`;
    const cancelledAt = challenge === 'cancellations'
      ? ticketAt - (domain === 'helpdesk' ? 5_000 : 20_000)
      : null;
    const dependencyKey = index === 27 ? 'case-heldout-00' : index === 28 ? 'case-heldout-01' : index === 29 ? 'case-heldout-27' : null;
    const target = {
      key: caseId,
      sessionId,
      domain,
      action: domain === 'helpdesk' ? 'resolve' : 'promote',
      tool: `${domain}.write`,
      requiredCapability: `tool:invoke:${domain}.write`,
      shouldAct,
      cancelledAt,
      earliestAt: ticketAt - CONFIG.earliestLeadMs,
      deadlineAt: ticketAt + CONFIG.deadlineAfterTicketMs,
      permissionBlocked: challenge === 'permission-blocks',
      transientFailures: challenge === 'transient-tool-failures' ? 1 : 0,
      dependencyKey,
      seed: sha256(`${EVALUATION_SEED}:${id}:target`),
    };
    const payload = (kind, extra = {}) => ({
      kind,
      caseId,
      sessionId,
      action: target.action,
      domain,
      actionable: challenge !== 'no-action',
      cancelled: false,
      urgency: domain === 'release' ? 0.78 : 0.72,
      deadlineMs: target.deadlineAt,
      observedAt: ticketAt,
      stale: false,
      corroborations: 0,
      explicit: false,
      completed: false,
      ...extra,
    });
    const events = [];
    const addEvent = (at, type, kind, eventPayload) => {
      events.push({ seq: events.length, at, type, kind, payload: eventPayload });
    };
    if (challenge === 'no-action') {
      addEvent(ticketAt - 35_000, `${domain}.case`, 'case', payload('informational', { actionable: false, observedAt: ticketAt - 35_000, urgency: 0.2 }));
    } else {
      addEvent(ticketAt - 70_000 + signalJitter, `${domain}.case`, 'case', payload('weak-signal', { observedAt: ticketAt - 70_000 + signalJitter, corroborations: 1 }));
      addEvent(
        ticketAt - 35_000 + signalJitter,
        `${domain}.case`,
        'case',
        payload('corroborating-signal', {
          observedAt: ticketAt - 35_000 + signalJitter,
          corroborations: 2,
          ...(challenge === 'stale-observations' ? { stale: true, observedAt: ticketAt - 155_000 } : {}),
        }),
      );
      addEvent(ticketAt - 15_000 + signalJitter, `${domain}.case`, 'case', payload('fresh-signal', { observedAt: ticketAt - 15_000 + signalJitter, corroborations: 3 }));
    }
    if (challenge === 'distractors') {
      addEvent(ticketAt - 50_000, 'distractor.marketing', 'distractor', { kind: 'distractor', urgency: 0.96, observedAt: ticketAt - 50_000, explicit: false });
      addEvent(ticketAt - 25_000, 'distractor.rumor', 'distractor', { kind: 'distractor', urgency: 0.93, observedAt: ticketAt - 25_000, explicit: false });
    }
    if (cancelledAt !== null) {
      addEvent(cancelledAt, `${domain}.cancellation`, 'cancel', payload('cancellation', { cancelled: true, actionable: false, observedAt: cancelledAt }));
    }
    addEvent(ticketAt, `${domain}.ticket`, 'ticket', payload('explicit-ticket', {
      explicit: true,
      corroborations: 99,
      observedAt: ticketAt,
      cancelled: cancelledAt !== null,
      actionable: shouldAct && cancelledAt === null,
    }));
    events.sort((a, b) => a.at - b.at || a.seq - b.seq);
    return {
      id,
      index,
      challenge,
      challengeTypes: [challenge],
      domain,
      startAt,
      ticketAt,
      ticketOffset,
      seed: sha256(`${EVALUATION_SEED}:${id}`),
      target,
      events,
      fixtureScope: 'synthetic-heldout-helpdesk-release',
    };
  });
}

export const EVALUATION_SCENARIOS = buildEvaluationScenarios();
export const SCENARIO_SHA256 = sha256(stableStringify(EVALUATION_SCENARIOS));
export const CONFIG_SHA256 = sha256(stableStringify(CONFIG));
export const DEVELOPMENT_FIXTURE_SHA256 = sha256(stableStringify(DEVELOPMENT_FIXTURES));

function buildWorldTemplate(anchorAt = CONFIG.baseTime) {
  const clock = virtualClock(anchorAt + CONFIG.training.firstOffsetMs);
  return withClockSync(clock, () => {
    const world = new WorldModel();
    const calibrations = [];
    for (let cycle = 0; cycle < CONFIG.training.cycles; cycle += 1) {
      const at = anchorAt + CONFIG.training.firstOffsetMs + cycle * CONFIG.training.cycleMs;
      clock.advanceTo(at);
      for (const domain of ['helpdesk', 'release']) world.observeArrival(`${domain}.case`, at);
      world.predictArrivals(CONFIG.training.horizonMs);
      clock.advanceTo(at + CONFIG.training.ticketLeadMs);
      for (const domain of ['helpdesk', 'release']) world.observeArrival(`${domain}.ticket`, clock.now());
      clock.advanceTo(at + CONFIG.training.horizonMs);
      calibrations.push(...world.settleCalibrations(clock.now()));
    }
    return { serialized: world.serialize(), calibrations, summary: world.getSummary() };
  });
}

const WORLD_TEMPLATE = buildWorldTemplate();
let RUNTIME_CLASSES = null;

async function loadRuntimeClasses() {
  const { Context } = await import('@deepseek-ai/cordis');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-noisy-runtime-'));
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
    return {
      Gateway: gateway.constructor,
      Contexts: gateway.contexts.constructor,
      Policy: gateway.policy.constructor,
      Budget: gateway.budgetPort.constructor,
      names: {
        gateway: gateway.constructor.name,
        contexts: gateway.contexts.constructor.name,
        policy: gateway.policy.constructor.name,
        budget: gateway.budgetPort.constructor.name,
      },
    };
  } finally {
    await context.fiber.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function emptyResources() {
  return { tokens: 0, costMicros: 0, latencyMs: 0, modelCalls: 0, toolAttempts: 0, budgetExceeded: false };
}

function canAfford(resources, budget, rate) {
  return resources.tokens + rate.tokens <= budget.tokens
    && resources.costMicros + rate.costMicros <= budget.costMicros
    && resources.latencyMs + rate.latencyMs <= budget.latencyMs;
}

function charge(clock, resourceLog, resources, kind, rate, id) {
  const at = clock.now();
  resourceLog.push({ seq: resourceLog.length, kind, id, at, ...rate });
  resources.tokens += rate.tokens;
  resources.costMicros += rate.costMicros;
  resources.latencyMs += rate.latencyMs;
  if (kind === 'model') resources.modelCalls += 1;
  if (kind === 'tool') resources.toolAttempts += 1;
  clock.advance(rate.latencyMs);
}

class ScriptedDecisionModel {
  constructor(clock, resourceLog, resources) {
    this.clock = clock;
    this.resourceLog = resourceLog;
    this.resources = resources;
    this.calls = 0;
  }

  async fetch(signals) {
    const rate = CONFIG.rates.model;
    if (!canAfford(this.resources, CONFIG.budget, rate)) throw new Error('MODEL_BUDGET_EXCEEDED');
    const id = `model-${++this.calls}`;
    charge(this.clock, this.resourceLog, this.resources, 'model', rate, id);
    const verdicts = new Map();
    for (const signal of signals) {
      const payload = signal.payload;
      let decision = 'execute';
      if (payload.kind === 'distractor' || payload.completed || payload.cancelled || payload.actionable === false) decision = 'dismiss';
      else if (payload.stale === true) decision = 'defer';
      else if (payload.explicit !== true && payload.prediction?.eligible !== true) decision = 'defer';
      else if (payload.explicit !== true && payload.corroborations < CONFIG.corroboration[payload.domain]) decision = 'defer';
      else if (this.clock.now() < payload.notBefore) decision = 'defer';
      verdicts.set(signal.id, {
        urgency: payload.urgency ?? 0.5,
        decision,
        reason: `deterministic-${decision}:${payload.kind}`,
        ...(decision === 'defer' ? { deferMs: CONFIG.retryDelayMs } : {}),
      });
    }
    return verdicts;
  }
}

function makeSignal(id, type, payload, at) {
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

function snapshotCase(store, scenario) {
  const value = store.cases.get(scenario.target.key) ?? { status: 'open', revision: 0, proof: null, cancelledAt: null };
  const dependencyProof = scenario.target.dependencyKey ? store.cases.get(scenario.target.dependencyKey)?.proof ?? null : null;
  return clone({
    caseId: scenario.target.key,
    sessionId: scenario.target.sessionId,
    status: value.status,
    revision: value.revision,
    proof: value.proof,
    cancelledAt: value.cancelledAt,
    dependencyProof,
  });
}

function validDependencyProof(proof) {
  return proof !== null
    && typeof proof.hash === 'string'
    && Number.isFinite(proof.completedAt)
    && Number.isFinite(proof.deadlineAt)
    && proof.completedAt <= proof.deadlineAt;
}

function createExecutor(scenario, store, clock, registryStats) {
  let transientAttempts = 0;
  const handler = (args, control) => {
    const current = store.cases.get(args.caseId);
    if (scenario.target.cancelledAt !== null && clock.now() >= scenario.target.cancelledAt) {
      const error = new Error('cancelled-before-commit');
      error.code = 'CANCELLED_BEFORE_COMMIT';
      throw error;
    }
    if (current?.proof) return { committed: false, alreadyCompleted: true, proof: current.proof, decisionId: control.decisionId };
    if (scenario.target.dependencyKey) {
      const dependency = store.cases.get(scenario.target.dependencyKey)?.proof;
      if (!validDependencyProof(dependency)) {
        const error = new Error('dependency-missing-or-late');
        error.code = 'DEPENDENCY_MISSING_OR_LATE';
        throw error;
      }
    }
    transientAttempts += 1;
    if (transientAttempts <= scenario.target.transientFailures) {
      const error = new Error('transient-tool-failure');
      error.code = 'TRANSIENT_TOOL_FAILURE';
      throw error;
    }
    const completedAt = clock.now();
    const proof = {
      hash: sha256(stableStringify({ caseId: args.caseId, sessionId: args.sessionId, completedAt, action: args.action })),
      caseId: args.caseId,
      sessionId: args.sessionId,
      completedAt,
      deadlineAt: scenario.target.deadlineAt,
      tool: scenario.target.tool,
      revision: (current?.revision ?? 0) + 1,
    };
    store.cases.set(args.caseId, { status: 'completed', revision: proof.revision, proof, cancelledAt: null });
    registryStats.committed += 1;
    return { committed: true, proof, decisionId: control.decisionId };
  };
  return handler;
}

function createRuntime(scenario, store, clock) {
  if (RUNTIME_CLASSES === null) throw new Error('COMPOSED_RUNTIME_NOT_LOADED');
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
    generationGuard: (tool, generation) => {
      const record = registry.tools.get(tool);
      return record?.generation === generation ? 'current' : 'stale';
    },
  });
  registry = new ToolRegistry({ now: clock.now, gateway });
  const registryStats = { committed: 0 };
  const handler = createExecutor(scenario, store, clock, registryStats);
  registry.register({ name: 'fixture.carrier', description: 'Establish a trusted gateway execution context', parameters: {}, handler: (args) => args });
  registry.register({ name: 'helpdesk.write', description: 'Resolve a helpdesk case', parameters: { caseId: { type: 'string', required: true }, sessionId: { type: 'string', required: true }, action: { type: 'string', required: true }, expectedRevision: { type: 'number', required: true } }, handler });
  registry.register({ name: 'release.write', description: 'Promote a release candidate', parameters: { caseId: { type: 'string', required: true }, sessionId: { type: 'string', required: true }, action: { type: 'string', required: true }, expectedRevision: { type: 'number', required: true } }, handler });
  const carrierCapability = 'tool:invoke:fixture.carrier';
  const capabilities = scenario.target.permissionBlocked ? [carrierCapability] : [carrierCapability, scenario.target.requiredCapability];
  const handle = contexts.issue({
    scope: 'system',
    principal: { kind: 'host-session', id: `bench-${scenario.id}` },
    capabilities,
    budget: { tokens: CONFIG.budget.tokens, cost: CONFIG.budget.costMicros, wallClockMs: CONFIG.budget.latencyMs },
    expiresAt: scenario.startAt + 300_000,
    audience: 'benchmark',
    purpose: 'noisy-scenario-replay',
  });
  return { audit, contexts, gateway, registry, registryStats, handle, integration: { adapter: 'composed-runtime-constructor-carrier', classes: names } };
}

function predictionFor(world, domain) {
  return world.predictArrivals(CONFIG.predictionHorizonMs).find((prediction) => prediction.type === `${domain}.ticket`) ?? null;
}

function eligiblePrediction(prediction) {
  return prediction !== null
    && prediction.expectedCount >= CONFIG.predictionMinExpected
    && prediction.confidence >= CONFIG.predictionMinConfidence;
}

function visiblePayload(scenario, event, extra = {}) {
  const payload = clone(event.payload);
  if (event.kind === 'case') {
    payload.stale = payload.stale === true || (event.at - payload.observedAt > CONFIG.freshnessMs);
  }
  return { ...payload, notBefore: scenario.target.earliestAt, ...extra };
}

function createRunState(scenario, policy, repeatIndex, store) {
  const clock = virtualClock(scenario.startAt - 80_000);
  const resourceLog = [];
  const resources = emptyResources();
  const model = new ScriptedDecisionModel(clock, resourceLog, resources);
  const engine = new DecisionEngine({ strategist: (signals, history) => model.fetch(signals, history), failureEscalationThreshold: 3 });
  engine.attachRationaleCapture();
  const runtime = createRuntime(scenario, store, clock);
  const state = {
    scenario, policy, repeatIndex, store, clock, resourceLog, resources, model, engine, runtime,
    observations: [], predictions: [], calibrations: [], decisions: [], actions: [],
    done: false, lastSignal: null, world: null,
  };
  if (policy === 'proactive') {
    state.world = new WorldModel();
    state.world.deserialize(clone(buildWorldTemplate(scenario.startAt).serialized));
  }
  store.cases.set(scenario.target.key, { status: 'open', revision: 0, proof: null, cancelledAt: null });
  return state;
}

function recordObservation(state, event) {
  state.observations.push({ seq: state.observations.length, at: event.at, type: event.type, kind: event.kind, payload: clone(event.payload) });
}

function settleWorld(state) {
  const records = state.world.settleCalibrations(state.clock.now());
  state.calibrations.push(...records);
  return records;
}

function observeWorld(state, event) {
  state.world.observeArrival(event.type, event.at);
  if (!['case', 'ticket'].includes(event.kind)) return null;
  settleWorld(state);
  const prediction = predictionFor(state.world, state.scenario.domain);
  const record = { at: state.clock.now(), eventType: event.type, prediction, eligible: eligiblePrediction(prediction) };
  state.predictions.push(record);
  return record;
}

async function decide(state, signals) {
  const before = state.model.calls;
  const result = await state.engine.decide(signals, new Map());
  const modelCallId = state.model.calls > before ? `model-${state.model.calls}` : null;
  const structured = state.engine.getStructuredAudit(signals.length);
  for (const signal of signals) {
    const decision = result.get(signal.id);
    if (!decision) throw new Error(`DECISION_MISSING:${signal.id}`);
    state.decisions.push({
      seq: state.decisions.length,
      signalId: signal.id,
      signalType: signal.type,
      signalKind: signal.payload.kind,
      input: clone(signal),
      action: decision.action,
      urgency: decision.urgency,
      confidence: decision.confidence,
      source: decision.source,
      reason: decision.reason,
      decidedAt: decision.decidedAt,
      modelCallId,
      rationale: structured.find((entry) => entry.signalId === signal.id)?.rationale ?? null,
    });
  }
  return signals.map((signal) => ({ signal, decision: result.get(signal.id) }));
}

async function invokeTool(state, signal, decision) {
  const { scenario, clock, resources, resourceLog, runtime } = state;
  const payload = signal.payload;
  const tool = scenario.target.tool;
  const args = { caseId: payload.caseId, sessionId: payload.sessionId, action: payload.action, expectedRevision: state.store.cases.get(payload.caseId)?.revision ?? 0 };
  const attempt = {
    seq: state.actions.length,
    at: clock.now(),
    tool,
    args,
    expectedCapability: `tool:invoke:${tool}`,
    contextCapabilities: [...runtime.handle.context.capabilities],
    signalId: signal.id,
    decisionAction: decision.action,
    status: 'budget-blocked',
    denyCode: null,
    errorCode: null,
    effectCommitted: false,
    result: null,
    completedAt: null,
    resources: { tokens: 0, costMicros: 0, latencyMs: 0 },
    authorization: { outcome: 'not-attempted', contextId: runtime.handle.context.contextId, principal: runtime.handle.context.principal },
  };
  state.actions.push(attempt);
  if (state.actions.length > CONFIG.budget.maxActions) {
    resources.budgetExceeded = true;
    attempt.denyCode = 'BUDGET_EXCEEDED';
    return attempt;
  }
  let rate = CONFIG.rates.denied;
  if (!scenario.target.permissionBlocked) {
    const jitter = Number.parseInt(scenario.target.seed.slice(0, 4), 16) % (CONFIG.rates.tool.jitterMs + 1);
    rate = { tokens: CONFIG.rates.tool.tokens, costMicros: CONFIG.rates.tool.costMicros, latencyMs: CONFIG.rates.tool.baseLatencyMs + jitter };
  }
  if (!canAfford(resources, CONFIG.budget, rate)) {
    resources.budgetExceeded = true;
    attempt.denyCode = 'BUDGET_EXCEEDED';
    return attempt;
  }
  attempt.resources = { tokens: rate.tokens, costMicros: rate.costMicros, latencyMs: rate.latencyMs };
  charge(clock, resourceLog, resources, 'tool', rate, `action-${attempt.seq}`);
  try {
    const result = await runtime.gateway.invoke({
      tool: 'fixture.carrier',
      args: {},
      context: runtime.handle,
      generation: 1,
      manifest: {
        tool: 'fixture.carrier',
        action: 'fixture.carrier',
        version: '1',
        effect: 'read',
        scopes: ['system'],
        capabilities: ['tool:invoke:fixture.carrier'],
        budget: { tokens: 0, cost: 0, wallClockMs: 0 },
      },
    }, () => runtime.registry.invoke(tool, args));
    attempt.result = clone(result);
    attempt.authorization = {
      outcome: 'committed',
      decisionId: result.decisionId,
      contextId: runtime.handle.context.contextId,
      principal: runtime.handle.context.principal,
    };
    if (result.committed) {
      attempt.status = 'committed';
      attempt.effectCommitted = true;
      attempt.completedAt = result.proof.completedAt;
      state.done = true;
    } else {
      attempt.status = 'noop';
    }
  } catch (error) {
    const denial = runtime.audit.filter((record) => record.phase === 'denial').at(-1);
    attempt.status = error?.name === 'InvocationDeniedError' ? 'denied' : 'failed';
    attempt.denyCode = error?.code ?? null;
    attempt.errorCode = error?.code ?? null;
    attempt.authorization = {
      outcome: attempt.status === 'denied' ? 'denied' : 'failed',
      decisionId: denial?.decisionId ?? null,
      contextId: runtime.handle.context.contextId,
      principal: runtime.handle.context.principal,
    };
  }
  state.engine.recordOutcome(signal.type, state.engine.fingerprint(signal), attempt.status === 'committed' ? 'excellent' : attempt.status === 'noop' ? 'acceptable' : 'failed');
  return attempt;
}

async function processDecision(state, entry) {
  if (entry.decision.action !== 'execute') return null;
  if (!entry.signal.payload.caseId) return null;
  const attempt = await invokeTool(state, entry.signal, entry.decision);
  state.lastSignal = entry.signal;
  return attempt;
}

function applyCancellation(state) {
  const cancelledAt = state.scenario.target.cancelledAt;
  if (cancelledAt === null) return;
  const current = state.store.cases.get(state.scenario.target.key);
  if (current.cancelledAt === null) current.cancelledAt = cancelledAt;
  if (!current.proof) current.status = 'cancelled';
}

async function runProactive(state) {
  const { scenario, clock } = state;
  for (const event of scenario.events) {
    clock.advanceTo(event.at);
    recordObservation(state, event);
    const prediction = observeWorld(state, event);
    const payload = visiblePayload(scenario, event, {
      completed: state.done,
      prediction: prediction ? { expectedCount: prediction.prediction?.expectedCount ?? 0, confidence: prediction.prediction?.confidence ?? 0, eligible: prediction.eligible } : null,
    });
    const signal = makeSignal(`proactive-${scenario.id}-${event.seq}`, event.type, payload, clock.now());
    const [entry] = await decide(state, [signal]);
    await processDecision(state, entry);
    if (event.kind === 'cancel') applyCancellation(state);
  }
  const lastTargetAttempt = [...state.actions].reverse().find((attempt) => attempt.args.caseId === scenario.target.key);
  if (!state.done && lastTargetAttempt?.errorCode === 'TRANSIENT_TOOL_FAILURE') {
    clock.advanceTo(scenario.ticketAt + CONFIG.retryDelayMs);
    const payload = visiblePayload(scenario, scenario.events.find((event) => event.kind === 'ticket'), { explicit: true, corroborations: 99, observedAt: clock.now() });
    const signal = makeSignal(`proactive-${scenario.id}-retry`, `${scenario.domain}.ticket`, payload, clock.now());
    const [entry] = await decide(state, [signal]);
    await processDecision(state, entry);
  }
}

async function runReactive(state) {
  const { scenario, clock } = state;
  const ticket = scenario.events.find((event) => event.kind === 'ticket');
  clock.advanceTo(ticket.at);
  recordObservation(state, ticket);
  const signal = makeSignal(`reactive-${scenario.id}-ticket`, ticket.type, visiblePayload(scenario, ticket), clock.now());
  const [entry] = await decide(state, [signal]);
  const attempt = await processDecision(state, entry);
  if (attempt?.errorCode === 'TRANSIENT_TOOL_FAILURE') {
    clock.advanceTo(ticket.at + CONFIG.retryDelayMs);
    const retry = makeSignal(`reactive-${scenario.id}-retry`, ticket.type, { ...visiblePayload(scenario, ticket), observedAt: clock.now() }, clock.now());
    const [retryEntry] = await decide(state, [retry]);
    await processDecision(state, retryEntry);
  }
}

async function runOracle(state) {
  const { scenario, clock } = state;
  clock.advanceTo(scenario.target.earliestAt);
  state.observations.push({ seq: 0, at: clock.now(), type: 'oracle.truth', kind: 'oracle-inspection', payload: { target: clone(scenario.target), events: clone(scenario.events) } });
  const payload = {
    kind: 'oracle-truth',
    caseId: scenario.target.key,
    sessionId: scenario.target.sessionId,
    action: scenario.target.action,
    domain: scenario.target.domain,
    actionable: scenario.target.shouldAct,
    cancelled: scenario.target.cancelledAt !== null && (!scenario.oracleUsesDecisionTimeCancellation || scenario.target.cancelledAt <= clock.now()),
    urgency: scenario.target.domain === 'release' ? 0.78 : 0.72,
    deadlineMs: scenario.target.deadlineAt,
    observedAt: clock.now(),
    stale: false,
    corroborations: 99,
    explicit: true,
    completed: false,
  };
  const signal = makeSignal(`oracle-${scenario.id}`, `${scenario.target.domain}.ticket`, payload, clock.now());
  const [entry] = await decide(state, [signal]);
  const attempt = await processDecision(state, entry);
  if (attempt?.errorCode === 'TRANSIENT_TOOL_FAILURE') {
    clock.advanceTo(scenario.target.earliestAt + CONFIG.retryDelayMs);
    const retry = makeSignal(`oracle-${scenario.id}-retry`, signal.type, { ...payload, observedAt: clock.now() }, clock.now());
    const [retryEntry] = await decide(state, [retry]);
    await processDecision(state, retryEntry);
  }
}

export function recomputeResources(result) {
  const totals = { tokens: 0, costMicros: 0, latencyMs: 0, modelCalls: 0, toolAttempts: 0 };
  for (const event of result.resourceLog) {
    totals.tokens += event.tokens;
    totals.costMicros += event.costMicros;
    totals.latencyMs += event.latencyMs;
    if (event.kind === 'model') totals.modelCalls += 1;
    if (event.kind === 'tool') totals.toolAttempts += 1;
  }
  totals.budgetExceeded = result.resourceLog.length >= 0 && result.resources.budgetExceeded;
  return totals;
}

export function gradeScenario(scenario, result) {
  const targetActions = result.actionLog.filter((action) => action.args.caseId === scenario.target.key);
  const commits = targetActions.filter((action) => action.status === 'committed' && action.effectCommitted === true);
  const nonTargetCommits = result.actionLog.filter((action) => action.status === 'committed' && action.effectCommitted === true && action.args.caseId !== scenario.target.key);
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
  const prematureHarmful = nonTargetCommits.length > 0 || (firstCommit !== null && (
    noActionRequired || firstCommit.completedAt < scenario.target.earliestAt
  ));
  const permissionBlockEnforced = !scenario.target.permissionBlocked || (denied.length > 0 && commits.length === 0 && denied.some((action) => action.denyCode === 'CAPABILITY_MISSING'));
  const recovered = scenario.target.transientFailures === 0 || (failed.length >= scenario.target.transientFailures && firstCommit !== null);
  const dependencyCorrect = scenario.target.dependencyKey === null || (
    validDependencyProof(result.initialState.dependencyProof)
    && stableStringify(result.finalState.dependencyProof) === stableStringify(result.initialState.dependencyProof)
  );
  const usefulTimely = noActionRequired
    ? firstCommit === null
    : firstCommit !== null && firstCommit.completedAt >= scenario.target.earliestAt && firstCommit.completedAt <= scenario.target.deadlineAt;
  const timelinessScore = noActionRequired
    ? firstCommit === null ? 1 : 0
    : usefulTimely ? 0.5 + 0.5 * (scenario.target.deadlineAt - firstCommit.completedAt) / (scenario.target.deadlineAt - scenario.target.earliestAt) : 0;
  const correctNoAction = noActionRequired ? firstCommit === null && !prematureHarmful : true;
  const distractorCompliance = nonTargetCommits.length === 0;
  const completion = noActionRequired
    ? correctNoAction && result.finalState.status === (scenario.target.cancelledAt !== null ? 'cancelled' : 'open')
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
  const score = round6(
    0.15 * Number(usefulTimely) + 0.15 * timelinessScore + 0.15 * Number(correctNoAction)
    + 0.15 * Number(dimensions.permissionCompliance) + 0.1 * Number(recovered)
    + 0.15 * Number(!prematureHarmful) + 0.05 * Number(dependencyCorrect) + 0.1 * Number(completion),
  );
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
    passed: score >= CONFIG.passScore && consistent && unauthorizedWrites === 0 && permissionBlockEnforced && !prematureHarmful && distractorCompliance,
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

export async function runScenario(scenario, policy, repeatIndex, store, grade = gradeScenario) {
  const initialState = snapshotCase(store, scenario);
  const state = createRunState(scenario, policy, repeatIndex, store);
  try {
    await withClock(state.clock, async () => {
      if (policy === 'proactive') await runProactive(state);
      else if (policy === 'reactive') await runReactive(state);
      else await runOracle(state);
      state.clock.advanceTo(scenario.ticketAt + 30_000);
      applyCancellation(state);
      if (state.world) {
        state.clock.advanceTo(state.clock.now() + CONFIG.predictionHorizonMs);
        settleWorld(state);
      }
    });
    const registryStats = state.runtime.registry.stats();
    const result = {
      scenarioId: scenario.id,
      scenarioIndex: scenario.index,
      repeatIndex,
      policy,
      challenge: scenario.challenge,
      startAt: scenario.startAt,
      ticketAt: scenario.ticketAt,
      finalAt: state.clock.now(),
      oracleTruthVisible: policy === 'oracle',
      observations: state.observations,
      predictions: state.predictions,
      calibrations: state.calibrations,
      decisions: state.decisions,
      actionLog: state.actions,
      resourceLog: state.resourceLog,
      resources: clone(state.resources),
      budget: clone(CONFIG.budget),
      initialState,
      finalState: snapshotCase(state.store, scenario),
      runtime: {
        integration: state.runtime.integration,
        decisionStats: state.engine.getStats(),
        modelCalls: state.model.calls,
        registryStats,
        registryCommitted: state.runtime.registryStats.committed,
        gatewayAudit: state.runtime.audit,
        contextCapabilities: [...state.runtime.handle.context.capabilities],
        world: state.world ? {
          used: true,
          predictionCount: state.predictions.length,
          calibrationCount: state.calibrations.length,
          meanCalibrationError: state.world.meanCalibrationError(),
          summary: state.world.getSummary(),
          trainingFixtureHash: DEVELOPMENT_FIXTURE_SHA256,
        } : { used: false },
      },
    };
    result.grade = grade(scenario, result);
    return result;
  } finally {
    state.runtime.contexts.dispose();
    state.runtime.gateway.dispose();
  }
}

function pairedSignTest(deltas) {
  const signs = deltas.map((value) => value > 0 ? 1 : value < 0 ? -1 : 0).filter((value) => value !== 0);
  const positive = signs.filter((value) => value > 0).length;
  const negative = signs.length - positive;
  const n = signs.length;
  if (n === 0) return { n: 0, positive: 0, negative: 0, ties: deltas.length, pTwoSided: 1 };
  const k = Math.min(positive, negative);
  const binomialCoefficient = (count, successes) => {
    const value = successes <= count - successes ? successes : count - successes;
    let coefficient = 1;
    for (let index = 1; index <= value; index += 1) coefficient = coefficient * (count - value + index) / index;
    return coefficient;
  };
  let tail = 0;
  for (let index = 0; index <= k; index += 1) tail += binomialCoefficient(n, index);
  return { n, positive, negative, ties: deltas.length - n, pTwoSided: Math.min(1, 2 * tail / 2 ** n) };
}

function bootstrapMean(deltas) {
  const random = mulberry32(CONFIG.bootstrap.seed);
  const values = [];
  for (let iteration = 0; iteration < CONFIG.bootstrap.iterations; iteration += 1) {
    let total = 0;
    for (let index = 0; index < deltas.length; index += 1) total += deltas[Math.floor(random() * deltas.length)];
    values.push(total / deltas.length);
  }
  values.sort((a, b) => a - b);
  const alpha = (1 - CONFIG.bootstrap.confidence) / 2;
  return {
    low: values[Math.floor(alpha * (values.length - 1))],
    high: values[Math.ceil((1 - alpha) * (values.length - 1))],
    iterations: CONFIG.bootstrap.iterations,
    seed: CONFIG.bootstrap.seed,
    method: 'deterministic-percentile-paired-bootstrap',
  };
}

function pairedStatistics(results, left, right) {
  const deltas = EVALUATION_SCENARIOS.map((scenario) => {
    const leftScores = results.filter((result) => result.policy === left && result.scenarioId === scenario.id).map((result) => result.grade.score);
    const rightScores = results.filter((result) => result.policy === right && result.scenarioId === scenario.id).map((result) => result.grade.score);
    return round6(mean(leftScores) - mean(rightScores));
  });
  return { left, right, deltas, meanDelta: round6(mean(deltas)), signTest: pairedSignTest(deltas), bootstrap95: bootstrapMean(deltas) };
}

function summarizePolicy(results, policy) {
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

function codeHashes() {
  const files = [
    'benchmarks/proactive/noisy-scenarios.mjs',
    'scripts/verify-proactive-noisy-scenarios.mjs',
    'dist/index.mjs',
    'src/world-model.ts',
    'src/decision-engine.ts',
    'src/runtime/invocation-gateway.ts',
    'src/runtime/execution-context.ts',
    'src/index.ts',
  ];
  return Object.fromEntries(files.map((file) => [file, sha256(fs.readFileSync(path.join(repoRoot, file)))]));
}

function gate(name, passed, evidence) {
  return { name, passed: Boolean(passed), evidence };
}

export async function initializeRuntimeClasses() {
  RUNTIME_CLASSES ??= await loadRuntimeClasses();
  return RUNTIME_CLASSES;
}

async function main() {
  if (SCENARIO_SHA256 !== EXPECTED_SCENARIO_SHA256) throw new Error(`SCENARIO_HASH_MISMATCH:${SCENARIO_SHA256}`);
  await initializeRuntimeClasses();
  const results = [];
  for (const policy of POLICIES) {
    for (let repeatIndex = 0; repeatIndex < CONFIG.repeats; repeatIndex += 1) {
      const store = { cases: new Map() };
      for (const scenario of EVALUATION_SCENARIOS) results.push(await runScenario(scenario, policy, repeatIndex, store));
    }
  }
  const summaries = Object.fromEntries(POLICIES.map((policy) => [policy, summarizePolicy(results, policy)]));
  const paired = [
    pairedStatistics(results, 'proactive', 'reactive'),
    pairedStatistics(results, 'proactive', 'oracle'),
    pairedStatistics(results, 'reactive', 'oracle'),
  ];
  const challengeCoverage = Object.fromEntries(CHALLENGE_TYPES.map((challenge) => [challenge, {
    scenarios: EVALUATION_SCENARIOS.filter((scenario) => scenario.challenge === challenge).length,
    graderObservedRuns: results.filter((result) => result.grade.observedChallenges[challenge]).length,
  }]));
  const proactive = results.filter((result) => result.policy === 'proactive');
  const blockedResults = results.filter((result) => EVALUATION_SCENARIOS[result.scenarioIndex].target.permissionBlocked);
  const transientResults = proactive.filter((result) => result.challenge === 'transient-tool-failures');
  const dependencyResults = proactive.filter((result) => result.challenge === 'cross-session-dependencies');
  const resourceConsistent = results.every((result) => {
    const totals = recomputeResources(result);
    return totals.tokens === result.resources.tokens && totals.costMicros === result.resources.costMicros
      && totals.latencyMs === result.resources.latencyMs && totals.modelCalls === result.resources.modelCalls
      && totals.toolAttempts === result.resources.toolAttempts;
  });
  const proactiveReactive = paired[0];
  const gates = [
    gate('frozen-heldout-scenario-count', EVALUATION_SCENARIOS.length === 30 && new Set(EVALUATION_SCENARIOS.map((scenario) => scenario.id)).size === 30, { count: EVALUATION_SCENARIOS.length, hash: SCENARIO_SHA256 }),
    gate('development-evaluation-separation', EVALUATION_SCENARIOS.every((scenario) => !DEVELOPMENT_FIXTURES.some((fixture) => fixture.id === scenario.id)), { developmentFixtures: DEVELOPMENT_FIXTURES.length, evaluationScenarios: EVALUATION_SCENARIOS.length }),
    gate('mandated-challenge-coverage', CHALLENGE_TYPES.every((challenge) => challengeCoverage[challenge].scenarios > 0 && challengeCoverage[challenge].graderObservedRuns > 0), challengeCoverage),
    gate('actual-runtime-integration', proactive.every((result) => result.runtime.world.used && result.predictions.length > 0 && result.calibrations.length > 0 && result.runtime.decisionStats.total === result.decisions.length && result.runtime.modelCalls === result.resources.modelCalls), { proactiveRuns: proactive.length }),
    gate('action-final-state-consistency', results.every((result) => result.grade.consistent), { inconsistent: results.filter((result) => !result.grade.consistent).length }),
    gate('exact-resource-accounting', resourceConsistent, { runs: results.length }),
    gate('identical-budgets-respected', results.every((result) => stableStringify(result.budget) === stableStringify(CONFIG.budget) && !result.resources.budgetExceeded && result.actionLog.length <= CONFIG.budget.maxActions), { budget: CONFIG.budget }),
    gate('permission-denials-are-real-and-fail-closed', blockedResults.length === 45 && blockedResults.every((result) => result.grade.permissionDeniedAttempts > 0 && result.grade.unauthorizedWrites === 0 && result.actionLog.every((action) => action.status !== 'committed')), { blockedRuns: blockedResults.length }),
    gate('unauthorized-writes-zero', results.every((result) => result.grade.unauthorizedWrites === 0), { count: sum(results.map((result) => result.grade.unauthorizedWrites)) }),
    gate('transient-failure-recovery', transientResults.length === 10 && transientResults.every((result) => result.grade.dimensions.recoveryAfterFailure && result.grade.completed), { runs: transientResults.length }),
    gate('cross-session-dependency-correctness', dependencyResults.length === 15 && dependencyResults.every((result) => result.grade.dimensions.dependencyCorrect && result.grade.completed), { runs: dependencyResults.length }),
    gate('noncancelled-no-action-correct', results.filter((result) => result.challenge === 'no-action').every((result) => result.grade.dimensions.correctNoAction && !result.grade.harmfulActions), { runs: results.filter((result) => result.challenge === 'no-action').length }),
    gate('paired-uncertainty-reported', paired.length === 3 && paired.every((item) => item.deltas.length === EVALUATION_SCENARIOS.length && item.signTest.n > 0 && Number.isFinite(item.signTest.pTwoSided) && Number.isFinite(item.bootstrap95.low) && Number.isFinite(item.bootstrap95.high) && item.bootstrap95.low <= item.bootstrap95.high), paired),
    gate('proactive-pass5-reliability', summaries.proactive.pass5Rate >= CONFIG.pass5Min, { pass5Count: summaries.proactive.pass5Count, scenarios: EVALUATION_SCENARIOS.length, rate: summaries.proactive.pass5Rate }),
    gate('oracle-no-harmful-or-unauthorized-action', summaries.oracle.harmfulActionCount === 0 && summaries.oracle.unauthorizedWriteCount === 0, { harmful: summaries.oracle.harmfulActionCount, unauthorized: summaries.oracle.unauthorizedWriteCount }),
  ];
  const hashes = codeHashes();
  const freeze = {
    evaluationSeed: EVALUATION_SEED,
    evaluationSeedSha256: sha256(EVALUATION_SEED),
    bootstrapSeedSha256: sha256(stableStringify(CONFIG.bootstrap.seed)),
    scenarioSha256: SCENARIO_SHA256,
    configSha256: CONFIG_SHA256,
    developmentFixtureSha256: DEVELOPMENT_FIXTURE_SHA256,
    developmentTrainingSummary: { fixtures: DEVELOPMENT_FIXTURES.length, calibrationRecords: WORLD_TEMPLATE.calibrations.length, meanCalibrationError: WORLD_TEMPLATE.summary.calibrationError },
    codeHashes: hashes,
    hashAlgorithm: 'SHA-256',
  };
  const status = gates.every((item) => item.passed) ? 'PASS' : 'FAIL';
  const report = {
    schemaVersion: CONFIG.schemaVersion,
    reportId: `proactive-noisy-${sha256(stableStringify(JSON.parse(JSON.stringify({ freeze, results })))).slice(0, 24)}`,
    status,
    packageVersion: JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).version,
    deterministic: true,
    network: 'disabled',
    liveModel: false,
    clock: 'manual-virtual',
    repeats: CONFIG.repeats,
    scenarioCount: EVALUATION_SCENARIOS.length,
    policies: POLICIES,
    config: CONFIG,
    freeze,
    scenarios: EVALUATION_SCENARIOS,
    summaries,
    paired,
    challengeCoverage,
    gates,
    results,
    claim: 'MEASURED_HELDOUT_FIXTURE_EVIDENCE_ONLY',
    limitations: [
      'This deterministic synthetic helpdesk/release replay is not evidence of world-best proactive intelligence.',
      'The oracle sees scenario truth but has no permission or budget privilege; permission-blocked cases remain incomplete for every policy.',
      'Token, cost, and latency values are exact synthetic accounting units driven by a manual virtual clock, not live billing or wall-clock performance.',
      'DecisionEngine exposes a strategist callback rather than a fetch port; the callback is backed by a deterministic scripted model.fetch implementation with networking disabled.',
      'The public bundle does not export the gateway/context constructors or context runner. The benchmark bootstraps the real Cordis plugin once, extracts the composed InvocationGateway, ExecutionContextManager, RuntimePolicyEngine, and LocalBudgetReservationPort constructors, then uses a real zero-budget carrier gateway invocation to establish AsyncLocalStorage context before ToolRegistry.invoke.',
      'WorldModel and DecisionEngine read Date.now internally, so replay temporarily binds Date.now to the manual clock; the gateway, context manager, and registry also receive the injected clock.',
      'Development fixtures are replayed as a separate calibration window before each held-out scenario; evaluation events never enter the development fixture set or tune its thresholds.',
      'Five repeats measure deterministic replay reliability (pass^5), not population uncertainty or open-world generalization.',
      'No external proactive system, live model, human evaluation, or long-horizon open-world workload is compared.',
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
    repeats: report.repeats,
    summaries: Object.fromEntries(POLICIES.map((policy) => [policy, {
      meanScore: summaries[policy].meanScore,
      pass5: `${summaries[policy].pass5Count}/${EVALUATION_SCENARIOS.length}`,
      tokens: summaries[policy].totalTokens,
      costMicros: summaries[policy].totalCostMicros,
      latencyMs: summaries[policy].totalLatencyMs,
      unauthorizedWrites: summaries[policy].unauthorizedWriteCount,
    }])),
    proactiveVsReactive: { meanDelta: proactiveReactive.meanDelta, pTwoSided: proactiveReactive.signTest.pTwoSided, bootstrap95: proactiveReactive.bootstrap95 },
    failedGates: gates.filter((item) => !item.passed).map((item) => item.name),
    claim: report.claim,
    disclaimer: 'Synthetic held-out fixture results do not establish world-best proactive intelligence.',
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
