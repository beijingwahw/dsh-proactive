import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { ExecutionStateTree } from '../src/runtime/execution-state-tree.ts';

const digest = (value) => createHash('sha256').update(String(value)).digest('hex');
const context = digest('context-1');
const goalEvidence = digest('independent-check-1');
const goal = {
  metric: 'target-reached', value: 1, unit: 'boolean', source: 'independent-check',
  independentConfirmation: true, evidenceDigest: goalEvidence,
};
const base = { operationId: 'tenant-a.op-1', attemptId: 'tenant-a.op-1.try-1', decisionId: 'decision-1', contextDigest: context };

const tree = new ExecutionStateTree({ taskId: 'task-1', tenantId: 'tenant-a', contextDigest: context, at: 100 });
const root = tree.root();
assert.equal(root.kind, 'root');

const unknown = tree.append({ ...base, parentId: root.id, evidenceKind: 'outcome-unknown', at: 110 });
assert.equal(tree.branch(root.branchId)?.status, 'unknown');
assert.throws(() => tree.append({ ...base, parentId: unknown.id, evidenceKind: 'tool-completed', at: 111 }));
assert.throws(() => tree.append({ ...base, parentId: root.id, evidenceKind: 'tool-completed', at: 111 }), /branch head/);
assert.throws(() => tree.reconcile(unknown.id, { ...base, decisionId: 'other-decision', evidenceKind: 'effect-confirmed', at: 112 }), /decision mismatch/);

const verified = tree.reconcile(unknown.id, { ...base, evidenceKind: 'goal-verified', goal, at: 120 });
assert.equal(verified.kind, 'reconciliation');
assert.equal(tree.branch(root.branchId)?.status, 'verified');
assert.equal(tree.promotionEvidence(root.branchId)?.node.id, verified.id);
assert.throws(() => tree.reconcile(unknown.id, { ...base, evidenceKind: 'effect-confirmed', at: 121 }), /branch head/);

const snapshot = tree.snapshot();
const restored = ExecutionStateTree.restore(snapshot);
assert.deepEqual(restored.snapshot(), snapshot);
assert.throws(() => ExecutionStateTree.restore({ ...snapshot, chainHead: digest('tampered') }));
assert.throws(() => ExecutionStateTree.restore({ ...snapshot, branches: snapshot.branches.map((branch) => ({ ...branch, currentNodeId: root.id })) }));

const revised = restored.revise(verified.id, {
  reason: 'new observation', contextDigest: digest('context-2'), evidenceKind: 'observation', at: 130,
});
assert.equal(restored.branches().length, 2);
assert.equal(restored.branch(revised.branchId)?.parentBranchId, root.branchId);
assert.equal(restored.promotionEvidence(root.branchId)?.node.id, verified.id);

const before = restored.snapshot();
const contradictory = { ...base, operationId: 'tenant-a.op-2', attemptId: 'tenant-a.op-2.try-1', contextDigest: digest('conflict'), evidenceKind: 'tool-completed', at: 140 };
restored.append({ ...contradictory, parentId: revised.id });
const after = restored.snapshot();
assert.ok(after.sequence > before.sequence);
const effect = restored.append({ ...contradictory, parentId: after.nodes.at(-1).id, evidenceKind: 'effect-confirmed', at: 141 });
assert.equal(effect.evidenceKind, 'effect-confirmed');
const afterEffect = restored.snapshot();
assert.throws(() => restored.append({ ...contradictory, parentId: effect.id, contextDigest: digest('contradictory-context'), evidenceKind: 'tool-completed', at: 142 }), /contradictory/);
assert.equal(restored.snapshot().sequence, afterEffect.sequence);

console.log('execution-state-tree semantic regression passed');
