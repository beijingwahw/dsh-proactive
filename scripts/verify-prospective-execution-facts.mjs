// Run: node --import tsx scripts/verify-prospective-execution-facts.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ProspectiveMemory } from '../src/prospective-memory.ts';
import { InvocationDeniedError, InvocationGateway, ManifestPolicyEngine, LocalBudgetReservationPort, InMemoryIdempotencyStore, createEffectManifest } from '../src/runtime/invocation-gateway.ts';
import { ExecutionContextManager } from '../src/runtime/execution-context.ts';
import { InMemoryRedactedAuditSink } from '../src/runtime/audit-store.ts';
import { OperationLedger, operationId } from '../src/runtime/operation-ledger.ts';
const results = [];
async function check(name, fn) { try { await fn(); results.push({ name, passed: true }); } catch (e) { results.push({ name, passed: false, error: e.message }); } }
const observation = (id, at = 1) => ({ id, source: 'fixture', type: 'ready', payload: {}, receivedAt: at, tenantId: 'tenant-a' });
function setup(options = {}) {
  let at = 1;
  const memory = new ProspectiveMemory({ now: () => at, proposalTtlMs: 10 });
  const intention = memory.form({ objective: 'Apply one change', action: { kind: 'apply-change' },
    occurrence: 'ONCE', tenantId: 'tenant-a', condition: { kind: 'observation', source: 'fixture', type: 'ready' },
    observation: observation('formed'), ...options });
  return { memory, intention, setTime: value => { at = value; } };
}
await check('successful handler crossing proposal TTL remains issued and cannot repeat', async () => {
  const { memory, intention, setTime } = setup(); let effects = 0;
  const first = await memory.enact(observation('cue'), () => { effects++; setTime(20); return { issued: true, receiptId: 'remote-1' }; });
  assert.equal(first.kind, 'issued'); assert.equal(memory.getStatus(intention.id), 'issued');
  await memory.enact(observation('cue'), () => { effects++; return { issued: true, receiptId: 'remote-2' }; });
  assert.equal(effects, 1);
});
await check('effectCommitted exception preserves actual effect and blocks a second execution', async () => {
  const { memory } = setup(); let effects = 0;
  await memory.enact(observation('cue'), () => { effects++; throw new InvocationDeniedError('AUDIT_UNAVAILABLE', 'post-effect audit failure', { effectCommitted: true }); });
  await memory.enact(observation('cue'), () => { effects++; return { issued: true, receiptId: 'duplicate' }; });
  assert.equal(effects, 1);
  assert.equal(memory.executionRecords()[0].state, 'effect-confirmed');
});
await check('unknown error survives snapshot and forbids blind retry', async () => {
  const { memory } = setup(); let effects = 0;
  await memory.enact(observation('cue'), () => { effects++; throw new Error('reply lost'); });
  const restored = new ProspectiveMemory({ now: () => 30 }); restored.deserialize(memory.serialize());
  await restored.enact(observation('cue'), () => { effects++; return { issued: true, receiptId: 'duplicate' }; });
  assert.equal(effects, 1); assert.equal(restored.executionRecords()[0].state, 'outcome-unknown');
});
await check('expiry sweep during handler cannot erase the late execution fact', async () => {
  const { memory, setTime } = setup({ expiresAt: 15 }); let effects = 0;
  const result = await memory.enact(observation('cue'), () => {
    effects++; setTime(20); memory.expireSweep(observation('sweep', 20));
    return { issued: true, receiptId: 'remote-1' };
  });
  assert.equal(effects, 1); assert.equal(result.kind, 'issued');
  assert.equal(memory.executionRecords()[0].state, 'tool-completed');
});
await check('cancellation is retained separately from a late completed operation', async () => {
  const { memory, intention } = setup();
  await memory.enact(observation('cue'), () => {
    memory.cancel(intention.id, observation('cancel'));
    return { issued: true, receiptId: 'remote-1' };
  });
  const records = memory.executionRecords();
  assert.equal(records[0].state, 'tool-completed'); assert.equal(records[0].cancelRequested, true);
  const restored = new ProspectiveMemory(); restored.deserialize(memory.serialize());
  assert.equal(restored.executionRecords()[0].state, 'tool-completed');
});
await check('crossing TTL while handler is live does not launch a concurrent duplicate', async () => {
  const { memory, setTime } = setup(); let effects = 0, release;
  const pending = memory.enact(observation('cue'), async () => { effects++; await new Promise(r => { release = r; }); return { issued: true, receiptId: 'remote-1' }; });
  setTime(20);
  await memory.enact(observation('cue'), () => { effects++; return { issued: true, receiptId: 'duplicate' }; });
  release(); await pending; assert.equal(effects, 1);
});
await check('write-ahead state recovers running attempt as unknown; pre-write failure never invokes issuer', async () => {
  let saved, memory, calls = 0, release;
  memory = new ProspectiveMemory({ onExecutionStateChange: () => { saved = memory.serialize(); } });
  memory.form({ tenantId: 'tenant-a', objective: 'write once', action: { kind: 'write' }, occurrence: 'ONCE', observation: observation('formed'), condition: { kind: 'observation', source: 'fixture', type: 'ready' } });
  const pending = memory.enact(observation('cue'), async () => { calls++; await new Promise(r => { release = r; }); return { issued: true, receiptId: 'ack' }; });
  assert.equal(JSON.parse(saved).operations.records[0].state, 'in-flight');
  const restarted = new ProspectiveMemory(); restarted.deserialize(saved);
  assert.equal(restarted.executionRecords()[0].state, 'outcome-unknown');
  await restarted.enact(observation('cue'), () => { calls++; return { issued: true, receiptId: 'dup' }; });
  assert.equal(calls, 1); release(); await pending;
  const denied = new ProspectiveMemory({ onExecutionStateChange: () => { throw new Error('disk unavailable'); } });
  denied.form({ tenantId: 'tenant-a', objective: 'write once', action: { kind: 'write' }, occurrence: 'ONCE', observation: observation('formed'), condition: { kind: 'observation', source: 'fixture', type: 'ready' } });
  await denied.enact(observation('cue'), () => { calls++; return { issued: true, receiptId: 'must-not-run' }; });
  assert.equal(calls, 1);
});
await check('post-completion persistence failure retains memory facts and cannot cause retry', async () => {
  let writes = 0, calls = 0;
  const memory = new ProspectiveMemory({ onExecutionStateChange: () => { if (++writes > 1) throw new Error('disk failed after effect'); } });
  memory.form({ tenantId: 'tenant-a', objective: 'write once', action: { kind: 'write' }, occurrence: 'ONCE', observation: observation('formed'), condition: { kind: 'observation', source: 'fixture', type: 'ready' } });
  await memory.enact(observation('cue'), () => { calls++; return { issued: true, receiptId: 'ack' }; });
  assert.equal(memory.executionRecords()[0].state, 'tool-completed');
  await memory.enact(observation('cue'), () => { calls++; return { issued: true, receiptId: 'dup' }; });
  assert.equal(calls, 1); assert.equal(memory.stats().liveProposals, 0);
});
await check('oversized receipt cannot erase a completed execution', async () => {
  const { memory } = setup(); let calls = 0;
  await memory.enact(observation('cue'), () => { calls++; return { issued: true, receiptId: 'x'.repeat(2049) }; });
  await memory.enact(observation('cue'), () => { calls++; return { issued: true, receiptId: 'dup' }; });
  assert.equal(calls, 1); assert.equal(memory.executionRecords()[0].state, 'tool-completed');
});
await check('identity separates tenants and legal occurrences; retry requires no-effect evidence and a fresh attempt', () => {
  const ledger = new OperationLedger({ now: () => 1 }), identity = { tenantId: 'a', instanceId: 'invoice-7', occurrence: 'issue-1' };
  assert.notEqual(operationId(identity), operationId({ ...identity, tenantId: 'b' }));
  assert.notEqual(operationId(identity), operationId({ ...identity, occurrence: 'issue-2' }));
  const first = ledger.begin(identity, 'tool-v1-args');
  ledger.finish(first.operationId, first.attemptId, 'outcome-unknown', 'transport lost');
  assert.throws(() => ledger.begin(identity, 'tool-v1-args'), /outcome-unknown/);
  assert.throws(() => ledger.begin(identity, 'different-args'), /identity-conflict/);
  ledger.reconcile(first.operationId, { state: 'not-executed', evidence: 'trusted-adapter-query:no-effect' });
  const second = ledger.begin(identity, 'tool-v1-args');
  assert.equal(second.operationId, first.operationId); assert.notEqual(second.attemptId, first.attemptId);
  ledger.finish(second.operationId, second.attemptId, 'effect-confirmed', 'remote-effect-receipt');
  ledger.requestCancellation(second.operationId);
  ledger.finish(second.operationId, second.attemptId, 'outcome-unknown', 'later-timeout');
  assert.equal(ledger.get(second.operationId).state, 'effect-confirmed');
  assert.equal(ledger.get(second.operationId).cancelRequested, true);
});
await check('deterministic attempt identity is opt-in and preserves replay snapshots', () => {
  const identity = { tenantId: 'a', instanceId: 'replay-7', occurrence: 'write-1' };
  const factory = ({ operationId: id, attempt }) => `attempt.fixture.${id.slice(-12)}.${attempt}`;
  const run = () => {
    const ledger = new OperationLedger({ now: () => 7, attemptIdFactory: factory });
    const lease = ledger.begin(identity, 'tool-v1-args');
    ledger.finish(lease.operationId, lease.attemptId, 'effect-confirmed', 'fixture-effect');
    return ledger.snapshot();
  };
  const first = run(), second = run();
  assert.deepEqual(first, second);
  assert.match(first.records[0].attempts[0].id, /^attempt\.fixture\./);
  const duplicate = new OperationLedger({ now: () => 7, attemptIdFactory: () => 'attempt.same' });
  const lease = duplicate.begin(identity, 'tool-v1-args');
  duplicate.finish(lease.operationId, lease.attemptId, 'outcome-unknown', 'transport lost');
  duplicate.reconcile(lease.operationId, { state: 'not-executed', evidence: 'fixture:no-effect' });
  assert.throws(() => duplicate.begin(identity, 'tool-v1-args'), /duplicate-attempt-id/);
  assert.throws(() => duplicate.begin({ ...identity, instanceId: 'replay-8' }, 'tool-v1-args'), /duplicate-attempt-id/);
});
await check('legacy intention snapshots migrate; contradictory operation snapshots fail atomically', () => {
  const { memory } = setup(); const legacy = JSON.parse(memory.serialize()); legacy.version = 1; delete legacy.operations;
  const restored = new ProspectiveMemory(); restored.deserialize(JSON.stringify(legacy));
  assert.equal(JSON.parse(restored.serialize()).version, 2);
  const ledger = new OperationLedger({ now: () => 1 }); ledger.begin({ instanceId: 'x', occurrence: '1' }, 'binding');
  const before = ledger.snapshot(), corrupted = structuredClone(before); corrupted.records[0].state = 'goal-verified';
  assert.throws(() => ledger.restore(corrupted), /contradicts/); assert.deepEqual(ledger.snapshot(), before);
});
await check('gateway proves preflight non-execution, but cannot carry that proof out of a started handler', async () => {
  const contexts = new ExecutionContextManager();
  const context = contexts.issue({ scope: 'system', principal: { kind: 'host-session', id: 'fixture' },
    capabilities: ['tool:invoke:write'], budget: { tokens: 10, cost: 1, wallClockMs: 0 }, audience: 'fixture', purpose: 'regression' });
  const gateway = new InvocationGateway({ contexts, policy: new ManifestPolicyEngine(), budget: new LocalBudgetReservationPort(),
    idempotency: new InMemoryIdempotencyStore(), audit: new InMemoryRedactedAuditSink() });
  const request = { tool: 'write', args: {}, manifest: createEffectManifest('write'), generation: 1 };
  let calls = 0;
  await assert.rejects(gateway.invoke(request, () => { calls++; }), e => e.executionNotStarted === true);
  assert.equal(calls, 0);
  await assert.rejects(gateway.invoke({ ...request, context }, () => {
    calls++; throw new InvocationDeniedError('CAPABILITY_MISSING', 'nested denied after outer effect', { executionNotStarted: true });
  }), e => e.executionNotStarted === false);
  assert.equal(calls, 1);
});
for (const r of results) console.log(`${r.passed ? 'PASS' : 'FAIL'} ${r.name}${r.error ? `: ${r.error}` : ''}`);
const i = process.argv.indexOf('--report'); if (i >= 0) fs.writeFileSync(process.argv[i + 1], JSON.stringify({ suite: 'prospective-execution-facts', results }, null, 2));
if (results.some(r => !r.passed)) process.exitCode = 1;
