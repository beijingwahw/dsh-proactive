// Run: node --import tsx scripts/verify-clarification-timing.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildScenarios,
  runEvaluation,
  sha256,
  stableStringify,
} from '../benchmarks/proactive/clarification-timing.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const protocolPath = path.join(repoRoot, 'benchmarks/proactive/clarification-timing.protocol.json');
const replicationProtocolPath = path.join(repoRoot, 'benchmarks/proactive/clarification-timing-replication.protocol.json');
const protocol = JSON.parse(fs.readFileSync(protocolPath, 'utf8'));
const replicationProtocol = JSON.parse(fs.readFileSync(replicationProtocolPath, 'utf8'));
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-clarification-verify-'));
const outputPath = path.join(tempRoot, 'report.json');
const replicationOutputPath = path.join(tempRoot, 'replication-report.json');
const runtimeFiles = [
  'src/decision-engine.ts',
  'src/runtime/intervention-value-gate.ts',
].map((file) => path.join(repoRoot, file));
const runtimeHashesBefore = new Map(runtimeFiles.map((file) => [file, sha256(fs.readFileSync(file))]));
let passed = 0;

async function check(label, run) {
  await run();
  passed += 1;
  console.log(`PASS ${label}`);
}

try {
  const result = await runEvaluation({ protocolPath, outputPath });
  const replicationResult = await runEvaluation({ protocolPath: replicationProtocolPath, outputPath: replicationOutputPath });

  await check('frozen protocols produce the declared scenario coverage', () => {
    for (const candidateProtocol of [protocol, replicationProtocol]) {
      const scenarios = buildScenarios(candidateProtocol);
      assert.equal(scenarios.length, 260);
      for (const category of candidateProtocol.categories) {
        assert.equal(scenarios.filter((scenario) => scenario.category === category).length, 20);
      }
      for (const scenario of scenarios) {
        assert.doesNotMatch(stableStringify(scenario.observable), /expectedAction|wrongActionCost|"category"|"truth"|"target"/);
        assert.ok(Number.isFinite(scenario.observable.deadlineSlackMs));
        assert.ok(scenario.observable.answerDurationMs > 0);
        assert.ok(scenario.observable.executeDurationMs > 0);
      }
    }
  });

  await check('report hashes bind both protocols, code, scenarios, and observables', () => {
    for (const [candidateProtocol, candidateProtocolPath, candidateOutputPath] of [
      [protocol, protocolPath, outputPath],
      [replicationProtocol, replicationProtocolPath, replicationOutputPath],
    ]) {
      const report = JSON.parse(fs.readFileSync(candidateOutputPath, 'utf8'));
      const scenarios = buildScenarios(candidateProtocol);
      assert.equal(report.protocolSha256, sha256(fs.readFileSync(candidateProtocolPath)));
      assert.equal(report.scenarioHash, sha256(stableStringify(scenarios.map(({ observable, ...scenario }) => scenario))));
      assert.equal(report.observableHash, sha256(stableStringify(scenarios.map((scenario) => scenario.observable))));
      for (const [label, file] of Object.entries(report.codeHashes)) {
        assert.equal(file, sha256(fs.readFileSync(path.join(repoRoot, label))), label);
      }
    }
  });

  await check('both evaluations complete two deterministic replays', () => {
    assert.equal(result.deterministicReplay, true);
    assert.equal(replicationResult.deterministicReplay, true);
    assert.equal(result.reportSha256, sha256(fs.readFileSync(outputPath)));
    assert.equal(replicationResult.reportSha256, sha256(fs.readFileSync(replicationOutputPath)));
  });

  await check('oracle and always-ask controls behave correctly in both holdouts', () => {
    for (const candidateResult of [result, replicationResult]) {
      assert.equal(candidateResult.aggregate.oracle.actionAccuracy, 1);
      assert.equal(candidateResult.aggregate['always-ask'].askCount, 260);
      assert.equal(candidateResult.aggregate['always-ask'].unnecessaryClarificationRate, 200 / 260);
      assert.equal(candidateResult.aggregate.oracle.askCount, 60);
    }
  });

  await check('both evaluations are sensitive to the sequential-timing defect', () => {
    for (const candidateResult of [result, replicationResult]) {
      assert.equal(Object.values(candidateResult.sensitivity).every(Boolean), true);
      assert.ok(candidateResult.aggregate['current-gate'].illTimedClarificationCount > candidateResult.aggregate['sequential-clarification'].illTimedClarificationCount);
      assert.equal(candidateResult.aggregate['sequential-clarification'].illTimedClarificationCount, 0);
    }
  });

  await check('paired analyses cover every scenario and preserve failures', () => {
    for (const candidateOutputPath of [outputPath, replicationOutputPath]) {
      const report = JSON.parse(fs.readFileSync(candidateOutputPath, 'utf8'));
      for (const baseline of ['current-gate', 'ungated-ambiguity', 'always-ask']) {
        assert.equal(report.pairedComparisons[baseline].scenarioCount, 260);
        assert.equal(report.pairedComparisons[baseline].wins + report.pairedComparisons[baseline].losses + report.pairedComparisons[baseline].ties, 260);
      }
      assert.equal(report.superiorityEstablished, Object.values(report.superiority).every(Boolean));
      assert.equal(report.completionAudit.status, 'NOT_ACHIEVED');
      assert.equal(report.completionAudit.worldBestEstablished, false);
    }
  });

  await check('independent seed replication preserves the narrow sequential-timing benefit', () => {
    const original = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
    const replication = JSON.parse(fs.readFileSync(replicationOutputPath, 'utf8'));
    assert.notEqual(protocol.seed, replicationProtocol.seed);
    assert.notEqual(original.observableHash, replication.observableHash);
    assert.deepEqual(original.codeHashes, replication.codeHashes);
    for (const report of [original, replication]) {
      assert.equal(report.superiorityEstablished, true);
      assert.equal(report.aggregate['sequential-clarification'].necessaryClarificationRecall, 1);
      assert.equal(report.aggregate['sequential-clarification'].askCount, 60);
      assert.equal(report.aggregate['sequential-clarification'].illTimedClarificationCount, 0);
      assert.equal(report.aggregate['current-gate'].illTimedClarificationCount, 20);
    }
  });

  await check('benchmark refuses to overwrite either evidence report', async () => {
    await assert.rejects(() => runEvaluation({ protocolPath, outputPath }), /Refusing to overwrite existing evidence/);
    await assert.rejects(() => runEvaluation({ protocolPath: replicationProtocolPath, outputPath: replicationOutputPath }), /Refusing to overwrite existing evidence/);
  });

  await check('production strategist contract requires sequential ask timing', () => {
    const source = fs.readFileSync(path.join(repoRoot, 'src/index.ts'), 'utf8');
    assert.match(source, /ask-user 的 durationMs 必须覆盖用户回答及回答后完成关键后续动作的预计总时间/);
    assert.match(source, /若回答后无法在截止时间前完成，ask-user 的 availability 必须为 0/);
  });

  await check('benchmark does not mutate production runtime files', () => {
    for (const file of runtimeFiles) {
      assert.equal(sha256(fs.readFileSync(file)), runtimeHashesBefore.get(file), file);
    }
  });

  console.log(JSON.stringify({
    status: 'PASS',
    passed,
    outputPath,
    reportSha256: result.reportSha256,
    replicationOutputPath,
    replicationReportSha256: replicationResult.reportSha256,
    sensitivity: result.sensitivity,
    replicationSensitivity: replicationResult.sensitivity,
    superiority: result.superiority,
    replicationSuperiority: replicationResult.superiority,
  }, null, 2));
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
