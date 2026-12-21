// Run: node --import tsx scripts/verify-proactive-core-regressions.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {scoreSignalConfigGoal} from './lib/signal-config-goal-score.mjs';
import { GoalEngine } from '../src/goal-engine.ts';
import { WorldModel } from '../src/world-model.ts';
import { CuriosityEngine } from '../src/curiosity-engine.ts';
import { DecisionEngine, hashDecisionPayload } from '../src/decision-engine.ts';
import { BenchmarkResourceBudget, BenchmarkBudgetExceededError } from '../src/benchmark/benchmark-engine.ts';
import { LLMClient, ModelScheduler } from '../dist/index.mjs';
import { TaskExecutor, VirtualClock } from '../src/task-executor.ts';
import { runObjectiveAuditSelfTests, verifyObjectiveAudit } from '../benchmarks/proactive/verify-objective-completion-audit.mjs';
import { withArchivedObjective } from './lib/archived-objective.mjs';

let passed = 0;
const pending = [];
function check(label, run) {
  const filter = process.argv.find(value => value.startsWith('--filter='))?.slice('--filter='.length);
  if (filter && !label.includes(filter)) return;
  pending.push(async () => {
    await run();
    passed++;
    console.log('  PASS ' + label);
  });
}

async function makeGoal() {
  const engine = new GoalEngine({ minInsightSeverity: 0 });
  const [goal] = engine.generateGoalsFromInsights([{
    source: 'reflection', category: 'quality', severity: 0.8,
    message: '质量不足', suggestion: '提升成功率', taskType: 'exec',
  }]);
  const [subtask] = await engine.decompose(goal.id);
  return { engine, goal, subtask };
}

check('execution success cannot close a goal with unmet acceptance', async () => {
  const { engine, goal, subtask } = await makeGoal();
  assert.equal(engine.setAcceptance(goal.id, { criteria: [{ metric: 'quality', min: 0.9 }] }), true);
  assert.equal(engine.recordSubtaskOutcome(goal.id, subtask.id, true, 'done', { quality: 0.75 }), null);
  assert.notEqual(goal.status, 'completed');
  assert.equal(goal.acceptanceStatus, 'unmet');
  assert.equal(engine.recordGoalKpis(goal.id, { quality: 0.95 }), 'completed');
  assert.equal(goal.status, 'completed');
});

check('legacy goals without acceptance retain completion semantics', async () => {
  const { engine, goal, subtask } = await makeGoal();
  assert.equal(engine.recordSubtaskOutcome(goal.id, subtask.id, true), 'completed');
  assert.equal(goal.acceptanceStatus, undefined);
});

check('KPI success cannot complete a goal before subtask execution', async () => {
  const engine = new GoalEngine({ minInsightSeverity: 0 });
  const [goal] = engine.generateGoalsFromInsights([{
    source: 'reflection', category: 'quality', severity: 0.8,
    message: '质量不足', suggestion: '提升成功率', taskType: 'exec',
  }]);
  assert.equal(goal.subtasks.length, 0);
  assert.equal(engine.recordGoalKpis(goal.id, { quality: 0.99 }), null);
  assert.notEqual(goal.status, 'completed');
});

check('goals awaiting acceptance do not consume execution capacity', async () => {
  const { engine, goal, subtask } = await makeGoal();
  assert.equal(engine.setAcceptance(goal.id, { criteria: [{ metric: 'quality', min: 0.9 }] }), true);
  assert.equal(engine.recordSubtaskOutcome(goal.id, subtask.id, true, 'done', { quality: 0.75 }), null);
  assert.equal(goal.acceptanceStatus, 'unmet');
  assert.equal(engine.activeGoalCount(), 0);
  const [next] = engine.generateGoalsFromInsights([{
    source: 'reflection', category: 'quality', severity: 0.8,
    message: '另一项质量不足', suggestion: '继续改进', taskType: 'exec',
  }]);
  assert.ok(next);
  assert.equal(engine.activeGoalCount(), 1);
});

check('prediction calibration uses the requested horizon', () => {
  const originalNow = Date.now;
  const start = Date.UTC(2026, 0, 1, 12);
  Date.now = () => start;
  try {
    const world = new WorldModel();
    for (let index = 0; index < 16; index += 1) world.observeArrival('deploy', start + index * 60_000);
    const now = start + 16 * 60_000;
    Date.now = () => now;
    const [prediction] = world.predictArrivals(60_000);
    assert.ok(prediction);
    assert.equal(prediction.trend, 'stable');
    world.observeArrival('deploy', now + 60_000);
    Date.now = () => now + 60_000;
    const [record] = world.settleCalibrations();
    assert.equal(record.type, 'deploy');
    assert.equal(record.actual, 1);
    assert.ok(Math.abs(record.predicted - 1) <= 0.26);
    assert.ok(record.error <= 0.26);
  } finally {
    Date.now = originalNow;
  }
});

const provider = {
  getExposure: () => ({ alpha: 3, beta: 2, gamma: 1 }),
  getExperienceCounts: () => ({}),
  getFailureRates: () => ({}),
};

check('two dispatch slots admit exploration by default', () => {
  const curiosity = new CuriosityEngine(provider);
  assert.ok(curiosity.proposeExplorations(2).length >= 1);
});

check('in-flight proposals are deduplicated and undispatched proposals release', () => {
  const curiosity = new CuriosityEngine(provider);
  const first = curiosity.proposeExplorations(1);
  assert.equal(first.length, 1);
  assert.equal(curiosity.proposeExplorations(2).some((p) => p.taskType === first[0].taskType), false);
  curiosity.releaseExplorations(first.map((p) => p.taskType));
  assert.equal(curiosity.proposeExplorations(1)[0].taskType, first[0].taskType);
});

check('three no-yield outcomes pause a task type until a yield resets it', () => {
  const single = { ...provider, getExposure: () => ({ alpha: 1 }) };
  const curiosity = new CuriosityEngine(single);
  for (let i = 0; i < 3; i += 1) {
    const [proposal] = curiosity.proposeExplorations(1);
    assert.ok(proposal);
    curiosity.recordExploration(proposal.taskType, false);
  }
  assert.equal(curiosity.proposeExplorations(1).length, 0);
  const other = new CuriosityEngine(single);
  for (const gainedKnowledge of [false, false, true, false, false]) {
    const [proposal] = other.proposeExplorations(1);
    assert.ok(proposal);
    other.recordExploration(proposal.taskType, gainedKnowledge);
  }
  assert.equal(other.proposeExplorations(1)[0].taskType, 'alpha');
});

check('resource reservations are atomic and refund unused usage', () => {
  const budget = new BenchmarkResourceBudget({ steps: 2, tools: 2, outputTokens: 100, costUsd: 1, wallMs: 1000 });
  const first = budget.reserve({ steps: 2, tools: 1 });
  assert.throws(() => budget.reserve({ tools: 2 }), BenchmarkBudgetExceededError);
  assert.equal(budget.snapshot().held.steps, 2);
  budget.commit(first, { steps: 1, tools: 1 });
  assert.deepEqual(budget.snapshot().remaining, { steps: 1, tools: 1, outputTokens: 100, costUsd: 1, wallMs: 1000 });
  const second = budget.reserve({ steps: 1 });
  budget.release(second);
  assert.equal(budget.snapshot().reservationCount, 0);
});

function makeExecutor(runner, configOverrides = {}, useVirtualClock = true, clock = new VirtualClock(0)) {
  const llm = new LLMClient();
  for (const id of ['model-a', 'model-b']) {
    llm.registerModel({ id, endpoint: 'http://mock.local', initialCapabilities: { taskScores: { exec: 0.55 } } });
  }
  const executor = new TaskExecutor({
    config: { qualityThreshold: 0.7, maxRetries: 1, globalTimeout: 10_000, nodeTimeout: 1000, enableProgress: false, verbose: false, ...configOverrides },
    llm,
    modelScheduler: new ModelScheduler({ llm, memory: { getBayesianEstimate: () => undefined } }),
    nodeRunner: runner,
  });
  if (useVirtualClock) executor.attachClock(clock);
  return executor;
}

const signal = { id: 'sig-regression', type: 'exec', description: 'regression', payload: {}, source: 'test', urgency: 0.5, receivedAt: 0, occurrences: 1 };
const plan = {
  objective: 'regression', source: 'fallback', parallelismStrategy: 'layered',
  nodes: [{ id: 'node-1', description: 'test', type: 'exec', modelId: 'model-a', dependsOn: [] }],
};

check('model switch preserves both attempt predictions and all tokens', async () => {
  let calls = 0;
  const executor = makeExecutor(async () => {
    calls += 1;
    return calls === 1
      ? { output: 'weak', quality: 0.2, tokensUsed: 11 }
      : { output: 'strong', quality: 0.95, tokensUsed: 7 };
  });
  const result = await executor.executePlan(signal, plan);
  assert.equal(result.success, true);
  assert.equal(result.totalTokens, 18);
  const insights = executor.getAndClearDecisionInsights();
  assert.deepEqual(insights.map((i) => [i.modelId, i.success]), [['model-a', false], ['model-b', true]]);
});

check('exhausted retries retain failed-attempt token usage', async () => {
  const executor = makeExecutor(async () => ({ output: 'weak', quality: 0.2, tokensUsed: 11 }));
  const result = await executor.executePlan(signal, plan);
  assert.equal(result.success, false);
  assert.equal(result.totalTokens, 22);
  assert.equal(executor.getAndClearDecisionInsights().length, 2);
});

check('node timeout aborts its runner and never retries an unknown-effect attempt', async () => {
  const keepAlive = setInterval(() => {}, 1000);
  try {
    let calls = 0;
    let observedSignal;
    const executor = makeExecutor(({ abortSignal }) => {
      calls += 1;
      observedSignal = abortSignal;
      return new Promise(() => {});
    }, { nodeTimeout: 10, timeoutCancellationGraceMs: 20 }, false);
    const result = await executor.executePlan(signal, plan);
    assert.equal(calls, 1);
    assert.equal(observedSignal.aborted, true);
    assert.equal(result.nodeResults[0].attempts, 1);
    assert.equal(result.nodeResults[0].success, false);
    assert.match(result.nodeResults[0].error, /副作用不明，禁止重试/);
  } finally {
    clearInterval(keepAlive);
  }
});

check('virtual-clock timeout uses bounded cancellation without duplicate dispatch', async () => {
  const clock = new VirtualClock(0);
  let calls = 0;
  let observedSignal;
  const executor = makeExecutor(({ abortSignal }) => {
    calls += 1;
    observedSignal = abortSignal;
    return new Promise(() => {});
  }, { nodeTimeout: 10, timeoutCancellationGraceMs: 20 }, true, clock);
  const execution = executor.executePlan(signal, plan);
  await waitForPredicate(() => calls === 1);
  clock.advance(10);
  await new Promise((resolve) => setImmediate(resolve)); // flush the timeout race before advancing its grace timer
  clock.advance(20);
  const result = await execution;
  assert.equal(observedSignal.aborted, true);
  assert.equal(calls, 1);
  assert.equal(result.nodeResults[0].attempts, 1);
  assert.match(result.nodeResults[0].error, /副作用不明，禁止重试/);
});

check('a late result after timeout has unknown effect and is not retried', async () => {
  const keepAlive = setInterval(() => {}, 1000);
  try {
    let calls = 0;
    let resolveRunner;
    let observedSignal;
    const executor = makeExecutor(({ abortSignal }) => {
      calls += 1;
      observedSignal = abortSignal;
      return new Promise((resolve) => { resolveRunner = resolve; });
    }, { nodeTimeout: 10, timeoutCancellationGraceMs: 50 }, false);
    const execution = executor.executePlan(signal, plan);
    await waitForPredicate(() => observedSignal?.aborted === true);
    resolveRunner({ output: 'late', quality: 0.95, tokensUsed: 9 });
    const result = await execution;
    assert.equal(calls, 1);
    assert.equal(result.nodeResults[0].attempts, 1);
    assert.equal(result.totalTokens, 0);
    assert.match(result.nodeResults[0].error, /副作用不明，禁止重试/);
  } finally {
    clearInterval(keepAlive);
  }
});

check('cooperative AbortError acknowledgment is awaited before a safe retry', async () => {
  const keepAlive = setInterval(() => {}, 1000);
  try {
    let calls = 0;
    let firstSettled = false;
    const signals = [];
    const executor = makeExecutor(({ abortSignal }) => {
      calls += 1;
      signals.push(abortSignal);
      if (calls === 2) {
        assert.equal(firstSettled, true, 'retry started before cancellation acknowledgment');
        assert.equal(abortSignal.aborted, false);
        return Promise.resolve({ output: 'strong', quality: 0.95, tokensUsed: 7 });
      }
      return new Promise((_resolve, reject) => {
        abortSignal.addEventListener('abort', () => {
          setTimeout(() => {
            firstSettled = true;
            reject(abortSignal.reason);
          }, 5);
        }, { once: true });
      });
    }, { nodeTimeout: 10, timeoutCancellationGraceMs: 50 }, false);
    const result = await executor.executePlan(signal, plan);
    assert.equal(result.success, true);
    assert.equal(calls, 2);
    assert.equal(signals[0].aborted, true);
    assert.equal(signals[1].aborted, false);
    assert.equal(result.nodeResults[0].attempts, 2);
    assert.equal(result.totalTokens, 7);
  } finally {
    clearInterval(keepAlive);
  }
});

check('an unknown-effect hedge timeout forbids retry even when its peer returns low quality', async () => {
  const keepAlive = setInterval(() => {}, 1000);
  try {
    let calls = 0;
    const executor = makeExecutor(() => {
      calls += 1;
      return calls === 1
        ? new Promise(() => {})
        : Promise.resolve({ output: 'weak', quality: 0.2, tokensUsed: 3 });
    }, { nodeTimeout: 10, timeoutCancellationGraceMs: 20 }, false);
    executor.attachHedging({ delayMs: 1, maxHedgesPerNode: 1 });
    const result = await executor.executePlan(signal, plan);
    assert.equal(calls, 2, 'only the configured hedge ran; no duplicate retry');
    assert.equal(result.nodeResults[0].attempts, 1);
    assert.equal(result.nodeResults[0].success, false);
    assert.equal(result.totalTokens, 3, 'only one flight returned a bill');
    assert.equal(result.nodeResults[0].tokensComplete, false);
    assert.equal(result.tokensComplete, false, 'the timed-out primary has unknown cost');
    assert.match(result.nodeResults[0].error, /副作用不明，禁止重试/);
  } finally {
    clearInterval(keepAlive);
  }
});

check('plan cancellation is linked to the in-flight attempt without retry', async () => {
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const cancellation = new AbortController();
    let calls = 0;
    let observedSignal;
    const executor = makeExecutor(({ abortSignal }) => {
      calls += 1;
      observedSignal = abortSignal;
      return new Promise(() => {});
    }, { nodeTimeout: 10_000, timeoutCancellationGraceMs: 20 }, false);
    const execution = executor.executePlan(signal, plan, undefined, { cancelSignal: cancellation.signal });
    await waitForPredicate(() => observedSignal !== undefined);
    cancellation.abort();
    const result = await execution;
    assert.equal(observedSignal.aborted, true);
    assert.equal(calls, 1);
    assert.equal(result.status, 'cancelled');
    assert.equal(result.nodeResults[0].attempts, 1);
  } finally {
    clearInterval(keepAlive);
  }
});

check('confidence correction applies independently to every attempt', async () => {
  const executor = makeExecutor(async () => ({ output: 'strong', quality: 0.95, tokensUsed: 7 }));
  const corrected = [];
  executor.attachConfidenceCorrector((predicted) => {
    corrected.push(predicted);
    return predicted - 0.2;
  });
  const result = await executor.executePlan(signal, plan);
  assert.equal(result.success, true);
  assert.deepEqual(corrected, [0.5]);
  assert.deepEqual(executor.getAndClearDecisionInsights().map((i) => i.predictedConfidence), [0.3]);
});

check('defer decisions are reconsidered instead of replayed from cache', async () => {
  let calls = 0;
  const engine = new DecisionEngine({
    lowConfidenceThreshold: 0,
    failureEscalationThreshold: 999,
    strategist: async (signals) => new Map(signals.map((item) => [item.id, {
      decision: ++calls === 1 ? 'defer' : 'execute',
      urgency: 0.8,
      reason: 'scripted reconsideration',
      deferMs: 50,
    }])),
  });
  const base = { type: 'exec', description: 'same task', payload: {}, urgency: 0.8, receivedAt: Date.now(), occurrences: 1 };
  const first = (await engine.decide([{ ...base, id: 'defer-cache-1', source: 'test' }], new Map())).get('defer-cache-1');
  const second = (await engine.decide([{ ...base, id: 'defer-cache-2', description: ' SAME   task ', source: 'deferred' }], new Map())).get('defer-cache-2');
  assert.equal(calls, 2);
  assert.equal(first.action, 'defer');
  assert.equal(first.source, 'strategist');
  assert.equal(second.action, 'execute');
  assert.equal(second.source, 'strategist');
});

check('invalid strategist defer delays are rejected before scheduling', async () => {
  const engine = new DecisionEngine({
    lowConfidenceThreshold: 0,
    strategist: async (signals) => new Map(signals.map((item) => [item.id, {
      decision: 'defer', urgency: 0.5, reason: 'invalid delay', deferMs: Number.NaN,
    }])),
  });
  const decision = (await engine.decide([{
    id: 'defer-invalid', type: 'exec', description: 'invalid delay', payload: {}, source: 'test', receivedAt: Date.now(), occurrences: 1,
  }], new Map())).get('defer-invalid');
  assert.equal(decision.action, 'defer');
  assert.equal(decision.deferMs, undefined);
});

async function waitForPredicate(predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${predicate.name || 'predicate'}`);
}

check('isolated deferred signals self-wake, retain identity, and release exploration on dismissal', async () => {
  const { Context } = await import('@deepseek-ai/cordis');
  const plugin = await import('../dist/index.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-deferred-wakeup-'));
  const ctx = new Context();
  let fiber;
  try {
    ctx.provide('tools', { register: () => () => {}, list: () => [] });
    let modelCalls = 0;
    const strategistPrompts = [];
    fiber = ctx.plugin(plugin, {
      enableProgress: false,
      verbose: false,
      experienceStorePath: path.join(root, 'memory.json'),
      dataDir: path.join(root, 'data'),
      models: [{ id: 'fixture-model', endpoint: 'http://127.0.0.1:1/v1', timeout: 100 }],
      llm: {
        fetchImpl: async (_url, init) => {
          modelCalls += 1;
          const request = JSON.parse(init.body);
          const prompt = JSON.parse(request.messages[1].content);
          strategistPrompts.push(prompt);
          const winner = modelCalls === 1 ? 'defer' : 'dismiss';
          const actions = ['execute', 'defer', 'dismiss', 'ask-user'];
          const value = {
            schemaVersion: 1,
            arms: Object.fromEntries(actions.map((action) => [action, {
              probability: { low: 0.8, high: 0.9 },
              benefit: 1,
              prematureHarm: 0.1,
              actionCost: action === winner ? 0 : 0.9,
              availability: { low: 1, high: 1 },
              durationMs: 10,
              ...(action === 'defer' ? { delayMs: 80 } : {}),
            }])),
          };
          const data = prompt.signals.map((item) => ({ id: item.id, decision: winner, urgency: 0.2, reason: 'scripted defer retry', deferMs: 80, value }));
          return new Response(JSON.stringify({
            choices: [{ message: { role: 'assistant', content: JSON.stringify(data) } }],
            usage: { prompt_tokens: 8, completion_tokens: 12, total_tokens: 20 },
          }), { status: 200, headers: { 'content-type': 'application/json' } });
        },
      },
      nodeRunner: async () => { throw new Error('unexpected task execution'); },
      sentinel: { watchCodeChanges: false, watchErrors: false, watchPerformance: false, aggregationWindow: 0.25, signalSources: [] },
      autonomy: { enabled: false, heartbeatMs: 60_000 },
      hostFusion: { enabled: false },
      consensus: { enabled: false },
      sync: { localNodeId: 'fixture-node', peers: [] },
      hotReload: { enabled: false },
      encryption: { enabled: false },
      tenants: [],
    });
    await fiber.await();
    const scheduler = ctx.get('scheduler');
    const tools = ctx.get('schedulerTools');
    const manager = tools.gateway.contexts;
    const admin = manager.issue({
      scope: 'system',
      principal: { kind: 'host-operator', id: 'defer-regression' },
      capabilities: ['service:mutate:sentinel', 'service:mutate:curiosity', 'service:mutate:worldModel'],
      budget: { tokens: 100_000, cost: 100, wallClockMs: 120_000 },
      audience: 'defer-regression',
      purpose: 'verify autonomous deferred retry',
    });
    await manager.run(admin, async () => {
      scheduler.worldModel.observeArrival('deploy', Date.now());
      const [proposal] = scheduler.curiosity.proposeExplorations(1);
      assert.ok(proposal);
      const signalId = 'sig-deferred-wakeup';
      const receivedAt = Date.now();
      const deadlineMs = receivedAt + 10_000;
      scheduler.sentinel.ingest({
        id: signalId,
        type: proposal.taskType,
        description: 'deferred wakeup regression',
        payload: { exploration: true, note: 'api_key=synthetic-secret-value' },
        source: 'test',
        urgency: 0.2,
        receivedAt,
        deadlineMs,
        dedupeKey: 'deferred-wakeup-origin',
      });
      scheduler.sentinel.flush();
      const audit = () => scheduler.pipelineAudit.export();
      try {
        await waitForPredicate(() => audit().find((entry) => entry.step === 4 && entry.outcome === 'defer' && entry.decisions?.signalId === signalId));
      } catch (error) {
        throw new Error(`initial defer missing: ${JSON.stringify({ modelCalls, audit: audit(), pending: scheduler.sentinel.getPendingSignals(), cause: error.message })}`);
      }
      const retry = await waitForPredicate(() => scheduler.sentinel.getPendingSignals().find((item) => item.id === signalId && item.source === 'deferred'));
      assert.equal(retry.urgency, 0.2);
      assert.equal(retry.receivedAt, receivedAt);
      assert.equal(retry.deadlineMs, deadlineMs);
      assert.equal(retry.occurrences, 1);
      assert.match(retry.dedupeKey, /^deferred-wakeup-origin:deferred:/);
      const firstPrompt = strategistPrompts[0].signals.find((item) => item.id === signalId);
      assert.equal(firstPrompt.ageMs >= 0, true);
      assert.equal(firstPrompt.deadlineAtClaim, deadlineMs);
      assert.equal(firstPrompt.payloadProjection.note, null);
      assert.ok(firstPrompt.payloadPrivacy.reasons.includes('SENSITIVE_STRING'));
      const firstGate = scheduler.decisionEngine.getAudit().find((entry) => entry.signalId === signalId && entry.decision.intervention?.winner === 'defer');
      assert.ok(firstGate);
      const alternatives = scheduler.curiosity.proposeExplorations(10);
      assert.equal(alternatives.some((item) => item.taskType === proposal.taskType), false);
      scheduler.curiosity.releaseExplorations(alternatives.map((item) => item.taskType));
      try {
        await waitForPredicate(() => audit().find((entry) => entry.step === 4 && entry.outcome === 'dismiss' && entry.decisions?.signalId === signalId));
      } catch (error) {
        throw new Error(`deferred dismissal missing: ${JSON.stringify({ modelCalls, audit: audit(), pending: scheduler.sentinel.getPendingSignals(), cause: error.message })}`);
      }
      assert.equal(scheduler.strategyEvolution.getReport().applicationsSinceEvolution, 0, 'defer and dismiss created strategy evidence');
      assert.equal(scheduler.memory.getDecisionSuccessRate(proposal.taskType).total, 0, 'unexecuted signals changed the success denominator');
      assert.equal(modelCalls, 2);
      const secondGate = scheduler.decisionEngine.getAudit().find((entry) => entry.signalId === signalId && entry.decision.intervention?.winner === 'dismiss');
      assert.ok(secondGate);
      const released = scheduler.curiosity.proposeExplorations(10);
      assert.equal(released.some((item) => item.taskType === proposal.taskType), true);
      scheduler.curiosity.releaseExplorations(released.map((item) => item.taskType));
    });
  } finally {
    if (fiber) await fiber.dispose();
    else await ctx.fiber.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

async function runSignalEvidenceCase(mode) {
  const { Context } = await import('@deepseek-ai/cordis');
  const plugin = await import('../dist/index.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-intervention-recheck-'));
  const ctx = new Context();
  let fiber;
  let modelCalls = 0;
  let nodeCalls = 0;
  const payload = { ready: true };
  const output = path.join(root, 'observed.txt');
  const configBytes = value => JSON.stringify({schema:'config.v1', revision:1, unit:'ms', value});
  fs.writeFileSync(output, configBytes(0));
  let original, goalId, subtaskId;
  const actions = ['execute', 'defer', 'dismiss', 'ask-user'];
  const value = {
    schemaVersion: 1,
    arms: Object.fromEntries(actions.map((action) => [action, {
      probability: { low: 0.8, high: 0.9 },
      benefit: 1,
      prematureHarm: 0.1,
      actionCost: action === 'execute' ? 0.05 : 0.9,
      availability: { low: 1, high: 1 },
      durationMs: 10,
      ...(action === 'defer' ? { delayMs: 100 } : {}),
    }])),
  };
  try {
    ctx.provide('tools', { register: () => () => {}, list: () => [] });
    fiber = ctx.plugin(plugin, {
      enableProgress: false,
      verbose: false,
      experienceStorePath: path.join(root, 'memory.json'),
      dataDir: path.join(root, 'data'),
      models: [{ id: 'fixture-model', endpoint: 'http://127.0.0.1:1/v1', timeout: 100 }],
      bindSignalGoal: mode === 'unobserved' ? undefined : decision => {
        original = decision;
        assert.ok(Object.isFrozen(original));
        return {metric: 'changed-valid-config.v1', sourceId: 'test-config', read(planId) {
          if (mode === 'broken' && planId) throw Error('measurement offline');
          const bytes = fs.readFileSync(output);
          const evidenceId = planId ? 'after' : 'before';
          fs.writeFileSync(path.join(root, evidenceId), bytes, {flag:'wx'});
          return {decisionId: mode === 'foreign' && planId ? 'different' : decision.id, planId, sourceId:'test-config',
            evidenceId, bytes, achieved: true}; // untrusted extra self-score is ignored
        }};
      },
      decision: {
        interventionValueGate: {
          now: () => Date.now(),
          requireExecutionEvidence: false,
          evidence: () => ({
            producer: 'recheck-fixture',
            payloadSha256: hashDecisionPayload(payload),
            observedAt: Date.now(),
            freshnessMs: 60_000,
            authorized: true,
            preconditionsMet: true,
            cancelled: mode === 'cancelled' && modelCalls >= 2,
            competitionClear: true,
          }),
        },
      },
      llm: {
        fetchImpl: async (_url, init) => {
          modelCalls += 1;
          const request = JSON.parse(init.body);
          if (mode === 'earlier-change' && modelCalls >= 2) fs.writeFileSync(output, configBytes(42));
          const prompt = JSON.parse(request.messages[1].content);
          if (!Array.isArray(prompt.signals)) throw new Error('planner fallback fixture');
          return new Response(JSON.stringify({
            choices: [{ message: { role: 'assistant', content: JSON.stringify(prompt.signals.map((item) => ({
              id: item.id, decision: 'execute', urgency: 0.9, reason: 'scripted approval', value,
            }))) } }],
            usage: { prompt_tokens: 8, completion_tokens: 12, total_tokens: 20 },
          }), { status: 200, headers: { 'content-type': 'application/json' } });
        },
      },
      nodeRunner: async () => { nodeCalls++; if (['changed','invalid'].includes(mode)) fs.writeFileSync(output, configBytes(mode === 'changed' ? 42 : -2)); return {output: 'claimed success', quality: 1, tokensUsed: 1}; },
      sentinel: { watchCodeChanges: false, watchErrors: false, watchPerformance: false, aggregationWindow: 0.01, signalSources: [] },
      autonomy: { enabled: false, heartbeatMs: 60_000 },
      hostFusion: { enabled: false },
      consensus: { enabled: false },
      sync: { localNodeId: 'fixture-node', peers: [] },
      hotReload: { enabled: false },
      encryption: { enabled: false },
      tenants: [],
    });
    await fiber.await();
    const scheduler = ctx.get('scheduler');
    const tools = ctx.get('schedulerTools');
    const manager = tools.gateway.contexts;
    const admin = manager.issue({
      scope: 'system',
      principal: { kind: 'host-operator', id: 'intervention-recheck' },
      capabilities: ['service:mutate:sentinel','service:mutate:goalEngine'],
      budget: { tokens: 10_000, cost: 100, wallClockMs: 30_000 },
      expiresAt: Date.now() + 30_000,
      audience: 'intervention-recheck',
      purpose: 'verify pre-execution evidence revalidation',
    });
    await manager.run(admin, async () => {
      const [goal] = scheduler.goalEngine.generateGoalsFromInsights([{source:'reflection', category:'quality', severity:1,
        message:'check file observation', suggestion:'inspect revised bytes', taskType:'exec'}]);
      goalId = goal.id;
      const [subtask] = await scheduler.goalEngine.decompose(goalId);
      subtaskId = subtask.id;
      scheduler.goalEngine.markDispatched(goalId, subtaskId, 'sig-recheck');
      scheduler.sentinel.ingest({
        id: 'sig-recheck', type: 'exec', description: 'cancelled after approval', payload,
        source: 'test', urgency: 0.9, receivedAt: Date.now(), occurrences: 1,
      });
      scheduler.sentinel.flush();
    });
    if (mode !== 'cancelled') {
      const receipt = await waitForPredicate(() => scheduler.pipelineAudit.export().find(e => e.step === 7 && e.decisions?.goalEvidence));
      assert.equal(receipt.outcome, 'ok');
      const observed = ['changed','unchanged','invalid','earlier-change'].includes(mode);
      assert.equal(receipt.decisions.goalEvidence, observed ? (mode === 'changed' ? 'verified-achieved' : 'verified-unmet') : 'unobserved');
      assert.ok(nodeCalls > 0);
      assert.equal(scheduler.strategyEvolution.getReport().applicationsSinceEvolution, 0);
      const facts = scheduler.memory.getAllDecisionFeedback().filter(f => f.goalObservation);
      assert.equal(facts.length, Number(observed));
      if (observed) {
        const fact = facts[0].goalObservation;
        assert.deepEqual(fact.decision, original);
        const raw = fs.readFileSync(path.join(root, fact.current.evidenceId));
        const before = fs.readFileSync(path.join(root, fact.baseline.evidenceId));
        const {createHash} = await import('node:crypto');
        for (const [bytes, ref] of [[raw, fact.current], [before, fact.baseline]]) assert.equal(createHash('sha256').update(bytes).digest('hex'), ref.sha256);
        assert.equal(fact.achieved, !raw.equals(before) && JSON.parse(raw).value >= 0);
        assert.equal(JSON.parse(fact.decision.originalAssessment).action, 'execute');
        assert.equal(fact.decision.behaviorProbability, null);
        assert.equal(fact.planId, scheduler.memory.getRecentPlanFeedback(1)[0].executionPlanId);
        const input = {decision: original, planId: scheduler.memory.getRecentPlanFeedback(1)[0].executionPlanId, feedback: facts[0],
          resolveBytes(tenantId, sourceId, id) {assert.equal(tenantId, original.tenantId);assert.equal(sourceId,'test-config');assert.ok(['before','after'].includes(id));return fs.readFileSync(path.join(root,id));}};
        assert.deepEqual(scoreSignalConfigGoal(input), {status:'verified', achieved:mode === 'changed'});
        assert.deepEqual(scoreSignalConfigGoal({...input,resolveBytes:()=>null}),{status:'evidence-missing',achieved:null});
        const forged=structuredClone(facts[0]);forged.goalObservation.achieved=!fact.achieved;
        assert.throws(()=>scoreSignalConfigGoal({...input,feedback:forged}));
      }
      const subtask = scheduler.goalEngine.getGoal(goalId).subtasks.find(s => s.id === subtaskId);
      assert.equal(subtask.status, mode === 'changed' ? 'done' : 'dispatched');
      assert.equal(scheduler.memory.getDecisionSuccessRate('exec', true).total, 1);
      await fiber.dispose();
      fiber = undefined;
      const {LongTermMemory} = await import('../src/memory/long-term-memory.ts');
      const restored = new LongTermMemory(path.join(root, 'memory.json'));
      try {
        assert.deepEqual(restored.getAllDecisionFeedback().filter(f => f.goalObservation), facts);
        assert.equal(restored.getRecentPlanFeedback(10).length, 1);
      } finally { restored.dispose(); }

      return;
    }
    let blocked;
    try {
      blocked = await waitForPredicate(() => scheduler.pipelineAudit.export().find((entry) => (
        entry.step === 7 && entry.outcome === 'blocked' && entry.decisions?.blockedBy === 'intervention-evidence'
      )));
    } catch (error) {
      throw new Error(JSON.stringify({
        cause: error.message, modelCalls, nodeCalls,
        audit: scheduler.pipelineAudit.export(),
        decisions: scheduler.decisionEngine.getAudit(),
        pending: scheduler.sentinel.getPendingSignals(),
      }));
    }
    assert.match(blocked.decisions.reason, /CANCELLED/);
    assert.equal(scheduler.strategyEvolution.getReport().applicationsSinceEvolution, 0, 'cancelled action entered fitness');
    assert.equal(scheduler.memory.getDecisionSuccessRate('exec').total, 0, 'cancelled action entered historical performance');
    assert.equal(nodeCalls, 0);
    assert.ok(modelCalls >= 2);
    assert.equal(scheduler.decisionEngine.getAudit().find((entry) => entry.signalId === 'sig-recheck')?.decision.action, 'execute');
  } finally {
    if (fiber) await fiber.dispose();
    else await ctx.fiber.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

check('execution revalidation blocks cancellation after strategist approval', () => runSignalEvidenceCase('cancelled'));
for (const mode of ['changed', 'unchanged', 'invalid', 'earlier-change', 'unobserved', 'broken', 'foreign']) {
  check('bound signal goal evidence ' + mode, () => runSignalEvidenceCase(mode));
}

check('execution revalidation blocks evidence expiry after approval', async () => {
  const { Context } = await import('@deepseek-ai/cordis');
  const plugin = await import('../dist/index.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-intervention-expiry-'));
  const ctx = new Context();
  let fiber;
  let modelCalls = 0;
  let nodeCalls = 0;
  let now = Date.now();
  const observedAt = now;
  const payload = { ready: true };
  const actions = ['execute', 'defer', 'dismiss', 'ask-user'];
  const value = {
    schemaVersion: 1,
    arms: Object.fromEntries(actions.map((action) => [action, {
      probability: { low: 0.8, high: 0.9 },
      benefit: 1,
      prematureHarm: 0.1,
      actionCost: action === 'execute' ? 0.05 : 0.9,
      availability: { low: 1, high: 1 },
      durationMs: 10,
      ...(action === 'defer' ? { delayMs: 100 } : {}),
    }])),
  };
  try {
    ctx.provide('tools', { register: () => () => {}, list: () => [] });
    fiber = ctx.plugin(plugin, {
      enableProgress: false,
      verbose: false,
      experienceStorePath: path.join(root, 'memory.json'),
      dataDir: path.join(root, 'data'),
      models: [{ id: 'fixture-model', endpoint: 'http://127.0.0.1:1/v1', timeout: 100 }],
      decision: {
        interventionValueGate: {
          now: () => now,
          evidence: () => ({
            producer: 'expiry-fixture',
            payloadSha256: hashDecisionPayload(payload),
            observedAt,
            freshnessMs: 50,
            authorized: true,
            preconditionsMet: true,
            cancelled: false,
            competitionClear: true,
          }),
        },
      },
      llm: {
        fetchImpl: async (_url, init) => {
          modelCalls += 1;
          if (modelCalls >= 2) {
            now += 100;
            throw new Error('expire evidence before fallback planning');
          }
          const request = JSON.parse(init.body);
          const prompt = JSON.parse(request.messages[1].content);
          if (!Array.isArray(prompt.signals)) throw new Error('planner fallback fixture');
          return new Response(JSON.stringify({
            choices: [{ message: { role: 'assistant', content: JSON.stringify(prompt.signals.map((item) => ({
              id: item.id, decision: 'execute', urgency: 0.9, reason: 'scripted approval', value,
            }))) } }],
            usage: { prompt_tokens: 8, completion_tokens: 12, total_tokens: 20 },
          }), { status: 200, headers: { 'content-type': 'application/json' } });
        },
      },
      nodeRunner: async () => { nodeCalls += 1; return { success: true, output: 'unexpected' }; },
      sentinel: { watchCodeChanges: false, watchErrors: false, watchPerformance: false, aggregationWindow: 0.01, signalSources: [] },
      autonomy: { enabled: false, heartbeatMs: 60_000 },
      hostFusion: { enabled: false },
      consensus: { enabled: false },
      sync: { localNodeId: 'fixture-node', peers: [] },
      hotReload: { enabled: false },
      encryption: { enabled: false },
      tenants: [],
    });
    await fiber.await();
    const scheduler = ctx.get('scheduler');
    const tools = ctx.get('schedulerTools');
    const manager = tools.gateway.contexts;
    const admin = manager.issue({
      scope: 'system',
      principal: { kind: 'host-operator', id: 'intervention-expiry' },
      capabilities: ['service:mutate:sentinel'],
      budget: { tokens: 10_000, cost: 100, wallClockMs: 30_000 },
      expiresAt: Date.now() + 30_000,
      audience: 'intervention-expiry',
      purpose: 'verify pre-execution evidence expiry',
    });
    await manager.run(admin, () => {
      scheduler.sentinel.ingest({
        id: 'sig-expiry-recheck', type: 'exec', description: 'evidence expired after approval', payload,
        source: 'test', urgency: 0.9, receivedAt: Date.now(), occurrences: 1,
      });
      scheduler.sentinel.flush();
    });
    let blocked;
    try {
      blocked = await waitForPredicate(() => scheduler.pipelineAudit.export().find((entry) => (
        entry.step === 7 && entry.outcome === 'blocked' && entry.decisions?.blockedBy === 'intervention-evidence'
      )));
    } catch (error) {
      throw new Error(JSON.stringify({
        cause: error.message, modelCalls, nodeCalls,
        audit: scheduler.pipelineAudit.export(),
        decisions: scheduler.decisionEngine.getAudit(),
        pending: scheduler.sentinel.getPendingSignals(),
      }));
    }
    assert.match(blocked.decisions.reason, /STALE_EVIDENCE/);
    assert.equal(nodeCalls, 0);
    assert.ok(modelCalls >= 2);
  } finally {
    if (fiber) await fiber.dispose();
    else await ctx.fiber.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

check('default plugin fails closed without trusted execution evidence', async () => {
  const { Context } = await import('@deepseek-ai/cordis');
  const plugin = await import('../dist/index.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-intervention-default-'));
  const ctx = new Context();
  let fiber;
  let nodeCalls = 0;
  const actions = ['execute', 'defer', 'dismiss', 'ask-user'];
  const value = {
    schemaVersion: 1,
    arms: Object.fromEntries(actions.map((action) => [action, {
      probability: { low: 0.8, high: 0.9 },
      benefit: 1,
      prematureHarm: 0.1,
      actionCost: action === 'execute' ? 0.05 : 0.9,
      availability: { low: 1, high: 1 },
      durationMs: 10,
      ...(action === 'defer' ? { delayMs: 100 } : {}),
    }])),
  };
  try {
    ctx.provide('tools', { register: () => () => {}, list: () => [] });
    fiber = ctx.plugin(plugin, {
      enableProgress: false,
      verbose: false,
      experienceStorePath: path.join(root, 'memory.json'),
      dataDir: path.join(root, 'data'),
      models: [{ id: 'fixture-model', endpoint: 'http://127.0.0.1:1/v1', timeout: 100 }],
      llm: {
        fetchImpl: async (_url, init) => {
          const request = JSON.parse(init.body);
          const prompt = JSON.parse(request.messages[1].content);
          if (!Array.isArray(prompt.signals)) throw new Error('planner fallback fixture');
          return new Response(JSON.stringify({
            choices: [{ message: { role: 'assistant', content: JSON.stringify(prompt.signals.map((item) => ({
              id: item.id, decision: 'execute', urgency: 0.9, reason: 'untrusted approval', value,
            }))) } }],
            usage: { prompt_tokens: 8, completion_tokens: 12, total_tokens: 20 },
          }), { status: 200, headers: { 'content-type': 'application/json' } });
        },
      },
      nodeRunner: async () => { nodeCalls += 1; return { success: true, output: 'unexpected' }; },
      sentinel: { watchCodeChanges: false, watchErrors: false, watchPerformance: false, aggregationWindow: 0.01, signalSources: [] },
      autonomy: { enabled: false, heartbeatMs: 60_000 },
      hostFusion: { enabled: false },
      consensus: { enabled: false },
      sync: { localNodeId: 'fixture-node', peers: [] },
      hotReload: { enabled: false },
      encryption: { enabled: false },
      tenants: [],
    });
    await fiber.await();
    const scheduler = ctx.get('scheduler');
    const tools = ctx.get('schedulerTools');
    const manager = tools.gateway.contexts;
    const admin = manager.issue({
      scope: 'system',
      principal: { kind: 'host-operator', id: 'intervention-default' },
      capabilities: ['service:mutate:sentinel'],
      budget: { tokens: 10_000, cost: 100, wallClockMs: 30_000 },
      expiresAt: Date.now() + 30_000,
      audience: 'intervention-default',
      purpose: 'verify default execution evidence policy',
    });
    await manager.run(admin, () => {
      scheduler.sentinel.ingest({
        id: 'sig-default-gate', type: 'exec', description: 'approval without trusted evidence', payload: {},
        source: 'test', urgency: 0.9, receivedAt: Date.now(), occurrences: 1,
      });
      scheduler.sentinel.flush();
    });
    await waitForPredicate(() => scheduler.pipelineAudit.export().find((entry) => (
      entry.step === 4 && entry.decisions?.signalId === 'sig-default-gate'
    )));
    const decision = scheduler.decisionEngine.getAudit().find((entry) => entry.signalId === 'sig-default-gate')?.decision;
    assert.equal(decision.action, 'defer');
    assert.equal(decision.intervention.winner, 'defer');
    assert.ok(decision.intervention.executionBlockers.includes('EVIDENCE_MISSING'));
    assert.equal(nodeCalls, 0);
  } finally {
    if (fiber) await fiber.dispose();
    else await ctx.fiber.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

check('objective completion audit enforces 449 archived bindings and keeps the claim unresolved', () => {
  assert.equal(runObjectiveAuditSelfTests().length, 26);
  const verified = withArchivedObjective(({ root, file }) => {
    // Exercise the real index, including a source we had to restore.
    fs.appendFileSync(path.join(root, 'benchmarks/proactive/clarification-timing.mjs'), '\n');
    assert.throws(() => verifyObjectiveAudit(file, root), { code: 'HASH_MISMATCH' });
  });
  assert.equal(verified.checks.length, 7);
  assert.equal(verified.status, 'NOT_ACHIEVED');
});

for (const run of pending) await run();
assert.ok(passed > 0, 'no matching checks');
console.log(`PASS ${passed} / FAIL 0`);
