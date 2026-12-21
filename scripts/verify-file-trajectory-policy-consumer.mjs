import assert from 'node:assert/strict';
import { FileTrajectoryJournal } from '../src/runtime/file-trajectory-journal.ts';
import { FileTrajectoryConsumerGapError, FileTrajectoryPolicyConsumer } from '../src/runtime/file-trajectory-policy-consumer.ts';

const event = (id, outcome = 'goal-verified', revision = 0) => ({
  version: 'file-trajectory-event.v1', sequence: 1, eventId: id, tenantId: 'tenant', taskId: `task-${id}`,
  stage: 'settlement', decisionId: `decision-${id}`, policyVersion: 'policy.v1', operationId: `operation-${id}`,
  attemptIds: [`attempt-${id}`], receipt: { id: `decision-${id}`, policyVersion: 'policy.v1' },
  evidence: { baselineDigest: 'a'.repeat(64), resultQueryDigests: [], deadlineAt: 10,
    ...(outcome === 'goal-verified' ? { verdict: { status: 'goal-achieved' } } : {}) },
  outcome, previousHash: '0'.repeat(64), hash: 'b'.repeat(64),
  ...(revision ? { revision } : {}),
});
const operations = id => ({ id: `operation-${id}`, attempts: [{ id: `attempt-${id}` }] });
const verify = record => ({ independentConfirmation: true, evidenceId: `host/${record.sourceEventId}`, evidenceDigest: 'c'.repeat(64), source: 'independent-file-scorer.v1' });

const journal = new FileTrajectoryJournal({ tenantId: 'tenant' });
journal.append(event('one', 'outcome-unknown'));
journal.append(event('two', 'goal-verified'));
const saved = [];
const consumer = new FileTrajectoryPolicyConsumer({ tenantId: 'tenant', verifyGoal: verify, persist: snapshot => saved.push(structuredClone(snapshot)) });
const first = consumer.consume(journal);
assert.equal(first.cursor, 2);
assert.deepEqual(first.feeds.map(feed => feed.actualPolicyVersion), ['policy.v1']);
assert.equal(first.skipped[0].reason, 'outcome-not-independent-goal');
assert.equal(saved.at(-1).cursor, 2);
assert.equal(consumer.consume(journal).feeds.length, 0);

// A changed settlement is an explicit revision and is delivered once.
const revised = { ...event('two', 'goal-verified'), evidence: { ...event('two').evidence, verdict: { status: 'goal-achieved', reason: 'late-confirmation' } } };
journal.appendLatest(revised);
const late = consumer.consume(journal);
assert.equal(late.feeds.length, 1);
assert.equal(late.feeds[0].sourceEventId, 'two');
assert.equal(late.feeds[0].revision, 1);
assert.equal(consumer.consume(journal).feeds.length, 0);

// Persistence failure must leave cursor and dedupe state unchanged.
let fail = true;
const blocked = new FileTrajectoryPolicyConsumer({ tenantId: 'tenant', verifyGoal: verify, persist: () => { if (fail) throw new Error('disk unavailable'); } });
assert.throws(() => blocked.consume(journal), /disk unavailable/);
assert.equal(blocked.currentCursor, 0);
fail = false;
assert.equal(blocked.consume(journal).cursor, journal.latestSequence);
const restored = new FileTrajectoryPolicyConsumer({ tenantId: 'tenant', verifyGoal: verify, snapshot: blocked.snapshot() });
assert.equal(restored.currentCursor, blocked.currentCursor);

// Pruning creates an explicit gap, never silent replay from the retained tail.
const pruned = new FileTrajectoryJournal({ tenantId: 'tenant', maxRecords: 1 });
pruned.append(event('a', 'goal-verified')); pruned.append(event('b', 'goal-verified'));
const gap = new FileTrajectoryPolicyConsumer({ tenantId: 'tenant', verifyGoal: verify });
assert.throws(() => gap.consume(pruned), FileTrajectoryConsumerGapError);

// A verifier that cannot independently confirm the goal is filtered.
const unverified = new FileTrajectoryPolicyConsumer({ tenantId: 'tenant', verifyGoal: () => null });
const one = new FileTrajectoryJournal({ tenantId: 'tenant' }); one.append(event('one', 'goal-verified'));
assert.equal(unverified.consume(one).feeds.length, 0);

const mismatched = new FileTrajectoryPolicyConsumer({ tenantId: 'tenant', verifyGoal: verify });
const mismatchJournal = new FileTrajectoryJournal({ tenantId: 'tenant' });
mismatchJournal.append({ ...event('mismatch', 'goal-verified'), receipt: { id: 'decision-mismatch', policyVersion: 'policy.other' } });
const mismatch = mismatched.consume(mismatchJournal);
assert.equal(mismatch.feeds.length, 0);
assert.equal(mismatch.skipped[0].reason, 'policy-receipt-binding-invalid');

console.log('File trajectory policy consumer regression passed');

