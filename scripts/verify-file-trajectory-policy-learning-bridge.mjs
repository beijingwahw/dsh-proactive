import assert from 'node:assert/strict';
import { FileTrajectoryJournal } from '../src/runtime/file-trajectory-journal.ts';
import { FileTrajectoryPolicyLearningBridge } from '../src/runtime/file-trajectory-policy-learning-bridge.ts';

const event = (id, outcome = 'goal-verified') => ({
  version: 'file-trajectory-event.v1', sequence: 1, eventId: id, tenantId: 'tenant', taskId: `task-${id}`,
  stage: 'settlement', decisionId: `decision-${id}`, policyVersion: 'policy.v1', operationId: `operation-${id}`,
  attemptIds: [`attempt-${id}`], receipt: { id: `decision-${id}`, policyVersion: 'policy.v1' },
  evidence: { baselineDigest: 'a'.repeat(64), resultQueryDigests: [], deadlineAt: 10,
    ...(outcome === 'goal-verified' ? { verdict: { status: 'goal-achieved' } } : {}) },
  outcome, previousHash: '0'.repeat(64), hash: 'b'.repeat(64),
});
const verify = record => ({ independentConfirmation: true, evidenceId: `host/${record.sourceEventId}`, evidenceDigest: 'c'.repeat(64), source: 'independent-file-scorer.v1' });
const journal = new FileTrajectoryJournal({ tenantId: 'tenant' });
journal.append(event('one', 'outcome-unknown')); journal.append(event('two'));
let saved;
const bridge = new FileTrajectoryPolicyLearningBridge({
  tenantId: 'tenant', initialState: { goals: 0, ids: [] }, verifyGoal: verify,
  reduce: (state, feed) => ({ goals: state.goals + 1, ids: [...state.ids, feed.sourceEventId] }),
  persist: snapshot => { saved = structuredClone(snapshot); },
});
const first = bridge.consume(journal);
assert.equal(first.feeds.length, 1);
assert.deepEqual(first.state, { goals: 1, ids: ['two'] });
assert.equal(saved.consumer.cursor, 2);
assert.equal(bridge.consume(journal).feeds.length, 0);

// A persistence failure leaves both learning state and cursor replayable.
let fail = true;
const blocked = new FileTrajectoryPolicyLearningBridge({
  tenantId: 'tenant', initialState: { goals: 0 }, verifyGoal: verify,
  reduce: state => ({ goals: state.goals + 1 }),
  persist: () => { if (fail) throw new Error('disk unavailable'); },
});
assert.throws(() => blocked.consume(journal), /disk unavailable/);
assert.deepEqual(blocked.currentState, { goals: 0 });
fail = false;
assert.equal(blocked.consume(journal).state.goals, 1);

// Restoring the combined checkpoint does not reapply the feed.
const restored = new FileTrajectoryPolicyLearningBridge({
  tenantId: 'tenant', initialState: { goals: 0, ids: [] }, verifyGoal: verify,
  reduce: (state, feed) => ({ goals: state.goals + 1, ids: [...state.ids, feed.sourceEventId] }),
  snapshot: saved,
});
assert.deepEqual(restored.currentState, { goals: 1, ids: ['two'] });
assert.equal(restored.consume(journal).feeds.length, 0);
console.log('File trajectory policy learning bridge regression passed');
