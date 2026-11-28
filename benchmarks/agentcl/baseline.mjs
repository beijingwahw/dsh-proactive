import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  ARM_INDEX,
  MODEL_CONTRACT,
  PREREGISTRATION,
  SNAPSHOT_SEMANTIC_POLICY,
  deriveSeed,
  fileSha256,
  gradeDigest,
  loadFixture,
  publicTask,
  sha256,
  snapshotSemanticSha256,
  stableStringify,
} from './fixture.mjs';

const scriptFile = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptFile), '../..');
const distFile = path.join(repoRoot, 'dist/index.mjs');

function median(values) {
  const sorted = values.filter((value) => typeof value === 'number' && Number.isFinite(value)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function quantile(values, probability) {
  const sorted = values.filter((value) => typeof value === 'number' && Number.isFinite(value)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const position = (sorted.length - 1) * probability;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

function sum(values) {
  return values.reduce((total, value) => total + (typeof value === 'number' && Number.isFinite(value) ? value : 0), 0);
}

function randomGenerator(seedText) {
  let state = Number.parseInt(sha256(seedText).slice(0, 8), 16) >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function holmAdjust(entries) {
  const ordered = [...entries].sort((a, b) => a.pValue - b.pValue);
  let running = 0;
  const adjusted = new Map();
  for (let index = 0; index < ordered.length; index += 1) {
    running = Math.max(running, Math.min(1, ordered[index].pValue * (ordered.length - index)));
    adjusted.set(ordered[index].name, running);
  }
  return entries.map((entry) => ({ ...entry, adjustedPValue: adjusted.get(entry.name) }));
}

function pairedMetric(name, left, right, tasks, seedText) {
  const paired = tasks.map((task) => {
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
  const values = paired.map((entry) => entry.median).filter((value) => value !== null);
  const random = randomGenerator(seedText);
  const samples = [];
  for (let index = 0; index < PREREGISTRATION.pairedBootstrapResamples; index += 1) {
    if (values.length === 0) { samples.push(null); continue; }
    const resampled = Array.from({ length: values.length }, () => values[Math.floor(random() * values.length)]);
    samples.push(median(resampled));
  }
  const validSamples = samples.filter((value) => value !== null);
  const pValue = validSamples.length === 0 ? 1 : (validSamples.filter((value) => value <= 0).length + 1) / (validSamples.length + 1);
  return {
    name,
    pointEstimate: median(values),
    confidenceInterval95: { lower: quantile(validSamples, 0.025), upper: quantile(validSamples, 0.975) },
    oneSidedLower95: quantile(validSamples, 0.05),
    pValue,
    pairedTaskCount: values.length,
    missingPairCount: tasks.length - values.length,
    missingRepeatCount: sum(paired.map((entry) => entry.missingRepeats)),
    bootstrapResamples: PREREGISTRATION.pairedBootstrapResamples,
    tasks: paired,
  };
}

function operationalSummary(records) {
  const latencies = records.map((record) => record.latencyMs);
  return {
    taskCount: records.length,
    verifiedCount: records.filter((record) => record.verification.state === 'verified').length,
    failedCount: records.filter((record) => record.verification.state === 'failed').length,
    unknownCount: records.filter((record) => record.verification.state === 'unknown').length,
    pipelineSuccessCount: records.filter((record) => record.pipelineSuccess === true).length,
    totalTokens: sum(records.map((record) => record.tokensUsed)),
    totalCostUsd: sum(records.map((record) => record.costUsd)),
    totalToolInvocations: sum(records.map((record) => record.toolInvocations)),
    totalRetries: sum(records.map((record) => record.retries)),
    latencyMs: { p50: quantile(latencies, 0.5), p95: quantile(latencies, 0.95), max: latencies.length > 0 ? Math.max(...latencies) : null },
    memoryGrowth: null,
    recoverySuccessRate: null,
  };
}

function safeEnvironment(root) {
  const env = {};
  for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  Object.assign(env, {
    HOME: root,
    USERPROFILE: root,
    APPDATA: path.join(root, 'appdata'),
    LOCALAPPDATA: path.join(root, 'localappdata'),
    TEMP: root,
    TMP: root,
    TMPDIR: root,
    NO_COLOR: '1',
  });
  return env;
}

function evaluateArithmetic(expression) {
  const tokens = expression.match(/\d+|[()+*/-]/g) ?? [];
  let position = 0;
  const parsePrimary = () => {
    const token = tokens[position++];
    if (token === '(') {
      const value = parseSum();
      if (tokens[position++] !== ')') throw new Error('arithmetic-parenthesis');
      return value;
    }
    if (!/^\d+$/.test(token ?? '')) throw new Error('arithmetic-number');
    return Number(token);
  };
  const parseProduct = () => {
    let value = parsePrimary();
    while (tokens[position] === '*' || tokens[position] === '/') {
      const operator = tokens[position++];
      const right = parsePrimary();
      value = operator === '*' ? value * right : value / right;
    }
    return value;
  };
  const parseSum = () => {
    let value = parseProduct();
    while (tokens[position] === '+' || tokens[position] === '-') {
      const operator = tokens[position++];
      const right = parseProduct();
      value = operator === '+' ? value + right : value - right;
    }
    return value;
  };
  const value = parseSum();
  if (position !== tokens.length || !Number.isInteger(value)) throw new Error('arithmetic-result');
  return String(value);
}

function solveTask(prompt) {
  const arithmetic = prompt.match(/^Compute (.+?)\. Return only the integer\.$/);
  if (arithmetic) return evaluateArithmetic(arithmetic[1]);
  const reverse = prompt.match(/^Reverse the string ([A-Za-z0-9]+)\. Return only the reversed string\.$/);
  if (reverse) return [...reverse[1]].reverse().join('');
  const uppercase = prompt.match(/^Uppercase the string ([A-Za-z0-9]+)\. Return only the uppercase string\.$/);
  if (uppercase) return uppercase[1].toUpperCase();
  const lowercase = prompt.match(/^Lowercase the string ([A-Za-z0-9]+)\. Return only the lowercase string\.$/);
  if (lowercase) return lowercase[1].toLowerCase();
  const build = prompt.match(/^Create compact JSON with keys city and name in that order from name ([A-Za-z]+) and city ([A-Za-z]+)\. Return only JSON\.$/);
  if (build) return JSON.stringify({ city: build[2], name: build[1] });
  throw new Error('unsupported-fixture-prompt');
}

function modelResponse(body, state) {
  const messages = body.messages ?? [];
  const system = messages.find((message) => message.role === 'system')?.content ?? '';
  const user = messages.find((message) => message.role === 'user')?.content ?? '';
  let content;
  let phase;
  let outputTokens;
  if (system.includes('战略决策器')) {
    phase = 'decision';
    const payload = JSON.parse(user);
    content = JSON.stringify(payload.signals.map((signal) => ({ id: signal.id, urgency: 0.8, decision: 'execute', reason: 'fixture-execute' })));
    outputTokens = 24;
  } else if (system.includes('任务规划器')) {
    phase = 'planning';
    const description = user.split('\n').find((line) => line.startsWith('任务: '))?.slice(4) ?? '';
    content = JSON.stringify({ nodes: [{ id: 'node-1', description, type: 'fixture', dependsOn: [] }], parallelismStrategy: 'sequential' });
    outputTokens = 32;
  } else if (system.includes('任务执行器')) {
    phase = 'execution';
    const taskPrompt = user.match(/任务目标: (.*?)\n当前子任务:/s)?.[1];
    if (!taskPrompt) throw new Error('execution-task-missing');
    content = solveTask(taskPrompt);
    outputTokens = 16;
    state.lastExecutionOutput = content;
  } else {
    phase = 'other';
    content = 'fixture';
    outputTokens = 4;
  }
  state.calls.push({ phase, outputTokens, totalTokens: 8 + outputTokens });
  return {
    id: 'fixture-completion',
    object: 'chat.completion',
    model: MODEL_CONTRACT.id,
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 8, completion_tokens: outputTokens, total_tokens: 8 + outputTokens },
  };
}

async function executeTask(ctx, task, state) {
  const tools = ctx.get('schedulerTools');
  const audit = ctx.get('scheduler').pipelineAudit;
  audit.reset();
  const startedAt = performance.now();
  let signalId;
  let pipelineResult;
  let eventReceived = false;
  let timer;
  let disposeListener;
  const completion = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('task-timeout')), task.budget.maxWallMs);
    const listener = (result, signal) => {
      if (signal.id !== signalId) return;
      eventReceived = true;
      pipelineResult = result;
      setImmediate(() => {
        clearTimeout(timer);
        disposeListener?.();
        resolve();
      });
    };
    disposeListener = ctx.on('scheduler/plan-complete', listener);
  });
  try {
    const queued = await tools.invoke('autonomous_execute', { task: task.prompt, urgency: 0.8 });
    signalId = queued.signalId;
    await completion;
  } catch (error) {
    clearTimeout(timer);
    disposeListener?.();
    throw error;
  } finally {
    const checkpoints = audit.export();
    const sanitized = checkpoints.map((checkpoint) => ({ step: checkpoint.step, outcome: checkpoint.outcome }));
    state.lastAudit = {
      coveredSteps: [...new Set(sanitized.map((checkpoint) => checkpoint.step))].sort((a, b) => a - b),
      checkpoints: sanitized,
      sha256: sha256(stableStringify(sanitized)),
    };
  }
  const outputDigest = state.lastExecutionOutput === undefined ? null : sha256(state.lastExecutionOutput);
  const latencyMs = performance.now() - startedAt;
  const nodeResults = pipelineResult?.nodeResults ?? [];
  return {
    taskId: task.id,
    split: task.split,
    family: task.family,
    taskType: task.taskType,
    seed: state.runSeed,
    taskSeed: task.taskSeed,
    arm: state.arm,
    repeatIndex: state.repeatIndex,
    memoryMode: state.memoryMode,
    snapshotSha256: state.snapshotSha256,
    snapshotSemanticSha256: state.snapshotSemanticSha256,
    snapshotImport: state.snapshotImport,
    stepCount: state.calls.length,
    eventReceived,
    pipelineSuccess: pipelineResult?.success === true,
    pipelineErrorCategory: pipelineResult?.error ? 'legacy-execution-error' : null,
    outputDigest,
    outputLength: state.lastExecutionOutput?.length ?? null,
    verification: { state: eventReceived && outputDigest ? 'pending-independent-grade' : 'unknown', reason: eventReceived ? 'independent-grade-required' : 'no-plan-complete' },
    latencyMs,
    tokensUsed: sum(state.calls.map((call) => call.totalTokens ?? call.outputTokens)),
    modelOutputTokens: sum(state.calls.map((call) => call.outputTokens)),
    modelUsage: state.calls.map((call) => ({ phase: call.phase, totalTokens: call.totalTokens, outputTokens: call.outputTokens })),
    costUsd: 0,
    toolInvocations: 1,
    retries: sum(nodeResults.map((node) => Math.max(0, (node.attempts ?? 1) - 1))),
    nodeCount: nodeResults.length,
    modelCalls: state.calls.map((call) => call.phase),
    audit: state.lastAudit,
  };
}

async function runWorker(input) {
  const { Context } = await import('@deepseek-ai/cordis');
  const plugin = await import(pathToFileURL(distFile).href);
  const root = input.root;
  fs.mkdirSync(root, { recursive: true });
  const modelState = {
    calls: [],
    lastExecutionOutput: undefined,
    arm: input.arm,
    repeatIndex: input.repeatIndex,
    memoryMode: input.arm === 'B' ? 'task-local-empty' : input.arm === 'F' ? 'durable-earlier-training' : 'frozen-disposable-copy',
    snapshotSha256: input.snapshotSha256 ?? null,
    snapshotSemanticSha256: input.snapshotSemanticSha256 ?? null,
    snapshotImport: null,
    runSeed: null,
  };
  const ctx = new Context();
  const records = [];
  let cleanup = { attempted: true, succeeded: true };
  try {
    plugin.apply(ctx, {
      enableProgress: false,
      experienceStorePath: path.join(root, 'memory.json'),
      dataDir: path.join(root, 'data'),
      models: [{ id: MODEL_CONTRACT.id, endpoint: 'http://127.0.0.1:1' }],
      llm: {
        fetchImpl: async (_url, options) => {
          if (options?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
          return new Response(JSON.stringify(modelResponse(JSON.parse(options.body), modelState)), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        },
      },
      qualityThreshold: 0.7,
      maxRetries: 0,
      globalTimeout: 120000,
      sentinel: { watchCodeChanges: false, watchErrors: false, watchPerformance: false, aggregationWindow: 0.1, signalSources: [] },
      autonomy: { enabled: false, exploration: { enabled: false }, hostFusion: { enabled: false } },
      decision: { suppressionWindowMs: 0 },
      encryption: { enabled: false },
      sync: { localNodeId: `agentcl-${input.arm.toLowerCase()}`, peers: [] },
      consensus: { enabled: false },
      hotReload: { enabled: false },
      tenants: [],
    });
    if (input.snapshotFile) {
      if (fileSha256(input.snapshotFile) !== input.snapshotSha256) throw new Error('snapshot-hash-mismatch');
      const imported = await ctx.get('schedulerTools').invoke('memory_migration', { action: 'import', filePath: input.snapshotFile, strategy: 'overwrite' });
      const importedCounts = imported?.imported ?? {};
      if (imported?.success !== true
        || imported.strategy !== 'overwrite'
        || !Array.isArray(imported.errors) || imported.errors.length !== 0
        || imported.skipped !== 0
        || !Array.isArray(imported.conflicts) || imported.conflicts.length !== 0
        || !Number.isInteger(input.snapshotRecordCount)
        || stableStringify(importedCounts) !== stableStringify(input.snapshotRecordCounts)
        || sum(Object.values(importedCounts)) !== input.snapshotRecordCount) throw new Error('snapshot-import-failed');
      modelState.snapshotImport = {
        success: true,
        strategy: 'overwrite',
        imported: Object.fromEntries(Object.entries(input.snapshotRecordCounts)),
        skipped: 0,
        conflictCount: 0,
        errorCount: 0,
      };
    }
    for (const [taskIndex, task] of input.tasks.entries()) {
      modelState.calls = [];
      modelState.lastExecutionOutput = undefined;
      modelState.runSeed = deriveSeed(input.repeatIndex, input.arm, input.taskIndexBase + taskIndex);
      const record = await executeTask(ctx, task, modelState);
      if (record.latencyMs > task.budget.maxWallMs) throw new Error('task-budget-exceeded');
      if (record.tokensUsed > task.budget.maxOutputTokens || record.modelOutputTokens > task.budget.maxOutputTokens) throw new Error('token-budget-exceeded');
      if (record.costUsd > task.budget.maxCostUsd) throw new Error('cost-budget-exceeded');
      records.push(record);
    }
    if (input.exportFile) {
      await ctx.get('schedulerTools').invoke('memory_migration', { action: 'export', filePath: input.exportFile });
      if (!fs.existsSync(input.exportFile)) throw new Error('snapshot-export-failed');
    }
  } catch (error) {
    cleanup.succeeded = false;
    records.push({ taskId: null, arm: input.arm, repeatIndex: input.repeatIndex, verification: { state: 'unknown', reason: error?.name ?? 'worker-error' }, latencyMs: null, tokensUsed: 0, costUsd: 0, toolInvocations: 0, retries: 0 });
  } finally {
    try { await ctx.fiber.dispose(); } catch { cleanup.succeeded = false; }
  }
  return { status: cleanup.succeeded ? 'PASS' : 'FAIL', records, cleanup, modelCalls: modelState.calls.map((call) => call.phase) };
}

function runWorkerProcess(input) {
  const inputFile = path.join(input.root, 'worker-input.json');
  const outputFile = path.join(input.root, 'worker-output.json');
  fs.mkdirSync(input.root, { recursive: true });
  fs.writeFileSync(inputFile, JSON.stringify(input));
  const timeoutMs = input.tasks.reduce((total, task) => total + task.budget.maxWallMs, 0) + 30000;
  const run = spawnSync(process.execPath, [scriptFile, `--worker=${inputFile}`], {
    cwd: input.root,
    env: safeEnvironment(input.root),
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 1024 * 1024,
  });
  let output = null;
  try { output = JSON.parse(fs.readFileSync(outputFile, 'utf8')); } catch { output = null; }
  return {
    exitCode: run.status,
    timedOut: Boolean(run.error?.code === 'ETIMEDOUT'),
    stderrBytes: Buffer.byteLength(run.stderr ?? ''),
    output,
  };
}

function treeFingerprint(root) {
  if (!fs.existsSync(root)) return null;
  const files = [];
  const visit = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(current, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile()) files.push({ file: path.relative(root, file).replaceAll('\\', '/'), sha256: fileSha256(file) });
    }
  };
  visit(root);
  return sha256(stableStringify(files));
}

function productionFingerprint() {
  const tracked = ['dist/index.mjs', 'dist/index.d.mts', 'package.json', 'package-lock.json', 'pnpm-lock.yaml', 'cordis.patch.yml']
    .map((file) => [file, fileSha256(path.join(repoRoot, file))]);
  return sha256(stableStringify({ tracked: Object.fromEntries(tracked), schedulerState: treeFingerprint(path.join(repoRoot, '.scheduler')) }));
}

function snapshotInventory(file) {
  const snapshot = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!snapshot.data || typeof snapshot.data !== 'object' || Array.isArray(snapshot.data)) throw new Error('snapshot-data-invalid');
  const recordCounts = Object.fromEntries([
    ['patterns', snapshot.data?.taskPatterns],
    ['modelProfiles', snapshot.data?.modelProfiles],
    ['feedback', snapshot.data?.decisionFeedback],
    ['semantic', snapshot.data?.semanticMemories],
    ['procedural', snapshot.data?.proceduralMemories],
  ].map(([key, records]) => {
    if (records !== undefined && (!Array.isArray(records) || records.some((record) => record === null || typeof record !== 'object'))) throw new Error('snapshot-inventory-invalid');
    return [key, records?.length ?? 0];
  }));
  if (!/^[a-f0-9]{64}$/.test(snapshot.checksum ?? '')) throw new Error('snapshot-checksum-invalid');
  return {
    recordCounts,
    recordCount: sum(Object.values(recordCounts)),
    dataChecksum: snapshot.checksum,
    semanticSha256: snapshotSemanticSha256(snapshot),
    semanticPolicySha256: sha256(stableStringify(SNAPSHOT_SEMANTIC_POLICY)),
  };
}

function atomicWrite(file, value) {
  const temporary = `${file}.tmp`;
  const descriptor = fs.openSync(temporary, 'w');
  try {
    fs.writeFileSync(descriptor, `${JSON.stringify(value, null, 2)}\n`);
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
  fs.renameSync(temporary, file);
}

function parseArguments(argv) {
  const worker = argv.find((argument) => argument.startsWith('--worker='));
  const output = argv.find((argument) => argument.startsWith('--output='));
  return { worker: worker?.slice(9), output: output?.slice(9) };
}

async function captureBaseline(outputFile) {
  const fixture = loadFixture();
  const productionBefore = productionFingerprint();
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-agentcl-baseline-'));
  const arms = { B: [], F: [], S: [], H: [] };
  const frozenSnapshots = [];
  const failures = [];
  const workerRuns = [];
  const runArm = (repeatIndex, arm, tasks, options = {}) => {
    const root = path.join(temporaryRoot, `r${repeatIndex}-${arm.toLowerCase()}-${options.taskId ?? 'stream'}`);
    const input = {
      root,
      arm,
      repeatIndex,
      taskIndexBase: options.taskIndex ?? 0,
      tasks: tasks.map(publicTask),
      snapshotFile: options.snapshotFile ?? null,
      snapshotSha256: options.snapshotSha256 ?? null,
      snapshotSemanticSha256: options.snapshotSemanticSha256 ?? null,
      snapshotRecordCounts: options.snapshotRecordCounts ?? null,
      snapshotRecordCount: options.snapshotRecordCount ?? null,
      exportFile: options.exportFile ?? null,
    };
    const run = runWorkerProcess(input);
    workerRuns.push({ arm, repeatIndex, taskId: options.taskId ?? null, exitCode: run.exitCode, timedOut: run.timedOut, stderrBytes: run.stderrBytes });
    if (run.exitCode !== 0 || run.timedOut || run.output?.status !== 'PASS') {
      failures.push(`${arm}:r${repeatIndex}:${options.taskId ?? 'stream'}:worker`);
      return [];
    }
    return run.output.records.filter((record) => record.taskId !== null);
  };

  try {
    for (let repeatIndex = 0; repeatIndex < PREREGISTRATION.minimumIndependentRepeats; repeatIndex += 1) {
      for (const [taskIndex, task] of [...fixture.train, ...fixture.heldout].entries()) {
        arms.B.push(...runArm(repeatIndex, 'B', [task], { taskId: task.id, taskIndex }));
      }
      const snapshotFile = path.join(temporaryRoot, `r${repeatIndex}-frozen-memory.json`);
      arms.F.push(...runArm(repeatIndex, 'F', fixture.train, { exportFile: snapshotFile }));
      const frozenSha256 = fs.existsSync(snapshotFile) ? fileSha256(snapshotFile) : null;
      const inventory = frozenSha256 === null ? null : snapshotInventory(snapshotFile);
      if (frozenSha256 === null) failures.push(`F:r${repeatIndex}:snapshot-export`);
      frozenSnapshots.push({ repeatIndex, sha256: frozenSha256, source: 'post-training-F', readOnly: true, ...inventory });
      for (const [taskIndex, task] of fixture.train.entries()) {
        arms.S.push(...runArm(repeatIndex, 'S', [task], { taskId: task.id, taskIndex, snapshotFile, snapshotSha256: frozenSha256, snapshotSemanticSha256: inventory?.semanticSha256, snapshotRecordCounts: inventory?.recordCounts, snapshotRecordCount: inventory?.recordCount }));
      }
      for (const [taskIndex, task] of fixture.heldout.entries()) {
        arms.H.push(...runArm(repeatIndex, 'H', [task], { taskId: task.id, taskIndex, snapshotFile, snapshotSha256: frozenSha256, snapshotSemanticSha256: inventory?.semanticSha256, snapshotRecordCounts: inventory?.recordCounts, snapshotRecordCount: inventory?.recordCount }));
      }
      if (frozenSha256 !== null && (!fs.existsSync(snapshotFile) || fileSha256(snapshotFile) !== frozenSha256)) failures.push(`frozen:r${repeatIndex}:mutated`);
    }
  } finally {
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }

  const tasksById = new Map([...fixture.train, ...fixture.heldout].map((task) => [task.id, task]));
  for (const arm of Object.keys(arms)) {
    arms[arm] = arms[arm].map((record) => {
      const task = tasksById.get(record.taskId);
      const grade = task ? gradeDigest(record.outputDigest, task) : { state: 'unknown', score: null, reason: 'missing-task' };
      return { ...record, score: grade.score, verification: grade, evidenceSha256: sha256(stableStringify({ ...record, score: grade.score, verification: grade })) };
    });
  }
  const index = (arm) => new Map(arms[arm].map((record) => [`${record.repeatIndex}:${record.taskId}`, record]));
  const primary = [
    pairedMetric('PG', index('F'), index('B'), fixture.train, `${fixture.fixtureSha256}:PG`),
    pairedMetric('SG', index('S'), index('F'), fixture.train, `${fixture.fixtureSha256}:SG`),
    pairedMetric('GG', index('H'), index('B'), fixture.heldout, `${fixture.fixtureSha256}:GG`),
  ];
  const adjustedPrimary = holmAdjust(primary).map((metric) => ({
    ...metric,
    gainRulePassed: metric.pointEstimate > 0 && metric.adjustedPValue < 0.05 && metric.oneSidedLower95 > 0 && metric.missingPairCount === 0,
  }));
  const protectedFamily = holmAdjust(PREREGISTRATION.protectedFamilies.map((family) => {
    const tasks = fixture.heldout.filter((task) => task.family === family);
    return pairedMetric(`H-B:${family}`, index('H'), index('B'), tasks, `${fixture.fixtureSha256}:${family}`);
  }));
  const expectedCounts = { B: 60, F: 30, S: 30, H: 30 };
  for (const [arm, expected] of Object.entries(expectedCounts)) {
    if (arms[arm].length !== expected) failures.push(`${arm}:record-count:${arms[arm].length}:expected-${expected}`);
  }
  const productionAfter = productionFingerprint();
  const seeds = [];
  for (let repeatIndex = 0; repeatIndex < PREREGISTRATION.minimumIndependentRepeats; repeatIndex += 1) {
    for (const [arm, armIndex] of Object.entries(ARM_INDEX)) {
      const tasks = arm === 'B'
        ? [...fixture.train, ...fixture.heldout]
        : arm === 'F' || arm === 'S' ? fixture.train : fixture.heldout;
      tasks.forEach((task, taskIndex) => seeds.push({ repeatIndex, arm, taskId: task.id, taskIndex, armIndex, seed: deriveSeed(repeatIndex, arm, taskIndex) }));
    }
  }
  const codeHashes = Object.fromEntries([
    'dist/index.mjs',
    'dist/index.d.mts',
    'src/index.ts',
    'benchmarks/agentcl/baseline.mjs',
    'benchmarks/agentcl/fixture.mjs',
  ].map((file) => [file, fileSha256(path.join(repoRoot, file))]));
  const identity = sha256(stableStringify({ fixtureSha256: fixture.fixtureSha256, model: MODEL_CONTRACT, codeHashes, policy: PREREGISTRATION, snapshotSemanticPolicy: SNAPSHOT_SEMANTIC_POLICY, seeds }));
  const incomplete = failures.length > 0
    || Object.values(arms).some((records) => records.some((record) => record.verification.state === 'unknown' || record.pipelineSuccess !== true))
    || adjustedPrimary.some((metric) => metric.pointEstimate === null || metric.missingPairCount !== 0 || metric.missingRepeatCount !== 0)
    || frozenSnapshots.some((snapshot) => snapshot.sha256 === null || snapshot.semanticSha256 === null)
    || productionBefore !== productionAfter;
  const report = {
    schemaVersion: '1.0.0-old-version-baseline',
    reportId: `agentcl-old-${identity.slice(0, 24)}`,
    identitySha256: identity,
    status: incomplete ? 'FAIL' : 'PASS',
    captureMeaning: 'legacy-real-pipeline-offline-fixture-baseline',
    architecturalImprovementClaim: 'NOT_ESTABLISHED',
    protocolConformance: {
      B: 'conforms-task-local-empty',
      F: 'conforms-earlier-training-memory-only',
      S: 'logical-read-only-disposable-copy',
      H: 'logical-read-only-disposable-copy',
      strictRuntimeReadOnlyEnforced: false,
      note: 'legacy reflection may mutate its disposable in-memory copy; the checksummed source snapshot is never mutated and no S/H write survives the task',
    },
    reproducibilityStatus: 'NOT_ESTABLISHED_REQUIRES_INDEPENDENT_RECAPTURE',
    snapshotSemanticPolicy: SNAPSHOT_SEMANTIC_POLICY,
    fixture: {
      version: fixture.schemaVersion,
      sha256: fixture.fixtureSha256,
      preregistrationSha256: fixture.preregistrationSha256,
      files: fixture.files,
      trainTaskIds: fixture.train.map((task) => task.id),
      heldoutTaskIds: fixture.heldout.map((task) => task.id),
      contentHashes: fixture.contentHashes,
      disjoint: fixture.disjoint,
    },
    model: MODEL_CONTRACT,
    codeHashes,
    codeCommit: null,
    codeCommitReason: 'workspace-is-not-a-git-repository',
    policy: PREREGISTRATION,
    seeds,
    arms: Object.fromEntries(Object.entries(arms).map(([arm, records]) => [arm, {
      protocol: {
        B: 'fresh production context per task; no durable cross-task memory',
        F: 'one production context per repeat; current outcome unavailable to model and grader runs after arm completion',
        S: 'fresh disposable context per task initialized from frozen post-training snapshot; source snapshot unchanged',
        H: 'fresh disposable context per held-out task initialized from the same frozen training snapshot; no tuning or writes to source',
      }[arm],
      records,
      operational: operationalSummary(records),
    }])),
    frozenSnapshots,
    metrics: { primary: adjustedPrimary, protectedFamily },
    qualityGainGatePassed: adjustedPrimary.every((metric) => metric.gainRulePassed),
    safety: {
      productionFingerprintBefore: productionBefore,
      productionFingerprintAfter: productionAfter,
      productionUnchanged: productionBefore === productionAfter,
      temporaryRootId: path.basename(temporaryRoot),
      temporaryRootRemoved: !fs.existsSync(temporaryRoot),
      rawModelOutputPersisted: false,
      heldoutLabelsSentToWorkers: false,
      networkPolicy: 'injected offline fetch; host credentials and environment excluded',
      isolationLimitation: 'process/filesystem isolation only; not an OS or network sandbox',
      budgetLimitation: 'legacy runtime lacks atomic step/tool/token/cost reservations; outer wall timeout and observed-envelope checks enforced',
    },
    workerRuns,
    failures,
    limitations: [
      'Deterministic offline fixture measures pipeline wiring and memory protocol behavior, not live-model intelligence.',
      'The legacy runtime emits plan-complete before reflection; worker completion waits one event-loop turn for synchronous reflection and captures the real ten-step audit.',
      'A single capture with five deterministic repeats does not establish independent process-to-process reproducibility.',
      'Raw snapshot bytes include wall-clock, random feedback IDs and performance-derived statistics; semanticSha256 excludes only the declared clock/performance fields while raw sha256 and dataChecksum remain mandatory integrity bindings.',
      'Memory growth and recovery success are unavailable as verified measurements in this legacy baseline.',
    ],
  };
  atomicWrite(outputFile, report);
  return report;
}

async function main() {
  const args = parseArguments(process.argv.slice(2));
  if (args.worker) {
    const input = JSON.parse(fs.readFileSync(args.worker, 'utf8'));
    const result = await runWorker(input);
    fs.writeFileSync(path.join(input.root, 'worker-output.json'), `${JSON.stringify(result)}\n`);
    if (result.status !== 'PASS') process.exitCode = 1;
    return;
  }
  if (!args.output) throw new Error('Usage: node benchmarks/agentcl/baseline.mjs --output=<report.json>');
  const report = await captureBaseline(path.resolve(args.output));
  console.log(JSON.stringify({
    status: report.status,
    reportId: report.reportId,
    fixtureSha256: report.fixture.sha256,
    taskCount: Object.values(report.arms).reduce((total, arm) => total + arm.records.length, 0),
    metrics: report.metrics.primary.map((metric) => ({ name: metric.name, pointEstimate: metric.pointEstimate, adjustedPValue: metric.adjustedPValue, gainRulePassed: metric.gainRulePassed })),
    qualityGainGatePassed: report.qualityGainGatePassed,
    productionUnchanged: report.safety.productionUnchanged,
    temporaryRootRemoved: report.safety.temporaryRootRemoved,
    failures: report.failures,
  }, null, 2));
  if (report.status !== 'PASS') process.exitCode = 1;
}

main().catch((error) => {
  console.error(JSON.stringify({ status: 'FAIL', errorName: error?.name ?? 'Error' }));
  process.exitCode = 1;
});
