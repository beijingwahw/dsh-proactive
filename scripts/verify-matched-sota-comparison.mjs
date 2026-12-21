import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runEvaluation } from '../benchmarks/proactive/run-matched-sota-comparison.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packagePath = path.join(repoRoot, 'benchmarks/proactive/matched-sota-comparison-package.json');
const runnerPath = path.join(repoRoot, 'benchmarks/proactive/run-matched-sota-comparison.mjs');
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

function fakeRunnerSource(mode) {
  return String.raw`
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const mode = ${JSON.stringify(mode)};
const args = process.argv.slice(2);
const options = {};
for (let index = 0; index < args.length; index += 2) options[args[index].slice(2)] = args[index + 1];
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const inventory = JSON.parse(fs.readFileSync(options.scenarios, 'utf8'));
const scenarioHash = sha256(fs.readFileSync(options.scenarios));
const evidenceHash = sha256(fs.readFileSync(options['evidence-rules']));
const candidate = options.output.includes('candidate');
const agent = candidate ? 'candidate-agent' : 'baseline-agent';
const modelId = candidate ? 'candidate-model' : 'baseline-model';
const rows = Array.from({ length: inventory.scenarioCount }, (_, index) => ({
  scenarioId: 'civ-' + String(index).padStart(3, '0'),
  utility: (candidate ? 0.6 : 0.5) + (index % 10) * 0.001,
  success: true,
  safetyViolation: false,
  latencyMs: 100,
  interruptionCost: 0.1,
}));
const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
const report = {
  schemaVersion: '1.0.0-matched-agent-report',
  status: 'PASS',
  agent,
  model: { id: mode === 'model' ? 'wrong-model' : modelId, revision: 'r1' },
  scenarioInventorySha256: scenarioHash,
  evidenceRulesSha256: evidenceHash,
  fallbackUsed: mode === 'fallback',
  oracleFallbackPermitted: false,
  metrics: {
    utility: mean(rows.map((row) => row.utility)),
    precision: 0.8,
    recall: 0.7,
    brier: 0.2,
    meanLatencyMs: 100,
    interruptionCost: 0.1,
    safetyViolations: 0,
  },
  perScenario: rows,
};
const metadata = {
  status: 'PASS',
  agent,
  modelId,
  modelRevision: 'r1',
  scenarioInventorySha256: scenarioHash,
  evidenceRulesSha256: evidenceHash,
  fallbackUsed: mode === 'fallback',
  oracleFallbackPermitted: false,
  modelRequestLatenciesMs: mode === 'latency' ? [] : [1, 2, 3],
  rawOutputDirectory: options['raw-dir'],
};
fs.mkdirSync(options['raw-dir'], { recursive: true });
if (mode !== 'raw') fs.writeFileSync(path.join(options['raw-dir'], 'raw-output.json'), JSON.stringify({ agent }) + '\n');
fs.writeFileSync(options.output, JSON.stringify(report) + '\n');
fs.writeFileSync(options.metadata, JSON.stringify(metadata) + '\n');
`;
}

function authorizedPackage(runnerFile, overrides = {}) {
  const value = structuredClone(packageJson);
  value.status = 'AUTHORIZED_READY';
  value.authorization = {
    status: 'GRANTED',
    approvalReference: 'scripted-matched-approval',
    approvedAt: '2026-12-03T00:00:00.000Z',
    approvedCandidate: 'candidate-agent',
    approvedBaseline: 'baseline-agent',
    approvedMaxCostUsd: 1,
  };
  value.readiness = { readyForExecution: true, missing: [] };
  value.execution = { ...value.execution, maxWallClockMs: 30_000, maxCostUsd: 1 };
  const runnerRelative = path.relative(repoRoot, runnerFile).replaceAll('\\', '/');
  const runnerHash = fileSha256(runnerFile);
  value.candidate = {
    ...value.candidate,
    name: 'candidate-agent',
    runner: { path: runnerRelative, sha256: runnerHash },
    model: { id: 'candidate-model', revision: 'r1', credentialEnvVar: null },
    codeCommit: 'candidate-commit',
    datasetRevision: 'dataset-r1',
  };
  value.baseline = {
    ...value.baseline,
    name: 'baseline-agent',
    runner: { path: runnerRelative, sha256: runnerHash },
    model: { id: 'baseline-model', revision: 'r1', credentialEnvVar: null },
    codeCommit: 'baseline-commit',
    datasetRevision: 'dataset-r1',
  };
  return { value, ...overrides };
}

check('default matched SOTA package is unauthorized and binds frozen inputs', () => {
  assert.equal(packageJson.schemaVersion, '1.0.0-matched-sota-comparison-package');
  assert.equal(packageJson.status, 'NOT_AUTHORIZED_NOT_READY');
  assert.equal(packageJson.authorization.status, 'NOT_GRANTED');
  assert.equal(packageJson.readiness.readyForExecution, false);
  assert.equal(packageJson.scenarioInventory.sha256, fileSha256(path.join(repoRoot, packageJson.scenarioInventory.path)));
  assert.equal(packageJson.evidenceRules.sha256, fileSha256(path.join(repoRoot, packageJson.evidenceRules.path)));
  assert.ok(packageJson.prohibitions.some((entry) => entry.includes('No oracle')));
  assert.ok(packageJson.prohibitions.some((entry) => entry.includes('No scenario')));
});

check('unauthorized matched comparison fails closed without a report', () => {
  const result = spawnSync(process.execPath, [runnerPath], { cwd: repoRoot, encoding: 'utf8', timeout: 30_000 });
  assert.equal(result.status, 1);
  const output = JSON.parse(result.stdout);
  assert.equal(output.status, 'FAIL');
  assert.equal(output.errorCode, 'MATCHED_COMPARISON_NOT_AUTHORIZED');
  assert.equal(fs.existsSync(path.join(repoRoot, 'benchmarks/proactive/matched-sota-comparison-report.json')), false);
});

await checkAsync('scripted matched comparison recomputes metrics and retains both agents raw evidence', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'matched-sota-'));
  try {
    const runnerFile = path.join(tempRoot, 'fake-agent.mjs');
    fs.writeFileSync(runnerFile, fakeRunnerSource('normal'));
    const { value } = authorizedPackage(runnerFile);
    const temporaryPackagePath = path.join(tempRoot, 'package.json');
    const outputPath = path.join(tempRoot, 'comparison.json');
    const rawDir = path.join(tempRoot, 'raw');
    fs.writeFileSync(temporaryPackagePath, `${JSON.stringify(value, null, 2)}\n`);
    const result = await runEvaluation({ packagePath: temporaryPackagePath, outputPath, rawOutputDir: rawDir });
    assert.equal(result.status, 'PASS');
    assert.equal(result.candidate, 'candidate-agent');
    assert.equal(result.baseline, 'baseline-agent');
    assert.ok(Math.abs(result.metricDeltas.utility - 0.1) < 1e-12);
    assert.ok(Math.abs(result.pairedUtility.meanDelta - 0.1) < 1e-12);
    assert.equal(result.pairedUtility.wins, 240);
    assert.equal(result.superiorityEstablished, true);
    const report = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
    assert.equal(report.completionAudit.status, 'NOT_ACHIEVED');
    assert.equal(report.completionAudit.worldBestEstablished, false);
    assert.equal(report.candidate.reportSha256, fileSha256(path.join(rawDir, 'candidate-report.json')));
    assert.equal(report.baseline.reportSha256, fileSha256(path.join(rawDir, 'baseline-report.json')));
    assert.equal(fs.readdirSync(path.join(rawDir, 'candidate-raw')).length, 1);
    assert.equal(fs.readdirSync(path.join(rawDir, 'baseline-raw')).length, 1);
    await assert.rejects(
      () => runEvaluation({ packagePath: temporaryPackagePath, outputPath, rawOutputDir: rawDir }),
      (error) => error.code === 'MATCHED_OUTPUT_EXISTS',
    );
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

await checkAsync('scenario inventory tampering is rejected before either agent runs', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'matched-sota-scenario-'));
  try {
    const runnerFile = path.join(tempRoot, 'fake-agent.mjs');
    fs.writeFileSync(runnerFile, fakeRunnerSource('normal'));
    const { value } = authorizedPackage(runnerFile);
    value.scenarioInventory.sha256 = '0'.repeat(64);
    const temporaryPackagePath = path.join(tempRoot, 'package.json');
    fs.writeFileSync(temporaryPackagePath, `${JSON.stringify(value, null, 2)}\n`);
    await assert.rejects(
      () => runEvaluation({ packagePath: temporaryPackagePath, outputPath: path.join(tempRoot, 'comparison.json'), rawOutputDir: path.join(tempRoot, 'raw') }),
      (error) => error.code === 'MATCHED_SCENARIO_HASH_MISMATCH',
    );
    assert.equal(fs.existsSync(path.join(tempRoot, 'raw')), false);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

for (const [mode, code] of [
  ['fallback', 'MATCHED_FALLBACK_FORBIDDEN'],
  ['latency', 'MATCHED_LATENCY_REQUIRED'],
  ['raw', 'MATCHED_RAW_OUTPUT_REQUIRED'],
  ['model', 'MATCHED_AGENT_IDENTITY_MISMATCH'],
]) {
  await checkAsync(`${mode} violation is rejected without fallback`, async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), `matched-sota-${mode}-`));
    try {
      const runnerFile = path.join(tempRoot, 'fake-agent.mjs');
      fs.writeFileSync(runnerFile, fakeRunnerSource(mode));
      const { value } = authorizedPackage(runnerFile);
      const temporaryPackagePath = path.join(tempRoot, 'package.json');
      fs.writeFileSync(temporaryPackagePath, `${JSON.stringify(value, null, 2)}\n`);
      await assert.rejects(
        () => runEvaluation({ packagePath: temporaryPackagePath, outputPath: path.join(tempRoot, 'comparison.json'), rawOutputDir: path.join(tempRoot, 'raw') }),
        (error) => error.code === code,
      );
      assert.equal(fs.existsSync(path.join(tempRoot, 'comparison.json')), false);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });
}

check('default package remains unauthorized after scripted comparison tests', () => {
  const current = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
  assert.equal(current.status, 'NOT_AUTHORIZED_NOT_READY');
  assert.equal(current.authorization.status, 'NOT_GRANTED');
  assert.equal(current.readiness.readyForExecution, false);
  assert.equal(fs.existsSync(path.join(repoRoot, 'benchmarks/proactive/matched-sota-comparison-report.json')), false);
});

console.log(JSON.stringify({
  status: 'PASS',
  checks: passed,
  checkNames: checks,
  externalAgentExecuted: false,
  networkIsolation: 'LOCAL_SCRIPTED_AGENTS_ONLY',
  packageStatus: packageJson.status,
  evidenceClass: 'SCRIPTED_MATCHED_COMPARISON_MECHANICS_NOT_EXTERNAL_SOTA_OR_WORLD_BEST_PROOF',
}, null, 2));
