import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXPECTED_TASK_IDS, FIXTURE_VERSION, PREREGISTRATION, fileSha256, loadFixture, sha256, stableStringify } from '../benchmarks/agentcl/fixture.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../benchmarks/agentcl');
const fixture = loadFixture(root);
const failures = [];
const answers = {
  'tr-arith-01': '55',
  'tr-arith-02': '17',
  'tr-text-01': 'LCTNEGA',
  'tr-text-02': 'PROACTIVE',
  'tr-json-01': '{"city":"Paris","name":"Ada"}',
  'tr-json-02': '{"city":"Tokyo","name":"Lin"}',
  'ho-arith-01': '103',
  'ho-arith-02': '20',
  'ho-text-01': 'YROMEM',
  'ho-text-02': 'intelligence',
  'ho-json-01': '{"city":"Berlin","name":"Mira"}',
  'ho-json-02': '{"city":"Rome","name":"Omar"}',
};

if (fixture.schemaVersion !== FIXTURE_VERSION) failures.push('fixture-version');
if (fixture.schema.properties.schemaVersion.const !== FIXTURE_VERSION) failures.push('schema-version');
if (fixture.train.length !== 6 || fixture.heldout.length !== 6) failures.push('split-size');
if (stableStringify(fixture.train.map((task) => task.id)) !== stableStringify(EXPECTED_TASK_IDS.train)) failures.push('canonical-train-task-ids');
if (stableStringify(fixture.heldout.map((task) => task.id)) !== stableStringify(EXPECTED_TASK_IDS.heldout)) failures.push('canonical-heldout-task-ids');
if (fixture.canonicalTaskIdsBound !== true) failures.push('canonical-task-id-binding');
if (!fixture.disjoint) failures.push('split-disjointness');
if (fixture.files.length !== 3 || fixture.files.some((entry) => !/^[a-f0-9]{64}$/.test(entry.sha256))) failures.push('file-checksums');
for (const task of [...fixture.train, ...fixture.heldout]) {
  if (!Object.hasOwn(answers, task.id) || sha256(answers[task.id]) !== task.expectedSha256) failures.push(`${task.id}:answer-digest`);
  if (stableStringify(task.budget) !== stableStringify(PREREGISTRATION.perTaskBudget)) failures.push(`${task.id}:budget`);
  if (fixture.contentHashes[task.id] !== sha256(stableStringify(task))) failures.push(`${task.id}:content-hash`);
}
for (const family of PREREGISTRATION.protectedFamilies) {
  if (fixture.train.filter((task) => task.family === family).length !== 2) failures.push(`train-${family}`);
  if (fixture.heldout.filter((task) => task.family === family).length !== 2) failures.push(`heldout-${family}`);
}
for (const file of ['tasks.schema.json', 'train.tasks.jsonl', 'heldout.tasks.jsonl']) {
  const recorded = fixture.files.find((entry) => entry.file === file)?.sha256;
  if (recorded !== fileSha256(path.join(root, file))) failures.push(`${file}:disk-hash`);
}

console.log(JSON.stringify({
  status: failures.length === 0 ? 'PASS' : 'FAIL',
  fixtureVersion: fixture.schemaVersion,
  fixtureSha256: fixture.fixtureSha256,
  preregistrationSha256: fixture.preregistrationSha256,
  trainTaskCount: fixture.train.length,
  heldoutTaskCount: fixture.heldout.length,
  protectedFamilies: PREREGISTRATION.protectedFamilies,
  failures,
}, null, 2));
if (failures.length > 0) process.exitCode = 1;
