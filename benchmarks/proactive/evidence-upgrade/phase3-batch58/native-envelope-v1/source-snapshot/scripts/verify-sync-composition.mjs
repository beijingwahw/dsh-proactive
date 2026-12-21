import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { Context } from '@deepseek-ai/cordis';
import {
  DistributedSync,
  LongTermMemory,
  ProgressBroadcaster,
  Reflector,
  ReflectionEngine,
  buildPatternFingerprint,
} from '../dist/index.mjs';

const plugin = await import(pathToFileURL(path.resolve('dist/index.mjs')).href);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-verify-sync-composition-'));
const secret = crypto.randomBytes(32).toString('base64url');
const hostTools = new Map();
let ctx;
let passed = 0;
let failed = 0;
function ok(condition, label) {
  if (condition) {
    passed += 1;
    console.log(`  ✓ ${label}`);
  } else {
    failed += 1;
    console.error(`  ✗ ${label}`);
  }
}
function section(title) {
  console.log(`\n■ ${title}`);
}
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makePattern(fingerprint, summary) {
  return {
    fingerprint,
    taskSummary: summary,
    frequency: 1,
    firstSeenAt: 1000,
    lastSeenAt: 1000,
    successfulPlans: [],
    failureRecords: [],
    confidence: 0.8,
    avgExecutionTime: 10,
    avgQualityScore: 0.9,
  };
}

try {
  section('① 真实 Cordis 组合与认证入口');
  ctx = new Context();
  ctx.provide('tools', {
    register(definition) {
      hostTools.set(definition.name, definition);
      return () => hostTools.delete(definition.name);
    },
    list: () => [...hostTools.keys()],
  });
  plugin.apply(ctx, {
    enableProgress: true,
    progressPort: 0,
    ingress: { secret, bindHost: '127.0.0.1', httpCapability: 'progress:read' },
    experienceStorePath: path.join(root, 'memory.json'),
    dataDir: path.join(root, 'data'),
    models: [{ id: 'fixture-model', endpoint: 'http://127.0.0.1:1' }],
    llm: { fetchImpl: async () => { throw new Error('Runtime fixture network access is disabled'); } },
    nodeRunner: async () => ({ success: true, output: 'fixture' }),
    sentinel: { watchCodeChanges: false, watchErrors: false, watchPerformance: false, aggregationWindow: 60, signalSources: [] },
    autonomy: { enabled: false },
    encryption: { enabled: false },
    sync: {
      localNodeId: 'node-local',
      tenantId: 'tenant-a',
      peers: [{ nodeId: 'remote-a', name: 'remote-a', protocol: 'http-poll', endpoint: 'http://127.0.0.1:1' }],
    },
    consensus: { enabled: false },
    hotReload: { enabled: false },
    tenants: [],
  });
  const scheduler = ctx.get('scheduler');
  const broadcaster = scheduler.broadcaster;
  ok(scheduler.sync.getStatus().localNodeId === 'node-local', 'scheduler.sync 是真实组合服务');
  ok(scheduler.sync.getStatus().tenantId === 'tenant-a' && scheduler.sync.getStatus().protocolVersion === 1, '组合状态携带协议 v1 与租户');
  let port = broadcaster.getPort();
  for (let attempt = 0; port === null && attempt < 100; attempt += 1) {
    await delay(10);
    port = broadcaster.getPort();
  }
  ok(typeof port === 'number' && port > 0, `Progress 监听器已在端口 ${port} 启动`);
  const base = `http://127.0.0.1:${port}`;
  const tokenMinter = new ProgressBroadcaster(0, { security: { secret, bindHost: '127.0.0.1' } });
  const mint = (principalId, kind, tenantIds, capabilities) => tokenMinter.mintToken({
    principalId,
    kind,
    tenantIds,
    capabilities,
    ttlMs: 60_000,
  });
  const hostRead = mint('host-read', 'host', ['tenant-a'], ['progress:read', 'sync:read']);
  const hostNoSync = mint('host-no-sync', 'host', ['tenant-a'], ['progress:read']);
  const hostAdmin = mint('host-admin', 'host', ['tenant-a'], ['progress:read', 'sync:read', 'sync:write', 'sync:admin']);
  const wrongTenant = mint('host-other', 'host', ['tenant-b'], ['progress:read', 'sync:read', 'sync:write', 'sync:admin']);
  const peerA = mint('remote-a', 'peer', ['tenant-a'], ['progress:read', 'sync:read', 'sync:write']);
  const peerOther = mint('remote-other', 'peer', ['tenant-a'], ['progress:read', 'sync:read', 'sync:write']);

  async function request(route, { token, method = 'GET', body } = {}) {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      json = { raw: text };
    }
    return { status: response.status, body: json };
  }

  const noCredential = await request('/sync/status');
  ok(noCredential.status === 401 && noCredential.body.error === 'MISSING_CREDENTIAL', '缺少凭据返回稳定 401');
  const tenantDenied = await request('/sync/status', { token: wrongTenant });
  ok(tenantDenied.status === 403 && tenantDenied.body.error === 'TENANT_FORBIDDEN', '跨租户状态读取被拒绝');
  const capabilityDenied = await request('/sync/status', { token: hostNoSync });
  ok(capabilityDenied.status === 403 && capabilityDenied.body.error === 'CAPABILITY_MISSING', '缺少 sync:read 被拒绝');
  const status = await request('/sync/status', { token: hostRead });
  ok(status.status === 200 && status.body.nodeId === 'node-local' && status.body.tenantId === 'tenant-a', '认证状态路由经 Dashboard fallback 到达同步引擎');

  section('② pull/push/ack 端到端与负向边界');
  const pullNone = await request('/sync/pull?peerId=remote-a', { token: peerA });
  ok(pullNone.status === 200 && pullNone.body.ok && pullNone.body.batch === null, '已注册对等体可拉取空增量');
  const unknownPull = await request('/sync/pull?peerId=unknown', { token: peerOther });
  ok(unknownPull.status === 403 && unknownPull.body.error === 'CAPABILITY_MISSING', '未知对等体拉取被拒绝');
  const identityPull = await request('/sync/pull?peerId=remote-a', { token: peerOther });
  ok(identityPull.status === 403 && identityPull.body.error === 'CAPABILITY_MISSING', '对等体身份与 peerId 不匹配被拒绝');
  const hostPull = await request('/sync/pull?peerId=remote-a', { token: hostRead });
  ok(hostPull.status === 403 && hostPull.body.error === 'CAPABILITY_MISSING', '宿主拉取必须额外持有 sync:admin');

  const remoteMemory = new LongTermMemory(path.join(root, 'remote-memory.json'));
  const remote = new DistributedSync('remote-a', remoteMemory, path.join(root, 'remote-sync.json'), null, 'tenant-a');
  const fingerprint = 'code::remote, pattern';
  remote.recordChange('pattern-created', fingerprint, makePattern(fingerprint, 'remote pattern'));
  const batch = remote.createBatch('node-local');
  ok(batch !== null && batch.protocolVersion === 1 && batch.tenantId === 'tenant-a', '远端创建协议/租户绑定批次');

  const tampered = structuredClone(batch);
  tampered.changes[0].payload.taskSummary = 'tampered';
  const tamperedPush = await request('/sync/push', { token: peerA, method: 'POST', body: tampered });
  ok(tamperedPush.status === 400 && tamperedPush.body.error === 'SYNC_CONTRACT_INVALID', '篡改推送载荷在 HTTP 边界被拒绝');
  const wrongIdentityPush = await request('/sync/push', { token: peerOther, method: 'POST', body: batch });
  ok(wrongIdentityPush.status === 403 && wrongIdentityPush.body.error === 'CAPABILITY_MISSING', '推送凭据主体必须等于批次来源');

  const pushed = await request('/sync/push', { token: peerA, method: 'POST', body: batch });
  const persisted = scheduler.memory.getAllTaskPatterns().find((pattern) => pattern.fingerprint === fingerprint);
  ok(pushed.status === 200 && pushed.body.applied === 1 && pushed.body.errors.length === 0, '合法推送返回持久应用后的正确认');
  ok(persisted?.taskSummary === 'remote pattern', '推送载荷完整落入真实 LongTermMemory');
  const duplicate = await request('/sync/push', { token: peerA, method: 'POST', body: batch });
  ok(duplicate.status === 200 && duplicate.body.applied === 0, '重复 HTTP 推送幂等跳过');

  const ack = await request('/sync/ack', {
    token: peerA,
    method: 'POST',
    body: { peerId: 'remote-a', clock: batch.logicalClock, protocolVersion: 1, tenantId: 'tenant-a' },
  });
  ok(ack.status === 200 && ack.body.ok && scheduler.sync.getStatus().peerClocks['remote-a'] === batch.logicalClock, '合法回执持久记录对端时钟');
  const badAck = await request('/sync/ack', {
    token: peerA,
    method: 'POST',
    body: { peerId: 'remote-a', clock: batch.logicalClock, protocolVersion: 2, tenantId: 'tenant-a' },
  });
  ok(badAck.status === 400 && badAck.body.error === 'SYNC_CONTRACT_INVALID', '回执协议版本不匹配被拒绝');
  const crossTenantAck = await request('/sync/ack', {
    token: peerA,
    method: 'POST',
    body: { peerId: 'remote-a', clock: batch.logicalClock, protocolVersion: 1, tenantId: 'tenant-b' },
  });
  ok(crossTenantAck.status === 400 && crossTenantAck.body.error === 'SYNC_CONTRACT_INVALID', '回执租户不匹配被拒绝');
  remote.stop();
  remoteMemory.dispose();

  section('③ Reflector 同步载荷与持久模式逐位一致');
  for (const success of [true, false]) {
    const memory = new LongTermMemory(path.join(root, `reflect-${success}.json`));
    const events = [];
    const reflector = new Reflector({
      memory,
      reflection: new ReflectionEngine(),
      config: { enableProgress: false, autoDistillThreshold: 0 },
      onMemoryChange: (type, eventFingerprint, payload) => events.push({ type, fingerprint: eventFingerprint, payload }),
    });
    const taskType = success ? 'code' : 'analysis';
    const plan = {
      objective: `reflect ${success}`,
      nodes: [{ id: 'node-1', description: 'reflect target', type: taskType, dependsOn: [] }],
      parallelismStrategy: 'layered',
      source: 'fallback',
    };
    reflector.reflectOnOutcome({
      signal: { id: `signal-${success}`, type: taskType, description: 'exact persisted pattern', payload: {}, receivedAt: Date.now(), source: 'verify', occurrences: 1 },
      plan,
      result: {
        planId: `plan-${success}`,
        success,
        nodeResults: [{ nodeId: 'node-1', modelId: 'model-a', success, output: 'ok', quality: success ? 0.9 : 0.2, latency: 10, attempts: 1, error: success ? undefined : 'failed', tokensUsed: 10 }],
        totalTime: 10,
        successCount: success ? 1 : 0,
        totalTokens: 10,
        avgQuality: success ? 0.9 : 0.2,
      },
    });
    const expectedFingerprint = buildPatternFingerprint(taskType, 0.2, [taskType]);
    const expected = memory.getAllTaskPatterns().find((pattern) => pattern.fingerprint === expectedFingerprint);
    const event = events.find((candidate) => candidate.fingerprint === expectedFingerprint);
    ok(expected !== undefined && event !== undefined, `${success ? '成功' : '失败'}沉淀发出 canonical fingerprint 事件`);
    ok(event?.type === 'pattern-updated' && JSON.stringify(event.payload) === JSON.stringify(expected), `${success ? '成功' : '失败'}事件携带完整持久模式而非轻量描述`);
    ok(event?.payload !== expected, `${success ? '成功' : '失败'}事件载荷是克隆副本，不泄漏活引用`);
    memory.dispose();
  }
} catch (error) {
  failed += 1;
  console.error(`  ✗ 组合验收异常：${error instanceof Error ? error.message : String(error)}`);
} finally {
  if (ctx) await ctx.fiber.dispose();
  fs.rmSync(root, { recursive: true, force: true });
}

console.log('\n──────────────────────────────────────────────────────────');
if (failed === 0) {
  console.log(`✓ 同步组合验收通过（${passed} 项断言）`);
} else {
  console.error(`✗ ${failed} 项失败（${passed} 项通过）`);
  process.exit(1);
}
