// Run: node --import tsx scripts/verify-prospective-observation.mjs
import assert from 'node:assert/strict';
import { ProspectiveMemory } from '../src/prospective-memory.ts';
import { ProspectiveObservationBridge, observationFromSignal } from '../src/runtime/prospective-observation.ts';

let passed = 0;
let failed = 0;
async function check(name, run) {
  try {
    await run();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  ✗ ${name}`);
    console.error(error);
  }
}

function signal(id, overrides = {}) {
  return {
    id,
    type: 'trigger',
    description: `signal ${id}`,
    payload: { ready: true },
    receivedAt: 1_000,
    source: 'sensor',
    occurrences: 1,
    ...overrides,
  };
}
function batch(signals) {
  return { signals, aggregatedAt: 1_001, reason: 'flush' };
}
function proposal(tenantId, objective = 'notify') {
  return {
    objective,
    action: { kind: 'notify', parameters: { objective } },
    condition: {
      kind: 'observation',
      source: 'sensor',
      type: 'trigger',
      payloadEquals: { ready: true },
      ...(tenantId === undefined ? {} : { tenantId }),
    },
    occurrence: 'ONCE',
    observation: observationFromSignal(signal(`formation-${objective}-${tenantId ?? 'system'}`, { type: 'formation', ...(tenantId === undefined ? {} : { tenantId }) })),
    ...(tenantId === undefined ? {} : { tenantId }),
  };
}

console.log('\nProspective observation verification');

await check('Sentinel signals map to observations without mutation', () => {
  const input = signal('map', { tenantId: 'tenant-a', payload: { ready: true, nested: { value: 1 } } });
  const before = structuredClone(input);
  const observation = observationFromSignal(input);
  assert.deepEqual(observation, {
    id: 'map',
    source: 'sensor',
    type: 'trigger',
    tenantId: 'tenant-a',
    payload: { ready: true, nested: { value: 1 } },
    receivedAt: 1_000,
  });
  assert.deepEqual(input, before);
});

await check('automatic observation reports candidates without reserving or blocking enactment', async () => {
  const memory = new ProspectiveMemory({ now: () => 2_000 });
  const intention = memory.form(proposal(undefined, 'read-only'));
  const bridge = new ProspectiveObservationBridge(memory);
  const input = signal('auto-cue');
  const result = bridge.observeBatch(batch([input]));
  assert.equal(result.recorded, 1);
  assert.equal(result.matchedActCandidates, 1);
  assert.equal(result.suppressedCandidates, 0);
  assert.equal(result.actCandidates, 1);
  assert.deepEqual(result.candidates, [{ signalId: 'auto-cue', intentionId: intention.id, reason: 'condition-met' }]);
  assert.equal(memory.stats().liveProposals, 0);
  assert.equal(memory.getStatus(intention.id), 'pending');
  const enacted = await memory.enact(observationFromSignal(input), (offered) => ({ issued: true, receiptId: `receipt-${offered.intentionId}` }));
  assert.equal(enacted.kind, 'issued');
  assert.equal(enacted.intention.id, intention.id);
});

await check('inactive signals are recorded but action candidates are suppressed by default', () => {
  const memory = new ProspectiveMemory({ now: () => 2_000 });
  const formed = memory.form({
    objective: 'generic inactive-signal probe',
    action: { kind: 'notify', parameters: { objective: 'inactive' } },
    condition: { kind: 'observation', source: 'sensor', type: 'trigger' },
    occurrence: 'ONCE',
    observation: observationFromSignal(signal('inactive-formation', { type: 'formation' })),
  });
  const bridge = new ProspectiveObservationBridge(memory);
  const result = bridge.observeBatch(batch([
    signal('stale', { payload: { ready: true, stale: true } }),
    signal('speculative', { payload: { ready: true, speculative: true } }),
    signal('not-ready', { payload: { ready: false } }),
    signal('overflowed', { overflowed: true }),
    signal('valid'),
  ]));
  assert.equal(result.recorded, 5);
  assert.equal(result.matchedActCandidates, 5);
  assert.equal(result.inactiveSuppressedCandidates, 4);
  assert.equal(result.cooldownSuppressedCandidates, 0);
  assert.equal(result.suppressedCandidates, 4);
  assert.equal(result.actCandidates, 1);
  assert.deepEqual(result.candidates, [{ signalId: 'valid', intentionId: formed.id, reason: 'condition-met' }]);
  assert.equal(bridge.stats().suppressedCandidates, 4);
  assert.equal(memory.stats().liveProposals, 0);
});

await check('inactive-signal suppression can be explicitly disabled', () => {
  const memory = new ProspectiveMemory({ now: () => 2_000 });
  memory.form({
    objective: 'unsuppressed inactive-signal probe',
    action: { kind: 'notify', parameters: { objective: 'unsuppressed' } },
    condition: { kind: 'observation', source: 'sensor', type: 'trigger' },
    occurrence: 'ONCE',
    observation: observationFromSignal(signal('unsuppressed-formation', { type: 'formation' })),
  });
  const bridge = new ProspectiveObservationBridge(memory, { suppressInactiveSignals: false });
  const result = bridge.observeBatch(batch([signal('stale', { payload: { ready: true, stale: true } })]));
  assert.equal(result.matchedActCandidates, 1);
  assert.equal(result.suppressedCandidates, 0);
  assert.equal(result.actCandidates, 1);
});

await check('candidate cooldown suppresses repeats until the signal-time window elapses', () => {
  const memory = new ProspectiveMemory({ now: () => 2_000 });
  const formed = memory.form({ ...proposal(undefined, 'cooldown'), occurrence: 'RECURRING' });
  const bridge = new ProspectiveObservationBridge(memory, { candidateCooldownMs: 1_000 });
  const first = bridge.observeBatch(batch([signal('cooldown-first', { receivedAt: 1_000 })]));
  const repeat = bridge.observeBatch(batch([signal('cooldown-repeat', { receivedAt: 1_500 })]));
  const after = bridge.observeBatch(batch([signal('cooldown-after', { receivedAt: 2_000 })]));
  assert.equal(first.actCandidates, 1);
  assert.equal(repeat.matchedActCandidates, 1);
  assert.equal(repeat.cooldownSuppressedCandidates, 1);
  assert.equal(repeat.actCandidates, 0);
  assert.equal(after.actCandidates, 1);
  assert.deepEqual(after.candidates, [{ signalId: 'cooldown-after', intentionId: formed.id, reason: 'condition-met' }]);
  assert.equal(bridge.stats().cooldownSuppressedCandidates, 1);
  assert.equal(memory.stats().liveProposals, 0);
});

await check('zero candidate cooldown preserves repeated emissions', () => {
  const memory = new ProspectiveMemory({ now: () => 2_000 });
  memory.form({ ...proposal(undefined, 'no-cooldown'), occurrence: 'RECURRING' });
  const bridge = new ProspectiveObservationBridge(memory, { candidateCooldownMs: 0 });
  const first = bridge.observeBatch(batch([signal('zero-first', { receivedAt: 1_000 })]));
  const second = bridge.observeBatch(batch([signal('zero-second', { receivedAt: 1_001 })]));
  assert.equal(first.actCandidates, 1);
  assert.equal(second.actCandidates, 1);
  assert.equal(second.cooldownSuppressedCandidates, 0);
});

await check('automatic expiry is opt-in and expires due intentions after observation', () => {
  let now = 1_000;
  const memory = new ProspectiveMemory({ now: () => now });
  const formed = memory.form({ ...proposal(undefined, 'expiry'), expiresAt: 1_500 });
  now = 2_000;
  const disabled = new ProspectiveObservationBridge(memory);
  disabled.observeBatch(batch([signal('expiry-disabled', { receivedAt: 2_000 })]));
  assert.equal(memory.getStatus(formed.id), 'pending');
  assert.equal(disabled.stats().expiredIntentions, 0);
  const enabled = new ProspectiveObservationBridge(memory, { autoExpire: true });
  const result = enabled.observeBatch(batch([signal('expiry-enabled', { receivedAt: 2_000 })]));
  assert.equal(result.expiredIntentions, 1);
  assert.equal(result.expiryFailures, 0);
  assert.equal(memory.getStatus(formed.id), 'expired');
  assert.equal(enabled.stats().expiredIntentions, 1);
});

await check('automatic expiry remains tenant-scoped', () => {
  let now = 1_000;
  const memory = new ProspectiveMemory({ now: () => now });
  const tenantA = memory.form({ ...proposal('tenant-a', 'expiry-a'), expiresAt: 1_500 });
  const tenantB = memory.form({ ...proposal('tenant-b', 'expiry-b'), expiresAt: 1_500 });
  now = 2_000;
  const bridge = new ProspectiveObservationBridge(memory, { autoExpire: true });
  const result = bridge.observeBatch(batch([signal('expiry-tenant-a', { tenantId: 'tenant-a', receivedAt: 2_000 })]));
  assert.equal(result.expiredIntentions, 1);
  assert.equal(memory.getStatus(tenantA.id), 'expired');
  assert.equal(memory.getStatus(tenantB.id), 'pending');
});

await check('automatic expiry failures are isolated and counted', () => {
  const memory = {
    observe: () => [],
    expireSweep: () => { throw new Error('expiry failed'); },
  };
  const bridge = new ProspectiveObservationBridge(memory, { autoExpire: true });
  const result = bridge.observeBatch(batch([signal('expiry-failure')]));
  assert.equal(result.recorded, 1);
  assert.equal(result.expiredIntentions, 0);
  assert.equal(result.expiryFailures, 1);
  assert.equal(bridge.stats().expiryFailures, 1);
});

await check('batch observation keeps tenants isolated', () => {
  const memory = new ProspectiveMemory({ now: () => 2_000 });
  const tenantA = memory.form(proposal('tenant-a', 'tenant-a'));
  const tenantB = memory.form(proposal('tenant-b', 'tenant-b'));
  const bridge = new ProspectiveObservationBridge(memory);
  const result = bridge.observeBatch(batch([
    signal('cue-a', { tenantId: 'tenant-a' }),
    signal('cue-b', { tenantId: 'tenant-b' }),
  ]));
  assert.equal(result.actCandidates, 2);
  assert.deepEqual(new Set(result.candidates.map((entry) => entry.intentionId)), new Set([tenantA.id, tenantB.id]));
  assert.equal(memory.getStatus(tenantA.id), 'pending');
  assert.equal(memory.getStatus(tenantB.id), 'pending');
  assert.equal(memory.stats().liveProposals, 0);
});

await check('candidate budget caps batch emissions and counts suppressed candidates', () => {
  const memory = new ProspectiveMemory({ now: () => 2_000 });
  for (let index = 0; index < 5; index += 1) memory.form(proposal(undefined, `budget-${index}`));
  const bridge = new ProspectiveObservationBridge(memory, { maxCandidatesPerBatch: 2, maxCandidatesPerTenant: 10 });
  const result = bridge.observeBatch(batch([signal('budget-cue')]));
  assert.equal(result.matchedActCandidates, 5);
  assert.equal(result.budgetSuppressedCandidates, 3);
  assert.equal(result.suppressedCandidates, 3);
  assert.equal(result.actCandidates, 2);
  assert.equal(result.candidates.length, 2);
  assert.equal(bridge.stats().budgetSuppressedCandidates, 3);
});

await check('per-tenant candidate budget prevents one tenant from monopolizing emissions', () => {
  const memory = new ProspectiveMemory({ now: () => 2_000 });
  for (let index = 0; index < 3; index += 1) memory.form(proposal('tenant-a', `tenant-budget-a-${index}`));
  for (let index = 0; index < 2; index += 1) memory.form(proposal('tenant-b', `tenant-budget-b-${index}`));
  const bridge = new ProspectiveObservationBridge(memory, { maxCandidatesPerBatch: 10, maxCandidatesPerTenant: 1 });
  const result = bridge.observeBatch(batch([
    signal('tenant-budget-cue-a', { tenantId: 'tenant-a' }),
    signal('tenant-budget-cue-b', { tenantId: 'tenant-b' }),
  ]));
  assert.equal(result.matchedActCandidates, 5);
  assert.equal(result.budgetSuppressedCandidates, 3);
  assert.equal(result.actCandidates, 2);
  assert.deepEqual(new Set(result.candidates.map((entry) => entry.signalId)), new Set(['tenant-budget-cue-a', 'tenant-budget-cue-b']));
});

await check('candidate admission orders eligible emissions by signal urgency', () => {
  const memory = new ProspectiveMemory({ now: () => 2_000 });
  memory.form({ ...proposal(undefined, 'urgency'), occurrence: 'RECURRING' });
  const bridge = new ProspectiveObservationBridge(memory, { maxCandidatesPerBatch: 1, maxCandidatesPerTenant: 1 });
  const result = bridge.observeBatch(batch([
    signal('urgency-low', { urgency: 0.2 }),
    signal('urgency-high', { urgency: 0.9 }),
  ]));
  assert.equal(result.matchedActCandidates, 2);
  assert.equal(result.budgetSuppressedCandidates, 1);
  assert.equal(result.actCandidates, 1);
  assert.equal(result.candidates[0].signalId, 'urgency-high');
});

await check('per-batch bound skips excess signals explicitly', () => {
  const memory = new ProspectiveMemory({ now: () => 2_000 });
  const bridge = new ProspectiveObservationBridge(memory, { maxPerBatch: 1 });
  const result = bridge.observeBatch(batch([signal('one'), signal('two'), signal('three')]));
  assert.equal(result.signalsSeen, 3);
  assert.equal(result.assessed, 1);
  assert.equal(result.skipped, 2);
  assert.equal(result.recorded, 1);
  assert.equal(bridge.stats().skipped, 2);
});

await check('invalid payload is isolated and later valid signals still record', () => {
  const memory = new ProspectiveMemory({ now: () => 2_000 });
  const bridge = new ProspectiveObservationBridge(memory);
  const result = bridge.observeBatch(batch([
    signal('invalid', { payload: { ready: true, invalid: undefined } }),
    signal('valid'),
  ]));
  assert.equal(result.assessed, 2);
  assert.equal(result.rejected, 1);
  assert.equal(result.recorded, 1);
  assert.equal(bridge.stats().rejected, 1);
});

await check('candidate detail truncation is explicit while counts remain complete', () => {
  const memory = new ProspectiveMemory({ now: () => 2_000 });
  memory.form(proposal(undefined, 'first'));
  memory.form(proposal(undefined, 'second'));
  const bridge = new ProspectiveObservationBridge(memory, { maxCandidateDetails: 1 });
  const result = bridge.observeBatch(batch([signal('cue')]));
  assert.equal(result.actCandidates, 2);
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidateDetailsTruncated, 1);
});

await check('bridge bounds reject invalid configuration', () => {
  const memory = new ProspectiveMemory({ now: () => 2_000 });
  assert.throws(() => new ProspectiveObservationBridge(memory, { maxPerBatch: 0 }), /positive safe integer/);
  assert.throws(() => new ProspectiveObservationBridge(memory, { maxCandidateDetails: 0 }), /positive safe integer/);
  assert.throws(() => new ProspectiveObservationBridge(memory, { candidateCooldownMs: -1 }), /nonnegative safe integer/);
  assert.throws(() => new ProspectiveObservationBridge(memory, { maxCandidatesPerBatch: 0 }), /positive safe integer/);
  assert.throws(() => new ProspectiveObservationBridge(memory, { maxCandidatesPerTenant: 0 }), /positive safe integer/);
});

console.log(`\nProspective observation: ${passed} passed / ${failed} failed`);
if (failed > 0) process.exitCode = 1;
