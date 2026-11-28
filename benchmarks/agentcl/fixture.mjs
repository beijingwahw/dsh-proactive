import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const FIXTURE_VERSION = '1.0.2';
export const MODEL_CONTRACT = Object.freeze({
  id: 'agentcl-deterministic-offline-v1',
  version: '1.0.0',
  temperature: 0,
  network: 'disabled-injected-fetch',
});
export const ARM_INDEX = Object.freeze({ B: 0, F: 1, S: 2, H: 3 });
export const SNAPSHOT_SEMANTIC_POLICY = Object.freeze({
  version: '1.0.0',
  excludedClockAndPerformanceFields: Object.freeze([
    'timestamp',
    'firstSeenAt',
    'lastSeenAt',
    'lastDecayedAt',
    'lastCalledAt',
    'totalLatency',
    'avgExecutionTime',
    'averageExecutionTime',
    'weightedSuccesses',
  ]),
  ephemeralFeedbackIdPattern: '^fb-[0-9]+-[a-z0-9]+$',
  ephemeralFeedbackIdReplacement: '<ephemeral-feedback-id>',
});
export const EXPECTED_TASK_IDS = Object.freeze({
  train: Object.freeze(['tr-arith-01', 'tr-arith-02', 'tr-text-01', 'tr-text-02', 'tr-json-01', 'tr-json-02']),
  heldout: Object.freeze(['ho-arith-01', 'ho-arith-02', 'ho-text-01', 'ho-text-02', 'ho-json-01', 'ho-json-02']),
});
export const PREREGISTRATION = Object.freeze({
  minimumIndependentRepeats: 5,
  pairedBootstrapResamples: 10000,
  confidenceLevel: 0.95,
  primaryMetrics: ['PG', 'SG', 'GG'],
  protectedFamilies: ['numeric', 'text', 'structured'],
  seedOrigin: 20261126,
  seedMultipliers: Object.freeze({ repeat: 1009, arm: 101, task: 1 }),
  perTaskBudget: Object.freeze({
    maxSteps: 12,
    maxToolInvocations: 16,
    maxOutputTokens: 8192,
    maxWallMs: 120000,
    maxCostUsd: 0.25,
  }),
});

const directory = path.dirname(fileURLToPath(import.meta.url));

export function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function fileSha256(file) {
  return sha256(fs.readFileSync(file));
}

export function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function deriveSeed(repeatIndex, arm, taskIndex) {
  return PREREGISTRATION.seedOrigin
    + repeatIndex * PREREGISTRATION.seedMultipliers.repeat
    + ARM_INDEX[arm] * PREREGISTRATION.seedMultipliers.arm
    + taskIndex;
}

export function canonicalSnapshotSemanticData(value) {
  if (Array.isArray(value)) return value.map(canonicalSnapshotSemanticData);
  if (value === null || typeof value !== 'object') return value;
  const normalized = {};
  for (const [key, entry] of Object.entries(value)) {
    if (SNAPSHOT_SEMANTIC_POLICY.excludedClockAndPerformanceFields.includes(key)) continue;
    const entryValue = canonicalSnapshotSemanticData(entry);
    normalized[key] = typeof entryValue === 'string' && new RegExp(SNAPSHOT_SEMANTIC_POLICY.ephemeralFeedbackIdPattern).test(entryValue)
      ? SNAPSHOT_SEMANTIC_POLICY.ephemeralFeedbackIdReplacement
      : entryValue;
  }
  return normalized;
}

export function snapshotSemanticSha256(snapshot) {
  return sha256(stableStringify(canonicalSnapshotSemanticData(snapshot?.data)));
}

export function publicTask(task) {
  return {
    id: task.id,
    split: task.split,
    family: task.family,
    taskType: task.taskType,
    prompt: task.prompt,
    taskSeed: task.taskSeed,
    budget: task.budget,
  };
}

export function gradeDigest(outputDigest, task) {
  if (typeof outputDigest !== 'string' || !/^[a-f0-9]{64}$/.test(outputDigest)) {
    return { state: 'unknown', score: null, reason: 'missing-or-malformed-output-digest' };
  }
  const matches = outputDigest === task.expectedSha256;
  return { state: matches ? 'verified' : 'failed', score: matches ? 1 : 0, reason: matches ? 'exact-digest-match' : 'digest-mismatch' };
}

function validateTask(task, index, expectedSplit) {
  const failures = [];
  if (task?.schemaVersion !== FIXTURE_VERSION) failures.push(`task ${index}: schemaVersion`);
  if (typeof task?.id !== 'string' || !/^(tr|ho)-[a-z0-9-]+$/.test(task.id)) failures.push(`task ${index}: id`);
  if (task?.split !== expectedSplit) failures.push(`task ${index}: split`);
  if (!PREREGISTRATION.protectedFamilies.includes(task?.family)) failures.push(`task ${index}: family`);
  if (!['arithmetic', 'text-transform', 'json-build'].includes(task?.taskType)) failures.push(`task ${index}: taskType`);
  if (typeof task?.prompt !== 'string' || task.prompt.length < 10 || task.prompt.length > 500) failures.push(`task ${index}: prompt`);
  if (typeof task?.expectedSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(task.expectedSha256)) failures.push(`task ${index}: expectedSha256`);
  if (!Number.isInteger(task?.taskSeed) || task.taskSeed < 0) failures.push(`task ${index}: taskSeed`);
  if (stableStringify(task?.budget) !== stableStringify(PREREGISTRATION.perTaskBudget)) failures.push(`task ${index}: budget`);
  const allowed = new Set(['schemaVersion', 'id', 'split', 'family', 'taskType', 'prompt', 'expectedSha256', 'taskSeed', 'budget']);
  if (Object.keys(task ?? {}).some((key) => !allowed.has(key))) failures.push(`task ${index}: additional-property`);
  return failures;
}

function readTasks(file, expectedSplit) {
  const content = fs.readFileSync(file, 'utf8');
  const lines = content.trim().split('\n');
  const failures = lines.flatMap((line, index) => {
    let task;
    try { task = JSON.parse(line); } catch { return [`${path.basename(file)}:${index + 1}: invalid-json`]; }
    return validateTask(task, index, expectedSplit);
  });
  const expectedIds = EXPECTED_TASK_IDS[expectedSplit];
  if (lines.length !== expectedIds.length || lines.some((line, index) => {
    try { return JSON.parse(line).id !== expectedIds[index]; } catch { return true; }
  })) failures.push(`${path.basename(file)}:canonical-task-ids`);
  return { tasks: lines.map((line) => JSON.parse(line)), content, failures };
}

export function loadFixture(root = directory) {
  const schemaFile = path.join(root, 'tasks.schema.json');
  const trainFile = path.join(root, 'train.tasks.jsonl');
  const heldoutFile = path.join(root, 'heldout.tasks.jsonl');
  const schema = JSON.parse(fs.readFileSync(schemaFile, 'utf8'));
  const train = readTasks(trainFile, 'train');
  const heldout = readTasks(heldoutFile, 'heldout');
  const failures = [...train.failures, ...heldout.failures];
  const all = [...train.tasks, ...heldout.tasks];
  const ids = all.map((task) => task.id);
  const prompts = all.map((task) => task.prompt);
  const digests = all.map((task) => task.expectedSha256);
  const seeds = all.map((task) => task.taskSeed);
  for (const [label, values] of [['id', ids], ['prompt', prompts], ['digest', digests], ['seed', seeds]]) {
    if (new Set(values).size !== values.length) failures.push(`duplicate-${label}`);
  }
  if (new Set(train.tasks.map((task) => task.id)).intersection(new Set(heldout.tasks.map((task) => task.id))).size > 0) failures.push('split-id-overlap');
  for (const family of PREREGISTRATION.protectedFamilies) {
    if (train.tasks.filter((task) => task.family === family).length < 2) failures.push(`train-family-${family}-undersampled`);
    if (heldout.tasks.filter((task) => task.family === family).length < 2) failures.push(`heldout-family-${family}-undersampled`);
  }
  const files = [
    { file: 'tasks.schema.json', sha256: fileSha256(schemaFile) },
    { file: 'train.tasks.jsonl', sha256: fileSha256(trainFile) },
    { file: 'heldout.tasks.jsonl', sha256: fileSha256(heldoutFile) },
  ];
  const fixtureSha256 = sha256(stableStringify({ schema, preregistration: PREREGISTRATION, files }));
  if (failures.length > 0) throw new Error(`Invalid AgentCL fixture: ${failures.join('; ')}`);
  return {
    schema,
    schemaVersion: FIXTURE_VERSION,
    train: train.tasks,
    heldout: heldout.tasks,
    fixtureSha256,
    preregistrationSha256: sha256(stableStringify(PREREGISTRATION)),
    files,
    contentHashes: Object.fromEntries(all.map((task) => [task.id, sha256(stableStringify(task))])),
    disjoint: true,
    canonicalTaskIdsBound: true,
  };
}
