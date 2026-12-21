// Run: node --import tsx scripts/verify-intervention-value-gate.mjs
import assert from 'node:assert/strict';
import { DecisionEngine } from '../src/decision-engine.ts';
import {
  evaluateInterventionValue,
  hashDecisionPayload,
  isDecisionEvidence,
  isInterventionValue,
} from '../src/runtime/intervention-value-gate.ts';

let passed = 0;
async function check(label, run) {
  await run();
  passed += 1;
  console.log(`PASS ${label}`);
}

const hash = hashDecisionPayload({});
const arm = (overrides = {}) => ({
  probability: { low: 0.8, high: 0.9 },
  benefit: 1,
  prematureHarm: 0.1,
  actionCost: 0.05,
  availability: { low: 1, high: 1 },
  durationMs: 10,
  ...overrides,
});
const value = (overrides = {}) => ({
  schemaVersion: 1,
  arms: {
    execute: arm(),
    defer: arm({ delayMs: 100, actionCost: 0.2 }),
    dismiss: arm({ actionCost: 0.3 }),
    'ask-user': arm({ actionCost: 0.4 }),
    ...overrides,
  },
});
const evidence = (overrides = {}) => ({
  producer: 'trusted-test', payloadSha256: hash,
  observedAt: 0, freshnessMs: Number.MAX_SAFE_INTEGER,
  authorized: true, preconditionsMet: true, cancelled: false, competitionClear: true,
  ...overrides,
});
const signal = (overrides = {}) => ({
  id: 'sig-value', type: 'value-test', description: 'value gate', payload: {},
  source: 'test', urgency: 0.4, receivedAt: 0, occurrences: 1, ...overrides,
});
const decide = async (engine, input) => (await engine.decide([input], new Map())).get(input.id);

await check('positive robust lower bound selects execute', () => {
  const result = evaluateInterventionValue(value(), { now: 1_000 });
  assert.equal(result.winner, 'execute');
  assert.equal(result.scores.execute, 0.65);
});

await check('payload binding is canonical and rejects non-JSON evidence inputs', () => {
  assert.equal(hashDecisionPayload({ b: 2, a: 1 }), hashDecisionPayload({ a: 1, b: 2 }));
  assert.notEqual(hashDecisionPayload({ a: 1 }), hashDecisionPayload({ a: 2 }));
  const cyclic = {};
  cyclic.self = cyclic;
  assert.throws(() => hashDecisionPayload(cyclic), TypeError);
  assert.throws(() => hashDecisionPayload({ at: new Date(0) }), TypeError);
});

await check('missing trusted execution evidence blocks execute', () => {
  const result = evaluateInterventionValue(value(), { now: 1_000, requireExecutionEvidence: true });
  assert.equal(result.selectable.execute, false);
  assert.deepEqual(result.executionBlockers, ['EVIDENCE_MISSING']);
  assert.notEqual(result.winner, 'execute');
});

await check('authorization preconditions cancellation and competition are hard gates', () => {
  for (const [field, blocked, code] of [
    ['authorized', false, 'NOT_AUTHORIZED'],
    ['preconditionsMet', false, 'PRECONDITIONS_UNVERIFIED'],
    ['cancelled', true, 'CANCELLED'],
    ['cancelled', undefined, 'CANCELLED'],
    ['competitionClear', false, 'COMPETITION_UNVERIFIED'],
  ]) {
    const result = evaluateInterventionValue(value(), {
      now: 1_000,
      requireExecutionEvidence: true,
      payloadSha256: hash,
      evidence: evidence({ [field]: blocked }),
    });
    assert.equal(result.selectable.execute, false);
    assert.ok(result.executionBlockers.includes(code));
  }
  const allowed = evaluateInterventionValue(value(), {
    now: 1_000,
    requireExecutionEvidence: true,
    payloadSha256: hash,
    evidence: evidence(),
  });
  assert.equal(allowed.winner, 'execute');
  assert.deepEqual(allowed.executionBlockers, []);
});

await check('payload mismatch blocks execute even when policy facts are positive', () => {
  const result = evaluateInterventionValue(value(), {
    now: 1_000,
    requireExecutionEvidence: true,
    payloadSha256: hashDecisionPayload({ changed: true }),
    evidence: evidence(),
  });
  assert.equal(result.selectable.execute, false);
  assert.deepEqual(result.executionBlockers, ['PAYLOAD_MISMATCH']);
});

await check('gate rejects invalid clocks payload hashes and values', () => {
  assert.throws(() => evaluateInterventionValue(value(), { now: -1 }), TypeError);
  assert.throws(() => evaluateInterventionValue(value(), { payloadSha256: 'A'.repeat(64) }), TypeError);
  assert.throws(() => evaluateInterventionValue({ schemaVersion: 1 }), TypeError);
});

await check('margin blocks execute without a decisive advantage', () => {
  const input = value({
    execute: arm({ actionCost: 0 }),
    dismiss: arm({ probability: { low: 0.8, high: 0.9 }, actionCost: 0 }),
  });
  const result = evaluateInterventionValue(input, { now: 1_000, margin: 0.02 });
  assert.equal(result.scores.execute, result.scores.dismiss);
  assert.equal(result.winner, 'dismiss');
});

await check('zero and negative execute utility never commit', () => {
  for (const actionCost of [0.7, 0.8]) {
    const result = evaluateInterventionValue(value({ execute: arm({ actionCost }) }), { now: 1_000 });
    assert.notEqual(result.winner, 'execute');
  }
});

await check('defer can win and respects the configured wake cap', () => {
  const input = value({
    execute: arm({ availability: { low: 0, high: 0 } }),
    defer: arm({ delayMs: 5_000, actionCost: 0 }),
  });
  const result = evaluateInterventionValue(input, { now: 1_000, maxDeferMs: 250 });
  assert.equal(result.winner, 'defer');
  assert.equal(result.deferMs, 250);
});

await check('ties resolve deterministically as defer then dismiss then ask-user', () => {
  const tied = value(Object.fromEntries(['execute', 'defer', 'dismiss', 'ask-user'].map((action) => [action, arm({
    probability: { low: 0, high: 0 }, benefit: 0, prematureHarm: 0,
    actionCost: 0, availability: { low: 1, high: 1 },
  })])));
  assert.equal(evaluateInterventionValue(tied, { now: 0 }).winner, 'defer');
  tied.arms.defer.durationMs = 1;
  assert.equal(evaluateInterventionValue(tied, { now: 0, evidence: evidence({ deadlineAt: 0 }) }).winner, 'dismiss');
  tied.arms.dismiss.actionCost = 0.1;
  assert.equal(evaluateInterventionValue(tied, { now: 0, evidence: evidence({ deadlineAt: 0 }) }).winner, 'ask-user');
});

await check('deadline equality is feasible and one millisecond over is not', () => {
  const exact = evaluateInterventionValue(value(), { now: 1_000, evidence: evidence({ deadlineAt: 1_010 }) });
  assert.equal(exact.selectable.execute, true);
  assert.equal(exact.winner, 'execute');
  const late = evaluateInterventionValue(value(), { now: 1_000, evidence: evidence({ deadlineAt: 1_009 }) });
  assert.equal(late.selectable.execute, false);
  assert.notEqual(late.winner, 'execute');
});

await check('freshness equality is usable and stale evidence cannot execute', () => {
  const fresh = evaluateInterventionValue(value(), {
    now: 1_100, evidence: evidence({ observedAt: 1_000, freshnessMs: 100 }),
  });
  assert.equal(fresh.winner, 'execute');
  const stale = evaluateInterventionValue(value(), {
    now: 1_101, evidence: evidence({ observedAt: 1_000, freshnessMs: 100 }),
  });
  assert.equal(stale.selectable.execute, false);
  assert.notEqual(stale.winner, 'execute');
});

await check('execution evidence requires observation time and freshness bound', () => {
  for (const [overrides, code] of [
    [{ observedAt: undefined }, 'OBSERVATION_TIME_MISSING'],
    [{ freshnessMs: undefined }, 'FRESHNESS_BOUND_MISSING'],
    [{ observedAt: 1_001, freshnessMs: 100 }, 'FUTURE_EVIDENCE'],
    [{ observedAt: 899, freshnessMs: 100 }, 'STALE_EVIDENCE'],
  ]) {
    const result = evaluateInterventionValue(value(), {
      now: 1_000, requireExecutionEvidence: true, payloadSha256: hash,
      evidence: evidence(overrides),
    });
    assert.equal(result.selectable.execute, false);
    assert.ok(result.executionBlockers.includes(code));
  }
});

await check('future-dated evidence fails closed', () => {
  const result = evaluateInterventionValue(value(), {
    now: 1_000, evidence: evidence({ observedAt: 1_001, freshnessMs: 100 }),
  });
  assert.equal(result.selectable.execute, false);
  assert.notEqual(result.winner, 'execute');
});

await check('defer never wakes after its verified deadline', () => {
  const input = value({
    execute: arm({ availability: { low: 0, high: 0 } }),
    defer: arm({ delayMs: 10, durationMs: 20, actionCost: 0 }),
  });
  const feasible = evaluateInterventionValue(input, { now: 1_000, evidence: evidence({ deadlineAt: 1_030 }) });
  assert.equal(feasible.winner, 'defer');
  assert.equal(feasible.deferMs, 10);
  const infeasible = evaluateInterventionValue(input, { now: 1_000, evidence: evidence({ deadlineAt: 1_029 }) });
  assert.equal(infeasible.selectable.defer, false);
  assert.notEqual(infeasible.winner, 'defer');
});

await check('value and evidence validators reject malformed or extra fields', () => {
  const valid = value();
  assert.equal(isInterventionValue(valid), true);
  assert.equal(isInterventionValue({ ...valid, extra: true }), false);
  assert.equal(isInterventionValue({ ...valid, arms: { ...valid.arms, execute: { ...valid.arms.execute, probability: { low: 0.9, high: 0.1 } } } }), false);
  assert.equal(isInterventionValue({ ...valid, arms: { ...valid.arms, execute: { ...valid.arms.execute, benefit: Number.NaN } } }), false);
  assert.equal(isDecisionEvidence(evidence()), true);
  assert.equal(isDecisionEvidence(evidence({ payloadSha256: 'A'.repeat(64) })), false);
  assert.equal(isDecisionEvidence(evidence({ observedAt: -1 })), false);
  assert.equal(isDecisionEvidence(evidence({ independentSources: 1.5 })), false);
  assert.equal(isDecisionEvidence({ ...evidence(), permission: true }), false);
});

await check('audit snapshots do not alias caller-owned evidence', () => {
  const input = value();
  const trusted = evidence({ sourceQuality: { low: 0.5, high: 0.8 } });
  const result = evaluateInterventionValue(input, { now: 0, evidence: trusted });
  input.arms.execute.probability.low = 0;
  trusted.sourceQuality.low = 0;
  assert.equal(result.value.arms.execute.probability.low, 0.8);
  assert.equal(result.evidence.sourceQuality.low, 0.5);
});

await check('engine uses gate probability and does not apply burst uplift', async () => {
  const engine = new DecisionEngine({
    strategist: async () => new Map([['sig-value', { urgency: 0.4, decision: 'execute', value: value() }]]),
    interventionValueGate: { now: () => 1_000, evidence: () => evidence() },
  });
  const result = await decide(engine, signal({ occurrences: 20 }));
  assert.equal(result.action, 'execute');
  assert.equal(result.confidence, 0.8);
  assert.equal(result.urgency, 0.4);
  assert.equal(result.intervention.winner, 'execute');
});

await check('rule execution requires runtime value and current trusted evidence', async () => {
  const history = new Map([['value-test', { totalDecisions: 30, successRate: 0.8, avgExecutionTime: 5_000, avgTokenCost: 8_000 }]]);
  const warmup = async (engine) => {
    engine.attachOptimalStopper({ horizon: 3, minSamples: 8 });
    for (const [index, urgency] of [0.2, 0.1, 0.18, 0.05, 0.15, 0.12, 0.08, 0.22, 0.25, 0.11].entries()) {
      await engine.decide([signal({ id: `warmup-${index}`, urgency })], history);
    }
  };
  const allowed = new DecisionEngine({
    interventionValueGate: { now: () => 1_000, value: () => value(), evidence: () => evidence() },
  });
  await warmup(allowed);
  const executed = (await allowed.decide([signal({ id: 'rule-allowed', urgency: 0.28 })], history)).get('rule-allowed');
  assert.equal(executed.action, 'execute', JSON.stringify({ decision: executed, stopper: allowed.getStopperVerdicts() }));
  assert.equal(executed.source, 'rule');
  assert.equal(executed.intervention.winner, 'execute');

  const denied = new DecisionEngine({ interventionValueGate: { now: () => 1_000 } });
  await warmup(denied);
  const blockedSignal = signal({ id: 'rule-blocked', urgency: 0.28 });
  assert.equal((await denied.decide([blockedSignal], history)).get(blockedSignal.id).action, 'defer');
  assert.equal((await denied.decide([{ ...blockedSignal, source: 'deferred' }], history)).get(blockedSignal.id).action, 'ask-user');
});

await check('configured gate cannot be weakened by requireExecutionEvidence false', async () => {
  const engine = new DecisionEngine({
    strategist: async () => new Map([['sig-value', { urgency: 1, decision: 'execute', value: value() }]]),
    interventionValueGate: { now: () => 1_000, requireExecutionEvidence: false },
  });
  const result = await decide(engine, signal());
  assert.equal(result.action, 'defer');
  assert.ok(result.intervention.executionBlockers.includes('EVIDENCE_MISSING'));
});

await check('runtime value provider supports legacy strategist execute but cannot replace evidence', async () => {
  const engine = new DecisionEngine({
    strategist: async () => new Map([['sig-value', { urgency: 0.4, decision: 'execute' }]]),
    interventionValueGate: { now: () => 1_000, value: () => value(), evidence: () => evidence() },
  });
  assert.equal((await decide(engine, signal())).action, 'execute');
  engine.updateConfig({ interventionValueGate: { now: () => 1_000, value: () => value() } });
  assert.equal((await decide(engine, signal({ id: 'sig-no-evidence' }))).action, 'defer');
});

await check('absent value evidence preserves legacy strategist behavior', async () => {
  const engine = new DecisionEngine({
    strategist: async () => new Map([['sig-value', { urgency: 0.4, decision: 'execute' }]]),
  });
  const result = await decide(engine, signal());
  assert.equal(result.action, 'execute');
  assert.equal(result.intervention, undefined);
});

await check('malformed value fails closed to one defer then ask-user', async () => {
  const engine = new DecisionEngine({
    strategist: async () => new Map([['sig-value', { urgency: 0.9, decision: 'execute', value: { schemaVersion: 1 } }]]),
  });
  const first = await decide(engine, signal());
  assert.equal(first.action, 'defer');
  assert.equal(first.confidence, 0);
  const second = await decide(engine, signal({ source: 'deferred', receivedAt: 60_000 }));
  assert.equal(second.action, 'ask-user');
});

await check('missing strategist verdict is bounded instead of executing', async () => {
  const engine = new DecisionEngine({ strategist: async () => new Map() });
  assert.equal((await decide(engine, signal())).action, 'defer');
  assert.equal((await decide(engine, signal({ source: 'deferred' }))).action, 'ask-user');
});

await check('throwing or malformed trusted evidence fails closed', async () => {
  for (const provider of [() => { throw new Error('offline'); }, () => ({ producer: 'untrusted' })]) {
    const engine = new DecisionEngine({
      strategist: async () => new Map([['sig-value', { urgency: 1, decision: 'execute', value: value() }]]),
      interventionValueGate: { evidence: provider },
    });
    assert.equal((await decide(engine, signal())).action, 'defer');
  }
});

await check('gate configuration bypasses legacy cache decisions', async () => {
  let gated = false;
  const engine = new DecisionEngine({
    strategist: async () => new Map([['sig-value', gated
      ? { urgency: 0.4, decision: 'defer', value: value({ execute: arm({ availability: { low: 0, high: 0 } }), defer: arm({ actionCost: 0 }) }) }
      : { urgency: 0.4, decision: 'execute' }]]),
  });
  assert.equal((await decide(engine, signal())).action, 'execute');
  assert.equal(engine.getStats().cacheSize, 1);
  gated = true;
  engine.updateConfig({ interventionValueGate: { now: () => 2_000 } });
  const second = await decide(engine, signal());
  assert.equal(second.action, 'defer');
  assert.ok(second.intervention);
  assert.equal(engine.getStats().cacheSize, 1);
});

await check('hysteresis cannot override a gated action', async () => {
  let input = value();
  const engine = new DecisionEngine({
    strategist: async () => new Map([['sig-value', { urgency: 0.9, decision: 'execute', value: input }]]),
    interventionValueGate: { now: () => 1_000, evidence: () => evidence() },
  });
  engine.attachDecisionHysteresis({ minDwellMs: 60_000 });
  assert.equal((await decide(engine, signal())).action, 'execute');
  input = value({ execute: arm({ availability: { low: 0, high: 0 } }), defer: arm({ actionCost: 0 }) });
  const second = await decide(engine, signal());
  assert.equal(second.action, 'defer');
  assert.equal(engine.hysteresisView().suppressed, 0);
});

await check('reset clears bounded fallback state', async () => {
  const engine = new DecisionEngine({ strategist: async () => new Map() });
  assert.equal((await decide(engine, signal())).action, 'defer');
  engine.reset();
  assert.equal((await decide(engine, signal())).action, 'defer');
});

console.log(`\n${passed} passed / 0 failed`);
