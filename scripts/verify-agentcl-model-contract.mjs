// node --experimental-strip-types scripts/verify-agentcl-model-contract.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AGENTCL_MODEL_ADAPTER_ID,
  AGENTCL_MODEL_ADAPTER_VERSION,
  createAgentCLModelAdapter,
} from '../benchmarks/agentcl/model-adapter.ts';
import { BenchmarkEngine, CryptoEngine, LongTermMemory } from '../dist/index.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];
const modelId = 'agentcl-contract-model';
const messages = [{ role: 'user', content: 'contract' }];
const response = { content: 'ok', model: modelId, latency: 1, tokensUsed: 2, cost: 0, retries: 0 };
const check = async (name, run) => {
  try {
    await run();
  } catch (error) {
    failures.push(`${name}:${error instanceof Error ? error.message : String(error)}`);
  }
};

await check('stable-credential-free-metadata', async () => {
  const adapter = createAgentCLModelAdapter({ chat: async () => response });
  assert.equal(adapter.id, AGENTCL_MODEL_ADAPTER_ID);
  assert.equal(adapter.version, AGENTCL_MODEL_ADAPTER_VERSION);
  assert.equal(Object.isFrozen(adapter), true);
  assert.deepEqual(Object.keys(adapter).sort(), ['call', 'id', 'version']);
});

await check('typed-forwarding', async () => {
  const controller = new AbortController();
  const conflicting = new AbortController();
  let received;
  const adapter = createAgentCLModelAdapter({
    chat: async (...args) => {
      received = args;
      return response;
    },
  });
  const result = await adapter.call(modelId, messages, { temperature: 0, signal: conflicting.signal }, controller.signal);
  assert.equal(result, response);
  assert.equal(received[0], modelId);
  assert.equal(received[1], messages);
  assert.deepEqual(received[2], { temperature: 0, signal: controller.signal });
});

await check('preaborted-no-host-call', async () => {
  let calls = 0;
  const adapter = createAgentCLModelAdapter({ chat: async () => { calls += 1; return response; } });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(adapter.call(modelId, messages, {}, controller.signal), { name: 'AbortError' });
  assert.equal(calls, 0);
});

await check('missing-model-no-host-call', async () => {
  let calls = 0;
  const adapter = createAgentCLModelAdapter({ chat: async () => { calls += 1; return response; } });
  await assert.rejects(adapter.call('', messages), /modelId is required/);
  assert.equal(calls, 0);
});

await check('deadline-aborts-host', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-agentcl-contract-'));
  let memory;
  try {
    let observedSignal;
    let rejection;
    const adapter = createAgentCLModelAdapter({
      chat: (_modelId, _messages, options) => new Promise((_resolve, reject) => {
        observedSignal = options.signal;
        const abort = () => {
          rejection = new DOMException('Aborted', 'AbortError');
          reject(rejection);
        };
        if (options.signal.aborted) abort();
        else options.signal.addEventListener('abort', abort, { once: true });
      }),
    });
    memory = new LongTermMemory(path.join(root, 'memory.json'));
    const engine = new BenchmarkEngine(path.join(root, 'reports'));
    engine.registerBuiltinScenarios({
      memory,
      cryptoEngine: new CryptoEngine({
        enabled: false,
        masterKey: 'agentcl-placeholder',
        algorithm: 'aes-256-gcm',
        sensitiveFields: [],
        fullFileEncryption: false,
      }),
      modelAdapter: adapter,
      models: [{ id: modelId }],
    });
    const scenario = engine.scenarios.get('strategist-decision');
    assert.ok(scenario);
    scenario.totalRequests = 1;
    scenario.warmupRequests = 0;
    scenario.concurrency = 1;
    scenario.timeout = 1_000;
    const originalSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (callback, delay, ...args) => originalSetTimeout(callback, delay === 60_000 ? 10 : delay, ...args);
    let result;
    try {
      result = await engine.runScenario(scenario);
    } finally {
      globalThis.setTimeout = originalSetTimeout;
    }
    assert.equal(result.stats.failCount, 1);
    assert.deepEqual(result.stats.errorDistribution, { 'model call timeout after 60000ms': 1 });
    assert.equal(observedSignal.aborted, true);
    assert.equal(rejection.name, 'AbortError');
  } finally {
    memory?.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

await check('engine-source-contract', async () => {
  const source = fs.readFileSync(path.join(repoRoot, 'src/benchmark/benchmark-engine.ts'), 'utf8');
  assert.match(source, /export interface ModelAdapter/);
  assert.match(source, /call\(\s*modelId:\s*string,\s*messages:\s*ChatMessage\[\],\s*options\?:\s*ChatOptions,\s*signal\?:\s*AbortSignal/);
  assert.doesNotMatch(source, /callLLM:\s*Function/);
  assert.doesNotMatch(source, /callLLM\(\{\s*task:/);
  assert.match(source, /controller\.abort\(new TimeoutError/);
  assert.match(source, /Promise\.race/);
});

console.log(JSON.stringify({
  status: failures.length === 0 ? 'PASS' : 'FAIL',
  testCount: 6,
  adapterId: AGENTCL_MODEL_ADAPTER_ID,
  adapterVersion: AGENTCL_MODEL_ADAPTER_VERSION,
  failures,
}, null, 2));
if (failures.length > 0) process.exitCode = 1;
