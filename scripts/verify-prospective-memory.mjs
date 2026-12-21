// Run: node --import tsx scripts/verify-prospective-memory.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { ProspectiveMemory } from '../src/prospective-memory.ts';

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

function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
}

function observation(id, receivedAt, overrides = {}) {
  return {
    id,
    source: 'sensor',
    type: 'temperature',
    tenantId: 'tenant-a',
    payload: { value: 80, nested: { unit: 'C' } },
    receivedAt,
    ...overrides,
  };
}

function reference(value) {
  const { digest: _digest, ...body } = value;
  return {
    source: body.source,
    observationId: body.id,
    receivedAt: body.receivedAt,
    digest: createHash('sha256').update(canonical(body)).digest('hex'),
  };
}

function cueCondition(overrides = {}) {
  return {
    kind: 'observation',
    source: 'sensor',
    type: 'temperature',
    tenantId: 'tenant-a',
    payloadEquals: { value: 80 },
    ...overrides,
  };
}

function proposal(value, overrides = {}) {
  return {
    objective: 'Investigate the temperature threshold',
    action: { kind: 'notify', target: 'operator', parameters: { urgency: 'high' } },
    condition: cueCondition(),
    occurrence: 'ONCE',
    observation: value,
    tenantId: 'tenant-a',
    ...overrides,
  };
}

let clockState = { value: 0 };
function controlled(start = 0) {
  clockState = { value: start };
  return { now: () => clockState.value, set: (value) => { clockState.value = value; } };
}

function act(memory, value) {
  const result = memory.assess(value).find((entry) => entry.intentionId !== undefined);
  assert.equal(result.kind, 'act');
  return result.proposal;
}

console.log('\nProspective memory verification');

await check('formation observation cannot prematurely activate or resolve', () => {
  const time = controlled();
  const memory = new ProspectiveMemory({ now: time.now });
  const seed = observation('seed', 0);
  const intention = memory.form(proposal(seed));
  assert.equal(memory.assess(seed)[0].kind, 'wait');
  assert.equal(memory.assess(seed)[0].reason, 'formation-cue');
  assert.equal(memory.getStatus(intention.id), 'pending');
  assert.throws(() => memory.cancel(intention.id, seed), /formation observation/);
  assert.throws(() => memory.satisfy(intention.id, reference(seed)), /formation observation/);
});

await check('payload subset mismatch waits and a later exact cue acts', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  const intention = memory.form(proposal(observation('seed', 0, { payload: { value: 10 } })));
  assert.equal(memory.assess(observation('wrong', 1, { payload: { value: 81 } }))[0].kind, 'wait');
  assert.equal(memory.assess(observation('right', 2))[0].kind, 'act');
  assert.equal(memory.getStatus(intention.id), 'pending');
});

await check('tenant mismatch fails closed', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  memory.form(proposal(observation('seed', 0)));
  assert.equal(memory.assess(observation('other-tenant', 1, { tenantId: 'tenant-b' }))[0].reason, 'tenant-mismatch');
});

await check('tenant-scoped assessment filters before reserving proposals', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  const tenantA = memory.form(proposal(observation('seed-a', 0)));
  const tenantB = memory.form(proposal(observation('seed-b', 0, { tenantId: 'tenant-b' }), {
    tenantId: 'tenant-b',
    condition: cueCondition({ tenantId: 'tenant-b' }),
  }));
  const before = memory.stats().evidence;
  assert.deepEqual(memory.assess(observation('wrong-scope', 1, { tenantId: 'tenant-a' }), 'tenant-b'), [{ kind: 'wait', reason: 'tenant-mismatch' }]);
  assert.equal(memory.stats().evidence, before);
  const assessments = memory.assess(observation('cue-b', 1, { tenantId: 'tenant-b' }), 'tenant-b');
  assert.ok(assessments.some((entry) => entry.intentionId === tenantB.id && entry.kind === 'act'));
  assert.ok(assessments.every((entry) => entry.intentionId !== tenantA.id));
  assert.equal(memory.stats().liveProposals, 1);
  assert.equal(memory.getStatus(tenantA.id), 'pending');
});

await check('read-only observe reports acts without reserving and permits later enactment', async () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  const intention = memory.form(proposal(observation('observe-seed', 0)));
  const cue = observation('observe-cue', 1);
  const preview = memory.observe(cue);
  const candidate = preview.find((entry) => entry.intentionId === intention.id);
  assert.equal(candidate.kind, 'act');
  assert.equal(Object.hasOwn(candidate, 'proposal'), false);
  assert.equal(memory.stats().liveProposals, 0);
  assert.equal(memory.getStatus(intention.id), 'pending');
  const result = await memory.enact(cue, (offered) => ({ issued: true, receiptId: `receipt-${offered.intentionId}` }));
  assert.equal(result.kind, 'issued');
  assert.equal(result.intention.id, intention.id);
  assert.equal(memory.stats().liveProposals, 0);
});

await check('tenant-scoped observe includes system intentions bound to that tenant condition', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  const formation = observation('condition-tenant-seed', 0);
  delete formation.tenantId;
  const intention = memory.form(proposal(formation, {
    tenantId: undefined,
    condition: cueCondition({ tenantId: 'tenant-a' }),
  }));
  const preview = memory.observe(observation('condition-tenant-cue', 1), 'tenant-a');
  assert.ok(preview.some((entry) => entry.intentionId === intention.id && entry.kind === 'act'));
  const foreign = memory.observe(observation('condition-tenant-foreign', 2, { tenantId: 'tenant-b' }), 'tenant-b');
  assert.ok(foreign.every((entry) => entry.intentionId !== intention.id));
  assert.equal(memory.stats().liveProposals, 0);
});

await check('tenant-scoped enactment issues only the matching tenant', async () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  const tenantA = memory.form(proposal(observation('seed-a', 0)));
  memory.form(proposal(observation('seed-b', 0, { tenantId: 'tenant-b' }), {
    tenantId: 'tenant-b',
    condition: cueCondition({ tenantId: 'tenant-b' }),
  }));
  let issuedTenant;
  const result = await memory.enact(observation('cue-b', 1, { tenantId: 'tenant-b' }), (proposal) => {
    issuedTenant = proposal.tenantId;
    return { issued: true, receiptId: 'tenant-b-receipt' };
  }, 'tenant-b');
  assert.equal(result.kind, 'issued');
  assert.equal(issuedTenant, 'tenant-b');
  assert.equal(memory.getStatus(tenantA.id), 'pending');
});

await check('tenant-scoped expiry cannot retire another tenant and rejects foreign support', () => {
  const time = controlled();
  const memory = new ProspectiveMemory({ now: time.now });
  const tenantA = memory.form(proposal(observation('seed-a', 0), { expiresAt: 10 }));
  const tenantB = memory.form(proposal(observation('seed-b', 0, { tenantId: 'tenant-b' }), {
    tenantId: 'tenant-b',
    condition: cueCondition({ tenantId: 'tenant-b' }),
    expiresAt: 10,
  }));
  time.set(10);
  const before = memory.serialize();
  assert.throws(() => memory.expireSweep(observation('foreign-proof', 9, { tenantId: 'tenant-a' }), 10, 'tenant-b'), /tenant/);
  assert.equal(memory.serialize(), before);
  const expired = memory.expireSweep(observation('tenant-b-proof', 9, { tenantId: 'tenant-b' }), 10, 'tenant-b');
  assert.deepEqual(expired.map((entry) => entry.id), [tenantB.id]);
  assert.equal(memory.getStatus(tenantA.id), 'pending');
  assert.equal(memory.getStatus(tenantB.id), 'expired');
});

await check('observation type and source mismatch fail closed', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  memory.form(proposal(observation('seed', 0)));
  assert.equal(memory.assess(observation('wrong-type', 1, { type: 'humidity' }))[0].kind, 'wait');
  assert.equal(memory.assess(observation('wrong-source', 2, { source: 'manual' }))[0].kind, 'wait');
});

await check('notBefore creates wait then later activation', () => {
  const time = controlled();
  const memory = new ProspectiveMemory({ now: time.now });
  memory.form(proposal(observation('seed', 0), { condition: cueCondition({ receivedAt: { notBefore: 10, notAfter: 20 } }) }));
  time.set(5);
  assert.equal(memory.assess(observation('early', 5))[0].kind, 'wait');
  time.set(10);
  assert.equal(memory.assess(observation('on-time', 10))[0].kind, 'act');
});

await check('notAfter rejects late observations', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  memory.form(proposal(observation('seed', 0), { condition: cueCondition({ receivedAt: { notAfter: 5 } }) }));
  assert.equal(memory.assess(observation('late', 6))[0].kind, 'wait');
});

await check('insufficient distinct support returns observe, then act', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  const intention = memory.form(proposal(observation('seed', 0, { payload: { value: 1 } }), { condition: cueCondition({ minSupport: 2 }) }));
  const first = memory.assess(observation('support-1', 1))[0];
  assert.equal(first.kind, 'observe');
  assert.equal(first.reason, 'support-pending');
  assert.equal(memory.assess(observation('support-2', 2))[0].kind, 'act');
  assert.equal(memory.getStatus(intention.id), 'pending');
});

await check('observe-only support never issues', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  memory.form(proposal(observation('seed', 0), { condition: cueCondition({ onMatch: 'observe', minSupport: 1 }) }));
  assert.equal(memory.assess(observation('cue-1', 1))[0].kind, 'observe');
  const second = memory.assess(observation('cue-2', 2))[0];
  assert.equal(second.kind, 'observe');
  assert.equal(second.reason, 'observe-only');
  assert.equal(second.proposal, undefined);
});

await check('ALL composition requires every declarative leaf', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  memory.form(proposal(observation('seed', 0), {
    condition: { kind: 'all', conditions: [cueCondition(), { kind: 'observation', source: 'sensor', type: 'temperature', payloadEquals: { nested: { unit: 'C' } } }] },
  }));
  assert.equal(memory.assess(observation('partial', 1, { payload: { value: 80, nested: { unit: 'F' } } }))[0].kind, 'wait');
  assert.equal(memory.assess(observation('complete', 2))[0].kind, 'act');
});

await check('named evidence predicate requires a supporting recorded claim', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  const seed = observation('seed', 0, { evidence: [{ kind: 'approval', value: { approved: true } }] });
  memory.form(proposal(seed, {
    condition: { kind: 'evidence', evidenceKind: 'approval', valueEquals: { approved: true }, support: [reference(seed)] },
  }));
  assert.equal(memory.assess(observation('no-claim', 1))[0].kind, 'wait');
  assert.equal(memory.assess(observation('claim', 2, { evidence: [{ kind: 'approval', value: { approved: true } }] }))[0].kind, 'act');
});

await check('unknown evidence support and executable predicates are rejected at formation', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  const seed = observation('seed', 0, { evidence: [{ kind: 'approval', value: true }] });
  assert.throws(() => memory.form(proposal(seed, {
    condition: { kind: 'evidence', evidenceKind: 'approval', valueEquals: true, support: [reference(observation('missing', 0))] },
  })), /unknown or ambiguous/);
  assert.throws(() => memory.form(proposal(seed, { condition: { kind: 'predicate', fn: '() => true' } })), /unknown or executable/);
  assert.equal(memory.stats().intentions, 0);
});

await check('logically contradictory ALL conditions are rejected', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  const seed = observation('seed', 0);
  assert.throws(() => memory.form(proposal(seed, {
    condition: { kind: 'all', conditions: [cueCondition(), cueCondition({ source: 'other-source' })] },
  })), /unsatisfiable/);
  assert.throws(() => memory.form(proposal(seed, {
    condition: { kind: 'all', deadline: 5, conditions: [cueCondition({ receivedAt: { notBefore: 10 } })] },
  })), /unsatisfiable/);
  assert.throws(() => memory.form(proposal(seed, { condition: cueCondition({ tenantId: 'tenant-b' }) })), /cannot match/);
  assert.equal(memory.stats().intentions, 0);
});

await check('denied issuer does not consume ONCE and retry succeeds', async () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  const intention = memory.form(proposal(observation('seed', 0)));
  const cue = observation('cue', 1);
  let calls = 0;
  const denied = await memory.enact(cue, () => { calls += 1; return { issued: false }; });
  assert.equal(denied.kind, 'not-issued');
  assert.equal(calls, 1);
  assert.equal(memory.getStatus(intention.id), 'pending');
  const issued = await memory.enact(cue, () => { calls += 1; return { issued: true, receiptId: 'receipt-1' }; });
  assert.equal(issued.kind, 'issued');
  assert.equal(calls, 2);
  assert.equal(memory.getStatus(intention.id), 'issued');
});

await check('thrown issuer remains unknown and cannot be blindly retried', async () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  const intention = memory.form(proposal(observation('seed', 0)));
  const cue = observation('cue', 1);
  const thrown = await memory.enact(cue, () => { throw new Error('gateway down'); });
  assert.equal(thrown.reason, 'outcome-unknown');
  assert.equal(memory.getStatus(intention.id), 'pending');
  let calls = 0;
  assert.equal((await memory.enact(cue, () => { calls++; return { issued: true, receiptId: 'ok' }; })).kind, 'not-issued');
  assert.equal(calls, 0);
});

await check('receipt-less completion releases capability but preserves execution fact', async () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  const intention = memory.form(proposal(observation('seed', 0)));
  const cue = observation('cue', 1);
  assert.equal((await memory.enact(cue, () => ({ issued: true, receiptId: ' ' }))).reason, 'issuer-receipt-missing');
  assert.equal((await memory.enact(cue, () => null)).reason, 'operation-tool-completed');
  assert.equal(memory.getStatus(intention.id), 'pending');
  assert.equal((await memory.enact(cue, () => ({ issued: true, receiptId: 'finally' }))).kind, 'not-issued');
  assert.equal(memory.executionRecords()[0].state, 'tool-completed');
});

await check('assessment does not retire; explicit commit is single-use', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  const intention = memory.form(proposal(observation('seed', 0)));
  const token = act(memory, observation('cue', 1));
  assert.equal(memory.getStatus(intention.id), 'pending');
  const committed = memory.commitIssued(token.token, 'explicit-receipt');
  assert.equal(committed.status, 'issued');
  assert.equal(committed.issuanceReceiptId, 'explicit-receipt');
  assert.throws(() => memory.commitIssued(token.token, 'replay'), /replayed/);
});

await check('empty explicit receipt leaves a valid token usable', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  memory.form(proposal(observation('seed', 0)));
  const token = act(memory, observation('cue', 1));
  assert.throws(() => memory.commitIssued(token.token, ''), /nonempty/);
  assert.equal(memory.commitIssued(token.token, 'valid').status, 'issued');
});

await check('token expiry is deterministic with injected clock', () => {
  const time = controlled(100);
  const memory = new ProspectiveMemory({ now: time.now, proposalTtlMs: 10 });
  const intention = memory.form(proposal(observation('seed', 100)));
  const token = act(memory, observation('cue', 101)).token;
  time.set(109);
  assert.equal(memory.commitIssued(token, 'too-early').status, 'issued');
  assert.equal(memory.getStatus(intention.id), 'issued');

  const second = new ProspectiveMemory({ now: time.now, proposalTtlMs: 10 });
  second.form(proposal(observation('seed-2', 109)));
  const expiring = act(second, observation('cue-2', 109)).token;
  time.set(119);
  assert.throws(() => second.commitIssued(expiring, 'expired'), /expired/);
  assert.equal(second.assess(observation('cue-2', 109))[0].kind, 'act');
});

await check('tampered token is rejected', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  memory.form(proposal(observation('seed', 0)));
  const token = act(memory, observation('cue', 1)).token;
  assert.throws(() => memory.commitIssued(`${token}x`, 'tampered-receipt'), /unknown, replayed/);
});

await check('successful issuance is not external satisfaction', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  const intention = memory.form(proposal(observation('seed', 0)));
  const issued = memory.commitIssued(act(memory, observation('cue', 1)).token, 'receipt');
  assert.equal(issued.status, 'issued');
  assert.equal(issued.audit.at(-1).kind, 'issued');
  const satisfied = memory.satisfy(intention.id, observation('done', 2, { type: 'completion' }));
  assert.equal(satisfied.status, 'satisfied');
  assert.deepEqual(satisfied.audit.map((entry) => entry.kind), ['formed', 'issued', 'satisfied']);
  assert.equal(satisfied.issuanceReceiptId, 'receipt');
});

await check('satisfaction before issuance is evidence-backed', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  const intention = memory.form(proposal(observation('seed', 0)));
  const done = observation('already-done', 1, { type: 'completion' });
  const satisfied = memory.satisfy(intention.id, done);
  assert.equal(satisfied.status, 'satisfied');
  assert.equal(satisfied.audit.at(-1).observation.digest, reference(done).digest);
  assert.equal(memory.assess(observation('cue', 2)).length, 0);
});

await check('RECURRING suppresses same observation and allows distinct later activation', async () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  const intention = memory.form(proposal(observation('seed', 0), { occurrence: 'RECURRING' }));
  const first = observation('cue-1', 1);
  assert.equal((await memory.enact(first, () => ({ issued: true, receiptId: 'r1' }))).kind, 'issued');
  assert.equal(memory.getStatus(intention.id), 'pending');
  assert.equal(memory.assess(first)[0].reason, 'already-issued');
  let calls = 0;
  assert.equal((await memory.enact(first, () => { calls += 1; return { issued: true, receiptId: 'duplicate' }; })).kind, 'not-issued');
  assert.equal(calls, 0);
  assert.equal((await memory.enact(observation('cue-2', 2), () => ({ issued: true, receiptId: 'r2' }))).kind, 'issued');
  const current = memory.get(intention.id);
  assert.equal(current.generation, 2);
  assert.equal(current.issuedObservationIds.length, 2);
  assert.equal(current.status, 'pending');
});

await check('concurrent enactment cannot invoke twice for one observation', async () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  memory.form(proposal(observation('seed', 0), { occurrence: 'RECURRING' }));
  const cue = observation('cue', 1);
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const first = memory.enact(cue, async () => { calls += 1; await gate; return { issued: true, receiptId: 'r1' }; });
  const second = await memory.enact(cue, () => { calls += 1; return { issued: true, receiptId: 'r2' }; });
  assert.equal(second.kind, 'not-issued');
  assert.equal(calls, 1);
  release();
  assert.equal((await first).kind, 'issued');
});

await check('batch enactment issues every matching intention exactly once', async () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  const first = memory.form(proposal(observation('batch-seed-a', 0), { objective: 'batch first' }));
  const second = memory.form(proposal(observation('batch-seed-b', 0), { objective: 'batch second' }));
  const calls = [];
  const result = await memory.enactAll(observation('batch-cue', 1), async (offered) => {
    calls.push(offered.intentionId);
    return { issued: true, receiptId: `receipt-${offered.intentionId}` };
  });
  assert.equal(result.kind, 'issued');
  assert.deepEqual(result.issued.map((entry) => entry.intention.id).sort(), [first.id, second.id].sort());
  assert.deepEqual(calls.sort(), [first.id, second.id].sort());
  assert.equal(result.notIssued.length, 0);
  assert.equal(result.remainingActCount, 0);
  assert.equal(memory.stats().liveProposals, 0);
  assert.equal(memory.getStatus(first.id), 'issued');
  assert.equal(memory.getStatus(second.id), 'issued');
});

await check('batch enactment isolates issuer failure and releases unused reservations', async () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  const first = memory.form(proposal(observation('failure-seed-a', 0), { objective: 'failure first' }));
  const second = memory.form(proposal(observation('failure-seed-b', 0), { objective: 'failure second' }));
  const result = await memory.enactAll(observation('failure-cue', 1), async (offered) => {
    if (offered.intentionId === first.id) throw new Error('first issuer failed');
    return { issued: true, receiptId: `receipt-${offered.intentionId}` };
  });
  assert.equal(result.kind, 'partial');
  assert.equal(result.issued.length, 1);
  assert.equal(result.issued[0].intention.id, second.id);
  assert.deepEqual(result.notIssued, [{ intentionId: first.id, reason: 'outcome-unknown' }]);
  assert.equal(memory.getStatus(first.id), 'pending');
  assert.equal(memory.getStatus(second.id), 'issued');
  assert.equal(memory.stats().liveProposals, 0);
});

await check('batch enactment bound releases surplus proposals for later observations', async () => {
  const memory = new ProspectiveMemory({ maxEnactmentsPerObservation: 1, now: () => 0 });
  const intentions = Array.from({ length: 3 }, (_, index) => memory.form(proposal(
    observation(`limited-seed-${index}`, 0),
    { objective: `limited ${index}` },
  )));
  const cue = observation('limited-cue', 1);
  const first = await memory.enactAll(cue, (offered) => ({ issued: true, receiptId: `receipt-${offered.intentionId}` }));
  assert.equal(first.kind, 'partial');
  assert.equal(first.issued.length, 1);
  assert.equal(first.remainingActCount, 2);
  assert.equal(memory.stats().liveProposals, 0);
  const second = await memory.enactAll(cue, (offered) => ({ issued: true, receiptId: `receipt-${offered.intentionId}` }));
  assert.equal(second.kind, 'partial');
  assert.equal(second.issued.length, 1);
  assert.equal(second.remainingActCount, 1);
  assert.equal(memory.stats().liveProposals, 0);
  assert.equal(intentions.filter((entry) => memory.getStatus(entry.id) === 'issued').length, 2);
});

await check('bounded batch enactment rotates recurring intentions without starvation', async () => {
  const memory = new ProspectiveMemory({ maxEnactmentsPerObservation: 1, now: () => 0 });
  const recurring = Array.from({ length: 3 }, (_, index) => memory.form(proposal(
    observation(`fair-seed-${index}`, 0),
    { objective: `fair recurring ${index}`, occurrence: 'RECURRING' },
  )));
  const issuedOrder = [];
  for (let index = 0; index < 4; index += 1) {
    const result = await memory.enactAll(
      observation(`fair-cue-${index}`, index + 1),
      (offered) => ({ issued: true, receiptId: `receipt-${offered.intentionId}` }),
    );
    assert.equal(result.issued.length, 1);
    issuedOrder.push(result.issued[0].intention.id);
  }
  assert.deepEqual(issuedOrder, [recurring[0].id, recurring[1].id, recurring[2].id, recurring[0].id]);
  assert.equal(memory.stats().liveProposals, 0);
});

await check('batch enactment remains tenant-scoped before any proposal is reserved', async () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  const tenantA = memory.form(proposal(observation('batch-tenant-seed-a', 0), {
    tenantId: 'tenant-a',
    condition: cueCondition({ tenantId: 'tenant-a' }),
  }));
  const tenantB = memory.form(proposal(observation('batch-tenant-seed-b', 0, { tenantId: 'tenant-b' }), {
    tenantId: 'tenant-b',
    condition: cueCondition({ tenantId: 'tenant-b' }),
  }));
  const result = await memory.enactAll(
    observation('batch-tenant-cue', 1, { tenantId: 'tenant-a' }),
    (offered) => ({ issued: true, receiptId: `receipt-${offered.intentionId}` }),
    'tenant-a',
  );
  assert.equal(result.kind, 'issued');
  assert.deepEqual(result.issued.map((entry) => entry.intention.id), [tenantA.id]);
  assert.equal(memory.getStatus(tenantA.id), 'issued');
  assert.equal(memory.getStatus(tenantB.id), 'pending');
  assert.equal(memory.stats().liveProposals, 0);
});

await check('batch enactment bound validates its configuration', () => {
  assert.throws(() => new ProspectiveMemory({ maxEnactmentsPerObservation: 0 }), /must be positive/);
  assert.throws(() => new ProspectiveMemory({ maxEnactmentsPerObservation: 1_025 }), /must not exceed 1024/);
});

await check('action automation defaults to manual and rejects invalid values', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  const formed = memory.form(proposal(observation('automation-seed', 0)));
  assert.equal(formed.action.automation, 'manual');
  assert.throws(() => memory.form(proposal(observation('automation-invalid', 0), {
    action: { kind: 'notify', automation: 'unsafe' },
  })), /automation/);
});

await check('selected enactment issues only named intentions and releases other reservations', async () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  const first = memory.form(proposal(observation('selected-seed-a', 0), { objective: 'selected first' }));
  const second = memory.form(proposal(observation('selected-seed-b', 0), { objective: 'selected second' }));
  const third = memory.form(proposal(observation('selected-seed-c', 0), { objective: 'selected third' }));
  const result = await memory.enactSelected(observation('selected-cue', 1), [second.id], (offered) => ({ issued: true, receiptId: `receipt-${offered.intentionId}` }));
  assert.equal(result.kind, 'issued');
  assert.deepEqual(result.issued.map((entry) => entry.intention.id), [second.id]);
  assert.equal(memory.getStatus(first.id), 'pending');
  assert.equal(memory.getStatus(second.id), 'issued');
  assert.equal(memory.getStatus(third.id), 'pending');
  assert.equal(memory.stats().liveProposals, 0);
  const retry = await memory.enactSelected(observation('selected-cue-retry', 2), [first.id, third.id], (offered) => ({ issued: true, receiptId: `receipt-${offered.intentionId}` }));
  assert.deepEqual(new Set(retry.issued.map((entry) => entry.intention.id)), new Set([first.id, third.id]));
  assert.equal(memory.stats().liveProposals, 0);
});

await check('selected enactment respects the per-observation bound', async () => {
  const memory = new ProspectiveMemory({ maxEnactmentsPerObservation: 1, now: () => 0 });
  const first = memory.form(proposal(observation('selected-bound-a', 0), { objective: 'bound first' }));
  const second = memory.form(proposal(observation('selected-bound-b', 0), { objective: 'bound second' }));
  const result = await memory.enactSelected(observation('selected-bound-cue', 1), [second.id, first.id], (offered) => ({ issued: true, receiptId: `receipt-${offered.intentionId}` }));
  assert.equal(result.kind, 'partial');
  assert.equal(result.issued.length, 1);
  assert.equal(result.remainingActCount, 1);
  assert.equal(memory.stats().liveProposals, 0);
});

await check('evidence-backed cancellation prevents any later issue', async () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  const intention = memory.form(proposal(observation('seed', 0)));
  const support = observation('cancel-proof', 1, { type: 'cancellation' });
  const cancelled = memory.cancel(intention.id, support);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.audit.at(-1).observation.digest, reference(support).digest);
  let calls = 0;
  assert.equal((await memory.enact(observation('cue', 2), () => { calls += 1; return { issued: true, receiptId: 'no' }; })).kind, 'not-issued');
  assert.equal(calls, 0);
  assert.throws(() => memory.cancel(intention.id, observation('again', 3)), /only pending/);
});

await check('expiry sweeps only deadlines and preserves expiry evidence', () => {
  const time = controlled();
  const memory = new ProspectiveMemory({ now: time.now });
  const intention = memory.form(proposal(observation('seed', 0), { expiresAt: 10 }));
  const support = observation('clock-proof', 9, { type: 'clock' });
  memory.assess(support);
  time.set(10);
  const expired = memory.expireSweep(reference(support));
  assert.equal(expired.length, 1);
  assert.equal(expired[0].status, 'expired');
  assert.equal(expired[0].audit.at(-1).kind, 'expired');
  assert.equal(expired[0].audit.at(-1).observation.digest, reference(support).digest);
  assert.equal(memory.expireSweep(reference(support)).length, 0);
});

await check('expiry rejects unknown or formation evidence atomically', () => {
  const time = controlled();
  const memory = new ProspectiveMemory({ now: time.now });
  const seed = observation('seed', 0);
  const intention = memory.form(proposal(seed, { expiresAt: 10 }));
  time.set(10);
  const before = memory.serialize();
  assert.throws(() => memory.expireSweep(reference(observation('unknown', 9))), /unknown or ambiguous/);
  assert.throws(() => memory.expireSweep(seed), /formation observation/);
  assert.equal(memory.serialize(), before);
  assert.equal(memory.getStatus(intention.id), 'pending');
});

await check('cross-session restore preserves recurring dedupe and pending evidence', async () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  const recurring = memory.form(proposal(observation('seed-r', 0), { occurrence: 'RECURRING' }));
  const pending = memory.form(proposal(observation('seed-p', 0), { objective: 'Still pending' }));
  const first = observation('cue-1', 1);
  await memory.enact(first, () => ({ issued: true, receiptId: 'r1' }));
  const restored = new ProspectiveMemory({ now: () => 0 });
  restored.deserialize(memory.serialize());
  assert.equal(restored.getStatus(recurring.id), 'pending');
  assert.equal(restored.getStatus(pending.id), 'pending');
  assert.equal(restored.assess(first)[0].reason, 'already-issued');
  assert.equal((await restored.enact(observation('cue-2', 2), () => ({ issued: true, receiptId: 'r2' }))).kind, 'issued');
  assert.equal(restored.get(recurring.id).issuedObservationIds.length, 2);
  assert.ok(restored.serialize().includes(reference(observation('seed-p', 0)).digest));
});

await check('cross-session restore never revives stale live tokens', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  memory.form(proposal(observation('seed', 0)));
  const token = act(memory, observation('cue', 1)).token;
  const restored = new ProspectiveMemory({ now: () => 0 });
  restored.deserialize(memory.serialize());
  assert.throws(() => restored.commitIssued(token, 'stale'), /restored token/);
  assert.equal(restored.stats().liveProposals, 0);
});

await check('malformed snapshots reject atomically', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  memory.form(proposal(observation('seed', 0)));
  const before = memory.serialize();
  const cases = ['{', 'null', '{}', JSON.stringify({ ...JSON.parse(before), version: 99 }), JSON.stringify({ ...JSON.parse(before), extra: true })];
  for (const snapshot of cases) {
    assert.throws(() => memory.deserialize(snapshot));
    assert.equal(memory.serialize(), before);
  }
});

await check('unsafe snapshot keys and executable conditions reject atomically', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  memory.form(proposal(observation('seed', 0)));
  const before = memory.serialize();
  const unsafe = JSON.parse(before);
  Object.defineProperty(unsafe.observations[0].observation.payload, '__proto__', { value: { polluted: true }, enumerable: true });
  assert.throws(() => memory.deserialize(JSON.stringify(unsafe)), /unsafe key/);
  assert.equal(memory.serialize(), before);
  const executable = JSON.parse(before);
  executable.intentions[0].condition = { kind: 'predicate', fn: 'process.exit()' };
  assert.throws(() => memory.deserialize(JSON.stringify(executable)), /unknown or executable/);
  assert.equal(memory.serialize(), before);
});

await check('tampered persisted evidence is rejected', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  memory.form(proposal(observation('seed', 0)));
  const before = memory.serialize();
  const tampered = JSON.parse(before);
  tampered.observations[0].observation.payload.value = 999;
  assert.throws(() => memory.deserialize(JSON.stringify(tampered)), /digest does not match/);
  assert.equal(memory.serialize(), before);
});

await check('tampered caller evidence fails closed without changing state', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  memory.form(proposal(observation('seed', 0)));
  const before = memory.serialize();
  const cue = observation('cue', 1);
  cue.digest = '0'.repeat(64);
  assert.equal(memory.assess(cue)[0].reason, 'evidence-tampered');
  assert.equal(memory.serialize(), before);
});

await check('pending evidence missing from snapshot is rejected', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  memory.form(proposal(observation('seed', 0)));
  const before = memory.serialize();
  const tampered = JSON.parse(before);
  tampered.observations = [];
  tampered.evidenceCounter = 0;
  assert.throws(() => memory.deserialize(JSON.stringify(tampered)), /pending intention evidence is missing/);
  assert.equal(memory.serialize(), before);
});

await check('tampered recurring dedupe metadata is rejected', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  memory.form(proposal(observation('seed', 0), { occurrence: 'RECURRING' }));
  memory.commitIssued(act(memory, observation('cue', 1)).token, 'r1');
  const before = memory.serialize();
  const tampered = JSON.parse(before);
  tampered.intentions[0].issuedObservationIds = [];
  assert.throws(() => memory.deserialize(JSON.stringify(tampered)), /dedupe disagree/);
  assert.equal(memory.serialize(), before);
});

await check('serialization is deterministic and canonical across key order', () => {
  const first = new ProspectiveMemory({ now: () => 0 });
  const second = new ProspectiveMemory({ now: () => 0 });
  const a = proposal(observation('seed', 0));
  const b = { ...a, action: { parameters: a.action.parameters, target: a.action.target, kind: a.action.kind } };
  first.form(a);
  second.form(b);
  assert.equal(first.serialize(), second.serialize());
  assert.equal(first.export(), first.serialize());
  const restored = new ProspectiveMemory({ now: () => 0 });
  restored.deserialize(first.serialize());
  assert.equal(restored.serialize(), first.serialize());
});

await check('bounded eviction protects pending references', () => {
  const memory = new ProspectiveMemory({ maxEvidence: 3, maxTerminalIntentions: 2, now: () => 0 });
  const pending = memory.form(proposal(observation('pending-seed', 0)));
  const terminal = memory.form(proposal(observation('terminal-seed', 0), { objective: 'Terminal' }));
  const proof = observation('proof', 1);
  memory.assess(proof);
  memory.cancel(terminal.id, reference(proof));
  memory.assess(observation('new-cue', 2));
  assert.equal(memory.stats().evidence, 3);
  assert.ok(memory.serialize().includes(reference(observation('pending-seed', 0)).digest));
  assert.equal(memory.getStatus(pending.id), 'pending');
  const next = memory.form(proposal(observation('next-seed', 3), { objective: 'Next pending' }));
  assert.equal(memory.getStatus(next.id), 'pending');
  assert.equal(memory.stats().evidence, 3);
});

await check('expiry can reclaim capacity occupied only by due pending evidence', () => {
  const time = controlled();
  const memory = new ProspectiveMemory({ maxEvidence: 1, now: time.now });
  const intention = memory.form(proposal(observation('seed', 0), { expiresAt: 10 }));
  const support = observation('expiry-proof', 9, { type: 'clock' });
  time.set(10);
  const expired = memory.expireSweep(support, 10);
  assert.equal(expired.length, 1);
  assert.equal(expired[0].id, intention.id);
  assert.equal(expired[0].status, 'expired');
  assert.equal(memory.stats().pending, 0);
  assert.equal(memory.stats().evidence, 1);
  assert.ok(memory.serialize().includes(reference(support).digest));
  const restored = new ProspectiveMemory({ maxEvidence: 1, now: time.now });
  restored.deserialize(memory.serialize());
  assert.equal(restored.getStatus(intention.id), 'expired');
});

await check('cancellation can reclaim capacity occupied by its own pending evidence', () => {
  const memory = new ProspectiveMemory({ maxEvidence: 1, now: () => 0 });
  const intention = memory.form(proposal(observation('seed', 0)));
  const support = observation('cancel-proof', 1);
  const cancelled = memory.cancel(intention.id, support);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(memory.stats().pending, 0);
  assert.equal(memory.stats().evidence, 1);
  assert.ok(memory.serialize().includes(reference(support).digest));
  const restored = new ProspectiveMemory({ maxEvidence: 1, now: () => 0 });
  restored.deserialize(memory.serialize());
  assert.equal(restored.getStatus(intention.id), 'cancelled');
});

await check('over-limit formation fails instead of dropping protected evidence', () => {
  const memory = new ProspectiveMemory({ maxEvidence: 1, now: () => 0 });
  const pending = memory.form(proposal(observation('seed', 0)));
  const before = memory.serialize();
  assert.deepEqual(memory.expireSweep(observation('no-op', 1)), []);
  assert.equal(memory.serialize(), before);
  assert.throws(() => memory.form(proposal(observation('overflow', 1))), /protected pending evidence/);
  assert.equal(memory.serialize(), before);
  assert.equal(memory.getStatus(pending.id), 'pending');
});

await check('terminal history is bounded while pending intentions survive', () => {
  const memory = new ProspectiveMemory({ maxTerminalIntentions: 1, now: () => 0 });
  const first = memory.form(proposal(observation('seed-1', 0)));
  const second = memory.form(proposal(observation('seed-2', 0)));
  const pending = memory.form(proposal(observation('seed-3', 0)));
  memory.cancel(first.id, observation('proof-1', 1));
  memory.cancel(second.id, observation('proof-2', 2));
  assert.equal(memory.get(first.id), undefined);
  assert.equal(memory.getStatus(second.id), 'cancelled');
  assert.equal(memory.getStatus(pending.id), 'pending');
  assert.deepEqual(memory.prune(), { evidenceRemoved: 0, intentionsRemoved: 0 });
});

await check('revision preserves identity and formation while atomically replacing action, condition, and expiry', async () => {
  const time = controlled();
  const memory = new ProspectiveMemory({ now: time.now });
  const seed = observation('seed', 0);
  const intention = memory.form(proposal(seed, { occurrence: 'RECURRING', expiresAt: 20 }));
  await memory.enact(observation('first-cue', 1), () => ({ issued: true, receiptId: 'first' }));
  time.set(2);
  const support = observation('reschedule', 2, { type: 'schedule', payload: { at: 30 } });
  const revised = memory.revise(intention.id, {
    expectedRevision: 1,
    action: { kind: 'notify', target: 'backup', parameters: { urgency: 'medium' } },
    condition: cueCondition({ payloadEquals: { value: 90 }, deadline: 15 }),
    expiresAt: 25,
    reason: 'operator-rescheduled',
  }, support);
  assert.equal(revised.id, intention.id);
  assert.equal(revised.objective, intention.objective);
  assert.deepEqual(revised.formation, intention.formation);
  assert.deepEqual(revised.issuedObservationIds, memory.get(intention.id).issuedObservationIds);
  assert.equal(revised.generation, 1);
  assert.equal(revised.revision, 2);
  assert.equal(revised.action.target, 'backup');
  assert.equal(revised.condition.payloadEquals.value, 90);
  assert.equal(revised.expiresAt, 25);
  assert.deepEqual(revised.audit.at(-1), { kind: 'revised', at: 2, observation: reference(support), reason: 'operator-rescheduled' });
  assert.equal(memory.assess(observation('old-cue', 3))[0].kind, 'wait');
  const token = act(memory, observation('new-cue', 3, { payload: { value: 90 } }));
  assert.equal(token.action.target, 'backup');
  assert.equal(memory.commitIssued(token.token, 'after-revision').action.target, 'backup');
  const restored = new ProspectiveMemory({ now: () => 4 });
  restored.deserialize(memory.serialize());
  assert.deepEqual(restored.get(intention.id), memory.get(intention.id));
});

await check('revision can clear expiry and accepts a canonical known evidence reference', () => {
  const time = controlled();
  const memory = new ProspectiveMemory({ now: time.now });
  const seed = observation('seed', 0, { evidence: [{ kind: 'approval', value: true }] });
  const intention = memory.form(proposal(seed, { expiresAt: 10 }));
  time.set(1);
  const approvalEvidence = [{ kind: 'approval', value: true }];
  memory.assess(observation('approval-cue', 1, { type: 'unrelated', evidence: approvalEvidence }));
  const support = observation('approval-cue', 1, { type: 'unrelated', evidence: approvalEvidence });
  const revised = memory.revise(intention.id, {
    expectedRevision: 0,
    condition: { kind: 'evidence', evidenceKind: 'approval', valueEquals: true, support: [{ source: support.source, observationId: support.id, receivedAt: support.receivedAt }] },
    expiresAt: null,
  }, { source: support.source, observationId: support.id, receivedAt: support.receivedAt });
  assert.equal(revised.expiresAt, undefined);
  assert.equal(revised.condition.support[0].digest, reference(support).digest);
  assert.equal(revised.audit.at(-1).observation.digest, reference(support).digest);
  time.set(20);
  assert.equal(memory.getStatus(intention.id), 'pending');
  assert.equal(memory.assess(observation('claim', 21, { evidence: [{ kind: 'approval', value: true }] }))[0].kind, 'act');
});

await check('stale, empty, and terminal revisions fail without mutation', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  const intention = memory.form(proposal(observation('seed', 0)));
  memory.cancel(intention.id, observation('proof', 1));
  const before = memory.serialize();
  assert.throws(() => memory.revise(intention.id, { expectedRevision: 1, action: { kind: 'notify' } }, observation('late', 2)), /only pending/);
  assert.throws(() => memory.revise('missing', { expectedRevision: 0, action: { kind: 'notify' } }, observation('late', 2)), /not found/);
  assert.equal(memory.serialize(), before);
  const pending = memory.form(proposal(observation('seed-2', 0), { objective: 'Pending revision' }));
  const pendingBefore = memory.serialize();
  assert.throws(() => memory.revise(pending.id, { expectedRevision: 1, action: { kind: 'notify' } }, observation('late', 2)), /revision changed/);
  assert.throws(() => memory.revise(pending.id, { expectedRevision: 0 }, observation('late', 2)), /at least one/);
  assert.equal(memory.serialize(), pendingBefore);
});

await check('invalid revised fields, formation support, and tenant mismatch fail atomically', () => {
  const time = controlled();
  const memory = new ProspectiveMemory({ now: time.now });
  const seed = observation('seed', 0);
  const intention = memory.form(proposal(seed));
  const before = memory.serialize();
  time.set(1);
  const cases = [
    [{ expectedRevision: 0, action: { kind: 'notify', parameters: JSON.parse('{"__proto__":{"polluted":true}}') } }, observation('support', 1)],
    [{ expectedRevision: 0, condition: { kind: 'all', conditions: [cueCondition(), { kind: 'observation', source: 'other', type: 'temperature' }] } }, observation('support', 1)],
    [{ expectedRevision: 0, condition: { kind: 'evidence', evidenceKind: 'approval', valueEquals: true, support: [reference(observation('missing', 0))] } }, observation('support', 1)],
    [{ expectedRevision: 0, expiresAt: 1 }, observation('support', 1)],
    [{ expectedRevision: 0, action: { kind: 'notify' } }, seed],
  ];
  for (const [revision, support] of cases) {
    assert.throws(() => memory.revise(intention.id, revision, support));
    assert.equal(memory.serialize(), before);
  }
  assert.throws(() => memory.revise(intention.id, { expectedRevision: 0, condition: cueCondition({ tenantId: 'tenant-b' }) }, observation('support', 1)), /tenant/);
  assert.throws(() => memory.revise(intention.id, { expectedRevision: 0, action: { kind: 'notify' } }, observation('foreign', 1, { tenantId: 'tenant-b' })), /tenant/);
  assert.equal(memory.serialize(), before);
});

await check('revision preserves a condition-only tenant and rejects cross-tenant support', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  const seed = observation('condition-tenant-seed', 0, { tenantId: undefined });
  const intention = memory.form(proposal(seed, { tenantId: undefined }));
  const before = memory.serialize();
  assert.throws(() => memory.revise(intention.id, { expectedRevision: 0, action: { kind: 'notify' } }, observation('foreign-support', 1, { tenantId: 'tenant-b' })), /tenant/);
  assert.throws(() => memory.revise(intention.id, { expectedRevision: 0, condition: cueCondition({ tenantId: 'tenant-b' }) }, observation('support', 1)), /condition tenant/);
  assert.equal(memory.serialize(), before);
  const revised = memory.revise(intention.id, { expectedRevision: 0, action: { kind: 'notify' } }, observation('support', 1));
  assert.equal(revised.condition.tenantId, 'tenant-a');
});

await check('revision refuses a live proposal without consuming its capability', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  const intention = memory.form(proposal(observation('seed', 0)));
  const token = act(memory, observation('cue', 1));
  const before = memory.serialize();
  assert.throws(() => memory.revise(intention.id, { expectedRevision: 0, action: { kind: 'notify', target: 'other' } }, observation('support', 2)), /live proposal/);
  assert.equal(memory.serialize(), before);
  assert.equal(memory.commitIssued(token.token, 'safe').status, 'issued');
});

await check('expired intentions cannot be revived by revision and expiry rejects retroactive state', () => {
  const time = controlled();
  const memory = new ProspectiveMemory({ now: time.now });
  const intention = memory.form(proposal(observation('seed', 0), { expiresAt: 10 }));
  time.set(10);
  const before = memory.serialize();
  assert.throws(() => memory.revise(intention.id, { expectedRevision: 0, expiresAt: 20 }, observation('support', 10)), /expired intentions/);
  assert.equal(memory.serialize(), before);
  time.set(0);
  const active = memory.form(proposal(observation('seed-active', 0), { objective: 'Clock regression' }));
  time.set(6);
  memory.revise(active.id, { expectedRevision: 0, action: { kind: 'notify' } }, observation('support', 6));
  const revisedBefore = memory.serialize();
  time.set(5);
  assert.throws(() => memory.revise(active.id, { expectedRevision: 1, action: { kind: 'notify' } }, observation('earlier', 5)), /precedes intention state/);
  assert.equal(memory.serialize(), revisedBefore);
});

await check('revision retention pressure fails before registering support or evicting evidence', () => {
  const memory = new ProspectiveMemory({ maxEvidence: 1, now: () => 0 });
  const intention = memory.form(proposal(observation('seed', 0)));
  const before = memory.serialize();
  assert.throws(() => memory.revise(intention.id, { expectedRevision: 0, action: { kind: 'notify' } }, observation('overflow', 1)), /protected pending evidence/);
  assert.equal(memory.serialize(), before);
  assert.equal(memory.getStatus(intention.id), 'pending');
});

await check('defensive copies protect proposals, observations, and read results', async () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  const seed = observation('seed', 0);
  const input = proposal(seed);
  const intention = memory.form(input);
  seed.payload.value = 999;
  input.action.parameters.urgency = 'mutated';
  input.condition.payloadEquals.value = 999;
  const read = memory.get(intention.id);
  read.action.parameters.urgency = 'read-mutated';
  read.evidenceRefs[0].source = 'read-mutated';
  memory.list()[0].audit[0].observation.source = 'list-mutated';
  assert.equal(memory.get(intention.id).action.parameters.urgency, 'high');
  assert.equal(memory.get(intention.id).condition.payloadEquals.value, 80);
  assert.equal(memory.get(intention.id).evidenceRefs[0].source, 'sensor');
  const cue = observation('cue', 1);
  const assessed = act(memory, cue);
  assessed.observation.payload.value = 123;
  assessed.action.target = 'attacker';
  const fresh = memory.assess(cue);
  assert.equal(fresh[0].kind, 'wait');
  const issuerMemory = new ProspectiveMemory({ now: () => 0 });
  issuerMemory.form(proposal(observation('issuer-seed', 0)));
  const issuerCue = observation('issuer-cue', 1);
  const result = await issuerMemory.enact(issuerCue, (offered) => {
    offered.observation.payload.value = 456;
    offered.action.target = 'issuer-mutated';
    return { issued: true, receiptId: 'safe' };
  });
  assert.equal(result.kind, 'issued');
  assert.equal(result.proposal.action.target, 'operator');
  assert.equal(result.intention.audit.at(-1).observation.digest, reference(issuerCue).digest);
});

await check('read APIs support service-gate filtering and stats', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  const one = memory.form(proposal(observation('seed-1', 0), { objective: 'Alpha objective' }));
  memory.form(proposal(observation('seed-2', 0), { objective: 'Beta objective', tenantId: 'tenant-a' }));
  assert.equal(memory.list().length, 2);
  assert.deepEqual(memory.find({ objectiveContains: 'Alpha' }).map((entry) => entry.id), [one.id]);
  assert.equal(memory.getStatus(one.id), 'pending');
  assert.equal(memory.get('missing'), undefined);
  assert.equal(memory.getStatus('missing'), undefined);
  const stats = memory.stats();
  assert.equal(stats.pending, 2);
  assert.equal(stats.evidence, 2);
  assert.equal(stats.intentionCounter, 2);
  assert.equal(typeof memory.export(), 'string');
});

await check('IDs are deterministic, distinct, and restored counters do not collide', () => {
  const first = new ProspectiveMemory({ now: () => 0 });
  const second = new ProspectiveMemory({ now: () => 0 });
  const seed = observation('seed', 0);
  const id = first.form(proposal(seed)).id;
  assert.equal(second.form(proposal(seed)).id, id);
  const other = first.form(proposal(seed, { objective: 'Different objective' })).id;
  assert.notEqual(id, other);
  const restored = new ProspectiveMemory({ now: () => 0 });
  restored.deserialize(first.serialize());
  const third = restored.form(proposal(observation('seed-3', 1), { objective: 'Third' }));
  assert.notEqual(third.id, id);
  assert.notEqual(third.id, other);
  assert.equal(restored.stats().intentionCounter, 3);
});

await check('condition deadline and intention expiry are independent', () => {
  const time = controlled();
  const memory = new ProspectiveMemory({ now: time.now });
  memory.form(proposal(observation('seed', 0), { condition: cueCondition({ deadline: 5 }) }));
  time.set(6);
  assert.equal(memory.assess(observation('late', 6))[0].kind, 'wait');
});

await check('malformed cues and unknown intentions fail closed', () => {
  const memory = new ProspectiveMemory({ now: () => 0 });
  memory.form(proposal(observation('seed', 0)));
  const before = memory.serialize();
  assert.equal(memory.assess(null)[0].kind, 'wait');
  assert.equal(memory.assess({ id: 'bad' })[0].kind, 'wait');
  assert.equal(memory.serialize(), before);
  assert.throws(() => memory.cancel('missing', observation('proof', 1)), /not found/);
  assert.throws(() => memory.commitIssued('missing', 'receipt'), /unknown, replayed/);
});

console.log(`\nProspective memory: ${passed} passed / ${failed} failed`);
if (failed > 0) process.exitCode = 1;
