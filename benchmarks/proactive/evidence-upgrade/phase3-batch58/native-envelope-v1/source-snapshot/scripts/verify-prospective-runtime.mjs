// Run: node --import tsx scripts/verify-prospective-runtime.mjs
import assert from 'node:assert/strict';
import { InvocationDeniedError } from '../src/runtime/invocation-gateway.ts';
import { ProspectiveMemoryRuntime } from '../src/runtime/prospective-memory-runtime.ts';

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
async function checkAsync(name, fn) {
  try {
    await fn();
    passed += 1;
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
function observation(id, type = 'trigger') {
  return { id, source: 'sensor', type, payload: { ready: true }, receivedAt: 1000 };
}
function proposal(occurrence = 'ONCE') {
  return {
    objective: 'notify when ready',
    action: { kind: 'demo', parameters: { message: 'ready' } },
    condition: { kind: 'observation', source: 'sensor', type: 'trigger', payloadEquals: { ready: true } },
    occurrence,
    observation: observation('formation', 'formation'),
  };
}

const calls = [];
let mode = 'success';
const runtime = new ProspectiveMemoryRuntime({}, {
  hasTool: (name) => name === 'demo',
  issueTool: async (name, args, tenantId) => {
    calls.push({ name, args, tenantId });
    if (mode === 'denied') throw new InvocationDeniedError('CAPABILITY_MISSING', 'preflight denied', { executionNotStarted: true });
    if (mode === 'failed') throw new Error('tool failed');
    return { ok: true };
  },
});

check('read APIs start empty', () => {
  assert.deepEqual(runtime.list(), []);
  assert.equal(runtime.get('missing'), undefined);
  assert.equal(runtime.getStatus('missing'), undefined);
  assert.equal(runtime.stats().pending, 0);
});
const formed = runtime.form(proposal());
check('formation records pending intention', () => assert.equal(runtime.get(formed.id)?.status, 'pending'));
check('formation observation cannot activate', () => assert.deepEqual(runtime.assess(observation('formation', 'formation')).map((entry) => entry.kind), ['wait']));
check('matching observation produces act proposal', () => {
  const probe = new ProspectiveMemoryRuntime({}, { hasTool: () => true, issueTool: async () => ({ ok: true }) });
  probe.form(proposal());
  assert.equal(probe.assess(observation('probe-cue'))[0]?.kind, 'act');
});
check('runtime observe is read-only and never invokes tools', () => {
  let calls = 0;
  const probe = new ProspectiveMemoryRuntime({}, { hasTool: () => true, issueTool: async () => { calls += 1; return { ok: true }; } });
  const formed = probe.form(proposal());
  const preview = probe.observe(observation('observe-cue'));
  assert.equal(preview[0]?.kind, 'act');
  assert.equal(Object.hasOwn(preview[0], 'proposal'), false);
  assert.equal(calls, 0);
  assert.equal(probe.stats().liveProposals, 0);
  assert.equal(probe.getStatus(formed.id), 'pending');
});

await checkAsync('automatic selected enactment rejects manual intentions', async () => {
  let autoCalls = 0;
  const probe = new ProspectiveMemoryRuntime({}, {
    hasTool: () => true,
    issueTool: async () => ({ ok: true }),
    issueAutoTool: async () => { autoCalls += 1; return { ok: true }; },
  });
  const formed = probe.form(proposal());
  const result = await probe.enactAutoSelected(observation('auto-manual-cue'), [formed.id]);
  assert.equal(result.kind, 'not-issued');
  assert.equal(autoCalls, 0);
  assert.equal(probe.getStatus(formed.id), 'pending');
  assert.equal(probe.stats().liveProposals, 0);
});

await checkAsync('automatic selected enactment uses only the trusted auto issuer', async () => {
  let manualCalls = 0;
  let autoCalls = 0;
  const probe = new ProspectiveMemoryRuntime({}, {
    hasTool: () => true,
    issueTool: async () => { manualCalls += 1; return { ok: true }; },
    issueAutoTool: async (offered) => { autoCalls += 1; assert.equal(offered.action.automation, 'auto'); return { ok: true }; },
  });
  const formed = probe.form({ ...proposal(), action: { kind: 'demo', parameters: { message: 'ready' }, automation: 'auto' } });
  const result = await probe.enactAutoSelected(observation('auto-cue'), [formed.id]);
  assert.equal(result.kind, 'issued');
  assert.equal(autoCalls, 1);
  assert.equal(manualCalls, 0);
  assert.equal(probe.getStatus(formed.id), 'issued');
});

await checkAsync('automatic selected enactment fails closed without an auto issuer', async () => {
  const probe = new ProspectiveMemoryRuntime({}, { hasTool: () => true, issueTool: async () => ({ ok: true }) });
  const formed = probe.form({ ...proposal(), action: { kind: 'demo', parameters: { message: 'ready' }, automation: 'auto' } });
  const result = await probe.enactAutoSelected(observation('auto-no-issuer-cue'), [formed.id]);
  assert.equal(result.kind, 'not-issued');
  assert.equal(probe.getStatus(formed.id), 'pending');
  assert.equal(probe.stats().liveProposals, 0);
});

await checkAsync('automatic selected enactment rejects recursive prospective issuance', async () => {
  let autoCalls = 0;
  const probe = new ProspectiveMemoryRuntime({}, {
    hasTool: () => true,
    issueTool: async () => ({ ok: true }),
    issueAutoTool: async () => { autoCalls += 1; return { ok: true }; },
  });
  const formed = probe.form({ ...proposal(), action: { kind: 'prospective_memory', automation: 'auto' } });
  const result = await probe.enactAutoSelected(observation('auto-recursive-cue'), [formed.id]);
  assert.equal(result.kind, 'not-issued');
  assert.equal(autoCalls, 0);
  assert.equal(probe.getStatus(formed.id), 'pending');
  assert.equal(probe.stats().liveProposals, 0);
});

await checkAsync('denied issuance does not retire or invoke', async () => {
  mode = 'denied';
  const result = await runtime.enact(observation('cue-denied'));
  assert.equal(result.kind, 'not-issued');
  assert.equal(runtime.getStatus(formed.id), 'pending');
});
await checkAsync('failed issuance does not retire or allow an unverified retry', async () => {
  let attempts = 0;
  const failedRuntime = new ProspectiveMemoryRuntime({}, { hasTool: () => true,
    issueTool: async () => { attempts++; throw new Error('reply lost after tool start'); } });
  const failedIntention = failedRuntime.form(proposal());
  const result = await failedRuntime.enact(observation('cue-failed'));
  assert.equal(result.kind, 'not-issued');
  assert.equal(failedRuntime.getStatus(failedIntention.id), 'pending');
  await failedRuntime.enact(observation('cue-retry'));
  assert.equal(attempts, 1);
});
await checkAsync('unknown tool fails closed', async () => {
  const unknown = runtime.form({ ...proposal(), objective: 'unknown', action: { kind: 'missing' } });
  const result = await runtime.enact(observation('cue-unknown'));
  assert.equal(result.kind, 'not-issued');
  assert.equal(runtime.getStatus(unknown.id), 'pending');
});
await checkAsync('recursive prospective issuance is refused', async () => {
  const recursive = runtime.form({ ...proposal(), objective: 'recursive', action: { kind: 'prospective_memory' } });
  const result = await runtime.enact(observation('cue-recursive'));
  assert.equal(result.kind, 'not-issued');
  assert.equal(runtime.getStatus(recursive.id), 'pending');
});
check('blocked intentions remain independent and cancellable', () => {
  for (const intention of runtime.list({ status: 'pending' })) {
    if (intention.objective === 'unknown' || intention.objective === 'recursive') {
      runtime.cancel(intention.id, observation(`cancel-${intention.objective}`, 'resolution'));
    }
  }
});
await checkAsync('successful authorized tool call retires once', async () => {
  mode = 'success';
  const before = calls.length;
  const result = await runtime.enact(observation('cue-success'));
  assert.equal(result.kind, 'issued', JSON.stringify(result));
  assert.match(result.receiptId, /^[0-9a-f]{64}$/);
  assert.equal(calls.length, before + 1);
  assert.deepEqual(calls.at(-1), { name: 'demo', args: { message: 'ready' }, tenantId: undefined });
  assert.equal(runtime.getStatus(formed.id), 'issued');
});
await checkAsync('issued one-shot intention does not issue twice', async () => {
  const before = calls.length;
  const result = await runtime.enact(observation('cue-after'));
  assert.equal(result.kind, 'not-issued');
  assert.equal(calls.length, before);
});

const recurring = runtime.form(proposal('RECURRING'));
await checkAsync('recurring duplicate observation is suppressed', async () => {
  const before = calls.length;
  const first = await runtime.enact(observation('repeat-1'));
  const second = await runtime.enact(observation('repeat-1'));
  assert.equal(first.kind, 'issued');
  assert.equal(second.kind, 'not-issued');
  assert.equal(calls.length, before + 1);
});
await checkAsync('recurring distinct observation issues again', async () => {
  const before = calls.length;
  const result = await runtime.enact(observation('repeat-2'));
  assert.equal(result.kind, 'issued', JSON.stringify(result));
  assert.equal(calls.length, before + 1);
  assert.equal(runtime.get(recurring.id)?.generation, 2);
});

const pending = runtime.form(proposal());
const serialized = runtime.serialize();
const restored = new ProspectiveMemoryRuntime({}, { hasTool: () => true, issueTool: async (name, args, tenantId) => { calls.push({ name, args, tenantId }); return { ok: true }; } });
restored.deserialize(serialized);
check('snapshot restores pending intention without live token', () => {
  assert.equal(restored.getStatus(pending.id), 'pending');
  assert.equal(restored.stats().liveProposals, 0);
});
check('export remains parseable and versioned', () => {
  assert.equal(JSON.parse(restored.export()).version, 2);
});
check('cancel requires evidence and is terminal', () => {
  const cancelled = restored.cancel(pending.id, observation('cancel-evidence', 'resolution'));
  assert.equal(cancelled.status, 'cancelled');
});
check('satisfy requires evidence and is terminal', () => {
  const another = restored.form(proposal());
  assert.equal(restored.satisfy(another.id, observation('satisfy-evidence', 'resolution')).status, 'satisfied');
});
check('expiry sweep retires overdue intention', () => {
  const another = restored.form({ ...proposal(), expiresAt: Date.now() + 1000 });
  const expired = restored.expireSweep(observation('expiry-evidence', 'resolution'), Date.now() + 1001);
  assert.ok(expired.some((entry) => entry.id === another.id));
  assert.equal(restored.getStatus(another.id), 'expired');
});

const revised = restored.form({ ...proposal(), condition: { kind: 'observation', source: 'sensor', type: 'revised-trigger', payloadEquals: { ready: true } } });
restored.revise(revised.id, {
  expectedRevision: 0,
  action: { kind: 'demo', parameters: { message: 'revised' } },
  reason: 'runtime-forwarding',
}, observation('revision-evidence', 'resolution'));
check('runtime forwards atomic revision and preserves audit', () => {
  assert.equal(restored.get(revised.id)?.revision, 1);
  assert.equal(restored.get(revised.id)?.audit.at(-1)?.kind, 'revised');
  assert.equal(restored.get(revised.id)?.action.parameters.message, 'revised');
});
await checkAsync('restored revised action issues through the same runtime authority path', async () => {
  const before = calls.length;
  const result = await restored.enact(observation('revision-cue', 'revised-trigger'));
  assert.equal(result.kind, 'issued');
  assert.equal(calls.length, before + 1);
  assert.deepEqual(calls.at(-1), { name: 'demo', args: { message: 'revised' }, tenantId: undefined });
});

await checkAsync('batch enactment forwards every matching intention through the runtime authority path', async () => {
  const batchCalls = [];
  const batchRuntime = new ProspectiveMemoryRuntime({}, {
    hasTool: (name) => name === 'demo',
    issueTool: async (name, args, tenantId) => {
      batchCalls.push({ name, args, tenantId });
      return { ok: true };
    },
  });
  const first = batchRuntime.form({ ...proposal(), objective: 'batch runtime first', action: { kind: 'demo', parameters: { message: 'first' } } });
  const second = batchRuntime.form({ ...proposal(), objective: 'batch runtime second', action: { kind: 'demo', parameters: { message: 'second' } } });
  const result = await batchRuntime.enactAll(observation('batch-runtime-cue'));
  assert.equal(result.kind, 'issued');
  assert.deepEqual(result.issued.map((entry) => entry.intention.id).sort(), [first.id, second.id].sort());
  assert.equal(batchCalls.length, 2);
  assert.equal(batchRuntime.getStatus(first.id), 'issued');
  assert.equal(batchRuntime.getStatus(second.id), 'issued');
  assert.equal(batchRuntime.stats().liveProposals, 0);
});

console.log(JSON.stringify({ passed, failed }));
if (failed > 0) process.exitCode = 1;
