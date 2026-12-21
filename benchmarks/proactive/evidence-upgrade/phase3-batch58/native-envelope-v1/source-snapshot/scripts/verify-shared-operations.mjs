// Run: node --import tsx scripts/verify-shared-operations.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { OperationLedger, operationBinding, operationId } from '../src/runtime/operation-ledger.ts';
import { ProspectiveMemoryRuntime } from '../src/runtime/prospective-memory-runtime.ts';
import { InvocationGateway, InvocationDeniedError, ManifestPolicyEngine, LocalBudgetReservationPort, InMemoryIdempotencyStore, createEffectManifest } from '../src/runtime/invocation-gateway.ts';
import { ExecutionContextManager } from '../src/runtime/execution-context.ts';
import { InMemoryRedactedAuditSink } from '../src/runtime/audit-store.ts';
const results = [];
async function check(name, fn) { try { await fn(); results.push({ name, passed: true }); } catch (e) { results.push({ name, passed: false, error: e.message }); } }
function fixture(idempotency = new InMemoryIdempotencyStore()) {
  const operations = new OperationLedger(), contexts = new ExecutionContextManager(), audit = new InMemoryRedactedAuditSink();
  const context = contexts.issue({ scope: 'tenant', tenantId: 'a', principal: { kind: 'host-session', id: 'fixture' },
    capabilities: ['tool:invoke:write'], budget: { tokens: 1, cost: 1, wallClockMs: 0 }, audience: 'fixture', purpose: 'regression' });
  const gateway = new InvocationGateway({ contexts, operations, policy: new ManifestPolicyEngine(), budget: new LocalBudgetReservationPort(),
    idempotency, audit });
  const identity = { tenantId: 'a', instanceId: 'document-7', occurrence: 'revision-2' };
  const request = { tool: 'write', args: { value: 7 }, context, generation: 1, manifest: createEffectManifest('write'), operation: identity };
  return { operations, contexts, gateway, audit, request, identity };
}
const observation = id => ({ id, source: 'fixture', type: 'ready', tenantId: 'a', payload: {}, receivedAt: 1 });
function prospective(f, handler) {
  const memory = new ProspectiveMemoryRuntime({}, { operationLedger: f.operations, hasTool: () => true,
    issueTool: (tool, args) => f.gateway.invoke({ ...f.request, tool, args, operation: undefined }, handler) });
  memory.form({ objective: 'apply revision', tenantId: 'a', occurrence: 'ONCE',
    action: { kind: 'write', parameters: f.request.args, operation: { instanceId: 'document-7', occurrence: 'revision-2' } },
    observation: observation('formed'), condition: { kind: 'observation', source: 'fixture', type: 'ready' } });
  return memory;
}
await check('ordinary tool completion prevents a prospective duplicate of the same business occurrence', async () => {
  const f = fixture(); let effects = 0;
  const handler = () => { effects++; return 'written'; };
  await f.gateway.invoke(f.request, handler);
  const memory = prospective(f, handler); await memory.enact(observation('cue'));
  assert.equal(effects, 1); assert.equal(f.operations.list().length, 1);
});
await check('prospective execution claims one shared attempt and blocks a concurrent ordinary duplicate', async () => {
  const f = fixture(); let effects = 0, release;
  const handler = async () => { effects++; await new Promise(r => { release = r; }); return 'written'; };
  const memory = prospective(f, handler), pending = memory.enact(observation('cue'));
  for (let i = 0; i < 20 && !release; i++) await new Promise(r => setImmediate(r));
  assert.equal(effects, 1);
  await assert.rejects(f.gateway.invoke(f.request, () => { effects++; }));
  release(); await pending;
  assert.equal(effects, 1); assert.equal(f.operations.list().length, 1); assert.equal(f.operations.list()[0].attempts.length, 1);
});
await check('ordinary unknown failure retains its request reservation and blocks blind retry', async () => {
  const f = fixture(); let effects = 0;
  const request = { ...f.request, manifest: createEffectManifest('write', { idempotency: 'required' }), idempotencyKey: 'once' };
  await assert.rejects(f.gateway.invoke(request, () => { effects++; throw new Error('response lost'); }));
  await assert.rejects(f.gateway.invoke(request, () => { effects++; return 'duplicate'; }));
  assert.equal(effects, 1); assert.equal(f.operations.list()[0].state, 'outcome-unknown');
});
await check('effectCommitted handler errors are recorded as effects, not failures that permit another attempt', async () => {
  const f = fixture(); let effects = 0;
  await assert.rejects(f.gateway.invoke(f.request, () => { effects++; throw new InvocationDeniedError('AUDIT_UNAVAILABLE', 'after write', { effectCommitted: true }); }));
  await assert.rejects(f.gateway.invoke(f.request, () => { effects++; }));
  assert.equal(effects, 1); assert.equal(f.operations.list()[0].state, 'effect-confirmed');
});
await check('sync Promise refusal reports uncertainty until actual completion', async () => {
  const f = fixture(); let release;
  assert.throws(() => f.gateway.invokeSync(f.request, () => new Promise(r => { release = r; })), e => e.effectCommitted === false && e.executionNotStarted === false);
  assert.equal(f.operations.list()[0].state, 'in-flight');
  release('written'); await new Promise(r => setImmediate(r));
  assert.equal(f.operations.list()[0].state, 'tool-completed');
});
await check('executor receives the stable operation key and independent attempt ID', async () => {
  const f = fixture();
  await f.gateway.invoke(f.request, (_args, control) => {
    assert.equal(control.operationId, operationId(f.identity));
    assert.match(control.attemptId, /^attempt\./); assert.notEqual(control.attemptId, control.operationId);
  });
});
await check('a different explicit identity cannot claim an ambient prospective attempt', async () => {
  const f = fixture(), binding = operationBinding('write', f.request.args), lease = f.operations.begin(f.identity, binding);
  await f.operations.withAttempt(lease, () => f.gateway.invoke({ ...f.request, operation: { ...f.identity, occurrence: 'revision-3' } }, () => 'other occurrence'));
  assert.equal(f.operations.get(lease.operationId).state, 'in-flight');
  assert.equal(f.operations.list().length, 2);
});
await check('same payload may execute for distinct legal occurrences but not across tenant spoofing', async () => {
  const f = fixture(); let effects = 0;
  const manifest = createEffectManifest('write', { idempotency: 'request-hash' });
  for (const occurrence of ['revision-2', 'revision-3']) await f.gateway.invoke({ ...f.request, manifest, operation: { ...f.identity, occurrence } }, () => ++effects);
  assert.equal(effects, 2);
  await assert.rejects(f.gateway.invoke({ ...f.request, operation: { ...f.identity, tenantId: 'other' } }, () => ++effects));
  assert.equal(effects, 2);
});
await check('legacy persisted raw keys are not bypassed by key migration', async () => {
  const legacy = new InMemoryIdempotencyStore();
  legacy.begin('old-raw-key', 'legacy-request-without-tenant');
  legacy.complete('old-raw-key', 'legacy-request-without-tenant', 'private-old-result');
  const f = fixture(legacy); let effects = 0;
  await assert.rejects(f.gateway.invoke({ ...f.request, operation: undefined, idempotencyKey: 'old-raw-key' }, () => ++effects));
  assert.equal(effects, 0);
});
await check('legacy same-key calls cannot replay another tenant result', async () => {
  const f = fixture(); let effects = 0;
  const request = { ...f.request, operation: undefined, idempotencyKey: 'legacy-shared-key' };
  await f.gateway.invoke(request, () => { effects++; return 'tenant-a-private'; });
  const context = f.contexts.issue({ scope: 'tenant', tenantId: 'b', principal: { kind: 'host-session', id: 'fixture-b' },
    capabilities: ['tool:invoke:write'], budget: { tokens: 1, cost: 1, wallClockMs: 0 }, audience: 'fixture', purpose: 'regression' });
  await assert.rejects(f.gateway.invoke({ ...request, context }, () => ++effects));
  assert.equal(effects, 1);
});
await check('legacy request-hash journal entries also remain blocking after tenant binding', async () => {
  const store = new InMemoryIdempotencyStore(), f = fixture(store); let effects = 0;
  const manifest = createEffectManifest('write', { idempotency: 'request-hash' });
  const stable = v => v && typeof v === 'object' ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}` : JSON.stringify(v);
  const oldHash = createHash('sha256').update(stable({ tool: 'write', action: manifest.action, version: manifest.version, args: f.request.args })).digest('hex');
  store.begin(oldHash, oldHash); store.complete(oldHash, oldHash, 'old-effect');
  await assert.rejects(f.gateway.invoke({ ...f.request, operation: undefined, manifest }, () => ++effects));
  assert.equal(effects, 0);
});
function unknownOperation() {
  const ledger = new OperationLedger({ now: () => 100 });
  const lease = ledger.begin({ tenantId: 'a', instanceId: 'work', occurrence: '1' }, 'binding');
  ledger.finish(lease.operationId, lease.attemptId, 'outcome-unknown', 'reply-lost');
  return { ledger, lease };
}
await check('recovery queries before retry and refuses nonterminal absence or failed queries', async () => {
  for (const query of [async () => ({ state: 'not-executed', evidence: 'eventual-index-empty' }), async () => { throw new Error('query unavailable'); }]) {
    const { ledger, lease } = unknownOperation(); let calls = 0;
    const record = await ledger.recover(lease.operationId, { binding: 'binding', query, retry: async () => { calls++; return { state: 'tool-completed', evidence: 'done' }; } }, { retry: true });
    assert.equal(calls, 0); assert.equal(record.state, 'outcome-unknown');
  }
});
await check('terminal no-effect query permits exactly one new attempt', async () => {
  const { ledger, lease } = unknownOperation(), order = [];
  const result = await ledger.recover(lease.operationId, { binding: 'binding',
    query: async () => { order.push('query'); return { state: 'not-executed', terminal: true, evidence: 'remote-terminal-rejection' }; },
    retry: async control => { order.push('retry'); assert.equal(control.idempotencyKey, lease.operationId); assert.notEqual(control.attemptId, lease.attemptId); return { state: 'effect-confirmed', evidence: 'remote-receipt' }; },
  }, { retry: true });
  assert.deepEqual(order, ['query', 'retry']); assert.equal(result.state, 'effect-confirmed'); assert.equal(result.attempts.length, 2);
});
await check('unknown retry requires a live remote operation-key guarantee and preserves its stable key', async () => {
  for (const expiresAt of [99, 200]) {
    const { ledger, lease } = unknownOperation(); let retries = 0;
    const record = await ledger.recover(lease.operationId, { binding: 'binding',
      query: async () => ({ state: 'outcome-unknown', evidence: 'query-pending' }),
      idempotency: { guarantee: 'operation-key', expiresAt, evidence: 'tool-contract-v1' },
      retry: async control => { retries++; assert.equal(control.idempotencyKey, lease.operationId); return { state: 'tool-completed', evidence: 'deduplicated-remote-reply' }; },
    }, { retry: true });
    assert.equal(retries, expiresAt > 100 ? 1 : 0); assert.equal(record.state, expiresAt > 100 ? 'tool-completed' : 'outcome-unknown');
  }
});
await check('positive reconciliation never invents which unknown attempt produced the effect', async () => {
  const { ledger, lease } = unknownOperation();
  const record = await ledger.recover(lease.operationId, { binding: 'binding', query: async () => ({ state: 'effect-confirmed', evidence: 'query-receipt' }) });
  assert.equal(record.state, 'effect-confirmed'); assert.equal(record.attempts[0].state, 'outcome-unknown');
  const restored = new OperationLedger(); restored.restore(JSON.parse(JSON.stringify(ledger.snapshot())));
  assert.equal(restored.get(lease.operationId).state, 'effect-confirmed');
});
await check('cancellation requests do not erase effects and compensation is separately recorded', async () => {
  const { ledger, lease } = unknownOperation(); let compensationCalls = 0;
  const adapter = { binding: 'binding', query: async () => ({ state: 'effect-confirmed', evidence: 'remote-receipt' }),
    cancel: async () => ({ state: 'outcome-unknown', evidence: 'cancel-request-accepted' }),
    compensate: async () => { compensationCalls++; return { confirmed: true, evidence: 'undo-receipt' }; } };
  await ledger.recover(lease.operationId, adapter); await ledger.cancelRemote(lease.operationId, adapter);
  const record = await ledger.compensate(lease.operationId, adapter); await ledger.compensate(lease.operationId, adapter);
  assert.equal(compensationCalls, 1); assert.equal(record.state, 'effect-confirmed'); assert.equal(record.cancelRequested, true); assert.equal(record.compensation.state, 'confirmed');
});
for (const r of results) console.log(`${r.passed ? 'PASS' : 'FAIL'} ${r.name}${r.error ? `: ${r.error}` : ''}`);
const i = process.argv.indexOf('--report'); if (i >= 0) fs.writeFileSync(process.argv[i + 1], JSON.stringify({ suite: 'shared-operations', results }, null, 2));
if (results.some(r => !r.passed)) process.exitCode = 1;
