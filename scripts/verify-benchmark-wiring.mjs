import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BenchmarkEngine,
  CryptoEngine,
  LLMClient,
  LongTermMemory,
} from '../dist/index.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-benchmark-wiring-'));
const failures = [];
const modelId = 'benchmark-contract-model';
const response = (content = 'ok') => ({
  content,
  model: modelId,
  latency: 1,
  tokensUsed: 3,
  cost: 0,
  retries: 0,
});
const createClient = (config = {}, model = {}) => {
  const client = new LLMClient(config);
  client.registerModel({ id: modelId, endpoint: 'http://127.0.0.1:1', ...model });
  return client;
};
const adapterFor = (client) => ({
  id: 'benchmark-test-adapter',
  version: '1.0.0',
  call: (id, messages, options, signal) => client.chat(id, messages, { ...options, signal }),
});
const runDeadlineScenario = async (modelAdapter) => {
  const engine = new BenchmarkEngine(path.join(root, 'reports'));
  engine.registerBuiltinScenarios({
    memory,
    cryptoEngine: new CryptoEngine({
      enabled: false,
      masterKey: 'benchmark-placeholder',
      algorithm: 'aes-256-gcm',
      sensitiveFields: [],
      fullFileEncryption: false,
    }),
    modelAdapter,
    models: [{ id: modelId }],
  });
  const scenario = engine.scenarios.get('strategist-decision');
  assert.ok(scenario);
  scenario.totalRequests = 1;
  scenario.warmupRequests = 0;
  scenario.concurrency = 1;
  scenario.timeout = 1_000;
  const originalSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (callback, delay, ...args) => originalSetTimeout(callback, delay === 60_000 ? 15 : delay, ...args);
  try {
    return await engine.runScenario(scenario);
  } finally {
    globalThis.setTimeout = originalSetTimeout;
  }
};
const check = async (name, run) => {
  try {
    await run();
  } catch (error) {
    failures.push(`${name}:${error instanceof Error ? error.message : String(error)}`);
  }
};

let memory;
try {
  await check('typed-scenario-contract', async () => {
    const requests = [];
    const client = createClient({
      maxRetries: 0,
      fetchImpl: async (_url, options) => {
        requests.push({ body: JSON.parse(options.body), signal: options.signal });
        return new Response(JSON.stringify({
          model: modelId,
          choices: [{ message: { content: 'verified-by-host' } }],
          usage: { total_tokens: 3 },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      },
    });
    memory = new LongTermMemory(path.join(root, 'memory.json'));
    const engine = new BenchmarkEngine(path.join(root, 'reports'));
    engine.registerBuiltinScenarios({
      memory,
      cryptoEngine: new CryptoEngine({
        enabled: false,
        masterKey: 'benchmark-placeholder',
        algorithm: 'aes-256-gcm',
        sensitiveFields: [],
        fullFileEncryption: false,
      }),
      modelAdapter: adapterFor(client),
      models: [{ id: modelId }],
    });
    const scenario = engine.scenarios.get('strategist-decision');
    assert.ok(scenario);
    scenario.totalRequests = 2;
    scenario.warmupRequests = 0;
    scenario.concurrency = 1;
    const result = await engine.runScenario(scenario);
    assert.equal(result.stats.successCount, 2);
    assert.equal(requests.length, 2);
    for (const [index, request] of requests.entries()) {
      assert.equal(request.body.model, modelId);
      assert.deepEqual(request.body.messages, [{ role: 'user', content: `benchmark-decision-${index}` }]);
      assert.ok(request.signal instanceof AbortSignal);
      assert.equal(request.signal.aborted, false);
    }
    assert.deepEqual(client.getModelStatuses().map(({ activeRequests, queuedRequests }) => ({ activeRequests, queuedRequests })), [
      { activeRequests: 0, queuedRequests: 0 },
    ]);
  });

  await check('active-fetch-abort', async () => {
    let observedSignal;
    let fetchCalls = 0;
    const client = createClient({
      timeout: 1_000,
      maxRetries: 3,
      fetchImpl: (_url, options) => {
        fetchCalls += 1;
        observedSignal = options.signal;
        return new Promise((_resolve, reject) => {
          const abort = () => reject(new DOMException('Aborted', 'AbortError'));
          if (options.signal.aborted) abort();
          else options.signal.addEventListener('abort', abort, { once: true });
        });
      },
    });
    const startedAt = Date.now();
    const result = await runDeadlineScenario(adapterFor(client));
    assert.equal(result.stats.failCount, 1);
    assert.deepEqual(result.stats.errorDistribution, { 'model call timeout after 60000ms': 1 });
    assert.ok(observedSignal.aborted);
    assert.equal(fetchCalls, 1);
    assert.ok(Date.now() - startedAt < 1_000);
    const status = client.getModelStatuses()[0];
    assert.equal(status.activeRequests, 0);
    assert.equal(status.queuedRequests, 0);
    assert.equal(status.totalCalls, 1);
    assert.equal(status.failureCount, 1);
    assert.equal(client.getAuditLog().at(-1).attempts, 1);
  });

  await check('external-abort-no-retry', async () => {
    const controller = new AbortController();
    const reason = new Error('external cancellation');
    let fetchCalls = 0;
    let sleepCalls = 0;
    const client = createClient({
      timeout: 1_000,
      maxRetries: 3,
      sleepImpl: async () => { sleepCalls += 1; },
      fetchImpl: (_url, options) => {
        fetchCalls += 1;
        return new Promise((_resolve, reject) => {
          const abort = () => reject(new DOMException('Aborted', 'AbortError'));
          if (options.signal.aborted) abort();
          else options.signal.addEventListener('abort', abort, { once: true });
          queueMicrotask(() => controller.abort(reason));
        });
      },
    });
    await assert.rejects(client.chat(modelId, [{ role: 'user', content: 'cancel' }], { signal: controller.signal }), (error) => error === reason);
    assert.equal(fetchCalls, 1);
    assert.equal(sleepCalls, 0);
    assert.equal(client.getModelStatuses()[0].activeRequests, 0);
  });

  await check('backoff-abort-no-retry', async () => {
    const controller = new AbortController();
    const reason = new Error('backoff cancellation');
    let fetchCalls = 0;
    let sleepCalls = 0;
    const client = createClient({
      timeout: 1_000,
      maxRetries: 3,
      sleepImpl: async () => {
        sleepCalls += 1;
        queueMicrotask(() => controller.abort(reason));
        await new Promise(() => {});
      },
      fetchImpl: async () => {
        fetchCalls += 1;
        throw new TypeError('offline failure');
      },
    });
    await assert.rejects(client.chat(modelId, [{ role: 'user', content: 'backoff' }], { signal: controller.signal }), (error) => error === reason);
    assert.equal(fetchCalls, 1);
    assert.equal(sleepCalls, 1);
    assert.equal(client.getModelStatuses()[0].activeRequests, 0);
  });

  await check('preaborted-no-work', async () => {
    let fetchCalls = 0;
    const client = createClient({
      maxRetries: 0,
      fetchImpl: async () => {
        fetchCalls += 1;
        return new Response('{}', { status: 200 });
      },
    });
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(client.chat(modelId, [{ role: 'user', content: 'never' }], { signal: controller.signal }), { name: 'AbortError' });
    assert.equal(fetchCalls, 0);
    assert.equal(client.getModelStatuses()[0].totalCalls, 0);
  });

  await check('queued-abort-removes-entry', async () => {
    const signals = [];
    const client = createClient({
      timeout: 1_000,
      maxRetries: 0,
      fetchImpl: (_url, options) => {
        signals.push(options.signal);
        return new Promise((_resolve, reject) => {
          const abort = () => reject(new DOMException('Aborted', 'AbortError'));
          if (options.signal.aborted) abort();
          else options.signal.addEventListener('abort', abort, { once: true });
        });
      },
    }, { maxConcurrency: 1 });
    const firstController = new AbortController();
    const first = client.chat(modelId, [{ role: 'user', content: 'first' }], { signal: firstController.signal });
    const secondController = new AbortController();
    const second = client.chat(modelId, [{ role: 'user', content: 'second' }], { signal: secondController.signal });
    secondController.abort();
    await assert.rejects(second, { name: 'AbortError' });
    assert.equal(signals.length, 1);
    assert.equal(client.getModelStatuses()[0].queuedRequests, 0);
    firstController.abort();
    await assert.rejects(first, { name: 'AbortError' });
    assert.equal(client.getModelStatuses()[0].activeRequests, 0);
  });

  await check('late-completion-cannot-pass', async () => {
    let finish;
    let observedSignal;
    const adapter = {
      id: 'ignores-signal',
      version: '1.0.0',
      call: (_modelId, _messages, _options, signal) => {
        observedSignal = signal;
        return new Promise((resolve) => { finish = resolve; });
      },
    };
    const result = await runDeadlineScenario(adapter);
    assert.equal(result.stats.failCount, 1);
    assert.deepEqual(result.stats.errorDistribution, { 'model call timeout after 60000ms': 1 });
    assert.equal(observedSignal.aborted, true);
    finish(response('late'));
    await new Promise((resolve) => setImmediate(resolve));
  });

  await check('consensus-singleton', async () => {
    const engine = new BenchmarkEngine(path.join(root, 'reports'));
    engine.registerBuiltinScenarios({
      memory,
      cryptoEngine: new CryptoEngine({
        enabled: false,
        masterKey: 'benchmark-placeholder',
        algorithm: 'aes-256-gcm',
        sensitiveFields: [],
        fullFileEncryption: false,
      }),
      models: [{ id: modelId }],
    });
    const scenario = engine.scenarios.get('consensus-single-node-propose');
    assert.ok(scenario);
    scenario.totalRequests = 2;
    scenario.warmupRequests = 0;
    scenario.concurrency = 1;
    scenario.timeout = 2_000;
    const result = await engine.runScenario(scenario);
    assert.equal(result.stats.successCount, 2);
  });

  await check('isolated-memory-and-legacy-feedback', async () => {
    await import('./check-benchmark-evidence-isolation.mjs');
  });
  await check('production-wiring', async () => {
    const source = fs.readFileSync(path.join(repoRoot, 'src/index.ts'), 'utf8');
    assert.match(source, /modelAdapter:\s*\{/);
    assert.match(source, /call:\s*\(modelId:\s*string,\s*messages:\s*ChatMessage\[\],\s*options:\s*ChatOptions\s*=\s*\{\},\s*signal\?:\s*AbortSignal\)/);
    assert.match(source, /llm\.chat\(modelId,\s*messages,\s*\{\s*\.\.\.options,\s*signal\s*\}\)/);
    assert.doesNotMatch(source, /callLLM:\s*\(modelId/);
    assert.match(source, /models:\s*mergedModels\.map\(\(m\)\s*=>\s*\(\{\s*id:\s*m\.id\s*\}\)\)/);
  });
} finally {
  memory?.dispose();
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(JSON.stringify({
  status: failures.length === 0 ? 'PASS' : 'FAIL',
  testCount: 10,
  checks: ['typed-scenario-contract', 'active-fetch-abort', 'external-abort-no-retry', 'backoff-abort-no-retry', 'preaborted-no-work', 'queued-abort-removes-entry', 'late-completion-cannot-pass', 'consensus-singleton', 'isolated-memory-and-legacy-feedback', 'production-wiring'],
  failures,
}, null, 2));
if (failures.length > 0) process.exitCode = 1;
