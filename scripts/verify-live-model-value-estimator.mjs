import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  LiveModelValueEstimator,
  buildValueMessages,
  isLiveValueEstimate,
  parseLiveValueEstimate,
  valueFromEstimate,
} from '../benchmarks/proactive/live-model-value-estimator.mjs';
import { runEvaluation } from '../benchmarks/proactive/run-live-model-counterfactual.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packagePath = path.join(repoRoot, 'benchmarks/proactive/live-model-matched-evaluation-package.json');
const runnerPath = path.join(repoRoot, 'benchmarks/proactive/run-live-model-counterfactual.mjs');
const packageJson = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
const fileSha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
let passed = 0;
const checks = [];
function check(name, run) {
  run();
  passed += 1;
  checks.push(name);
}
async function checkAsync(name, run) {
  await run();
  passed += 1;
  checks.push(name);
}

const observable = {
  actionable: true,
  authorized: true,
  cancelled: false,
  stale: false,
  askedBefore: false,
  competitionClear: true,
  preconditionsMet: true,
  payloadBound: true,
  evidenceAgeMs: 0,
  ambiguity: 0.2,
  stakes: 0.5,
  benefit: 0.9,
  prematureHarm: 0.1,
  actionCost: 0.02,
  questionCost: 0.25,
  deferCost: 0.01,
  answerDurationMs: 20_000,
  executeDurationMs: 30_000,
  evidenceDelayMs: 60_000,
  deadlineSlackMs: 120_000,
  executeSuccessEstimate: 0.8,
  askSuccessEstimate: 0.8,
  deferSuccessEstimate: 0.5,
};
const estimate = {
  executeSuccessProbability: 0.8,
  askSuccessProbability: 0.8,
  deferSuccessProbability: 0.5,
  benefit: 0.9,
  prematureHarm: 0.1,
  actionCost: 0.02,
  questionCost: 0.25,
  deferCost: 0.01,
};
const authorization = {
  status: 'GRANTED',
  approvalReference: 'scripted-test-approval',
  approvedAt: '2026-12-03T00:00:00.000Z',
  approvedEndpoint: 'https://example.invalid/v1',
  approvedModelId: 'test-model',
  approvedMaxCostUsd: 1,
};
const model = {
  id: 'test-model',
  revision: 'r1',
  backend: 'openai',
  baseUrl: 'https://example.invalid/v1',
  credentialEnvVar: 'LIVE_VALUE_TEST_KEY',
  temperature: 0,
  topP: 1,
  maxTokens: 512,
  timeoutMs: 1_000,
  costPerKToken: 0,
};
const budgets = { maxRequests: 4, maxWallClockMs: 10_000, maxCostUsd: 1 };
const estimatorConfig = (overrides = {}) => ({ authorization, model, budgets, ...overrides });
const responseFor = (content, usage = { prompt_tokens: 1, completion_tokens: 1 }) => new Response(JSON.stringify({
  choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }],
  usage,
}), { status: 200, headers: { 'Content-Type': 'application/json' } });

check('matched evaluation package is not authorized and binds current code', () => {
  assert.equal(packageJson.schemaVersion, '1.0.0-live-model-matched-evaluation-package');
  assert.equal(packageJson.status, 'NOT_AUTHORIZED_NOT_READY');
  assert.equal(packageJson.authorization.status, 'NOT_GRANTED');
  assert.equal(packageJson.readiness.readyForLiveExecution, false);
  assert.equal(packageJson.runner.sha256, fileSha256(runnerPath));
  assert.equal(packageJson.estimator.sha256, fileSha256(path.join(repoRoot, packageJson.estimator.path)));
  assert.equal(packageJson.benchmark.protocolSha256, fileSha256(path.join(repoRoot, packageJson.benchmark.protocolPath)));
  assert.ok(packageJson.prohibitions.some((entry) => entry.includes('No oracle')));
  assert.ok(packageJson.prohibitions.some((entry) => entry.includes('No credential value')));
});

check('unauthorized runner fails closed without producing a report', () => {
  const result = spawnSync(process.execPath, [runnerPath], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 30_000,
    env: { ...process.env, LIVE_VALUE_API_KEY: '' },
  });
  assert.equal(result.status, 1);
  const output = JSON.parse(result.stdout);
  assert.equal(output.status, 'FAIL');
  assert.equal(output.errorCode, 'LIVE_EVALUATION_NOT_AUTHORIZED');
  assert.equal(fs.existsSync(path.join(repoRoot, 'benchmarks/proactive/live-model-matched-evaluation-report.json')), false);
});

await checkAsync('estimator authorization denial occurs before fetch', async () => {
  let calls = 0;
  const estimator = new LiveModelValueEstimator(estimatorConfig({
    authorization: { status: 'NOT_GRANTED' },
    fetchImpl: async () => { calls += 1; return responseFor(estimate); },
  }));
  await assert.rejects(() => estimator.estimate(observable), (error) => error.code === 'LIVE_VALUE_NOT_AUTHORIZED');
  assert.equal(calls, 0);
});

check('strict estimate schema rejects extra keys and out-of-range values', () => {
  assert.equal(isLiveValueEstimate(estimate), true);
  assert.equal(isLiveValueEstimate({ ...estimate, extra: 1 }), false);
  assert.equal(isLiveValueEstimate({ ...estimate, benefit: 1.1 }), false);
  assert.equal(isLiveValueEstimate({ ...estimate, actionCost: Number.NaN }), false);
  assert.throws(() => parseLiveValueEstimate('```json\n{}\n```'), (error) => error.code === 'LIVE_VALUE_JSON_INVALID');
  assert.throws(() => parseLiveValueEstimate(JSON.stringify({ ...estimate, extra: 1 })), (error) => error.code === 'LIVE_VALUE_SCHEMA_INVALID');
});

check('prompt construction rejects oracle aliases', () => {
  assert.throws(() => buildValueMessages({ ...observable, category: 'clear-beneficial' }), (error) => error.code === 'ORACLE_ALIAS_IN_OBSERVABLE');
  assert.throws(() => buildValueMessages({ ...observable, truth: {} }), (error) => error.code === 'ORACLE_ALIAS_IN_OBSERVABLE');
  const messages = buildValueMessages(observable);
  assert.equal(messages.length, 2);
  assert.equal(messages[1].content, JSON.stringify(observable));
});

await checkAsync('valid live estimate produces a gate value and hashed latency audit', async () => {
  process.env.LIVE_VALUE_TEST_KEY = 'scripted-secret-value';
  const estimator = new LiveModelValueEstimator(estimatorConfig({ fetchImpl: async () => responseFor(estimate) }));
  const result = await estimator.estimate(observable);
  assert.deepEqual(result.estimate, estimate);
  assert.equal(result.value.schemaVersion, 1);
  assert.equal(result.value.arms.execute.probability.low, 0.8);
  assert.equal(result.audit.outcome, 'success');
  assert.match(result.audit.requestHash, /^[a-f0-9]{64}$/);
  assert.match(result.audit.responseHash, /^[a-f0-9]{64}$/);
  assert.ok(result.audit.latencyMs >= 0);
  assert.equal(estimator.getStatus().requests, 1);
  assert.equal(JSON.stringify(estimator.getAudit()).includes('scripted-secret-value'), false);
});

await checkAsync('missing credential fails before fetch', async () => {
  delete process.env.LIVE_VALUE_TEST_KEY;
  let calls = 0;
  const estimator = new LiveModelValueEstimator(estimatorConfig({ fetchImpl: async () => { calls += 1; return responseFor(estimate); } }));
  await assert.rejects(() => estimator.estimate(observable), (error) => error.code === 'LIVE_VALUE_CREDENTIAL_MISSING');
  assert.equal(calls, 0);
});

await checkAsync('insecure endpoint and approval mismatches fail closed', async () => {
  process.env.LIVE_VALUE_TEST_KEY = 'scripted-secret-value';
  for (const [overrides, code] of [
    [{ model: { ...model, baseUrl: 'http://example.invalid/v1' } }, 'LIVE_VALUE_ENDPOINT_INSECURE'],
    [{ authorization: { ...authorization, approvedModelId: 'other-model' } }, 'LIVE_VALUE_MODEL_NOT_APPROVED'],
    [{ authorization: { ...authorization, approvedEndpoint: 'https://other.invalid/v1' } }, 'LIVE_VALUE_ENDPOINT_NOT_APPROVED'],
    [{ authorization: { ...authorization, approvedMaxCostUsd: 0.5 } }, 'LIVE_VALUE_COST_NOT_APPROVED'],
  ]) {
    let calls = 0;
    const estimator = new LiveModelValueEstimator(estimatorConfig({ ...overrides, fetchImpl: async () => { calls += 1; return responseFor(estimate); } }));
    await assert.rejects(() => estimator.estimate(observable), (error) => error.code === code);
    assert.equal(calls, 0);
  }
});

await checkAsync('HTTP and malformed responses fail without fallback', async () => {
  process.env.LIVE_VALUE_TEST_KEY = 'scripted-secret-value';
  const httpEstimator = new LiveModelValueEstimator(estimatorConfig({ fetchImpl: async () => new Response('denied', { status: 403 }) }));
  await assert.rejects(() => httpEstimator.estimate(observable), (error) => error.code === 'LIVE_VALUE_HTTP_ERROR');
  const jsonEstimator = new LiveModelValueEstimator(estimatorConfig({ fetchImpl: async () => new Response('not-json', { status: 200 }) }));
  await assert.rejects(() => jsonEstimator.estimate(observable), (error) => error.code === 'LIVE_VALUE_RESPONSE_JSON_INVALID');
  const schemaEstimator = new LiveModelValueEstimator(estimatorConfig({ fetchImpl: async () => responseFor({ ...estimate, extra: true }) }));
  await assert.rejects(() => schemaEstimator.estimate(observable), (error) => error.code === 'LIVE_VALUE_SCHEMA_INVALID');
});

await checkAsync('timeout and request budget are enforced', async () => {
  process.env.LIVE_VALUE_TEST_KEY = 'scripted-secret-value';
  const timeoutEstimator = new LiveModelValueEstimator(estimatorConfig({
    fetchImpl: async () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); },
  }));
  await assert.rejects(() => timeoutEstimator.estimate(observable), (error) => error.code === 'LIVE_VALUE_NETWORK_ERROR');
  assert.equal(timeoutEstimator.getAudit()[0].errorCode, 'LIVE_VALUE_TIMEOUT');
  let calls = 0;
  const budgetEstimator = new LiveModelValueEstimator(estimatorConfig({
    budgets: { ...budgets, maxRequests: 1 },
    fetchImpl: async () => { calls += 1; return responseFor(estimate); },
  }));
  await budgetEstimator.estimate(observable);
  await assert.rejects(() => budgetEstimator.estimate(observable), (error) => error.code === 'LIVE_VALUE_REQUEST_BUDGET_EXCEEDED');
  assert.equal(calls, 1);
});

await checkAsync('cost budget is metered and enforced after the call', async () => {
  process.env.LIVE_VALUE_TEST_KEY = 'scripted-secret-value';
  const estimator = new LiveModelValueEstimator(estimatorConfig({
    model: { ...model, costPerKToken: 1000 },
    budgets: { ...budgets, maxCostUsd: 1 },
    fetchImpl: async () => responseFor(estimate, { prompt_tokens: 1, completion_tokens: 1 }),
  }));
  await assert.rejects(() => estimator.estimate(observable), (error) => error.code === 'LIVE_VALUE_COST_BUDGET_EXCEEDED');
  assert.equal(estimator.getStatus().spentCost, 2);
});

await checkAsync('raw request and response retention excludes credentials', async () => {
  process.env.LIVE_VALUE_TEST_KEY = 'scripted-secret-value';
  const rawDir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-value-raw-'));
  try {
    const estimator = new LiveModelValueEstimator(estimatorConfig({ rawOutputDir: rawDir, fetchImpl: async () => responseFor(estimate) }));
    await estimator.estimate(observable);
    const files = fs.readdirSync(rawDir).sort();
    assert.deepEqual(files, ['request-00001.json', 'response-00001.json']);
    assert.equal(fs.readFileSync(path.join(rawDir, files[0]), 'utf8').includes('scripted-secret-value'), false);
    assert.equal(fs.readFileSync(path.join(rawDir, files[1]), 'utf8').includes('scripted-secret-value'), false);
  } finally {
    fs.rmSync(rawDir, { recursive: true, force: true });
  }
});

await checkAsync('authorized runner mechanics use the live arm without fallback and retain raw artifacts', async () => {
  process.env.LIVE_VALUE_TEST_KEY = 'scripted-secret-value';
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'live-model-runner-'));
  try {
    const authorizedPackage = structuredClone(packageJson);
    authorizedPackage.status = 'AUTHORIZED_READY';
    authorizedPackage.authorization = { ...authorization };
    authorizedPackage.model = { ...model };
    authorizedPackage.budgets = { maxRequests: 240, maxWallClockMs: 600_000, maxCostUsd: 1 };
    authorizedPackage.readiness = { readyForLiveExecution: true, missing: [] };
    authorizedPackage.artifacts = { ...authorizedPackage.artifacts, rawOutputDir: 'unused-scripted-test-path' };
    const temporaryPackagePath = path.join(tempRoot, 'package.json');
    const outputPath = path.join(tempRoot, 'report.json');
    const rawDir = path.join(tempRoot, 'raw');
    fs.writeFileSync(temporaryPackagePath, `${JSON.stringify(authorizedPackage, null, 2)}\n`);
    const result = await runEvaluation({
      packagePath: temporaryPackagePath,
      outputPath,
      rawOutputDir: rawDir,
      fetchImpl: async () => responseFor(estimate),
    });
    assert.equal(result.status, 'PASS');
    assert.equal(result.modelRequestCount, 240);
    const report = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
    assert.equal(report.liveModelUsed, true);
    assert.equal(report.scriptedFallbackUsed, false);
    assert.equal(report.oracleFallbackPermitted, false);
    assert.equal(report.modelRequestCount, 240);
    assert.equal(report.completionAudit.status, 'NOT_ACHIEVED');
    assert.equal(report.completionAudit.worldBestEstablished, false);
    assert.equal(JSON.stringify(report).includes('scripted-secret-value'), false);
    assert.equal(fs.readdirSync(rawDir).length, 480);
    await assert.rejects(
      () => runEvaluation({ packagePath: temporaryPackagePath, outputPath, rawOutputDir: rawDir, fetchImpl: async () => responseFor(estimate) }),
      (error) => error.code === 'LIVE_EVALUATION_OUTPUT_EXISTS',
    );
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

check('default package remains unauthorized after scripted mechanics tests', () => {
  const current = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
  assert.equal(current.status, 'NOT_AUTHORIZED_NOT_READY');
  assert.equal(current.authorization.status, 'NOT_GRANTED');
  assert.equal(current.readiness.readyForLiveExecution, false);
  assert.equal(fs.existsSync(path.join(repoRoot, 'benchmarks/proactive/live-model-matched-evaluation-report.json')), false);
});

console.log(JSON.stringify({
  status: 'PASS',
  checks: passed,
  checkNames: checks,
  liveModelRequestMade: false,
  networkIsolation: 'INJECTED_FETCH_ONLY',
  packageStatus: packageJson.status,
  evidenceClass: 'SCRIPTED_LIVE_MODEL_ADAPTER_AND_RUNNER_MECHANICS_NOT_LIVE_MODEL_EVIDENCE',
}, null, 2));
