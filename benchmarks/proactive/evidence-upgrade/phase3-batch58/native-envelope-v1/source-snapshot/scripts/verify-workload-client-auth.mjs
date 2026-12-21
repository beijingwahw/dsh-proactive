/**
 * verify-workload-client-auth.mjs — WP03-02 工作负载客户端认证与诊断脱敏验收
 * 运行：npm run build && node scripts/verify-workload-client-auth.mjs
 */

import crypto from 'node:crypto';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Sentinel } from '../dist/index.mjs';
import { mintIngressToken } from '../src/security/ingress-auth.ts';
import {
  createWorkloadRequest,
  formatWorkloadResult,
  readWorkloadResponse,
  sendWorkloadTask,
  signWorkloadRequest,
} from './dsh-work.mjs';

const execFileAsync = promisify(execFile);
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
function redact(value, secret, token) {
  return String(value).replaceAll(secret, '[redacted]').replaceAll(token, '[redacted-token]').replace(/dsh1\.[A-Za-z0-9._~+/=-]+/g, '[redacted-token]');
}

const now = Date.now();
const secret = crypto.randomBytes(32).toString('hex');
const token = mintIngressToken(secret, {
  principalId: 'workload-a',
  kind: 'service',
  tenantIds: ['tenant-a'],
  capabilities: ['sentinel:ingest'],
  ttlMs: 60_000,
}, { now: () => now });
const taskMarker = 'WORKLOAD_PRIVATE_TASK_MARKER_77e1';
const task = { type: 'code-review', description: taskMarker };
let sentinel;
try {
  section('① 请求构造与签名：严格输入、固定规范化和无凭据 URL');
  const request = createWorkloadRequest({ task, secret, token, tenantId: 'tenant-a', now: () => now, randomBytes: () => Buffer.alloc(18, 7) });
  const payload = JSON.parse(request.body);
  ok(payload.tenantId === 'tenant-a' && payload.description === taskMarker && request.timestamp === String(Math.floor(now / 1000)), '工作负载请求绑定 tenantId 与秒级时间戳');
  ok(/^[A-Za-z0-9_-]{24}$/.test(request.nonce) && request.digest === crypto.createHash('sha256').update(request.body).digest('hex'), '工作负载 nonce 与正文摘要符合签名格式');
  const signature = signWorkloadRequest({ url: 'http://127.0.0.1:9878/', body: request.body, timestamp: request.timestamp, nonce: request.nonce, secret });
  ok(/^[a-f0-9]{64}$/.test(signature) && signature === signWorkloadRequest({ url: 'http://127.0.0.1:9878/', body: request.body, timestamp: request.timestamp, nonce: request.nonce, secret }), '工作负载 HMAC 签名确定性生成');
  for (const [label, overrides] of [
    ['缺少任务', { task: undefined }],
    ['任务类型非法', { task: { type: 1, description: taskMarker } }],
    ['任务描述非法', { task: { type: 'x', description: 1 } }],
    ['弱签名密钥', { secret: 'short' }],
    ['空令牌', { token: '' }],
    ['超长令牌', { token: 'x'.repeat(8193) }],
    ['缺少 tenantId', { tenantId: '' }],
    ['超长 tenantId', { tenantId: 'x'.repeat(257) }],
    ['非有限时钟', { now: () => Number.NaN }],
  ]) {
    let rejected = false;
    try {
      createWorkloadRequest({ task, secret, token, tenantId: 'tenant-a', now: () => now, ...overrides });
    } catch {
      rejected = true;
    }
    ok(rejected, `${label}在构造请求前拒绝`);
  }

  section('② 真实 Sentinel：工作负载客户端签名认证与租户绑定');
  sentinel = new Sentinel({
    watchCodeChanges: false,
    watchErrors: false,
    watchPerformance: false,
    aggregationWindow: 60,
    maxBatchSize: 1000,
    clock: () => now,
    signalSources: [{ type: 'webhook', port: 0, signalType: 'workload', security: { secret, capability: 'sentinel:ingest', maxBodyBytes: 16_384 } }],
  }, () => {});
  sentinel.start();
  ok(await waitFor(() => Number(/port:(\d+)/.exec(sentinel.getStatus().sources[0]?.detail ?? '')?.[1]) > 0), '工作负载目标 Webhook 启动');
  const port = Number(/port:(\d+)/.exec(sentinel.getStatus().sources[0].detail)?.[1]);
  const url = `http://127.0.0.1:${port}/`;
  const base = { url, task, secret, token, tenantId: 'tenant-a', now: () => now, timeoutMs: 2000 };
  const accepted = await sendWorkloadTask(base);
  const pending = sentinel.getPendingSignals();
  ok(accepted.ok && accepted.status === 200 && /^sig-[\w-]+$/.test(accepted.signalId ?? '')
    && pending.length === 1 && pending[0].tenantId === 'tenant-a' && pending[0].payload.description === taskMarker, '真实工作负载签名请求入站并保留租户与任务');
  ok(Object.keys(accepted).sort().join(',') === 'code,ok,signalId,status' && !formatWorkloadResult(accepted).includes(taskMarker), '成功诊断仅含稳定字段且不泄露任务内容');

  async function expectDenied(label, code, overrides = {}) {
    const before = sentinel.getStatus().totalIngested;
    const result = await sendWorkloadTask({ ...base, ...overrides });
    const formatted = formatWorkloadResult(result);
    ok(!result.ok && result.code === code && sentinel.getStatus().totalIngested === before
      && Object.keys(result).sort().join(',') === 'code,ok,signalId,status'
      && !formatted.includes(secret) && !formatted.includes(token) && !formatted.includes(taskMarker), label);
  }

  const wrongToken = mintIngressToken(crypto.randomBytes(32).toString('hex'), { principalId: 'wrong', kind: 'service', tenantIds: ['tenant-a'], capabilities: ['sentinel:ingest'], ttlMs: 60_000 }, { now: () => now });
  await expectDenied('错误签名令牌返回稳定 401 且不 ingest', 'INVALID_SIGNATURE', { token: wrongToken });
  await expectDenied('跨租户工作负载返回 403 且不 ingest', 'TENANT_FORBIDDEN', { tenantId: 'tenant-b' });
  await expectDenied('过期签名时间戳返回稳定拒绝且不 ingest', 'TIMESTAMP_STALE', { now: () => now - 601_000 });
  await expectDenied('超限任务正文返回 413 且不 ingest', 'BODY_TOO_LARGE', { task: { type: 'large', description: 'x'.repeat(17_000) } });
  await expectDenied('缺失签名头返回稳定拒绝且不 ingest', 'MISSING_CREDENTIAL', {
    fetchImpl: (input, init) => {
      const headers = { ...init.headers };
      delete headers['X-DSH-Signature'];
      return fetch(input, { ...init, headers });
    },
  });
  await expectDenied('错误内容类型返回 415 且不 ingest', 'CONTENT_TYPE_UNSUPPORTED', {
    fetchImpl: (input, init) => fetch(input, { ...init, headers: { ...init.headers, 'Content-Type': 'text/plain' } }),
  });
  await expectDenied('篡改正文导致签名失败且不 ingest', 'INVALID_SIGNATURE', {
    fetchImpl: (input, init) => fetch(input, { ...init, body: JSON.stringify({ ...JSON.parse(init.body), description: 'tampered' }) }),
  });

  const fixedNonce = () => Buffer.alloc(18, 9);
  const replayFirst = await sendWorkloadTask({ ...base, randomBytes: fixedNonce });
  const beforeReplay = sentinel.getStatus().totalIngested;
  const replaySecond = await sendWorkloadTask({ ...base, randomBytes: fixedNonce });
  ok(replayFirst.ok && !replaySecond.ok && replaySecond.status === 409 && replaySecond.code === 'REPLAY_DETECTED'
    && sentinel.getStatus().totalIngested === beforeReplay, '工作负载重复 nonce 请求返回 409 且不重复 ingest');

  section('③ 客户端边界：远程、URL 凭据、超时、网络错误与响应上限');
  const previousRemote = process.env.DSH_WORK_ALLOW_REMOTE;
  delete process.env.DSH_WORK_ALLOW_REMOTE;
  try {
    let calls = 0;
    const remote = await sendWorkloadTask({ ...base, url: 'https://example.invalid/', fetchImpl: async () => { calls += 1; throw new Error('must-not-call'); } });
    ok(!remote.ok && remote.status === 0 && remote.code === 'REMOTE_DENIED' && calls === 0, '远程目标默认拒绝且不发起网络请求');
  } finally {
    if (previousRemote === undefined) delete process.env.DSH_WORK_ALLOW_REMOTE;
    else process.env.DSH_WORK_ALLOW_REMOTE = previousRemote;
  }
  for (const [label, targetUrl] of [
    ['查询凭据', `${url}?token=attempt`],
    ['URL 片段', `${url}#fragment`],
    ['URL 用户信息', `http://user:pass@127.0.0.1:${port}/`],
    ['非 HTTP 协议', `file:///tmp/workload`],
  ]) {
    let calls = 0;
    const result = await sendWorkloadTask({ ...base, url: targetUrl, fetchImpl: async () => { calls += 1; throw new Error('must-not-call'); } });
    ok(!result.ok && result.status === 0 && result.code === 'CONFIG_ERROR' && calls === 0, `${label}在构造网络请求前拒绝`);
  }
  for (const timeoutMs of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 120_001]) {
    let calls = 0;
    const result = await sendWorkloadTask({ ...base, timeoutMs, fetchImpl: async () => { calls += 1; throw new Error('must-not-call'); } });
    ok(!result.ok && result.code === 'CONFIG_ERROR' && calls === 0, `非法 timeoutMs=${String(timeoutMs)} 在发起请求前拒绝`);
  }
  const timedOut = await sendWorkloadTask({
    ...base,
    timeoutMs: 5,
    fetchImpl: (_input, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new Error(`${secret} ${taskMarker}`)), { once: true });
    }),
  });
  ok(!timedOut.ok && timedOut.status === 0 && timedOut.code === 'REQUEST_TIMEOUT'
    && !formatWorkloadResult(timedOut).includes(secret) && !formatWorkloadResult(timedOut).includes(taskMarker), '超时返回稳定码且不泄露网络异常内容');
  const network = await sendWorkloadTask({ ...base, fetchImpl: async () => { throw new Error(`${secret} ${token} ${taskMarker}`); } });
  ok(!network.ok && network.status === 0 && network.code === 'NETWORK_ERROR'
    && !formatWorkloadResult(network).includes(secret) && !formatWorkloadResult(network).includes(token) && !formatWorkloadResult(network).includes(taskMarker), '网络错误仅返回稳定码且不泄露凭据或任务');
  const oversized = new Response('x'.repeat(65_537), { status: 200 });
  let responseLimit = '';
  try { await readWorkloadResponse(oversized); } catch (error) { responseLimit = error?.message ?? ''; }
  ok(responseLimit === 'RESPONSE_TOO_LARGE', '响应正文超过 64 KiB 时以稳定错误终止');

  section('④ 诊断脱敏：服务端错误、空 JSON、非法字段与 CLI 输出');
  const redacted = await sendWorkloadTask({
    ...base,
    fetchImpl: async () => new Response(JSON.stringify({ error: 'REQUEST_DENIED', detail: secret, token, task: taskMarker, signalId: secret }), { status: 403, headers: { 'Content-Type': 'application/json' } }),
  });
  ok(!redacted.ok && redacted.status === 403 && redacted.code === 'REQUEST_DENIED' && redacted.signalId === undefined
    && Object.keys(redacted).sort().join(',') === 'code,ok,signalId,status'
    && !formatWorkloadResult(redacted).includes(secret) && !formatWorkloadResult(redacted).includes(token) && !formatWorkloadResult(redacted).includes(taskMarker), '服务端错误载荷仅保留白名单稳定诊断');
  const nullJson = await sendWorkloadTask({ ...base, fetchImpl: async () => new Response('null', { status: 200 }) });
  ok(nullJson.ok && nullJson.status === 200 && nullJson.code === undefined && nullJson.signalId === undefined, 'JSON null 响应不会引发未捕获异常');
  const malformed = await sendWorkloadTask({ ...base, fetchImpl: async () => new Response('not-json', { status: 403 }) });
  ok(!malformed.ok && malformed.code === 'REQUEST_DENIED', '非 JSON 错误响应回退到稳定拒绝码');
  const invalidFields = await sendWorkloadTask({
    ...base,
    fetchImpl: async () => new Response(JSON.stringify({ error: `${secret} lowercase`, signalId: `${taskMarker} spaces` }), { status: 403 }),
  });
  ok(invalidFields.code === 'REQUEST_DENIED' && invalidFields.signalId === undefined, '非法错误码与 signalId 不会进入诊断');

  const cliEnv = {
    ...process.env,
    DSH_WORK_PORT: String(port),
    DSH_WORK_SECRET: secret,
    DSH_WORK_TOKEN: token,
    DSH_WORK_TENANT: 'tenant-a',
    DSH_WORK_TIMEOUT_MS: '2000',
  };
  const cli = await execFileAsync(process.execPath, [path.resolve('scripts/dsh-work.mjs'), '1', '0'], { env: cliEnv, maxBuffer: 1024 * 1024 });
  ok(cli.stdout.includes('完成：1/1 已入站') && cli.stderr === ''
    && !cli.stdout.includes(secret) && !cli.stdout.includes(token) && !cli.stdout.includes(taskMarker), '真实 CLI 完成签名入站且输出不含密钥、令牌或任务正文');
  let invalidCli;
  try {
    await execFileAsync(process.execPath, [path.resolve('scripts/dsh-work.mjs'), '0'], { env: cliEnv, maxBuffer: 1024 * 1024 });
  } catch (error) {
    invalidCli = error;
  }
  ok(invalidCli && invalidCli.code === 1 && invalidCli.stderr.includes('CONFIG_ERROR')
    && !invalidCli.stderr.includes(secret) && !invalidCli.stderr.includes(token), 'CLI 非法计数仅输出配置错误且不泄露环境凭据');
} catch (error) {
  failed += 1;
  console.error(`  ✗ 未捕获异常：${redact(error?.stderr ?? error?.message ?? error, secret, token)}`);
} finally {
  sentinel?.stop();
}

console.log(`\nWP03-WORKLOAD-CLIENT-AUTH RESULT ${failed === 0 ? 'PASS' : 'FAIL'} — assertions ${passed + failed}, passed ${passed}, failed ${failed}`);
process.exitCode = failed === 0 ? 0 : 1;
