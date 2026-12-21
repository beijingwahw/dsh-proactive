// Run: npm run build && node scripts/verify-agentcl-resource-budget.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadFixture, PREREGISTRATION, publicTask } from '../benchmarks/agentcl/fixture.mjs';
import { BenchmarkBudgetExceededError, BenchmarkResourceBudget } from '../dist/index.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const baselineScript = path.join(repoRoot, 'benchmarks/agentcl/baseline.mjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-agentcl-resource-'));
const failures = [];
let passed = 0;
const check = async (name, run) => {
  try {
    await run();
    passed += 1;
    console.log(`  PASS ${name}`);
  } catch (error) {
    failures.push(`${name}:${error instanceof Error ? error.message : String(error)}`);
  }
};
const zero = { steps: 0, tools: 0, outputTokens: 0, costUsd: 0, wallMs: 0 };
const fixture = loadFixture();
const task = publicTask(fixture.train[0]);

function runWorkerCase(name, overrides, behavior = {}) {
  const caseRoot = path.join(root, name);
  fs.mkdirSync(caseRoot, { recursive: true });
  const inputFile = path.join(caseRoot, 'worker-input.json');
  const input = {
    root: caseRoot,
    arm: 'B',
    repeatIndex: 0,
    taskIndexBase: 0,
    tasks: [{ ...task, budget: { ...PREREGISTRATION.perTaskBudget, ...overrides } }],
    snapshotFile: null,
    snapshotSha256: null,
    snapshotSemanticSha256: null,
    snapshotRecordCounts: null,
    snapshotRecordCount: null,
    exportFile: null,
    ...behavior,
  };
  fs.writeFileSync(inputFile, JSON.stringify(input));
  const run = spawnSync(process.execPath, [baselineScript, `--worker=${inputFile}`], {
    cwd: caseRoot,
    encoding: 'utf8',
    timeout: 30_000,
    maxBuffer: 1024 * 1024,
  });
  const outputFile = path.join(caseRoot, 'worker-output.json');
  const output = fs.existsSync(outputFile) ? JSON.parse(fs.readFileSync(outputFile, 'utf8')) : null;
  return { run, output };
}

try {
  await check('concurrent reservations cannot oversubscribe', async () => {
    const budget = new BenchmarkResourceBudget({ steps: 3 });
    const accepted = [];
    await Promise.all(Array.from({ length: 20 }, async () => {
      await Promise.resolve();
      try {
        accepted.push(budget.reserve({ steps: 1 }));
      } catch (error) {
        assert.ok(error instanceof BenchmarkBudgetExceededError);
        assert.equal(error.resource, 'steps');
      }
    }));
    assert.equal(accepted.length, 3);
    assert.equal(budget.snapshot().held.steps, 3);
    for (const reservation of accepted) budget.commit(reservation, { steps: 1 });
    assert.deepEqual(budget.snapshot().remaining, { ...zero, steps: 0 });
  });

  await check('failed commit is atomic and reservation remains releasable', () => {
    const budget = new BenchmarkResourceBudget({ steps: 2, tools: 1 });
    const reservation = budget.reserve({ steps: 2, tools: 1 });
    const before = budget.snapshot();
    assert.throws(() => budget.commit(reservation, { steps: 3, tools: 1 }), /usage\.steps exceeds reservation/);
    assert.deepEqual(budget.snapshot(), before);
    budget.release(reservation);
    assert.deepEqual(budget.snapshot().held, zero);
    assert.equal(budget.snapshot().reservationCount, 0);
  });

  await check('successful worker commits actual usage and settles all reservations', () => {
    const { run, output } = runWorkerCase('success', {});
    assert.ok(output, JSON.stringify({ stderr: run.stderr, stdout: run.stdout, error: run.error }));
    assert.equal(run.status, 0, JSON.stringify({ stderr: run.stderr, output }));
    assert.equal(output.status, 'PASS');
    assert.equal(output.records.length, 1);
    const record = output.records[0];
    assert.equal(record.pipelineSuccess, true);
    assert.deepEqual(record.resourceBudget.limits, {
      steps: PREREGISTRATION.perTaskBudget.maxSteps,
      tools: PREREGISTRATION.perTaskBudget.maxToolInvocations,
      outputTokens: PREREGISTRATION.perTaskBudget.maxOutputTokens,
      costUsd: PREREGISTRATION.perTaskBudget.maxCostUsd,
      wallMs: PREREGISTRATION.perTaskBudget.maxWallMs,
    });
    assert.equal(record.resourceBudget.committed.steps, record.stepCount);
    assert.equal(record.resourceBudget.committed.tools, record.toolInvocations);
    assert.equal(record.resourceBudget.committed.outputTokens, record.modelOutputTokens);
    assert.equal(record.resourceBudget.committed.costUsd, record.costUsd);
    assert.ok(record.resourceBudget.committed.wallMs <= record.latencyMs);
    assert.deepEqual(record.resourceBudget.held, zero);
    assert.equal(record.resourceBudget.reservationCount, 0);
    assert.equal(record.resourceAudit.rejections, 0);
    assert.equal(record.resourceAudit.reservations, record.resourceAudit.commits + record.resourceAudit.releases);
  });

  await check('step exhaustion rejects the third model call before work', () => {
    const { run, output } = runWorkerCase('steps', { maxSteps: 2 });
    assert.equal(run.status, 1);
    assert.equal(output?.status, 'FAIL');
    assert.deepEqual(output.modelCalls, ['decision', 'planning']);
    const failure = output.records.at(-1);
    assert.equal(failure.verification.reason, 'budget-exceeded:steps');
    assert.deepEqual(failure.resourceAudit.lastRejection, { resource: 'steps', requested: 1, available: 0 });
    assert.equal(failure.resourceBudget.committed.steps, 2);
    assert.equal(failure.resourceBudget.reservationCount, 0);
  });

  await check('zero tool budget prevents autonomous execution', () => {
    const { run, output } = runWorkerCase('tools', { maxToolInvocations: 0 });
    assert.equal(run.status, 1);
    assert.equal(output?.status, 'FAIL');
    assert.deepEqual(output.modelCalls, []);
    const failure = output.records.at(-1);
    assert.equal(failure.verification.reason, 'budget-exceeded:tools');
    assert.equal(failure.resourceAudit.reservations, 0);
    assert.equal(failure.resourceAudit.rejections, 1);
    assert.deepEqual(failure.resourceBudget.held, zero);
  });

  await check('output cap is forwarded and over-budget output cannot pass', () => {
    const { run, output } = runWorkerCase('tokens', { maxOutputTokens: 8 });
    assert.equal(run.status, 1);
    assert.equal(output?.status, 'FAIL');
    assert.ok(output.modelCalls.length >= 1);
    const failure = output.records.at(-1);
    assert.equal(failure.resourceBudget.committed.outputTokens, 0, JSON.stringify(failure));
    assert.ok(failure.resourceBudget.committed.steps >= 1, JSON.stringify(failure));
    assert.equal(failure.resourceBudget.reservationCount, 0, JSON.stringify(failure));
    assert.ok(['token-budget-exceeded', 'pipeline-execution-failed'].includes(failure.verification.reason));
  });

  await check('task deadline aborts an in-flight model call and settles reservations', () => {
    const { run, output } = runWorkerCase('cancel', { maxWallMs: 500 }, { modelDelayMs: 10_000 });
    assert.equal(run.status, 1);
    assert.equal(output?.status, 'FAIL');
    assert.deepEqual(output.modelCalls, ['decision']);
    assert.equal(output.cancelledModelCalls, 1);
    const failure = output.records.at(-1);
    assert.equal(failure.verification.reason, 'task-timeout');
    assert.equal(failure.resourceBudget.committed.steps, 1);
    assert.deepEqual(failure.resourceBudget.held, zero);
    assert.equal(failure.resourceBudget.reservationCount, 0);
    assert.equal(failure.resourceAudit.reservations, failure.resourceAudit.commits + failure.resourceAudit.releases);
  });

  await check('zero wall budget fails closed with no unsettled reservation', () => {
    const { run, output } = runWorkerCase('wall', { maxWallMs: 0 });
    assert.equal(run.status, 1);
    assert.equal(output?.status, 'FAIL');
    const failure = output.records.at(-1);
    assert.ok(['task-timeout', 'task-budget-exceeded', 'pipeline-execution-failed'].includes(failure.verification.reason));
    assert.deepEqual(failure.resourceBudget.held, zero);
    assert.equal(failure.resourceBudget.reservationCount, 0);
    assert.equal(failure.resourceAudit.reservations, failure.resourceAudit.commits + failure.resourceAudit.releases);
  });
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(JSON.stringify({ status: failures.length === 0 ? 'PASS' : 'FAIL', testCount: 8, passed, failures }, null, 2));
if (failures.length > 0) process.exitCode = 1;
