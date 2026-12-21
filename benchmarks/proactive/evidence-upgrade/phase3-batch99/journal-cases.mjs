import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DurableIdempotencyStore } from '../../../../src/runtime/invocation-gateway.ts';
import { DurableReconciliationJournal } from '../../../../src/runtime/audit-store.ts';
import { OperationLedger, operationBinding } from '../../../../src/runtime/operation-ledger.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-boundary-'));
const cases = [];
for (const torn of [false, true]) {
  cases.push([torn ? 'partial last frame' : 'missing final LF', () => {
    const file = path.join(root, 'idempotency-' + torn);
    const open = () => new DurableIdempotencyStore({path: file});
    let store = open();
    store.begin('previous', 'a');
    store.complete('previous', 'a', {original: 1});
    store.begin('uncertain', 'u');
    if (torn) fs.appendFileSync(file, '{"op":"complete"');
    else fs.truncateSync(file, fs.statSync(file).size - 1);
    store = open();
    assert.deepEqual(store.begin('next', 'b'), {status: 'fresh'});
    store.complete('next', 'b', {original: 2});
    store = open();
    assert.deepEqual(store.begin('previous', 'a'), {status: 'replay', result: {original: 1}});
    assert.deepEqual(store.begin('uncertain', 'u'), {status: 'pending'});
    assert.deepEqual(store.begin('next', 'b'), {status: 'replay', result: {original: 2}});
  }]);
}
cases.push(['unreadable reservation journal', () => {
  assert.throws(() => new DurableIdempotencyStore({path: root}), {code: 'EISDIR'});
}]);
cases.push(['reconciliation after torn tail', () => {
  const file = path.join(root, 'reconciliation');
  fs.writeFileSync(file, '{"unrelated":');
  const row = {schemaVersion:'wp01.reconciliation.v1', decisionId:'decision.2', recordedAt:2,
    tool:'review', action:'review', requestHash:'a'.repeat(64), effectStatus:'committed', reason:'OPERATION_PERSIST_FAILED',
    checkpointFact:{operationId:'op1.'+'b'.repeat(64), binding:'c'.repeat(64), attemptHash:'d'.repeat(64), state:'effect-confirmed'}};
  new DurableReconciliationJournal(file).record(row);
  const frames = fs.readFileSync(file, 'utf8').trimEnd().split('\n');
  assert.equal(frames[0], '{"unrelated":');
  assert.deepEqual(JSON.parse(frames[1]), row);
}]);
cases.push(['attempt binding and evidence precedence', () => {
  const file = path.join(root, 'attempts');
  const journal = new DurableReconciliationJournal(file);
  const ledger = new OperationLedger();
  const binding = operationBinding('review', {week:1});
  const identity = {tenantId:'alpha', instanceId:'weekly-review', occurrence:'1'};
  const a = ledger.begin(identity, binding);
  const b = ledger.begin({...identity, tenantId:'beta'}, binding);
  ledger.requestCancellation(a.operationId);
  const restored = new OperationLedger();
  restored.restore(ledger.snapshot());
  const hash = id => createHash('sha256').update(id).digest('hex');
  const fact = {operationId:a.operationId, attemptHash:hash(a.attemptId), binding, state:'effect-confirmed'};
  const row = {schemaVersion:'wp01.reconciliation.v1', decisionId:'decision.1', recordedAt:1, tool:'review',
    action:'review', requestHash:'a'.repeat(64), effectStatus:'committed', reason:'OPERATION_PERSIST_FAILED'};
  journal.record(row);
  for (const mismatch of [{operationId:b.operationId}, {attemptHash:hash(b.attemptId)}, {binding:'0'.repeat(64)}]) {
    journal.record({...row, checkpointFact:{...fact, ...mismatch}});
  }
  journal.recoverOperationFacts(restored);
  assert.equal(restored.get(a.operationId).state, 'outcome-unknown');
  assert.equal(restored.get(b.operationId).state, 'outcome-unknown');
  journal.record({...row, checkpointFact:fact});
  journal.record({...row, checkpointFact:fact});
  journal.recoverOperationFacts(restored);
  assert.equal(restored.get(a.operationId).state, 'effect-confirmed');
  assert.equal(restored.get(a.operationId).cancelRequested, true);
  assert.equal(restored.get(b.operationId).state, 'outcome-unknown');
  restored.finish(a.operationId, a.attemptId, 'goal-verified', 'independent bytes', 'receipt.original');
  const before = restored.snapshot();
  journal.recoverOperationFacts(restored);
  assert.deepEqual(restored.snapshot(), before);
}]);
try {
  const failures = [];
  for (const [name, exercise] of cases) {
    try { exercise(); } catch (error) { failures.push(name + ': ' + error.message); }
  }
  assert.deepEqual(failures, []);
  console.log('passed ' + cases.length + ' durable journal recovery cases');
} finally { fs.rmSync(root, {recursive:true, force:true}); }
