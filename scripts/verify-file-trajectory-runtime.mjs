import assert from 'node:assert/strict';
import { FileTrajectoryRuntime } from '../src/runtime/file-trajectory-runtime.ts';

const snapshot = { version: 'file-change-domain.v1', config: { tenantId: 'tenant-runtime' }, records: [], operations: { version: 1, records: [] } };
let reads = 0;
const runtime = new FileTrajectoryRuntime(() => { reads += 1; return structuredClone(snapshot); }, new (await import('../src/runtime/file-trajectory-journal.ts')).FileTrajectoryJournal({ tenantId: 'tenant-runtime' }));
assert.deepEqual(runtime.sync(), []);
assert.equal(reads, 1);
const saved = runtime.snapshot();
const restored = FileTrajectoryRuntime.restore(saved, () => structuredClone(snapshot));
assert.deepEqual(restored.snapshot(), saved);
assert.deepEqual(restored.after(0), { gap: false, events: [], earliest: 1, latest: 0 });
assert.throws(() => FileTrajectoryRuntime.restore({ version: 2, journal: saved.journal }, () => snapshot), /invalid snapshot/);
console.log('File trajectory runtime semantic regression passed');
