/**
 * verify-progress-auth.mjs — WP03-02 Progress HTTP/WS 真实入口负矩阵
 * 运行：npm run build && node scripts/verify-progress-auth.mjs
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Context } from '@deepseek-ai/cordis';
import { ProgressBroadcaster } from '../dist/index.mjs';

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
function deniedConstruction(fn, label) {
  try {
    fn();
    ok(false, label);
  } catch {
    ok(true, label);
  }
}
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(condition, timeoutMs = 3000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (condition()) return true;
    await delay(10);
  }
  return condition();
}

function encodeFrame(payload, opcode = 0x1, masked = false) {
  const body = Buffer.from(payload);
  const mask = masked ? crypto.randomBytes(4) : null;
  let header;
  if (body.length < 126) header = Buffer.from([(masked ? 0x80 : 0) | opcode, (masked ? 0x80 : 0) | body.length]);
  else if (body.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = (masked ? 0x80 : 0) | opcode;
    header[1] = (masked ? 0x80 : 0) | 126;
    header.writeUInt16BE(body.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = (masked ? 0x80 : 0) | opcode;
    header[1] = (masked ? 0x80 : 0) | 127;
    header.writeBigUInt64BE(BigInt(body.length), 2);
  }
  if (!mask) return Buffer.concat([header, body]);
  const maskedBody = Buffer.from(body);
  for (let i = 0; i < maskedBody.length; i += 1) maskedBody[i] ^= mask[i & 3];
  return Buffer.concat([header, mask, maskedBody]);
}

class WsClient {
  constructor(socket, initial = Buffer.alloc(0)) {
    this.socket = socket;
    this.buffer = initial;
    this.messages = [];
    this.waiters = [];
    this.closed = false;
    socket.on('data', (chunk) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.parse();
    });
    socket.on('close', () => {
      this.closed = true;
      for (const waiter of this.waiters.splice(0)) waiter.reject(new Error('WS_CLOSED'));
    });
    socket.on('error', () => {});
    this.parse();
  }

  parse() {
    while (this.buffer.length >= 2) {
      const opcode = this.buffer[0] & 0x0f;
      const masked = (this.buffer[1] & 0x80) !== 0;
      let length = this.buffer[1] & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (this.buffer.length < 4) return;
        length = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (this.buffer.length < 10) return;
        const value = this.buffer.readBigUInt64BE(2);
        if (value > BigInt(Number.MAX_SAFE_INTEGER)) return this.socket.destroy();
        length = Number(value);
        offset = 10;
      }
      const maskSize = masked ? 4 : 0;
      if (this.buffer.length < offset + maskSize + length) return;
      let payload = this.buffer.subarray(offset + maskSize, offset + maskSize + length);
      if (masked) {
        const mask = this.buffer.subarray(offset, offset + 4);
        payload = Buffer.from(payload);
        for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i & 3];
      }
      this.buffer = this.buffer.subarray(offset + maskSize + length);
      if (opcode === 0x9) {
        this.socket.write(encodeFrame(payload, 0xa));
      } else if (opcode === 0x8) {
        this.socket.write(encodeFrame(Buffer.alloc(0), 0x8));
        this.socket.end();
      } else if (opcode === 0x1) {
        let message;
        try { message = JSON.parse(payload.toString('utf8')); } catch { continue; }
        const index = this.waiters.findIndex((waiter) => waiter.predicate(message));
        if (index >= 0) {
          const [waiter] = this.waiters.splice(index, 1);
          clearTimeout(waiter.timer);
          waiter.resolve(message);
        } else {
          this.messages.push(message);
        }
      }
    }
  }

  next(predicate, timeoutMs = 2000) {
    const index = this.messages.findIndex(predicate);
    if (index >= 0) return Promise.resolve(this.messages.splice(index, 1)[0]);
    if (this.closed) return Promise.reject(new Error('WS_CLOSED'));
    return new Promise((resolve, reject) => {
      const waiter = { predicate, resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        const position = this.waiters.indexOf(waiter);
        if (position >= 0) this.waiters.splice(position, 1);
        reject(new Error('WS_MESSAGE_TIMEOUT'));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  send(message) {
    this.socket.write(encodeFrame(JSON.stringify(message), 0x1, true));
  }

  close() {
    if (this.closed) return;
    this.socket.write(encodeFrame(Buffer.alloc(0), 0x8, true));
    this.socket.destroy();
  }
}

function connectWs(port, options = {}) {
  const key = options.invalidKey ? 'invalid' : crypto.randomBytes(16).toString('base64');
  const headers = [
    `GET ${options.path ?? '/'} HTTP/1.1`,
    `Host: 127.0.0.1:${port}`,
    'Connection: Upgrade',
    'Upgrade: websocket',
    `Sec-WebSocket-Key: ${key}`,
    `Sec-WebSocket-Version: ${options.version ?? '13'}`,
  ];
  if (options.origin !== null) headers.push(`Origin: ${options.origin ?? `http://127.0.0.1:${port}`}`);
  if (options.token) headers.push(`Authorization: Bearer ${options.token}`);
  if (options.cookie) headers.push(`Cookie: ${options.cookie}`);
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    let buffer = Buffer.alloc(0);
    let settled = false;
    const timer = setTimeout(() => {
      socket.destroy();
      if (!settled) reject(new Error('WS_HANDSHAKE_TIMEOUT'));
    }, 3000);
    const fail = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      reject(error);
    };
    socket.once('error', fail);
    socket.once('connect', () => socket.write(`${headers.join('\r\n')}\r\n\r\n`));
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const boundary = buffer.indexOf('\r\n\r\n');
      if (boundary < 0) return;
      const head = buffer.subarray(0, boundary).toString('latin1');
      const status = Number(/^HTTP\/1\.1 (\d+)/.exec(head)?.[1] ?? 0);
      const rest = buffer.subarray(boundary + 4);
      settled = true;
      clearTimeout(timer);
      if (status === 101) resolve({ status, client: new WsClient(socket, rest), socket });
      else {
        socket.destroy();
        resolve({ status, head, body: rest.toString('utf8'), socket });
      }
    });
  });
}

const SECRET = '0123456789abcdef0123456789abcdef';
const TENANT_A_MARKER = 'PROGRESS_TENANT_A_ONLY_41d2';
const TENANT_B_MARKER = 'PROGRESS_TENANT_B_ONLY_91ac';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-wp03-progress-'));
let clock = 1_800_000_000_000;
const broadcaster = new ProgressBroadcaster(0, {
  security: { secret: SECRET, bindHost: '127.0.0.1', maxConcurrent: 64, requestTimeoutMs: 5000 },
  now: () => clock,
  replayBufferSize: 50,
});
const clients = [];
let unmount = () => {};

function token(input = {}) {
  return broadcaster.mintToken({
    principalId: input.principalId ?? 'host-progress',
    kind: 'host',
    tenantIds: input.tenantIds ?? ['tenant-a'],
    capabilities: input.capabilities ?? ['progress:read', 'progress:replay', 'progress:snapshot'],
    topics: input.topics,
    ttlMs: input.ttlMs ?? 60_000,
  });
}

try {
  section('① 构造期 fail-closed 与短期可信凭据');
  deniedConstruction(() => new ProgressBroadcaster(0, { security: { secret: 'short' } }), '弱密钥在监听前拒绝');
  deniedConstruction(() => new ProgressBroadcaster(0, { security: { secret: SECRET, bindHost: '0.0.0.0' } }), '远程监听未显式 opt-in 时拒绝');
  deniedConstruction(() => new ProgressBroadcaster(0, { security: { secret: SECRET, maxConcurrent: NaN } }), 'NaN 并发上限拒绝');
  deniedConstruction(() => new ProgressBroadcaster(0, { security: { secret: SECRET, requestTimeoutMs: Infinity } }), '无限超时拒绝');
  deniedConstruction(() => broadcaster.mintToken({ principalId: 'long', kind: 'host', ttlMs: 600_001 }), 'Progress 铸造超过 5 分钟的凭据拒绝');

  section('② 组合根：缺失/弱密钥与非环回暴露在副作用前拒绝');
  const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
  const plugin = await import(pathToFileURL(path.join(repoRoot, 'dist/index.mjs')).href);
  const previousSecret = process.env.DSH_INGRESS_SECRET;
  delete process.env.DSH_INGRESS_SECRET;
  try {
    const cases = [
      [{ enableProgress: true }, '缺少入口密钥'],
      [{ enableProgress: true, ingress: { secret: 'short' } }, '弱入口密钥'],
      [{ enableProgress: true, ingress: { secret: SECRET, bindHost: '0.0.0.0' } }, '未授权远程监听'],
      [{ enableProgress: false, sentinel: { signalSources: [{ type: 'webhook', port: 0, signalType: 'probe' }] } }, 'Webhook 缺少密钥'],
    ];
    for (const [config, label] of cases) {
      const dataDir = path.join(root, `side-effect-${passed}-${failed}`);
      const ctx = new Context();
      let message = '';
      try {
        plugin.apply(ctx, { ...config, dataDir, experienceStorePath: path.join(root, 'memory.json') });
      } catch (error) {
        message = String(error?.message ?? '');
      } finally {
        await ctx.fiber.dispose();
      }
      ok(message.length > 0 && !fs.existsSync(dataDir), `${label}在文件/监听副作用前失败`);
    }
  } finally {
    if (previousSecret === undefined) delete process.env.DSH_INGRESS_SECRET;
    else process.env.DSH_INGRESS_SECRET = previousSecret;
  }

  section('③ HTTP 认证、Origin、Cookie 与稳定诊断');
  broadcaster.setHttpHandler((req, res, principal) => {
    if (req.url === '/api/whoami') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ principalId: principal?.principalId ?? null, tenantId: principal?.tenantIds[0] ?? null }));
      return true;
    }
    return false;
  });
  broadcaster.start();
  ok(await waitFor(() => broadcaster.getPort() !== null), 'Progress 在环回临时端口启动');
  const port = broadcaster.getPort();
  const base = `http://127.0.0.1:${port}`;
  const origin = `http://127.0.0.1:${port}`;
  const readToken = token();
  const health = await fetch(`${base}/health`);
  ok(health.status === 200 && Object.keys(await health.json()).sort().join(',') === 'service,status', '环回健康检查仅暴露最小服务状态');
  const healthQuery = await fetch(`${base}/health?token=${encodeURIComponent(readToken)}`);
  ok(healthQuery.status === 401 && (await healthQuery.json()).error === 'MALFORMED_CREDENTIAL', '健康检查 URL 凭据同样拒绝');
  const noAuth = await fetch(`${base}/api/whoami`);
  ok(noAuth.status === 401 && (await noAuth.json()).error === 'MISSING_CREDENTIAL', 'HTTP 缺失凭据拒绝');
  const evilOrigin = await fetch(`${base}/api/whoami`, { headers: { Authorization: `Bearer ${readToken}`, Origin: 'https://evil.example' } });
  ok(evilOrigin.status === 403 && (await evilOrigin.json()).error === 'ORIGIN_DENIED', 'HTTP 跨源 Origin 在处理器前拒绝');
  const queryAuth = await fetch(`${base}/api/whoami?token=${encodeURIComponent(readToken)}`, { headers: { Authorization: `Bearer ${readToken}` } });
  ok(queryAuth.status === 401 && !(await queryAuth.text()).includes(readToken), 'URL 凭据拒绝且不回显 token');
  const whoami = await fetch(`${base}/api/whoami`, { headers: { Authorization: `Bearer ${readToken}` } });
  ok(whoami.status === 200 && (await whoami.json()).principalId === 'host-progress', '可信 Bearer 到达处理器');
  const noSessionOrigin = await fetch(`${base}/auth/session`, { method: 'POST', headers: { Authorization: `Bearer ${readToken}` } });
  ok(noSessionOrigin.status === 403, '会话铸造强制要求 Origin');
  const session = await fetch(`${base}/auth/session`, { method: 'POST', headers: { Authorization: `Bearer ${readToken}`, Origin: origin } });
  const setCookie = session.headers.getSetCookie()[0] ?? '';
  const cookie = setCookie.split(';')[0];
  ok(session.status === 204 && /HttpOnly/i.test(setCookie) && /SameSite=Strict/i.test(setCookie) && /Max-Age=[1-9]\d{0,2}/i.test(setCookie), '会话 Cookie 为 HttpOnly/SameSite=Strict/短 Max-Age');
  const cookieWhoami = await fetch(`${base}/api/whoami`, { headers: { Cookie: cookie } });
  ok(cookieWhoami.status === 200 && (await cookieWhoami.json()).principalId === 'host-progress', 'Cookie 认证复用到 Dashboard API');
  const logout = await fetch(`${base}/auth/logout`, { method: 'POST', headers: { Cookie: cookie, Origin: origin } });
  ok(logout.status === 204 && /Max-Age=0/i.test(logout.headers.getSetCookie()[0] ?? ''), '登出清除 HttpOnly 会话 Cookie');

  section('④ WebSocket 101 前负矩阵');
  const beforeDenied = broadcaster.getClientCount();
  const wsCases = [
    [{ origin: null, token: readToken }, 403, '缺失 Origin'],
    [{ origin: 'https://evil.example', token: readToken }, 403, '跨源 Origin'],
    [{ token: undefined }, 401, '缺失 Bearer'],
    [{ token: readToken, path: '/?tenant=tenant-b' }, 403, '跨租户选择'],
    [{ token: token({ tenantIds: ['tenant-a', 'tenant-b'] }), path: '/' }, 400, '多租户主体未选择租户'],
    [{ token: token({ capabilities: ['progress:topic:plan-a'] }), path: '/?topics=plan-b' }, 403, '未授权话题'],
    [{ token: token({ capabilities: ['progress:read'] }), path: '/?offset=1' }, 403, '无回放能力'],
    [{ token: token({ capabilities: ['progress:read'] }), path: '/?snapshot=1' }, 403, '无快照能力'],
    [{ token: readToken, path: '/?tenant=tenant-a&tenant=tenant-b' }, 401, '重复租户参数'],
    [{ token: readToken, path: '/?topics=plan-a&topics=plan-b' }, 401, '重复话题参数'],
    [{ token: readToken, version: '12' }, 401, '非法 WebSocket 版本'],
    [{ token: readToken, invalidKey: true }, 401, '非法 WebSocket Key'],
  ];
  for (const [options, expected, label] of wsCases) {
    const result = await connectWs(port, options);
    ok(result.status === expected && result.status !== 101, `${label}在 101 前拒绝（${result.status}）`);
  }
  ok(broadcaster.getClientCount() === beforeDenied, '全部被拒握手未建立连接');

  section('⑤ 合法 Cookie WS、话题升级与连接过期');
  const topicToken = token({ capabilities: [], topics: ['plan-a'] });
  const topicUpgrade = await connectWs(port, { path: '/?tenant=tenant-a&topics=plan-a', cookie: `dsh_ingress=${topicToken}` });
  ok(topicUpgrade.status === 101, 'topics 授权主体可经 Cookie 完成 101');
  if (topicUpgrade.status === 101) clients.push(topicUpgrade.client);
  const topicClient = topicUpgrade.client;
  await topicClient.next((message) => message.type === 'connected');
  topicClient.send({ type: 'subscribe', topics: ['*'] });
  const escalation = await topicClient.next((message) => message.type === 'error');
  ok(escalation.code === 'CAPABILITY_MISSING', '入站 subscribe 不能从 plan-a 升级为通配');
  broadcaster.broadcast({ type: 'plan-b-probe', topic: 'plan-b', timestamp: clock });
  broadcaster.broadcast({ type: 'plan-a-probe', topic: 'plan-a', timestamp: clock });
  const planA = await topicClient.next((message) => message.type === 'plan-a-probe');
  ok(planA.topic === 'plan-a', '授权话题实时事件可达');
  await delay(80);
  ok(!topicClient.messages.some((message) => message.type === 'plan-b-probe'), '未授权话题事件不可达');
  const expiringToken = token({ principalId: 'expiring', ttlMs: 1000 });
  const expiring = await connectWs(port, { path: '/?tenant=tenant-a', token: expiringToken });
  ok(expiring.status === 101, '短期凭据在有效期内可连接');
  if (expiring.status === 101) clients.push(expiring.client);
  await expiring.client.next((message) => message.type === 'connected');
  clock += 2000;
  broadcaster.broadcast({ type: 'after-expiry', timestamp: clock });
  const expiredClosed = await waitFor(() => broadcaster.getClientCount() === 1 && expiring.client.closed);
  ok(expiredClosed, `凭据过期后连接在下一次投递时撤销（clients=${broadcaster.getClientCount()}, closed=${expiring.client.closed}）`);

  section('⑥ 快照、回放与嵌套租户逐连接投影');
  broadcaster.setSnapshotProvider(() => ({
    tenantId: 'tenant-a',
    rows: [
      { tenantId: 'tenant-a', value: TENANT_A_MARKER },
      { tenantId: 'tenant-b', value: TENANT_B_MARKER },
    ],
  }));
  broadcaster.broadcast({
    type: 'tenant-probe',
    timestamp: clock,
    payload: {
      items: [
        { tenantId: 'tenant-a', value: TENANT_A_MARKER },
        { tenantId: 'tenant-b', value: TENANT_B_MARKER },
      ],
      foreign: { tenant_id: 'tenant-b', value: TENANT_B_MARKER },
    },
  });
  const clientA = await connectWs(port, { path: '/?tenant=tenant-a', token: token({ principalId: 'tenant-a-client' }) });
  const clientB = await connectWs(port, { path: '/?tenant=tenant-b', token: token({ principalId: 'tenant-b-client', tenantIds: ['tenant-b'] }) });
  ok(clientA.status === 101 && clientB.status === 101, '两个受限租户均建立独立连接');
  if (clientA.status === 101) clients.push(clientA.client);
  if (clientB.status === 101) clients.push(clientB.client);
  const eventA = await clientA.client.next((message) => message.type === 'tenant-probe');
  const eventB = await clientB.client.next((message) => message.type === 'tenant-probe');
  const eventAText = JSON.stringify(eventA);
  const eventBText = JSON.stringify(eventB);
  ok(eventAText.includes(TENANT_A_MARKER) && !eventAText.includes(TENANT_B_MARKER), 'tenant-a 实时事件剔除嵌套 tenant-b 数据');
  ok(eventBText.includes(TENANT_B_MARKER) && !eventBText.includes(TENANT_A_MARKER), 'tenant-b 实时事件剔除嵌套 tenant-a 数据');
  clientA.client.send({ type: 'replay', fromSeq: 1 });
  const replayA = await clientA.client.next((message) => message.type === 'tenant-probe');
  ok(JSON.stringify(replayA).includes(TENANT_A_MARKER) && !JSON.stringify(replayA).includes(TENANT_B_MARKER), '回放路径同样逐连接投影');
  const snapshotClient = await connectWs(port, { path: '/?tenant=tenant-a&snapshot=1', token: token({ principalId: 'snapshot-client' }) });
  ok(snapshotClient.status === 101, '具备快照能力的主体完成 101');
  if (snapshotClient.status === 101) clients.push(snapshotClient.client);
  const snapshot = await snapshotClient.client.next((message) => message.type === 'snapshot');
  const snapshotText = JSON.stringify(snapshot);
  ok(snapshotText.includes(TENANT_A_MARKER) && !snapshotText.includes(TENANT_B_MARKER), '快照递归投影跨租户行');
  const legacy = new ProgressBroadcaster(0);
  legacy.start();
  ok(await waitFor(() => legacy.getPort() !== null), '未配置 security 的独立嵌入模式仍可启动');
  legacy.stop();
} catch (error) {
  failed += 1;
  console.error(`  ✗ 未捕获异常：${error?.name ?? 'Error'}: ${String(error?.message ?? error).replaceAll(SECRET, '[redacted]').replace(/dsh1\.[A-Za-z0-9._~+/=-]+/g, '[redacted-token]')}`);
} finally {
  for (const client of clients) client.close();
  unmount();
  broadcaster.stop();
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(`\nWP03-PROGRESS-AUTH RESULT ${failed === 0 ? 'PASS' : 'FAIL'} — assertions ${passed + failed}, passed ${passed}, failed ${failed}`);
process.exitCode = failed === 0 ? 0 : 1;
