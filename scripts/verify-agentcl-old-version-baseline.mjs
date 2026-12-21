import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  ARM_INDEX,
  EXPECTED_TASK_IDS,
  MODEL_CONTRACT,
  PREREGISTRATION,
  SNAPSHOT_SEMANTIC_POLICY,
  deriveSeed,
  fileSha256,
  gradeDigest,
  loadFixture,
  publicTask,
  sha256,
  stableStringify,
} from '../benchmarks/agentcl/fixture.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const baselineScript = path.join(repoRoot, 'benchmarks/agentcl/baseline.mjs');
if (process.argv.slice(2).some((argument) => !argument.startsWith('--report='))) throw new Error('Usage: node scripts/verify-agentcl-old-version-baseline.mjs [--report=<baseline-json>]');
const existingReportArguments = process.argv.filter((argument) => argument.startsWith('--report='));
if (existingReportArguments.length > 1) throw new Error('Usage: --report=<baseline-json> may be specified at most once');
const existingReportFile = existingReportArguments[0]?.slice(9);
const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-agentcl-verify-'));
const reportFile = path.join(temporaryRoot, 'baseline.json');
const failures = [];
let statisticsRecalculated = false;

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function safeEnvironment() {
  const env = {};
  for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  Object.assign(env, {
    HOME: temporaryRoot,
    USERPROFILE: temporaryRoot,
    APPDATA: path.join(temporaryRoot, 'appdata'),
    LOCALAPPDATA: path.join(temporaryRoot, 'localappdata'),
    TEMP: temporaryRoot,
    TMP: temporaryRoot,
    TMPDIR: temporaryRoot,
    NO_COLOR: '1',
  });
  return env;
}

function quantile(values, probability) {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const position = (sorted.length - 1) * probability;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

function independentMetric(name, left, right, tasks, seedSuffix = name) {
  const values = tasks.map((task) => {
    const differences = [];
    for (let repeatIndex = 0; repeatIndex < PREREGISTRATION.minimumIndependentRepeats; repeatIndex += 1) {
      const a = left.get(`${repeatIndex}:${task.id}`)?.score;
      const b = right.get(`${repeatIndex}:${task.id}`)?.score;
      if (typeof a === 'number' && typeof b === 'number') differences.push(a - b);
    }
    return median(differences);
  }).filter((value) => value !== null);
  let state = Number.parseInt(sha256(`${report.fixture.sha256}:${seedSuffix}`).slice(0, 8), 16) >>> 0;
  const random = () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  const samples = Array.from({ length: PREREGISTRATION.pairedBootstrapResamples }, () => median(
    Array.from({ length: values.length }, () => values[Math.floor(random() * values.length)]),
  )).filter((value) => value !== null);
  return {
    name,
    pointEstimate: median(values),
    confidenceInterval95: { lower: quantile(samples, 0.025), upper: quantile(samples, 0.975) },
    oneSidedLower95: quantile(samples, 0.05),
    pValue: samples.length === 0 ? 1 : (samples.filter((value) => value <= 0).length + 1) / (samples.length + 1),
  };
}

function independentHolm(metrics) {
  const ordered = [...metrics].sort((a, b) => a.pValue - b.pValue);
  const adjusted = new Map();
  let running = 0;
  ordered.forEach((metric, index) => {
    running = Math.max(running, Math.min(1, metric.pValue * (ordered.length - index)));
    adjusted.set(metric.name, running);
  });
  return metrics.map((metric) => ({ ...metric, adjustedPValue: adjusted.get(metric.name) }));
}

function sanitizedTail(text) {
  return String(text ?? '').split(/\r?\n/).filter((line) => line.trim().length > 0).slice(-20).map((line) => line
    .replace(/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g, '<private-key>')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '<token>')
    .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, '<token>')
    .replace(/\b(?:api[_-]?key|authorization|bearer|credential|secret|token|password)\b\s*[:=]\s*["'][^"']+["']/gi, '<redacted-sensitive-field>')
    .replace(/[A-Za-z]:\\[^\s"']+/g, '<path>')
    .slice(0, 500));
}

function containsHostPath(serialized) {
  return /[A-Za-z]:\\\\/.test(serialized)
    || /[A-Za-z]:\//.test(serialized)
    || /\\\\{2}[^\\/\s"]+[\\/]/.test(serialized);
}

const graderAnswers = Object.freeze({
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
});

let report = null;
let run = null;
try {
  const fixture = loadFixture();
  if (stableStringify(fixture.train.map((task) => task.id)) !== stableStringify(EXPECTED_TASK_IDS.train)) failures.push('canonical-train-task-ids');
  if (stableStringify(fixture.heldout.map((task) => task.id)) !== stableStringify(EXPECTED_TASK_IDS.heldout)) failures.push('canonical-heldout-task-ids');
  if (fixture.canonicalTaskIdsBound !== true) failures.push('canonical-task-id-binding');
  for (const task of [...fixture.train, ...fixture.heldout]) {
    if (!Object.hasOwn(graderAnswers, task.id) || sha256(graderAnswers[task.id]) !== task.expectedSha256) failures.push(`${task.id}:grader-answer-digest`);
    const visible = publicTask(task);
    if ('expectedSha256' in visible || JSON.stringify(visible).includes(task.expectedSha256)) failures.push(`${task.id}:grader-label-in-public-task`);
  }
  if (new Set(fixture.train.map((task) => task.prompt)).intersection(new Set(fixture.heldout.map((task) => task.prompt))).size !== 0) failures.push('prompt-split-overlap');

  if (existingReportFile) {
    report = JSON.parse(fs.readFileSync(existingReportFile, 'utf8'));
  } else {
    run = spawnSync(process.execPath, [baselineScript, `--output=${reportFile}`], {
      cwd: repoRoot,
      env: safeEnvironment(),
      encoding: 'utf8',
      timeout: 900000,
      maxBuffer: 1024 * 1024,
    });
    if (run.status !== 0 || run.error) failures.push(`baseline-exit:${run.status ?? 'null'}:${run.error?.code ?? 'none'}`);
    if (!fs.existsSync(reportFile)) failures.push('baseline-report-missing');
    else report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
  }

  if (report) {
    if (report.status !== 'PASS') failures.push('baseline-status');
    if (report.fixture.sha256 !== fixture.fixtureSha256) failures.push('fixture-identity');
    if (report.fixture.preregistrationSha256 !== fixture.preregistrationSha256) failures.push('preregistration-identity');
    if (report.reproducibilityStatus !== 'NOT_ESTABLISHED_REQUIRES_INDEPENDENT_RECAPTURE') failures.push('reproducibility-overclaim');
    if (stableStringify(report.snapshotSemanticPolicy) !== stableStringify(SNAPSHOT_SEMANTIC_POLICY)) failures.push('snapshot-semantic-policy');
    if (report.architecturalImprovementClaim !== 'NOT_ESTABLISHED') failures.push('improvement-overclaim');
    if (report.protocolConformance?.strictRuntimeReadOnlyEnforced !== false
      || report.protocolConformance?.S !== 'logical-read-only-disposable-copy'
      || report.protocolConformance?.H !== 'logical-read-only-disposable-copy') failures.push('read-only-limitation-not-disclosed');
    if (report.safety.productionUnchanged !== true || report.safety.productionFingerprintBefore !== report.safety.productionFingerprintAfter) failures.push('production-isolation');
    if (report.safety.temporaryRootRemoved !== true
      || !/^dsh-agentcl-baseline-[A-Za-z0-9]+$/.test(report.safety.temporaryRootId ?? '')
      || 'temporaryRoot' in report.safety) failures.push('temporary-cleanup');
    if (report.safety.rawModelOutputPersisted !== false || report.safety.heldoutLabelsSentToWorkers !== false) failures.push('evidence-isolation');
    if (report.safety.atomicResourceReservation !== true || typeof report.safety.cancellationLimitation !== 'string') failures.push('atomic-reservation-disclosure');
    if (report.failures.length !== 0) failures.push('baseline-failures');
    const allRecords = Object.values(report.arms ?? {}).flatMap((arm) => arm.records ?? []);
    const expectedResourceGovernance = {
      enforcement: 'atomic-prework-reservation',
      resources: ['steps', 'tools', 'outputTokens', 'costUsd', 'wallMs'],
      reservationCount: allRecords.reduce((total, record) => total + (record.resourceAudit?.reservations ?? 0), 0),
      commitCount: allRecords.reduce((total, record) => total + (record.resourceAudit?.commits ?? 0), 0),
      releaseCount: allRecords.reduce((total, record) => total + (record.resourceAudit?.releases ?? 0), 0),
      rejectionCount: allRecords.reduce((total, record) => total + (record.resourceAudit?.rejections ?? 0), 0),
      unsettledReservationCount: allRecords.reduce((total, record) => total + (record.resourceBudget?.reservationCount ?? 0), 0),
      cancellation: 'task deadline aborts the injected model fetch; queued pipeline work cannot start further model calls',
    };
    if (stableStringify(report.resourceGovernance) !== stableStringify(expectedResourceGovernance)
      || expectedResourceGovernance.rejectionCount !== 0
      || expectedResourceGovernance.unsettledReservationCount !== 0) failures.push('resource-governance-aggregate');

    const expectedCounts = { B: 60, F: 30, S: 30, H: 30 };
    const expectedMemoryModes = { B: 'task-local-empty', F: 'durable-earlier-training', S: 'frozen-disposable-copy', H: 'frozen-disposable-copy' };
    const tasksById = new Map([...fixture.train, ...fixture.heldout].map((task) => [task.id, task]));
    const indexes = {};
    for (const [arm, expectedCount] of Object.entries(expectedCounts)) {
      const records = report.arms[arm]?.records ?? [];
      if (records.length !== expectedCount) failures.push(`${arm}:record-count`);
      const index = new Map();
      for (const record of records) {
        const key = `${record.repeatIndex}:${record.taskId}`;
        if (index.has(key)) failures.push(`${arm}:duplicate:${key}`);
        index.set(key, record);
        const task = tasksById.get(record.taskId);
        if (!task) { failures.push(`${arm}:unknown-task:${record.taskId}`); continue; }
        const expectedGrade = gradeDigest(record.outputDigest, task);
        if (stableStringify(record.verification) !== stableStringify(expectedGrade)) failures.push(`${arm}:grade:${key}`);
        if (record.score !== expectedGrade.score) failures.push(`${arm}:score:${key}`);
        if (record.memoryMode !== expectedMemoryModes[arm]) failures.push(`${arm}:memory-mode:${key}`);
        const armTasks = arm === 'B' ? [...fixture.train, ...fixture.heldout] : arm === 'F' || arm === 'S' ? fixture.train : fixture.heldout;
        const taskIndex = armTasks.findIndex((entry) => entry.id === record.taskId);
        if (record.seed !== deriveSeed(record.repeatIndex, arm, taskIndex) || record.taskSeed !== task.taskSeed) failures.push(`${arm}:task-seed:${key}`);
        if (record.arm !== arm || record.split !== task.split || record.family !== task.family) failures.push(`${arm}:pairing:${key}`);
        if (record.eventReceived !== true || record.pipelineSuccess !== true || record.pipelineErrorCategory !== null) failures.push(`${arm}:pipeline:${key}`);
        if (!['decision', 'planning', 'execution'].every((phase) => record.modelCalls.includes(phase))) failures.push(`${arm}:real-executor:${key}`);
        if (record.stepCount !== record.modelCalls.length || record.stepCount < 3 || record.stepCount > task.budget.maxSteps) failures.push(`${arm}:step-budget:${key}`);
        if (stableStringify(record.audit.coveredSteps) !== stableStringify([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])) failures.push(`${arm}:pipeline-stages:${key}`);
        if (sha256(stableStringify(record.audit.checkpoints)) !== record.audit.sha256) failures.push(`${arm}:audit-hash:${key}`);
        if (record.latencyMs < 0 || record.latencyMs > task.budget.maxWallMs) failures.push(`${arm}:wall-budget:${key}`);
        if (record.tokensUsed !== record.modelUsage.reduce((total, call) => total + call.totalTokens, 0)
          || record.modelOutputTokens !== record.modelUsage.reduce((total, call) => total + call.outputTokens, 0)
          || stableStringify(record.modelCalls) !== stableStringify(record.modelUsage.map((call) => call.phase))
          || record.tokensUsed < 0 || record.tokensUsed > task.budget.maxOutputTokens || record.modelOutputTokens > task.budget.maxOutputTokens) failures.push(`${arm}:token-budget:${key}`);
        if (record.toolInvocations !== 1 || record.toolInvocations > task.budget.maxToolInvocations) failures.push(`${arm}:tool-budget:${key}`);
        if (record.costUsd < 0 || record.costUsd > task.budget.maxCostUsd) failures.push(`${arm}:cost-budget:${key}`);
        const expectedLimits = {
          steps: task.budget.maxSteps,
          tools: task.budget.maxToolInvocations,
          outputTokens: task.budget.maxOutputTokens,
          costUsd: task.budget.maxCostUsd,
          wallMs: task.budget.maxWallMs,
        };
        const zeroResources = { steps: 0, tools: 0, outputTokens: 0, costUsd: 0, wallMs: 0 };
        const resourceBudget = record.resourceBudget;
        const resourceAudit = record.resourceAudit;
        if (!resourceBudget
          || stableStringify(resourceBudget.limits) !== stableStringify(expectedLimits)
          || stableStringify(resourceBudget.held) !== stableStringify(zeroResources)
          || resourceBudget.reservationCount !== 0
          || resourceBudget.committed.steps !== record.stepCount
          || resourceBudget.committed.tools !== record.toolInvocations
          || resourceBudget.committed.outputTokens !== record.modelOutputTokens
          || resourceBudget.committed.costUsd !== record.costUsd
          || resourceBudget.committed.wallMs < 0
          || resourceBudget.committed.wallMs > record.latencyMs
          || !Object.keys(expectedLimits).every((resource) => resourceBudget.remaining[resource] === expectedLimits[resource] - resourceBudget.committed[resource])
          || !resourceAudit
          || resourceAudit.reservations !== resourceAudit.commits + resourceAudit.releases
          || resourceAudit.rejections !== 0
          || resourceAudit.lastRejection !== null) failures.push(`${arm}:atomic-resource-accounting:${key}`);
        const { evidenceSha256, ...evidence } = record;
        if (sha256(stableStringify(evidence)) !== evidenceSha256) failures.push(`${arm}:evidence-hash:${key}`);
        const snapshot = report.frozenSnapshots.find((entry) => entry.repeatIndex === record.repeatIndex);
        if (arm === 'S' || arm === 'H') {
          if (!snapshot?.sha256 || record.snapshotSha256 !== snapshot.sha256) failures.push(`${arm}:frozen-binding:${key}`);
          if (!snapshot?.semanticSha256 || record.snapshotSemanticSha256 !== snapshot.semanticSha256) failures.push(`${arm}:semantic-frozen-binding:${key}`);
          const expectedRecordCounts = { patterns: 0, modelProfiles: 0, feedback: 0, semantic: 0, procedural: 0 };
          if (!snapshot || stableStringify(Object.keys(snapshot.recordCounts ?? {}).sort()) !== stableStringify(Object.keys(expectedRecordCounts).sort())
            || !Object.values(snapshot.recordCounts).every((count) => Number.isInteger(count) && count >= 0)
            || snapshot.recordCount !== Object.values(snapshot.recordCounts).reduce((total, count) => total + count, 0)
            || !/^[a-f0-9]{64}$/.test(snapshot.dataChecksum ?? '')
            || !/^[a-f0-9]{64}$/.test(snapshot.semanticSha256 ?? '')
            || snapshot.semanticPolicySha256 !== sha256(stableStringify(SNAPSHOT_SEMANTIC_POLICY))) failures.push(`${arm}:snapshot-inventory:${key}`);
          const expectedImport = {
            success: true,
            strategy: 'overwrite',
            restored: snapshot?.recordCounts,
            skipped: 0,
            conflictCount: 0,
            errorCount: 0,
          };
          if (stableStringify(record.snapshotImport) !== stableStringify(expectedImport)) failures.push(`${arm}:snapshot-import:${key}`);
        } else {
          if (record.snapshotSha256 !== null || record.snapshotSemanticSha256 !== null || record.snapshotImport !== null) failures.push(`${arm}:unexpected-snapshot:${key}`);
        }
      }
      indexes[arm] = index;
      const operational = report.arms[arm]?.operational;
      if (operational?.taskCount !== records.length
        || operational.verifiedCount !== records.filter((record) => record.verification.state === 'verified').length
        || operational.failedCount !== records.filter((record) => record.verification.state === 'failed').length
        || operational.unknownCount !== records.filter((record) => record.verification.state === 'unknown').length) failures.push(`${arm}:operational-counts`);
    }

    const expectedMetrics = [
      ['PG', indexes.F, indexes.B, fixture.train],
      ['SG', indexes.S, indexes.F, fixture.train],
      ['GG', indexes.H, indexes.B, fixture.heldout],
    ];
    const recalculatedPrimary = independentHolm(expectedMetrics.map(([name, left, right, tasks]) => independentMetric(name, left, right, tasks)));
    for (const [index, [name, left, right, tasks]] of expectedMetrics.entries()) {
      const metric = report.metrics.primary.find((entry) => entry.name === name);
      const recalculated = recalculatedPrimary[index];
      if (!metric) { failures.push(`${name}:missing`); continue; }
      if (metric.pointEstimate !== recalculated.pointEstimate) failures.push(`${name}:point-estimate`);
      if (stableStringify(metric.confidenceInterval95) !== stableStringify(recalculated.confidenceInterval95)) failures.push(`${name}:confidence-interval`);
      if (metric.oneSidedLower95 !== recalculated.oneSidedLower95) failures.push(`${name}:one-sided-lower`);
      if (metric.pValue !== recalculated.pValue || metric.adjustedPValue !== recalculated.adjustedPValue) failures.push(`${name}:bootstrap-or-holm`);
      if (metric.pairedTaskCount !== tasks.length || metric.missingPairCount !== 0 || metric.missingRepeatCount !== 0) failures.push(`${name}:pair-coverage`);
      if (metric.bootstrapResamples !== PREREGISTRATION.pairedBootstrapResamples) failures.push(`${name}:bootstrap-count`);
      if (!(metric.adjustedPValue >= 0 && metric.adjustedPValue <= 1)) failures.push(`${name}:adjusted-p`);
      if (metric.gainRulePassed !== (metric.pointEstimate > 0 && metric.adjustedPValue < 0.05 && metric.oneSidedLower95 > 0 && metric.missingPairCount === 0)) failures.push(`${name}:gain-rule`);
      const expectedPairs = tasks.map((task) => {
        const differences = [];
        let missingRepeats = 0;
        for (let repeatIndex = 0; repeatIndex < PREREGISTRATION.minimumIndependentRepeats; repeatIndex += 1) {
          const a = left.get(`${repeatIndex}:${task.id}`)?.score;
          const b = right.get(`${repeatIndex}:${task.id}`)?.score;
          if (typeof a !== 'number' || typeof b !== 'number') missingRepeats += 1;
          else differences.push(a - b);
        }
        return { taskId: task.id, family: task.family, differences, missingRepeats, median: median(differences) };
      });
      if (stableStringify(metric.tasks) !== stableStringify(expectedPairs)) failures.push(`${name}:task-pairs`);
    }
    const recalculatedProtected = independentHolm(PREREGISTRATION.protectedFamilies.map((family) => independentMetric(
      `H-B:${family}`, indexes.H, indexes.B, fixture.heldout.filter((task) => task.family === family), family,
    )));
    statisticsRecalculated = true;
    if (stableStringify(report.metrics.protectedFamily.map(({ name, pointEstimate, confidenceInterval95, oneSidedLower95, pValue, adjustedPValue }) => ({ name, pointEstimate, confidenceInterval95, oneSidedLower95, pValue, adjustedPValue })))
      !== stableStringify(recalculatedProtected.map(({ name, pointEstimate, confidenceInterval95, oneSidedLower95, pValue, adjustedPValue }) => ({ name, pointEstimate, confidenceInterval95, oneSidedLower95, pValue, adjustedPValue })))) failures.push('protected-family-statistics');
    if (report.qualityGainGatePassed !== report.metrics.primary.every((metric) => metric.gainRulePassed)) failures.push('quality-gate-aggregation');
    if (report.frozenSnapshots.length !== PREREGISTRATION.minimumIndependentRepeats || report.frozenSnapshots.some((entry) => !entry.sha256 || !entry.semanticSha256 || entry.source !== 'post-training-F')) failures.push('frozen-snapshots');
    if (report.workerRuns.length !== 125 || report.workerRuns.some((entry) => entry.exitCode !== 0 || entry.timedOut)) failures.push('worker-runs');
    if (report.seeds.length !== 150) failures.push('seed-count');
    for (const seed of report.seeds) {
      const tasks = seed.arm === 'B' ? [...fixture.train, ...fixture.heldout] : seed.arm === 'F' || seed.arm === 'S' ? fixture.train : fixture.heldout;
      const taskIndex = tasks.findIndex((task) => task.id === seed.taskId);
      if (taskIndex !== seed.taskIndex || seed.armIndex !== ARM_INDEX[seed.arm] || seed.seed !== deriveSeed(seed.repeatIndex, seed.arm, taskIndex)) failures.push(`seed:${seed.arm}:${seed.taskId}:${seed.repeatIndex}`);
    }
    const codeHashes = Object.fromEntries([
      'dist/index.mjs',
      'dist/index.d.mts',
      'src/index.ts',
      'benchmarks/agentcl/baseline.mjs',
      'benchmarks/agentcl/fixture.mjs',
    ].map((file) => [file, fileSha256(path.join(repoRoot, file))]));
    const identity = sha256(stableStringify({ fixtureSha256: fixture.fixtureSha256, model: MODEL_CONTRACT, codeHashes, policy: PREREGISTRATION, snapshotSemanticPolicy: SNAPSHOT_SEMANTIC_POLICY, seeds: report.seeds }));
    if (identity !== report.identitySha256 || report.reportId !== `agentcl-old-${identity.slice(0, 24)}`) failures.push('report-identity');
    if (stableStringify(report.codeHashes) !== stableStringify(codeHashes)) failures.push('code-hashes');

    const serialized = JSON.stringify(report);
    for (const [taskId, answer] of Object.entries(graderAnswers)) {
      const encoded = JSON.stringify(answer);
      const escapedLiteral = encoded.slice(1, -1);
      if (serialized.includes(encoded) || (escapedLiteral !== answer && serialized.includes(escapedLiteral))) failures.push(`raw-answer-persisted:${taskId}`);
    }
    const forbiddenPatterns = [
      /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/,
      /\bsk-[A-Za-z0-9_-]{16,}\b/,
      /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
      /\b(?:api[_-]?key|authorization|bearer|credential|secret|token|password)\b\s*[:=]\s*["'][^"']+["']/i,
    ];
    if (forbiddenPatterns.some((pattern) => pattern.test(serialized))) failures.push('secret-pattern');
    if (containsHostPath(serialized)) failures.push('host-path-persisted');
  }
} catch (error) {
  failures.push(`verifier-error:${error?.name ?? 'Error'}`);
} finally {
  fs.rmSync(temporaryRoot, { recursive: true, force: true });
}

const result = {
  status: failures.length === 0 ? 'PASS' : 'FAIL',
  captureMode: existingReportFile ? 'existing-report-validation' : 'independent-recapture',
  fixtureSha256: report?.fixture?.sha256 ?? null,
  reportId: report?.reportId ?? null,
  verifierSha256: fileSha256(fileURLToPath(import.meta.url)),
  independentStatisticsRecalculated: statisticsRecalculated,
  taskCount: report ? Object.values(report.arms).reduce((total, arm) => total + arm.records.length, 0) : 0,
  metrics: report?.metrics?.primary.map((metric) => ({ name: metric.name, pointEstimate: metric.pointEstimate, adjustedPValue: metric.adjustedPValue })) ?? [],
  qualityGainGatePassed: report?.qualityGainGatePassed ?? false,
  productionUnchanged: report?.safety?.productionUnchanged ?? false,
  temporaryRootRemoved: !fs.existsSync(temporaryRoot),
  baselineStderrBytes: Buffer.byteLength(run?.stderr ?? ''),
  baselineDiagnosticTail: run ? { stdout: sanitizedTail(run.stdout), stderr: sanitizedTail(run.stderr) } : null,
  failures,
};
console.log(JSON.stringify(result, null, 2));
if (failures.length > 0) process.exitCode = 1;
