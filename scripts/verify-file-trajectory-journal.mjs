import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { FileTrajectoryJournal, syncFileTrajectorySnapshot } from '../src/runtime/file-trajectory-journal.ts';

const digest = 'a'.repeat(64);
const canonical = value => value === null || typeof value !== 'object' ? JSON.stringify(value) : Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
const hash = value => crypto.createHash('sha256').update(canonical(value)).digest('hex');
const event = (id, sequence = 1) => ({
  version: 'file-trajectory-event.v1', sequence, eventId: id, tenantId: 'tenant-1', taskId: `task-${id}`,
  stage: 'settlement', decisionId: `decision-${id}`, policyVersion: 'policy.v1', operationId: `operation-${id}`,
  attemptIds: [`attempt-${id}`], receipt: { id: `receipt-${id}`, taskType: 'task', nodeId: `task-${id}`, chosenModel: 'a', candidates: ['a'], policyVersion: 'policy.v1', predictions: { a: 0.5 }, behaviorProbabilities: { a: 1 }, context: { phase: 'eval' }, budget: { tokens: 0, cost: null, wallClockMs: 1 }, at: 1 },
  evidence: { baselineDigest: digest, resultQueryDigests: [], deadlineAt: 2 }, outcome: 'outcome-unknown', previousHash: '0'.repeat(64), hash: digest,
});

const journal = new FileTrajectoryJournal({ tenantId: 'tenant-1', maxRecords: 2 });
assert.throws(() => journal.append(event('missing'), { revision: 1 }), /no prior revision/);
const first = journal.append(event('e1'));
assert.equal(journal.append(event('e1')).hash, first.hash);
assert.throws(() => journal.append({ ...event('e1'), evidence: { ...event('e1').evidence, deadlineAt: 99 } }), /duplicate event conflicts/);
const second = journal.append(event('e2', 2));
assert.throws(() => journal.append(event('e1', 3), { revision: 2 }), /no prior revision/);
const late = journal.append(event('e1', 3), { revision: 1 });
assert.equal(late.revision, 1);
assert.equal(journal.records().length, 2);
assert.equal(journal.after(0).gap, true);
assert.equal(journal.after(second.sequence).events[0].eventId, late.eventId);
assert.throws(() => journal.append(event('e1')), /duplicate was pruned/);
const replayE1 = event('e1'); const { hash: _replayHash, ...replayBody } = replayE1; replayE1.hash = hash(replayBody);
const replayed = journal.appendExport({ version: 'file-trajectory-export.v1', cursorSource: 'record-ordinal', tenantId: 'tenant-1', events: [replayE1], operations: { version: 1, records: [] }, head: replayE1.hash });
assert.deepEqual(replayed, []);
const restored = FileTrajectoryJournal.restore(journal.snapshot(), { maxRecords: 2 });
assert.deepEqual(restored.snapshot(), journal.snapshot());
const imported = new FileTrajectoryJournal({ tenantId: 'tenant-1' });
const e3 = event('e3'); const { hash: _e3Hash, ...e3Body } = e3; e3.hash = hash(e3Body);
const importedEvents = imported.appendExport({ version: 'file-trajectory-export.v1', cursorSource: 'record-ordinal', tenantId: 'tenant-1', events: [e3], operations: { version: 1, records: [] }, head: e3.hash });
assert.equal(importedEvents[0].sourceEventId, 'e3');
assert.throws(() => imported.appendExport({ version: 'file-trajectory-export.v1', cursorSource: 'record-ordinal', tenantId: 'tenant-1', events: [{ ...event('e4'), hash: 'b'.repeat(64) }], operations: { version: 1, records: [] }, head: 'b'.repeat(64) }), /export chain mismatch/);
const snapshot = { version: 'file-change-domain.v1', config: { tenantId: 'tenant-1' }, records: [], operations: { version: 1, records: [] } };
assert.deepEqual(syncFileTrajectorySnapshot(imported, snapshot), []);
const tampered = structuredClone(journal.snapshot());
tampered.records[0].event.eventId = 'tampered';
assert.throws(() => FileTrajectoryJournal.restore(tampered), /chain mismatch/);
const skippedRevision = structuredClone(journal.snapshot());
skippedRevision.records[0].revision = 2;
skippedRevision.records[0].eventId = 'e1/revision.2';
skippedRevision.dedupe.push({ key: `e1\u00002`, digest: skippedRevision.dedupe.find(item => item.key === `e1\u00001`).digest });
assert.throws(() => FileTrajectoryJournal.restore(skippedRevision), /chain mismatch/);
assert.notEqual(second.hash, late.hash);
console.log('File trajectory journal semantic regression passed');
