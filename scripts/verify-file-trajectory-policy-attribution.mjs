import assert from 'node:assert/strict';
import { FileTrajectoryJournal } from '../src/runtime/file-trajectory-journal.ts';
import { FileTrajectoryPolicyAttribution } from '../src/runtime/file-trajectory-policy-attribution.ts';

const event = (id, policyVersion, outcome = 'goal-verified') => ({
  version: 'file-trajectory-event.v1', sequence: 1, eventId: id, tenantId: 'tenant', taskId: `task-${id}`,
  stage: 'settlement', decisionId: `decision-${id}`, policyVersion, operationId: `operation-${id}`,
  attemptIds: [`attempt-${id}`], receipt: { id: `decision-${id}`, policyVersion },
  evidence: { baselineDigest: 'a'.repeat(64), resultQueryDigests: [], deadlineAt: 10,
    ...(outcome === 'goal-verified' ? { verdict: { status: 'goal-achieved' } } : {}) },
  outcome, previousHash: '0'.repeat(64), hash: 'b'.repeat(64),
});
const verifyGoal = record => ({ independentConfirmation: true, evidenceId: `host/${record.sourceEventId}`, evidenceDigest: 'c'.repeat(64), source: 'independent-file-scorer.v1' });
const journal = new FileTrajectoryJournal({ tenantId: 'tenant' });
journal.append(event('one', 'policy.old'));
journal.append(event('two', 'policy.new'));
journal.append(event('skip', 'policy.new', 'outcome-unknown'));
let persisted;
const attribution = new FileTrajectoryPolicyAttribution({ tenantId: 'tenant', verifyGoal, persist: snapshot => { persisted = structuredClone(snapshot); } });
const first = attribution.consume(journal);
assert.deepEqual(first.summaries.map(row => [row.policyVersion, row.samples]), [['policy.new', 1], ['policy.old', 1]]);
assert.equal(first.state.byEvent.one.actualPolicyVersion, 'policy.old');
assert.equal(first.state.byEvent.two.actualPolicyVersion, 'policy.new');
assert.equal(first.state.byEvent.skip, undefined);
assert.equal(persisted.consumer.cursor, 3);

// A late revision changes the same business event and must replace its old
// policy attribution, rather than count a second success.
journal.appendLatest({ ...event('two', 'policy.new'), evidence: { ...event('two', 'policy.new').evidence, verdict: { status: 'goal-achieved', reason: 'late' } } });
const revised = attribution.consume(journal);
assert.equal(revised.feeds.length, 1);
assert.equal(revised.feeds[0].revision, 1);
assert.deepEqual(revised.summaries.map(row => [row.policyVersion, row.samples]), [['policy.new', 1], ['policy.old', 1]]);

// The combined checkpoint restores cursor, state and dedupe atomically.
const restored = new FileTrajectoryPolicyAttribution({ tenantId: 'tenant', verifyGoal, snapshot: persisted });
assert.deepEqual(restored.summaries(), first.summaries);
console.log('File trajectory policy attribution regression passed');
