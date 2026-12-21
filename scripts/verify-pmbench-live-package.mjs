import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packagePath = path.join(repoRoot, 'benchmarks/external/pmbench/live-baseline-run-package.json');
const expectedCommit = 'e1093c470c8981daf522d4ef047a7c3a71e077d7';
const expectedRuntimeSha256 = 'd8ec27d8dcf4679d7a789c52fc305286df460844d47e9f116b81f2400ac254d8';
const sha256File = (relativePath) => crypto.createHash('sha256').update(fs.readFileSync(path.join(repoRoot, relativePath))).digest('hex');
let passed = 0;
const checks = [];
function check(name, condition) {
  assert.ok(condition, name);
  passed += 1;
  checks.push(name);
}

function validatePackage(value) {
  assert.equal(value.schemaVersion, '1.0.0-pmbench-live-baseline-run-package');
  assert.equal(value.packageId, 'pmbench-strict-live-baseline-2026-12-02');
  assert.equal(value.status, 'NOT_AUTHORIZED_NOT_READY');
  assert.equal(value.official.commit, expectedCommit);
  assert.equal(value.official.runtimeSha256, expectedRuntimeSha256);
  assert.equal(value.official.tree, null);
  assert.equal(value.official.sourceArchiveSha256, null);
  assert.equal(value.official.scenarioInventorySha256, null);
  assert.equal(value.official.scenarioCount, null);
  assert.deepEqual(value.official.scenarioPaths, []);
  assert.equal(value.runner.path, 'benchmarks/external/pmbench/run_official_live_strict.py');
  assert.equal(value.runner.sha256, sha256File(value.runner.path));
  assert.equal(value.runner.testPath, 'benchmarks/external/pmbench/test_strict_live_runner.py');
  assert.equal(value.runner.testSha256, sha256File(value.runner.testPath));
  assert.equal(value.runner.adapterPath, 'benchmarks/external/pmbench/adapter.mjs');
  assert.equal(value.runner.adapterSha256, sha256File(value.runner.adapterPath));
  assert.equal(value.model.id, null);
  assert.equal(value.model.revision, null);
  assert.equal(value.model.backend, 'openai');
  assert.equal(value.model.baseUrl, null);
  assert.equal(value.model.credentialEnvVar, 'PMBENCH_LIVE_API_KEY');
  assert.equal(value.model.temperature, 0);
  assert.equal(value.model.topP, 1);
  assert.equal(value.model.maxTokens, 256);
  assert.equal(value.model.maxTimeRequests, 5);
  assert.equal(value.model.seed, null);
  assert.equal(value.budgets.maxModelRequests, 1000);
  assert.equal(value.budgets.maxWallClockMs, 900000);
  assert.equal(value.budgets.maxCostUsd, null);
  assert.equal(value.budgets.currency, 'USD');
  assert.deepEqual(value.phases.map((phase) => phase.id), ['smoke', 'full']);
  const [smoke, full] = value.phases;
  assert.deepEqual(smoke.scenarioPaths, []);
  assert.equal(smoke.maxModelRequests, 20);
  assert.equal(smoke.maxWallClockMs, 300000);
  assert.equal(smoke.maxCostUsd, 2);
  assert.deepEqual(full.scenarioPaths, []);
  assert.equal(full.maxModelRequests, 1000);
  assert.equal(full.maxWallClockMs, 900000);
  assert.equal(full.maxCostUsd, null);
  assert.ok(smoke.maxModelRequests < full.maxModelRequests);
  assert.ok(smoke.maxWallClockMs < full.maxWallClockMs);
  assert.equal(value.artifacts.requestLatencyRequired, true);
  assert.equal(value.artifacts.rawModelResponsesRetainedBy, 'OFFICIAL_PROMPT_LOG_AND_RUN_LOG');
  for (const required of [
    'No oracle or scripted fallback is permitted.',
    'No credential value may be written to the package, logs, metadata, or command line.',
    'Existing output files may not be overwritten.',
    'No live request may be made before written endpoint, model, compute, and spend authorization is recorded.',
    'Raw prompts, responses, run logs, metadata, stdout, stderr, and per-request latency evidence must be retained.',
  ]) assert.ok(value.prohibitions.includes(required));
  assert.equal(value.authorization.status, 'NOT_GRANTED');
  for (const field of ['approvalReference', 'approvedAt', 'approvedEndpoint', 'approvedModelId', 'approvedMaxCostUsd']) {
    assert.equal(value.authorization[field], null);
  }
  assert.equal(value.readiness.readyForLiveExecution, false);
  assert.ok(value.readiness.missing.length >= 6);
  const serialized = JSON.stringify(value);
  assert.equal(/Bearer\s+[A-Za-z0-9._-]+/i.test(serialized), false);
  assert.equal(/\bsk-[A-Za-z0-9_-]{8,}\b/.test(serialized), false);
  assert.equal(Object.hasOwn(value.model, 'apiKey'), false);
  assert.equal(Object.hasOwn(value.model, 'api_key'), false);
}

const packageValue = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
validatePackage(packageValue);
check('package identity and official pins are exact', true);
check('runner, runner test, and adapter hashes match the workspace', true);
check('live endpoint, model, scenario inventory, and approvals remain absent', true);
check('smoke and full budgets are explicit and ordered', true);
check('raw output and per-request latency retention are mandatory', true);
check('credential and fallback prohibitions are present', true);
check('package is not ready for live execution', packageValue.readiness.readyForLiveExecution === false);

function rejectTamper(mutator) {
  const tampered = structuredClone(packageValue);
  mutator(tampered);
  assert.throws(() => validatePackage(tampered));
  passed += 1;
  checks.push('adversarial package tamper rejected');
}
rejectTamper((value) => { value.runner.sha256 = '0'.repeat(64); });
rejectTamper((value) => { value.status = 'AUTHORIZED'; });
rejectTamper((value) => { value.model.apiKey = 'forbidden'; });
rejectTamper((value) => { value.artifacts.requestLatencyRequired = false; });
rejectTamper((value) => { value.phases[0].maxCostUsd = 0; });
rejectTamper((value) => { value.authorization.status = 'GRANTED'; });

console.log(JSON.stringify({
  status: 'PASS',
  checks: passed,
  checkNames: checks,
  readyForLiveExecution: false,
  evidenceClass: 'SCRIPTED_PACKAGE_READINESS_NOT_LIVE_MODEL_EVIDENCE',
}, null, 2));
