import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXPECTED_TASK_IDS, loadFixture, publicTask, stableStringify } from '../benchmarks/agentcl/fixture.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = loadFixture();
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

if (stableStringify(fixture.train.map((task) => task.id)) !== stableStringify(EXPECTED_TASK_IDS.train)) failures.push('canonical-train-task-ids');
if (stableStringify(fixture.heldout.map((task) => task.id)) !== stableStringify(EXPECTED_TASK_IDS.heldout)) failures.push('canonical-heldout-task-ids');
for (const task of [...fixture.train, ...fixture.heldout]) {
  if (!Object.hasOwn(answers, task.id)) {
    failures.push(`${task.id}:unknown-grader-task`);
    continue;
  }
  const answer = answers[task.id];
  const visible = publicTask(task);
  const serialized = JSON.stringify(visible);
  if (Object.keys(visible).some((key) => ['expectedSha256', 'answer', 'verifier', 'label'].includes(key))) failures.push(`${task.id}:grader-field`);
  if (serialized.includes(task.expectedSha256)) failures.push(`${task.id}:grader-digest`);
  if (serialized.includes(JSON.stringify(answer))) failures.push(`${task.id}:exact-answer`);
  if (task.split === 'heldout' && task.prompt.includes(answer)) failures.push(`${task.id}:heldout-answer-substring`);
}
if (new Set(fixture.train.map((task) => task.id)).intersection(new Set(fixture.heldout.map((task) => task.id))).size !== 0) failures.push('id-overlap');
if (new Set(fixture.train.map((task) => task.prompt)).intersection(new Set(fixture.heldout.map((task) => task.prompt))).size !== 0) failures.push('prompt-overlap');
if (new Set(fixture.train.map((task) => task.expectedSha256)).intersection(new Set(fixture.heldout.map((task) => task.expectedSha256))).size !== 0) failures.push('label-overlap');

const baselineSource = fs.readFileSync(path.join(repoRoot, 'benchmarks/agentcl/baseline.mjs'), 'utf8');
const fixtureSource = fs.readFileSync(path.join(repoRoot, 'benchmarks/agentcl/fixture.mjs'), 'utf8');
if (!baselineSource.includes('tasks: tasks.map(publicTask)')) failures.push('worker-public-projection');
if (baselineSource.includes('expectedSha256')) failures.push('worker-label-reference');
if (!baselineSource.includes('heldoutLabelsSentToWorkers: false')) failures.push('worker-label-receipt');
if (!fixtureSource.includes('return { state: matches ?')) failures.push('independent-grader-seam');
for (const [taskId, answer] of Object.entries(answers)) {
  const encoded = JSON.stringify(answer);
  const escapedLiteral = encoded.slice(1, -1);
  if ([baselineSource, fixtureSource].some((source) => source.includes(encoded) || (escapedLiteral !== answer && source.includes(escapedLiteral)))) failures.push(`plaintext-answer-in-agent-module:${taskId}`);
}

console.log(JSON.stringify({
  status: failures.length === 0 ? 'PASS' : 'FAIL',
  fixtureSha256: fixture.fixtureSha256,
  checkedTaskCount: fixture.train.length + fixture.heldout.length,
  heldoutAnswerSubstringsAbsent: !failures.some((failure) => failure.endsWith(':heldout-answer-substring')),
  workerLabelsAbsent: !failures.some((failure) => ['worker-public-projection', 'worker-label-reference', 'worker-label-receipt'].includes(failure) || failure.endsWith(':grader-field') || failure.endsWith(':grader-digest')),
  failures,
}, null, 2));
if (failures.length > 0) process.exitCode = 1;
