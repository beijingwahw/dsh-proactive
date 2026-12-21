import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FileChangeDomain } from '../src/runtime/file-change-domain.ts';
import { FileTrajectoryJournal } from '../src/runtime/file-trajectory-journal.ts';
import { FileTrajectoryRuntime } from '../src/runtime/file-trajectory-runtime.ts';
import { scoreFileTrajectory } from './score-file-trajectory.mjs';

const scratch = path.join(process.cwd(), '.verifier-tmp'); fs.mkdirSync(scratch, { recursive: true });
const root = fs.mkdtempSync(path.join(scratch, 'file-trajectory-live-'));
try {
  const input = path.join(root, 'input'); fs.mkdirSync(input);
  for (const [name, value] of [['a', 0], ['b', 0]]) fs.writeFileSync(path.join(input, `${name}.txt`), JSON.stringify({ schema: 'config.v1', revision: 0, unit: 'ms', value }));
  let now = 1000;
  const options = { root, scopes: ['a', 'b'], tenantId: 'live-tenant', seed: 7, mode: 'full', objective: 'valid-config', forecast: 'task-window', information: 'none', now: () => now };
  const domain = new FileChangeDomain(options);
  const task = { id: 'live-task-1', phase: 'eval', windowStart: 1000, windowEnd: 2000, deadlineAt: 3000 };
  const planned = await domain.plan(task);
  const journal = new FileTrajectoryJournal({ tenantId: 'live-tenant' });
  const runtime = new FileTrajectoryRuntime(() => domain.snapshot(), journal);
  const unknown = runtime.sync();
  assert.equal(unknown.length, 1);
  assert.equal(unknown[0].revision, 0);
  assert.equal(unknown[0].event.outcome, 'outcome-unknown');
  now = 2000;
  const chosenPath = path.join(input, `${planned.decision.chosenModel}.txt`);
  fs.writeFileSync(chosenPath, JSON.stringify({ schema: 'config.v1', revision: 1, unit: 'ms', value: 42 }));
  await domain.execute(task.id);
  now = 3000;
  const settled = domain.settle(task.id);
  assert.equal(settled.verdict?.status, 'goal-achieved');

  const appended = runtime.sync();
  assert.equal(appended.length, 1);
  assert.equal(appended[0].revision, 1);
  assert.equal(appended[0].event.outcome, 'goal-verified');
  assert.equal(appended[0].event.receipt.id, settled.decision.id);
  assert.equal(appended[0].event.evidence.verdict.status, 'goal-achieved');
  assert.equal(journal.records().length, 2);
  assert.deepEqual(runtime.sync(), []);
  assert.equal(scoreFileTrajectory((await import('../src/runtime/file-trajectory-bridge.ts')).exportFileTrajectory(domain.snapshot())).identifiable, false);

  const recovered = FileTrajectoryRuntime.restore(runtime.snapshot(), () => domain.snapshot());
  assert.deepEqual(recovered.snapshot(), runtime.snapshot());
  assert.deepEqual(recovered.sync(), []);
  assert.deepEqual(recovered.after(0).events, recovered.journal.records());
  assert.equal(recovered.after(recovered.journal.latestSequence).events.length, 0);
  console.log(JSON.stringify({ liveDomain: true, outcome: appended[0].event.outcome, revisions: recovered.journal.records().map(record => record.revision), records: recovered.journal.records().length, scoreIdentifiable: false }));
} finally { fs.rmSync(root, { recursive: true, force: true }); }
