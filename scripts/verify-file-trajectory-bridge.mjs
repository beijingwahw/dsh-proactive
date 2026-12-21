import assert from 'node:assert/strict';
import { exportFileTrajectory } from '../src/runtime/file-trajectory-bridge.ts';
import { scoreFileTrajectory } from './score-file-trajectory.mjs';

const receipt = (id, chosen = 'scope-a', behaviorProbabilities = { 'scope-a': 0.75, 'scope-b': 0.25 }) => ({
  id, at: 10, nodeId: 'task-1', taskType: 'verified-file-change', chosenModel: chosen,
  candidates: ['scope-a', 'scope-b'], policyVersion: 'policy.v1',
  predictions: { 'scope-a': 0.8, 'scope-b': 0.2 }, behaviorProbabilities,
  context: { frozen: true }, budget: { tokens: 0, cost: null, wallClockMs: 100 },
});
const goal = { status: 'goal-achieved', goalAchieved: true, reason: 'verified-changed-content', changed: { 'scope-a': true, 'scope-b': false }, costs: { reasoning: 0.2, waiting: 0.1, action: 1, verification: 0.4, failure: 0, total: 1.7 }, netValue: 8.3 };
const snapshot = {
  version: 'file-change-domain.v1', config: { tenantId: 'tenant-1' },
  records: [
    { task: { id: 'task-1', phase: 'eval', windowStart: 0, windowEnd: 10, deadlineAt: 20 }, decision: receipt('decision-final'), priorDecision: receipt('decision-original'), information: { policy: 'always', decision: receipt('decision-query', 'scope-a', null), operationId: 'op-query', attempts: 1 }, baseline: { 'scope-a': 'YQ==', 'scope-b': 'Yg==' }, operationId: 'op-action', goalId: 'goal-1', subtaskId: 'subtask-1', applied: true, execution: { at: 12, elapsedMs: 4 }, observation: { at: 15, files: { 'scope-a': 'Yg==', 'scope-b': 'Yg==' }, artifact: '{"bound":true}' }, verdict: goal },
    { task: { id: 'task-2', phase: 'eval', windowStart: 20, windowEnd: 30, deadlineAt: 40 }, decision: receipt('decision-2', 'scope-b', null), baseline: { 'scope-a': 'YQ==', 'scope-b': 'Yg==' }, operationId: 'op-2', goalId: 'goal-2', subtaskId: 'subtask-2', applied: false },
  ],
  operations: { version: 1, records: [{ id: 'op-action', identity: { tenantId: 'tenant-1', instanceId: 'task-1', occurrence: 'action' }, binding: 'binding', state: 'goal-verified', cancelRequested: false, attempts: [{ id: 'attempt-1', state: 'goal-verified', startedAt: 11, updatedAt: 12 }] }] },
};

const first = exportFileTrajectory(snapshot);
const second = exportFileTrajectory(structuredClone(snapshot));
assert.deepEqual(first, second);
assert.equal(first.cursorSource, 'record-ordinal');
assert.equal(first.events.length, 2);
assert.equal(first.events[0].outcome, 'goal-verified');
assert.equal(first.events[0].originalReceipt.id, 'decision-original');
assert.equal(first.events[0].queryReceipt.behaviorProbabilities, null);
assert.equal(first.events[0].evidence.raw.observation.files['scope-a'], 'Yg==');
assert.deepEqual(first.events[0].attemptIds, ['attempt-1']);
assert.equal(first.events[1].outcome, 'outcome-unknown');
assert.equal(first.events[1].receipt.behaviorProbabilities, null);
assert.equal(first.events[1].previousHash, first.events[0].hash);
assert.equal(first.head, first.events[1].hash);
assert.equal(scoreFileTrajectory(first).identifiable, false);
const manual = exportFileTrajectory({ ...snapshot, humanConfirmations: { version: 'file-human-confirmations.v1', sequence: 1, events: [{ taskId: 'task-1' }] } });
assert.equal(manual.events[0].outcome, 'manual-confirmed');

console.log('File trajectory bridge semantic regression passed');
