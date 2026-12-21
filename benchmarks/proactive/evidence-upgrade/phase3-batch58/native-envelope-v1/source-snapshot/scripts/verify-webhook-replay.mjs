/**
 * verify-webhook-replay.mjs — WP03-02 Webhook 真实入口、签名、重放与资源边界验收
 * 运行：npm run build && node scripts/verify-webhook-replay.mjs
 */

import crypto from 'node:crypto';
import http from 'node:http';
import { Sentinel } from '../dist/index.mjs';
import { mintIngressToken } from '../src/security/ingress-auth.ts';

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
async function waitFor(condition, timeoutMs = 3000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (condition()) return true;
    await delay(10);
  }
  return condition();
}
function makeSentinel({ secret, clock, limits = {}, shared = false } = {}) {
  return new Sentinel({
    watchCodeChanges: false,
    watchErrors: false,
    watchPerformance: false,
    aggregationWindow: 60,
    maxBatchSize: 1000,
    clock,
    ...(shared ? { ingress: { secret } } : {}),
    signalSources: [{
      type: 'webhook',
      port: 0,
      signalType: 'webhook-test',
      security: { secret: shared ? undefined : secret, capability: 'sentinel:ingest', ...limits },
    }],
  }, () => {});
}
function deniedStart(options, label) {
  const sentinel = makeSentinel(options);
  try {
    sentinel.start();
    ok(false, label);
  } catch {
    const status = sentinel.getStatus();
    ok(!status.running && status.sources.length === 0 && status.totalIngested === 0, label);
  } finally {
    sentinel.stop();
  }
}
function signatureFor({ secret, method, path, timestamp, nonce, body }) {
  const digest = crypto.createHash('sha256').update(body).digest('hex');
  const pathname = new URL(path, 'http://sentinel.local').pathname;
  return crypto.createHmac('sha256', secret).update(`${method.toUpperCase()}\n${pathname}\n${timestamp}\n${nonce}\n${digest}`).digest('hex');
}
function sendRequest({ port, secret, token, body, timestamp, nonce, path = '/', signaturePath = path, signatureBody = body, method = 'POST', contentType = 'application/json', includeSignature = true, includeContentType = true, extraHeaders = {} }) {
  const headers = {};
  if (token !== undefined) headers.Authorization = `Bearer ${token}`;
  if (includeContentType) headers['Content-Type'] = contentType;
  headers['X-DSH-Timestamp'] = timestamp;
  headers['X-DSH-Nonce'] = nonce;
  if (includeSignature) headers['X-DSH-Signature'] = signatureFor({ secret, method, path: signaturePath, timestamp, nonce, body: signatureBody });
  Object.assign(headers, extraHeaders);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let payload = {};
        try { payload = JSON.parse(raw); } catch { /* diagnostics remain structural */ }
        resolve({ status: res.statusCode, payload, raw });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

let now = 1_800_000_000_000;
const secret = crypto.randomBytes(32).toString('hex');
const marker = 'WEBHOOK_PRIVATE_MARKER_77e1';
const token = mintIngressToken(secret, {
  principalId: 'webhook-a',
  kind: 'service',
  tenantIds: ['tenant-a'],
  capabilities: ['sentinel:ingest'],
  ttlMs: 60_000,
}, { now: () => now });
const noCapabilityToken = mintIngressToken(secret, {
  principalId: 'webhook-no-capability',
  kind: 'service',
  tenantIds: ['tenant-a'],
  capabilities: [],
  ttlMs: 60_000,
}, { now: () => now });
const expiredToken = mintIngressToken(secret, {
  principalId: 'webhook-expired',
  kind: 'service',
  tenantIds: ['tenant-a'],
  capabilities: ['sentinel:ingest'],
  ttlMs: 1_000,
  issuedAt: now - 10_000,
}, { now: () => now });
let sequence = 0;
const bodyFor = (tenantId = 'tenant-a') => Buffer.from(JSON.stringify({ tenantId, type: 'external', description: marker, dedupeKey: `key-${sequence}` }));
function requestOptions(overrides = {}) {
  sequence += 1;
  const body = bodyFor();
  return {
    port: 0,
    secret,
    token,
    body,
    timestamp: String(Math.floor(now / 1000)),
    nonce: `nonce-${String(sequence).padStart(6, '0')}`,
    ...overrides,
  };
}

let sentinel;
let timeoutSentinel;
try {
  section('① 启动前失败闭合：缺钥、弱钥、非法端口与非法资源边界');
  deniedStart({ secret: undefined }, '缺少 Webhook 密钥时启动失败且不产生信号');
  deniedStart({ secret: 'too-short' }, '弱 Webhook 密钥时启动失败且不产生信号');
  for (const port of [-1, 65_536, 1.5]) {
    const invalid = makeSentinel({ secret });
    invalid.config.signalSources[0].port = port;
    try {
      invalid.start();
      ok(false, `非法端口 ${port} 在监听前失败`);
    } catch {
      const status = invalid.getStatus();
      ok(!status.running && status.sources.length === 0 && status.totalIngested === 0, `非法端口 ${port} 在监听前失败`);
    } finally {
      invalid.stop();
    }
  }
  for (const [field, values] of Object.entries({
    maxBodyBytes: [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY],
    timeoutMs: [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY],
    maxConcurrent: [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY],
  })) {
    for (const value of values) deniedStart({ secret, limits: { [field]: value } }, `${field}=${String(value)} 在监听前失败`);
  }
  const mixed = new Sentinel({
    watchCodeChanges: false,
    watchErrors: false,
    watchPerformance: false,
    aggregationWindow: 60,
    signalSources: [
      { type: 'webhook', port: 0, signalType: 'first', security: { secret } },
      { type: 'webhook', port: 0, signalType: 'second' },
    ],
  }, () => {});
  try {
    mixed.start();
    ok(false, '多源配置中任一缺钥时全部监听均不启动');
  } catch {
    const status = mixed.getStatus();
    ok(!status.running && status.sources.length === 0 && status.totalIngested === 0, '多源配置中任一缺钥时全部监听均不启动');
  } finally {
    mixed.stop();
  }

  section('② 真实 Webhook：认证、租户、能力、签名与载荷边界先于 ingest');
  sentinel = makeSentinel({ secret, clock: () => now, shared: true, limits: { maxBodyBytes: 2048, maxConcurrent: 1 } });
  sentinel.start();
  ok(await waitFor(() => {
    const current = sentinel.getStatus().sources.find((entry) => entry.type === 'webhook');
    return Number(/port:(\d+)/.exec(current?.detail ?? '')?.[1]) > 0;
  }), 'Webhook 在随机回环端口启动');
  const source = sentinel.getStatus().sources.find((entry) => entry.type === 'webhook');
  const port = Number(/port:(\d+)/.exec(source.detail)?.[1]);
  ok(Number.isInteger(port) && port > 0, '状态读取暴露真实监听端口');

  async function expectDenied(label, expectedStatus, expectedCode, overrides = {}) {
    const before = sentinel.getStatus().totalIngested;
    const response = await sendRequest(requestOptions({ port, ...overrides }));
    const accepted = response.status === expectedStatus && response.payload.error === expectedCode
      && sentinel.getStatus().totalIngested === before
      && !response.raw.includes(secret) && !response.raw.includes(token) && !response.raw.includes(marker);
    ok(accepted, accepted ? label : `${label}（实际 ${response.status}/${response.payload.error}）`);
  }

  const valid = await sendRequest(requestOptions({ port }));
  const pending = sentinel.getPendingSignals();
  ok(valid.status === 200 && valid.payload.ok === true && /^sig-[\w-]+$/.test(valid.payload.signalId ?? '')
    && pending.length === 1 && pending[0].tenantId === 'tenant-a', '合法签名请求入站并保留 tenantId');
  ok(!valid.raw.includes(secret) && !valid.raw.includes(token) && !valid.raw.includes(marker), '成功响应不回显密钥、令牌或载荷');

  await expectDenied('GET 方法在 ingest 前拒绝', 405, 'METHOD_NOT_ALLOWED', { method: 'GET', body: Buffer.alloc(0) });
  await expectDenied('缺少 Bearer 凭据在 ingest 前拒绝', 401, 'MISSING_CREDENTIAL', { token: undefined });
  await expectDenied('过期 Bearer 凭据在 ingest 前拒绝', 401, 'CREDENTIAL_EXPIRED', { token: expiredToken });
  await expectDenied('缺少签名头在 ingest 前拒绝', 401, 'MISSING_CREDENTIAL', { includeSignature: false });
  await expectDenied('错误签名在 ingest 前拒绝', 401, 'INVALID_SIGNATURE', { extraHeaders: { 'X-DSH-Signature': '0'.repeat(64) } });
  await expectDenied('过期签名时间戳在 ingest 前拒绝', 401, 'TIMESTAMP_STALE', { timestamp: String(Math.floor(now / 1000) - 601) });
  await expectDenied('未来签名时间戳在 ingest 前拒绝', 401, 'TIMESTAMP_STALE', { timestamp: String(Math.floor(now / 1000) + 601) });
  await expectDenied('非法签名时间戳在 ingest 前拒绝', 401, 'MALFORMED_CREDENTIAL', { timestamp: 'not-a-time' });
  await expectDenied('非法 nonce 在 ingest 前拒绝', 401, 'MALFORMED_CREDENTIAL', { nonce: 'short' });
  await expectDenied('重复时间戳头在 ingest 前拒绝', 401, 'MALFORMED_CREDENTIAL', { extraHeaders: { 'X-DSH-Timestamp': [String(Math.floor(now / 1000)), String(Math.floor(now / 1000))] } });
  await expectDenied('非 JSON 内容类型在 ingest 前拒绝', 415, 'CONTENT_TYPE_UNSUPPORTED', { contentType: 'text/plain' });
  await expectDenied('篡改请求体导致签名失败且不 ingest', 401, 'INVALID_SIGNATURE', { body: Buffer.from(JSON.stringify({ tenantId: 'tenant-a', description: 'tampered' })), signatureBody: bodyFor() });
  await expectDenied('路径与签名不匹配在 ingest 前拒绝', 401, 'INVALID_SIGNATURE', { path: '/different', signaturePath: '/' });
  await expectDenied('查询参数携带凭据在 ingest 前拒绝', 401, 'MALFORMED_CREDENTIAL', { path: '/?token=attempt' });
  await expectDenied('超限请求体在 ingest 前拒绝', 413, 'BODY_TOO_LARGE', { body: Buffer.from(JSON.stringify({ tenantId: 'tenant-a', description: 'x'.repeat(3000) })) });
  await expectDenied('非法 JSON 在 ingest 前拒绝', 401, 'MALFORMED_CREDENTIAL', { body: Buffer.from('{broken') });
  await expectDenied('缺少 tenantId 在 ingest 前拒绝', 400, 'TENANT_REQUIRED', { body: Buffer.from(JSON.stringify({ description: marker })) });
  await expectDenied('跨租户载荷在 ingest 前拒绝', 403, 'TENANT_FORBIDDEN', { body: bodyFor('tenant-b') });
  await expectDenied('缺少 ingest 能力在 ingest 前拒绝', 403, 'CAPABILITY_MISSING', { token: noCapabilityToken });

  const replayOptions = requestOptions({ port });
  const replayFirst = await sendRequest(replayOptions);
  const beforeReplay = sentinel.getStatus().totalIngested;
  const replaySecond = await sendRequest(replayOptions);
  ok(replayFirst.status === 200 && replaySecond.status === 409 && replaySecond.payload.error === 'REPLAY_DETECTED'
    && sentinel.getStatus().totalIngested === beforeReplay, '相同签名请求重放返回 409 且不重复 ingest');

  section('③ 真实 Webhook：慢速请求占用并发并可被超时终止');
  const slowBody = bodyFor();
  const slowTimestamp = String(Math.floor(now / 1000));
  const slowNonce = `nonce-slow-${String(sequence).padStart(6, '0')}`;
  const slowHeaders = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    'Content-Length': slowBody.length,
    'X-DSH-Timestamp': slowTimestamp,
    'X-DSH-Nonce': slowNonce,
    'X-DSH-Signature': signatureFor({ secret, method: 'POST', path: '/', timestamp: slowTimestamp, nonce: slowNonce, body: slowBody }),
  };
  const slow = http.request({ host: '127.0.0.1', port, path: '/', method: 'POST', headers: slowHeaders }, (res) => res.resume());
  slow.on('error', () => {});
  slow.write(slowBody.subarray(0, 10));
  await delay(50);
  const beforeLimited = sentinel.getStatus().totalIngested;
  const limited = await sendRequest(requestOptions({ port }));
  ok(limited.status === 429 && limited.payload.error === 'CONCURRENCY_LIMIT'
    && sentinel.getStatus().totalIngested === beforeLimited, '并发满额时第二个请求在 ingest 前返回 429');
  slow.destroy();
  await delay(30);
  const recovered = await sendRequest(requestOptions({ port }));
  ok(recovered.status === 200, '慢速连接释放后并发令牌恢复');

  timeoutSentinel = makeSentinel({ secret, clock: () => now, limits: { maxBodyBytes: 4096, timeoutMs: 100, maxConcurrent: 2 } });
  timeoutSentinel.start();
  ok(await waitFor(() => Number(/port:(\d+)/.exec(timeoutSentinel.getStatus().sources[0]?.detail ?? '')?.[1]) > 0), '超时测试 Webhook 启动');
  const timeoutPort = Number(/port:(\d+)/.exec(timeoutSentinel.getStatus().sources[0].detail)?.[1]);
  const timeoutBody = bodyFor();
  const timeoutTimestamp = String(Math.floor(now / 1000));
  const timeoutNonce = `nonce-timeout-${String(sequence).padStart(6, '0')}`;
  let timeoutReq;
  const timeoutResponse = new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: timeoutPort, path: '/', method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Content-Length': timeoutBody.length,
        'X-DSH-Timestamp': timeoutTimestamp,
        'X-DSH-Nonce': timeoutNonce,
        'X-DSH-Signature': signatureFor({ secret, method: 'POST', path: '/', timestamp: timeoutTimestamp, nonce: timeoutNonce, body: timeoutBody }),
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, raw: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.write(timeoutBody.subarray(0, 10));
    timeoutReq = req;
  });
  const timedOut = await timeoutResponse;
  timeoutReq.destroy();
  ok(timedOut.status === 408 && timedOut.raw.includes('REQUEST_TIMEOUT') && timeoutSentinel.getStatus().totalIngested === 0, '慢速请求体在超时后返回 408 且不 ingest');
  const afterTimeout = await sendRequest(requestOptions({ port: timeoutPort }));
  ok(afterTimeout.status === 200, '超时连接关闭后 Webhook 继续接受合法请求');

  section('④ 每源密钥覆盖共享入口密钥');
  const alternateSecret = crypto.randomBytes(32).toString('hex');
  const alternate = new Sentinel({
    watchCodeChanges: false,
    watchErrors: false,
    watchPerformance: false,
    aggregationWindow: 60,
    clock: () => now,
    ingress: { secret },
    signalSources: [{ type: 'webhook', port: 0, signalType: 'alternate', security: { secret: alternateSecret, capability: 'sentinel:ingest' } }],
  }, () => {});
  alternate.start();
  ok(await waitFor(() => Number(/port:(\d+)/.exec(alternate.getStatus().sources[0]?.detail ?? '')?.[1]) > 0), '每源独立密钥 Webhook 启动');
  const alternatePort = Number(/port:(\d+)/.exec(alternate.getStatus().sources[0].detail)?.[1]);
  const alternateToken = mintIngressToken(alternateSecret, { principalId: 'alternate', kind: 'service', tenantIds: ['tenant-a'], capabilities: ['sentinel:ingest'], ttlMs: 60_000 }, { now: () => now });
  const alternateBody = bodyFor();
  const alternateTimestamp = String(Math.floor(now / 1000));
  const alternateNonce = `nonce-alternate-${String(sequence).padStart(6, '0')}`;
  const alternateAccepted = await sendRequest({ port: alternatePort, secret: alternateSecret, token: alternateToken, body: alternateBody, timestamp: alternateTimestamp, nonce: alternateNonce });
  const alternateBefore = alternate.getStatus().totalIngested;
  const alternateRejected = await sendRequest({ port: alternatePort, secret, token, body: alternateBody, timestamp: alternateTimestamp, nonce: `${alternateNonce}-x` });
  const alternateOk = alternateAccepted.status === 200 && alternateRejected.status === 401 && alternate.getStatus().totalIngested === alternateBefore;
  ok(alternateOk, alternateOk ? '每源密钥生效并拒绝共享密钥签名' : `每源密钥生效并拒绝共享密钥签名（实际 ${alternateAccepted.status}/${alternateAccepted.payload.error}, ${alternateRejected.status}/${alternateRejected.payload.error}）`);
  alternate.stop();
} catch (error) {
  failed += 1;
  console.error(`  ✗ 未捕获异常：${error?.name ?? 'Error'}: ${String(error?.message ?? error).replaceAll(secret, '[redacted]').replace(/dsh1\.[A-Za-z0-9._~+/=-]+/g, '[redacted-token]')}`);
} finally {
  timeoutSentinel?.stop();
  sentinel?.stop();
}

console.log(`\nWP03-WEBHOOK-REPLAY RESULT ${failed === 0 ? 'PASS' : 'FAIL'} — assertions ${passed + failed}, passed ${passed}, failed ${failed}`);
process.exitCode = failed === 0 ? 0 : 1;
