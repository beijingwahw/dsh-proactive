// 运行：node --import tsx scripts/verify-privacy-egress.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { PrivacyAccountant } from '../src/core/differential-privacy.ts';
import { PrivacyEgress } from '../src/runtime/privacy-egress.ts';
import { ProgressBroadcaster } from '../src/progress-ws.ts';
import { attachDashboard } from '../src/dashboard/index.ts';
import { apply, ToolRegistry } from '../src/index.ts';

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

const accountant = () => new PrivacyAccountant({ epsilon: 3 }, () => 0.25);
const noRaw = (value, ...raw) => {
  const contains = (node, item, ancestors = new WeakSet()) => {
    if (typeof item === 'number') {
      if (typeof node === 'number' && node === item) return true;
    } else if (typeof node === 'string' && node.includes(String(item))) {
      return true;
    }
    if (node === null || typeof node !== 'object' || ancestors.has(node)) return false;
    ancestors.add(node);
    try {
      if (Array.isArray(node)) return node.some((entry) => contains(entry, item, ancestors));
      return Object.entries(node).some(([key, entry]) => key !== '__privacy' && contains(entry, item, ancestors));
    } finally {
      ancestors.delete(node);
    }
  };
  for (const [index, item] of raw.entries()) assert.equal(contains(value, item), false, `raw fixture ${index + 1} leaked`);
};

await test('successful projection perturbs bounded numbers and preserves structural metadata', () => {
  const egress = new PrivacyEgress(accountant());
  const projection = egress.project({ score: 1234567, count: 7654321, id: 'model-a', timestamp: 42 });
  assert.equal(projection.metadata.status, 'released');
  assert.equal(projection.metadata.complete, true);
  assert.notEqual(projection.data.score, 1234567);
  assert.notEqual(projection.data.count, 7654321);
  assert.equal(projection.data.id, 'model-a');
  assert.equal(projection.data.timestamp, 42);
  assert.equal(projection.metadata.fieldsProjected, 2);
  noRaw(projection.data, 1234567, 7654321);
});

await test('external object carries explicit privacy metadata', () => {
  const egress = new PrivacyEgress(accountant());
  const out = egress.external({ score: 1234567 });
  assert.equal(out.__privacy.status, 'released');
  assert.equal(out.__privacy.complete, true);
  assert.deepEqual(out.__privacy.reasons, []);
  noRaw(out, 1234567);
});

await test('exhausted budget redacts all sensitive numeric fields', () => {
  const budget = new PrivacyAccountant({ epsilon: 1e-6 }, () => 0.25);
  const egress = new PrivacyEgress(budget);
  const out = egress.external({ score: 1234567, nested: { amount: 7654321 }, timestamp: 42 });
  assert.equal(out.score, null);
  assert.equal(out.nested.amount, null);
  assert.equal(out.timestamp, 42);
  assert.equal(out.__privacy.status, 'redacted');
  assert.equal(out.__privacy.complete, false);
  assert.ok(out.__privacy.reasons.includes('BUDGET_EXHAUSTED'));
  noRaw(out, 1234567, 7654321);
});

await test('noise failure returns an incomplete projection without raw values', () => {
  const budget = new PrivacyAccountant({ epsilon: 3 }, () => { throw new Error('synthetic rng failure'); });
  const egress = new PrivacyEgress(budget);
  const out = egress.external({ score: 1234567, nested: { amount: 7654321 } });
  assert.equal(out.score, null);
  assert.equal(out.nested.amount, null);
  assert.equal(out.__privacy.status, 'redacted');
  assert.ok(out.__privacy.reasons.includes('NOISE_FAILED'));
  assert.equal(budget.status().epsilonSpent, 0);
  noRaw(out, 1234567, 7654321);
});

await test('field cap redacts the uncovered suffix', () => {
  const egress = new PrivacyEgress(accountant(), { maxFields: 1 });
  const out = egress.external({ first: 111111, second: 222222, third: 333333 });
  assert.notEqual(out.first, 111111);
  assert.equal(out.second, null);
  assert.equal(out.third, null);
  assert.ok(out.__privacy.reasons.includes('FIELD_CAP'));
  noRaw(out, 111111, 222222, 333333);
});

await test('string bounds use UTF-8 bytes and omit overlong content', () => {
  const egress = new PrivacyEgress(accountant(), { maxStringLength: 4 });
  const out = egress.external({ note: '敏感数据内容', safe: 'ok' });
  assert.equal(out.note, null);
  assert.equal(out.safe, 'ok');
  assert.ok(out.__privacy.reasons.includes('STRING_CAP'));
  noRaw(out, '敏感数据内容');
});

await test('credential-like fields are redacted regardless of value type', () => {
  const egress = new PrivacyEgress(accountant());
  const out = egress.external({
    apiKey: 'synthetic-api-value',
    password: 'synthetic-password-value',
    nested: { accessToken: 'synthetic-token-value', masterKey: 'synthetic-master-value' },
    keyVersion: 7,
    keyFingerprint: 'abcdef0123456789',
  });
  assert.equal(out.apiKey, null);
  assert.equal(out.password, null);
  assert.equal(out.nested.accessToken, null);
  assert.equal(out.nested.masterKey, null);
  assert.equal(out.keyVersion, 7);
  assert.equal(out.keyFingerprint, 'abcdef0123456789');
  assert.ok(out.__privacy.reasons.includes('SENSITIVE_FIELD'));
  noRaw(out, 'synthetic-api-value', 'synthetic-password-value', 'synthetic-token-value', 'synthetic-master-value');
});

await test('collection cap omits the tail instead of publishing it raw', () => {
  const egress = new PrivacyEgress(accountant(), { maxCollectionEntries: 2 });
  const projection = egress.project({ values: [111111, 222222, 999999] });
  assert.equal(projection.data.values.length, 2);
  assert.equal(projection.metadata.collectionsTruncated, 1);
  assert.ok(projection.metadata.reasons.includes('COLLECTION_CAP'));
  noRaw(projection.data, 999999);
});

await test('depth cap redacts nodes beyond the configured boundary', () => {
  const egress = new PrivacyEgress(accountant(), { maxDepth: 1 });
  const out = egress.external({ level1: { level2: { score: 1234567 } } });
  assert.equal(out.level1.level2, null);
  assert.ok(out.__privacy.reasons.includes('DEPTH_CAP'));
  noRaw(out, 1234567);
});

await test('cyclic views are redacted and remain JSON serializable', () => {
  const egress = new PrivacyEgress(accountant());
  const view = { score: 1234567 };
  view.self = view;
  const out = egress.external(view);
  assert.equal(out.self, null);
  assert.ok(out.__privacy.reasons.includes('CYCLIC_VIEW'));
  assert.doesNotThrow(() => JSON.stringify(out));
  noRaw(out, 1234567);
});

await test('non-plain objects are withheld without exposing their contents', () => {
  const egress = new PrivacyEgress(accountant());
  const out = egress.external({ createdAt: new Date('2026-01-01T00:00:00.000Z') });
  assert.equal(out.createdAt, null);
  assert.ok(out.__privacy.reasons.includes('NON_PLAIN_OBJECT'));
});

await test('throwing accessors fail closed with an invalid-view marker', () => {
  const egress = new PrivacyEgress(accountant());
  const view = {};
  Object.defineProperty(view, 'score', { enumerable: true, get() { throw new Error('synthetic getter failure'); } });
  const out = egress.external(view);
  assert.equal(out.data, null);
  assert.equal(out.__privacy.status, 'withheld');
  assert.deepEqual(out.__privacy.reasons, ['INVALID_VIEW']);
});

await test('non-finite values never reach serialized output', () => {
  const egress = new PrivacyEgress(accountant());
  const out = egress.external({ score: Number.NaN, amount: Number.POSITIVE_INFINITY });
  assert.equal(out.score, null);
  assert.equal(out.amount, null);
  assert.ok(out.__privacy.reasons.includes('NON_FINITE_VALUE'));
});

await test('prototype-like keys cannot pollute the projected object', () => {
  const egress = new PrivacyEgress(accountant());
  const view = JSON.parse('{"__proto__":{"polluted":true},"score":1234567}');
  const out = egress.project(view).data;
  assert.equal({}.polluted, undefined);
  assert.equal(Object.hasOwn(out, '__proto__'), true);
  assert.equal(out.__proto__.polluted, true);
});

await test('incomplete root arrays become an explicit fail-closed envelope', () => {
  const budget = new PrivacyAccountant({ epsilon: 1e-6 }, () => 0.25);
  const egress = new PrivacyEgress(budget);
  const out = egress.external([1234567, 7654321]);
  assert.equal(Array.isArray(out), false);
  assert.equal(out.__privacy.status, 'redacted');
  assert.deepEqual(out.data, [null, null]);
  noRaw(out, 1234567, 7654321);
});

await test('re-projecting an external view is idempotent and does not double-spend', () => {
  const budget = accountant();
  const egress = new PrivacyEgress(budget);
  const once = egress.external({ score: 1234567 });
  const spent = budget.status().epsilonSpent;
  const twice = egress.external(once);
  assert.strictEqual(twice, once);
  assert.equal(budget.status().epsilonSpent, spent);
});

await test('nested projections merge completeness without reprocessing raw values', () => {
  const budget = new PrivacyAccountant({ epsilon: 1e-6 }, () => 0.25);
  const egress = new PrivacyEgress(budget);
  const nested = egress.external({ score: 1234567 });
  const outer = egress.external({ nested });
  assert.strictEqual(outer.nested, nested);
  assert.equal(outer.__privacy.complete, false);
  assert.ok(outer.__privacy.reasons.includes('BUDGET_EXHAUSTED'));
  noRaw(outer, 1234567);
});

await test('risky short strings are redacted while structural strings remain usable', () => {
  const egress = new PrivacyEgress(accountant());
  const risky = {
    assignment: 'api_key=synthetic-secret-value',
    bearer: 'Bearer syntheticTokenValue123',
    jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzeW50aGV0aWMifQ.signatureValue123',
    pem: '-----BEGIN PRIVATE KEY-----synthetic-----END PRIVATE KEY-----',
    url: 'https://synthetic.example.test/private',
    markdown: '[private](https://synthetic.example.test/private)',
    html: '<script>synthetic()</script>',
    stack: 'TypeError: synthetic failure\n    at synthetic (/private/file.ts:1:1)',
    connection: 'Server=synthetic;Database=private;User Id=u;Password=p',
    windowsPath: 'C:\\Users\\synthetic\\private.txt',
    unixPath: '/home/synthetic/private.txt',
    numericId: '1234567890123456',
    nodeId: 'https://synthetic.example.test/private',
    email: 'synthetic@example.test',
    ip: '192.0.2.10',
  };
  const out = egress.external({
    ...risky,
    type: 'node-complete',
    id: 'node-123',
    fingerprint: 'abcdef0123456789abcdef0123456789',
    hash: '0123456789abcdef0123456789abcdef',
  });
  for (const key of Object.keys(risky)) assert.equal(out[key], null, key);
  assert.equal(out.type, 'node-complete');
  assert.equal(out.id, 'node-123');
  assert.equal(out.fingerprint, 'abcdef0123456789abcdef0123456789');
  assert.equal(out.hash, '0123456789abcdef0123456789abcdef');
  assert.ok(out.__privacy.reasons.includes('SENSITIVE_STRING'));
  for (const value of Object.values(risky)) noRaw(out, value);
});

await test('numeric token metrics stay readable while token credentials are redacted', () => {
  const egress = new PrivacyEgress(accountant());
  const out = egress.external({
    summary: '总 token: 0 | 成功率: 100.0%',
    credentialText: 'token=synthetic-token-value',
  });
  assert.equal(out.summary, '总 token: 0 | 成功率: 100.0%');
  assert.equal(out.credentialText, null);
  assert.ok(out.__privacy.reasons.includes('SENSITIVE_STRING'));
  noRaw(out, 'synthetic-token-value');
});

await test('non-safe bigints are withheld and structural bigint identifiers stay serializable', () => {
  const egress = new PrivacyEgress(accountant());
  const out = egress.external({ amount: 1234567890123456789n, id: 42n, timestamp: 1700000000000n });
  assert.equal(out.amount, null);
  assert.equal(out.id, '42');
  assert.equal(out.timestamp, '1700000000000');
  assert.ok(out.__privacy.reasons.includes('SENSITIVE_BIGINT'));
  noRaw(out, '1234567890123456789');
});

await test('valid cloned projections remain idempotent without spending more budget', () => {
  const budget = accountant();
  const egress = new PrivacyEgress(budget);
  const once = egress.external({ score: 1234567, note: 'safe' });
  const clone = JSON.parse(JSON.stringify(once));
  const spent = budget.status().epsilonSpent;
  const twice = egress.external(clone);
  assert.strictEqual(twice, clone);
  assert.equal(budget.status().epsilonSpent, spent);
  assert.equal(twice.__privacy.binding.version, 1);
});

await test('budget-spending root arrays and scalars carry clone-safe bindings', () => {
  const budget = accountant();
  const egress = new PrivacyEgress(budget);
  const arrayOnce = egress.external([1234567, 7654321]);
  assert.equal(Array.isArray(arrayOnce), false);
  assert.equal(arrayOnce.data.length, 2);
  const arrayClone = JSON.parse(JSON.stringify(arrayOnce));
  const spent = budget.status().epsilonSpent;
  assert.strictEqual(egress.external(arrayClone), arrayClone);
  assert.equal(budget.status().epsilonSpent, spent);

  const scalarOnce = egress.external(1234567);
  assert.equal(scalarOnce.data !== 1234567, true);
  const scalarClone = JSON.parse(JSON.stringify(scalarOnce));
  assert.strictEqual(egress.external(scalarClone), scalarClone);
  noRaw(arrayOnce, 1234567, 7654321);
  noRaw(scalarOnce, 1234567);
});

await test('mutated projected content and metadata fail closed as projection tampering', () => {
  const egress = new PrivacyEgress(accountant());
  const once = egress.external({ score: 1234567, nested: { amount: 7654321 } });
  once.score = 9999999;
  const mutated = egress.external(once);
  assert.equal(mutated.data, null);
  assert.ok(mutated.__privacy.reasons.includes('PROJECTION_TAMPERED'));
  noRaw(mutated, 1234567, 7654321, 9999999);

  const projected = egress.external({ score: 1234567 });
  const clone = JSON.parse(JSON.stringify(projected));
  clone.__privacy.complete = false;
  const forged = egress.external(clone);
  assert.equal(forged.data, null);
  assert.ok(forged.__privacy.reasons.includes('PROJECTION_TAMPERED'));
});

await test('nested projection tampering redacts only the compromised branch', () => {
  const egress = new PrivacyEgress(accountant());
  const nested = egress.external({ score: 1234567 });
  nested.score = 9999999;
  const out = egress.external({ safe: 'ok', nested });
  assert.equal(out.safe, 'ok');
  assert.equal(out.nested, null);
  assert.ok(out.__privacy.reasons.includes('PROJECTION_TAMPERED'));
  noRaw(out, 1234567, 9999999);
});

await test('ProgressBroadcaster projects direct calls before replay and coalescing', () => {
  const budget = accountant();
  const egress = new PrivacyEgress(budget);
  const broadcaster = new ProgressBroadcaster(0, {
    coalesceWindowMs: 1000,
    now: () => 1,
    setTimer: () => 1,
    clearTimer: () => {},
    egress: (value) => egress.external(value),
  });
  broadcaster.broadcast({ type: 'node-complete', timestamp: 1, score: 1234567, detail: 'api_key=synthetic-secret-value' });
  const replayed = broadcaster.replayBuffer[0];
  assert.equal(replayed.seq, 1);
  assert.notEqual(replayed.score, 1234567);
  assert.equal(replayed.detail, null);
  assert.ok(replayed.__privacy.reasons.includes('SENSITIVE_STRING'));
  noRaw(replayed, 1234567, 'synthetic-secret-value');
  broadcaster.stop();
});

await test('ProgressBroadcaster projects operational health counters', async () => {
  const egress = new PrivacyEgress(accountant());
  const broadcaster = new ProgressBroadcaster(0, { egress: (value) => egress.external(value) });
  broadcaster.start();
  try {
    const server = broadcaster.server;
    if (!server.listening) {
      await new Promise((resolve, reject) => {
        server.once('listening', resolve);
        server.once('error', reject);
      });
    }
    const response = await fetch(`http://127.0.0.1:${broadcaster.getPort()}/`);
    const out = await response.json();
    assert.equal(response.status, 200);
    assert.notEqual(out.clients, 0);
    assert.notEqual(out.bufferedEvents, 0);
    assert.notEqual(out.coalescedDropped, 0);
    assert.equal(out.lastSeq, 0);
    assert.equal(out.__privacy.fieldsProjected, 3);
  } finally {
    broadcaster.stop();
  }
});

await test('ProgressBroadcaster projects snapshots after tenant filtering', () => {
  const budget = accountant();
  const egress = new PrivacyEgress(budget);
  const broadcaster = new ProgressBroadcaster(0, { egress: (value) => egress.external(value) });
  broadcaster.setSnapshotProvider(() => ({
    visible: { tenantId: 'tenant-a', score: 1234567, detail: 'Bearer syntheticTokenValue123' },
    hidden: { tenantId: 'tenant-b', score: 7654321 },
  }));
  const frames = [];
  const conn = {
    closed: false,
    socket: { writableLength: 0, write: (frame) => frames.push(frame), destroy: () => {} },
    principal: { principalId: 'p', kind: 'user', tenantIds: ['tenant-a'], capabilities: [], issuedAt: 0, expiresAt: Number.MAX_SAFE_INTEGER },
    tenantId: 'tenant-a',
    topics: null,
  };
  broadcaster.serveSnapshot(conn);
  const frame = frames[0];
  const second = frame[1];
  const length = second < 126 ? second : second === 126 ? frame.readUInt16BE(2) : Number(frame.readBigUInt64BE(2));
  const offset = second < 126 ? 2 : second === 126 ? 4 : 10;
  const event = JSON.parse(frame.subarray(offset, offset + length).toString('utf8'));
  assert.equal(event.type, 'snapshot');
  assert.equal(event.state.visible.tenantId, 'tenant-a');
  assert.equal(event.state.hidden, undefined);
  assert.notEqual(event.state.visible.score, 1234567);
  assert.equal(event.state.visible.detail, null);
  noRaw(event, 1234567, 7654321, 'syntheticTokenValue123');
  broadcaster.stop();
});

await test('Dashboard projects JSON after tenant filtering', () => {
  const budget = accountant();
  const egress = new PrivacyEgress(budget);
  let handler;
  const broadcaster = { setHttpHandler: (next) => { handler = next; } };
  const detach = attachDashboard(
    broadcaster,
    () => [
      { tenantId: 'tenant-a', score: 1234567, detail: 'https://synthetic.example.test/private' },
      { tenantId: 'tenant-b', score: 7654321 },
    ],
    undefined,
    undefined,
    (value) => egress.external(value),
  );
  let body = '';
  let status;
  const res = {
    writeHead(code) { status = code; },
    end(value) { body = value; },
  };
  handler(
    { method: 'GET', url: '/api/model-status' },
    res,
    { principalId: 'p', kind: 'user', tenantIds: ['tenant-a'], capabilities: [], issuedAt: 0, expiresAt: Number.MAX_SAFE_INTEGER },
  );
  const out = JSON.parse(body);
  const rows = out.data ?? out;
  assert.equal(status, 200);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].tenantId, 'tenant-a');
  assert.notEqual(rows[0].score, 1234567);
  assert.equal(rows[0].detail, null);
  assert.ok(out.__privacy.reasons.includes('SENSITIVE_STRING'));
  noRaw(out, 1234567, 7654321, 'synthetic.example.test');
  detach();
});

const compositionConfig = (root) => ({
  enableProgress: false,
  experienceStorePath: path.join(root, 'memory.json'),
  dataDir: path.join(root, 'data'),
  models: [{ id: 'fixture-model', endpoint: 'http://127.0.0.1:1' }],
  llm: { fetchImpl: async () => { throw new Error('Runtime fixture network access is disabled'); } },
  nodeRunner: async () => ({ success: true, output: 'fixture' }),
  sentinel: { watchCodeChanges: false, watchErrors: false, watchPerformance: false, aggregationWindow: 60, signalSources: [] },
  autonomy: { enabled: false },
  encryption: { enabled: false },
  sync: { localNodeId: 'fixture-node', peers: [] },
  consensus: { enabled: false },
  hotReload: { enabled: false },
  tenants: [],
});

await test('composed runtime enables ToolRegistry privacy by default', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-privacy-default-'));
  const ctx = new Context();
  try {
    apply(ctx, compositionConfig(root));
    const tools = ctx.get('schedulerTools');
    const manager = tools.gateway.contexts;
    const admin = manager.issue({
      budget: { tokens: 1000, cost: 100, wallClockMs: 120_000 },
      audience: 'privacy-default',
      purpose: 'privacy-default-admin',
      scope: 'system',
      principal: { kind: 'host-operator', id: 'privacy-admin' },
      capabilities: ['tool:manage', 'tool:invoke:privacy_default_probe'],
    });
    manager.run(admin, () => tools.register({
      name: 'privacy_default_probe',
      description: 'synthetic default privacy probe',
      parameters: {},
      handler: () => ({ score: 1234567, detail: 'api_key=synthetic-secret-value' }),
    }));
    const probe = manager.issue({
      budget: { tokens: 1000, cost: 100, wallClockMs: 120_000 },
      audience: 'privacy-default',
      purpose: 'privacy-default-probe',
      scope: 'system',
      principal: { kind: 'host-operator', id: 'privacy-probe' },
      capabilities: ['tool:invoke:privacy_default_probe'],
    });
    const out = await manager.run(probe, () => tools.invoke('privacy_default_probe'));
    assert.equal(out.__privacy.status, 'redacted');
    assert.notEqual(out.score, 1234567);
    assert.equal(out.detail, null);
    assert.ok(out.__privacy.reasons.includes('SENSITIVE_STRING'));
    noRaw(out, 1234567, 'synthetic-secret-value');
  } finally {
    await ctx.fiber.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

await test('disabling privacy fails before composition side effects', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-privacy-disable-'));
  const dataDir = path.join(root, 'data');
  const ctx = new Context();
  try {
    assert.throws(
      () => apply(ctx, { ...compositionConfig(root), dataDir, autonomy: { enabled: false, privacy: { enabled: false } } }),
      /隐私出口保护不可禁用/,
    );
    assert.equal(fs.existsSync(dataDir), false);
  } finally {
    await ctx.fiber.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

await test('ToolRegistry routes handler results through the same minimization boundary', async () => {
  const budget = new PrivacyAccountant({ epsilon: 1e-6 }, () => 0.25);
  const egress = new PrivacyEgress(budget);
  const registry = new ToolRegistry({ egress: (value) => egress.external(value) });
  registry.register({
    name: 'privacy_probe',
    description: 'synthetic privacy probe',
    parameters: {},
    handler: () => ({ score: 1234567, apiKey: 'synthetic-api-value' }),
  });
  const out = await registry.invoke('privacy_probe');
  assert.equal(out.score, null);
  assert.equal(out.apiKey, null);
  assert.equal(out.__privacy.complete, false);
  noRaw(out, 1234567, 'synthetic-api-value');
});

console.log(JSON.stringify({ suite: 'verify-privacy-egress', passed, failed }));
process.exitCode = failed === 0 ? 0 : 1;
