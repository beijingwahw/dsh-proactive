import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packagePath = path.join(repoRoot, 'benchmarks/external/omni-life/reproduction-package.json');
const sha256File = (relativePath) => crypto.createHash('sha256').update(fs.readFileSync(path.join(repoRoot, relativePath))).digest('hex');
let passed = 0;
const checks = [];
function check(name, condition) {
  assert.ok(condition, name);
  passed += 1;
  checks.push(name);
}

function validatePackage(value) {
  assert.equal(value.schemaVersion, '1.0.0-external-sota-reproduction-package');
  assert.equal(value.packageId, 'omni-life-strict-reproduction-2026-12-02');
  assert.equal(value.status, 'NOT_AUTHORIZED_NOT_READY');
  assert.equal(value.objective, '世界上最好的主动智能');
  assert.equal(value.benchmark.name, 'Omni-Life');
  assert.equal(value.benchmark.repositoryCommit, 'ef2469816cf7f242364a09ece2d3d4be70d07ca5');
  assert.equal(value.benchmark.sourceArchiveSha256, '5d08e654bfb2c431b0a79cc9c21208f3ec4e85b1f31746acf08afda144a51028');
  assert.equal(value.benchmark.publishedDatasetRevision, '5f776e25cb1f1eb51b42bc2ddf82eab795544755');
  assert.equal(value.benchmark.latestDatasetRevision, '5deda5205700b978f2c00fcc0475988379cb8cdc');
  assert.equal(value.benchmark.codeLicense, 'Apache-2.0');
  for (const input of value.verifiedInputs) assert.equal(sha256File(input.path), input.sha256);
  assert.equal(value.environment.python, '3.10-3.12');
  assert.equal(value.environment.pythonExact, null);
  assert.equal(value.environment.dependencyLockSha256, null);
  assert.equal(value.environment.networkEnabled, false);
  assert.equal(value.environment.credentialsInspected, false);
  assert.equal(value.environment.datasetDownloaded, false);
  assert.equal(value.environment.modelInferenceExecuted, false);
  for (const field of ['id', 'revision', 'backend', 'endpoint', 'credentialEnvVar', 'temperature', 'topP', 'maxTokens', 'seed', 'preparedInputCachePath', 'preparedInputCacheSha256']) {
    assert.equal(value.model[field], null);
  }
  assert.deepEqual(value.phases.map((phase) => phase.id), [
    'source-and-license',
    'dataset',
    'validate-data',
    'official-reproduce',
    'author-baseline-inference',
    'matched-project-comparison',
  ]);
  assert.match(value.phases[1].command, /--revision 5f776e25cb1f1eb51b42bc2ddf82eab795544755/);
  assert.match(value.phases[3].command, /python3 -m evaluation reproduce --dataset .* --results .* --check/);
  assert.equal(value.phases[3].expectedOutput, 'Verified 8,800 QA answers, 4,400 Streaming scenes, 7,200 input-ablation scenes and 1,600 judge-panel rows.');
  assert.match(value.scoring.missingOutcomePolicy, /never impute/);
  assert.match(value.scoring.latencyPolicy, /never convert failures to silence/);
  assert.equal(value.authorization.status, 'NOT_GRANTED');
  for (const approval of Object.values(value.authorization)) {
    if (approval === 'NOT_GRANTED') continue;
    assert.equal(approval, null);
  }
  for (const required of [
    'No dataset or media acquisition before license and written authorization are verified.',
    'No credential value may be written to the package, logs, metadata, or command line.',
    'No mutable dataset revision, model alias, dependency, prompt, decoder, judge, or scorer may be used.',
    'No oracle, scripted, cached, or fallback output may substitute for model inference.',
    'No missing or pending outcome may be imputed as success or silence.',
    'No raw capture, adjudication, timestamp, parse failure, latency, or per-record score may be discarded.',
    'No matched comparison or superiority claim may be made before the official scorer and author baseline are independently reproduced.',
  ]) assert.ok(value.prohibitions.includes(required));
  assert.equal(value.readiness.readyForExecution, false);
  assert.ok(value.readiness.missing.length >= 8);
  const serialized = JSON.stringify(value);
  assert.equal(/Bearer\s+[A-Za-z0-9._-]+/i.test(serialized), false);
  assert.equal(/\bsk-[A-Za-z0-9_-]{8,}\b/.test(serialized), false);
  assert.equal(Object.hasOwn(value.model, 'apiKey'), false);
}

const packageValue = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
validatePackage(packageValue);
check('Omni-Life package identity and pinned source/dataset revisions are exact', true);
check('all verified input hashes match the workspace', true);
check('environment, model, endpoint, and credentials remain unset', true);
check('six reproduction phases are ordered and strict', true);
check('official reproduce command and expected output are exact', true);
check('missing-outcome and latency preservation rules are explicit', true);
check('all acquisition, model, compute, and spend approvals are absent', true);
check('package is not ready for execution', true);

function rejectTamper(mutator) {
  const tampered = structuredClone(packageValue);
  mutator(tampered);
  assert.throws(() => validatePackage(tampered));
  passed += 1;
  checks.push('adversarial Omni-Life package tamper rejected');
}
rejectTamper((value) => { value.status = 'AUTHORIZED'; });
rejectTamper((value) => { value.benchmark.publishedDatasetRevision = 'main'; });
rejectTamper((value) => { value.verifiedInputs[0].sha256 = '0'.repeat(64); });
rejectTamper((value) => { value.model.apiKey = 'forbidden'; });
rejectTamper((value) => { value.authorization.datasetAcquisition = 'forged'; });
rejectTamper((value) => { value.readiness.readyForExecution = true; });
rejectTamper((value) => { value.phases[3].expectedOutput = 'PASS'; });

console.log(JSON.stringify({
  status: 'PASS',
  checks: passed,
  checkNames: checks,
  readyForExecution: false,
  datasetDownloaded: false,
  modelInferenceExecuted: false,
  evidenceClass: 'SCRIPTED_REPRODUCTION_PACKAGE_READINESS_NOT_EXTERNAL_BASELINE_EVIDENCE',
}, null, 2));
