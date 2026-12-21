/**
 * verify-ingress-auth.mjs — WP03-01 入口认证负矩阵
 *
 * 覆盖：Bearer 签名/过期/伪造/查询参数凭据、mTLS 指纹绑定、租户与能力授权、
 * Origin、webhook HMAC/时间窗/重放/方法/内容类型、并发上限、有界请求体与超时。
 * 运行：npm run build && node scripts/verify-ingress-auth.mjs
 */

import crypto from 'node:crypto';
import { Readable, PassThrough } from 'node:stream';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const api = await import(pathToFileURL(path.join(repoRoot, 'src/security/ingress-auth.ts')).href);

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
function denialOf(fn, code, label) {
  try {
    fn();
    ok(false, label);
  } catch (error) {
    ok(api.isIngressDeniedError(error) && error.code === code, label);
  }
}
async function denialAsync(promise, code, label) {
  try {
    await promise;
    ok(false, label);
  } catch (error) {
    ok(api.isIngressDeniedError(error) && error.code === code, label);
  }
}
function section(title) {
  console.log(`\n■ ${title}`);
}

const SECRET = '0123456789abcdef0123456789abcdef'; // 32-byte fixture only
const SENTINEL = 'DO_NOT_ECHO_TOKEN_OR_BODY_SENTINEL';
const fixedNow = 1_800_000_000_000;
const verifyOptions = { now: () => fixedNow, clockSkewMs: 0, maxTtlMs: 3_600_000 };
const mintOptions = { now: () => fixedNow, maxTtlMs: 3_600_000 };

section('Bearer：签名、结构、有效期与最小权限');
const token = api.mintIngressToken(
  SECRET,
  {
    principalId: 'host-dashboard',
    kind: 'host',
    tenantIds: ['tenant-a'],
    capabilities: ['progress:topic:plan-a', 'progress:snapshot', 'progress:replay', 'memory:read'],
    topics: ['plan-a'],
    ttlMs: 60_000,
  },
  mintOptions,
);
const principal = api.verifyIngressToken(token, SECRET, verifyOptions);
ok(principal.principalId === 'host-dashboard' && principal.kind === 'host', '合法 token 返回完整可信主体');
ok(principal.tenantIds.join(',') === 'tenant-a' && principal.expiresAt === fixedNow + 60_000, '租户集合与短期有效期保持精确');
ok(api.hasCapability(principal, 'memory:read') && api.hasCapability(principal, 'progress:topic:plan-a'), '精确能力可匹配');
const wildcard = api.verifyIngressToken(api.mintIngressToken(SECRET, { principalId: 'svc', kind: 'service', capabilities: ['progress:*'] }, mintOptions), SECRET, verifyOptions);
ok(api.hasCapability(wildcard, 'progress:snapshot') && !api.hasCapability(wildcard, 'memory:read'), '命名空间通配能力不越界');
const star = api.verifyIngressToken(api.mintIngressToken(SECRET, { principalId: 'root', kind: 'host', capabilities: ['*'], tenantIds: ['*'] }, mintOptions), SECRET, verifyOptions);
ok(api.hasCapability(star, 'governance:write') && api.isTenantAllowed(star, 'tenant-z'), '显式全量主体受租户与能力双重断言约束');

denialOf(() => api.verifyIngressToken(token, SECRET, { ...verifyOptions, now: () => fixedNow + 60_001 }), 'CREDENTIAL_EXPIRED', '过期 token 拒绝');
const future = api.mintIngressToken(SECRET, { principalId: 'future', kind: 'host', issuedAt: fixedNow + 60_000, ttlMs: 60_000 }, mintOptions);
denialOf(() => api.verifyIngressToken(future, SECRET, verifyOptions), 'CREDENTIAL_NOT_YET_VALID', '未生效 token 拒绝');
const tampered = `${token.split('.')[0]}.${Buffer.from(JSON.stringify({ sub: 'attacker', kind: 'host', tenants: ['*'], caps: ['*'], iat: fixedNow, exp: fixedNow + 60_000 })).toString('base64url')}.${token.split('.')[2]}`;
denialOf(() => api.verifyIngressToken(tampered, SECRET, verifyOptions), 'INVALID_SIGNATURE', '篡改载荷且重放原签名拒绝');
denialOf(() => api.verifyIngressToken('dsh1.bad.bad', SECRET, verifyOptions), 'INVALID_SIGNATURE', '非法签名编码长度拒绝');
denialOf(() => api.verifyIngressToken('Bearer.' + token, SECRET, verifyOptions), 'MALFORMED_CREDENTIAL', '错误 token 前缀拒绝');
denialOf(() => api.mintIngressToken('too-short', { principalId: 'weak', kind: 'host' }, mintOptions), 'CREDENTIAL_UNAVAILABLE', '弱签名密钥拒绝');
denialOf(() => api.mintIngressToken(SECRET, { principalId: 'long', kind: 'host', ttlMs: 7_200_000 }, mintOptions), 'MALFORMED_CREDENTIAL', '超长 TTL 拒绝');
ok(api.constantTimeEqual('abc', 'abc') && !api.constantTimeEqual('abc', 'abd') && !api.constantTimeEqual('a', 'aa'), '常量时间比较覆盖相等、不等与长度差');

section('HTTP 请求：只认可信头/证书，拒绝 URL 凭据与未授权主体');
function request(url, headers = {}, socket = {}) {
  return { url, headers, socket };
}
const headerPrincipal = api.authenticateHttpRequest(request('/api/progress', { authorization: `Bearer ${token}` }), { secret: SECRET, ...verifyOptions });
ok(headerPrincipal.principalId === 'host-dashboard', 'Authorization Bearer 认证成功');
denialOf(() => api.authenticateHttpRequest(request('/api/progress'), { secret: SECRET, ...verifyOptions }), 'MISSING_CREDENTIAL', '缺失认证头拒绝');
denialOf(() => api.authenticateHttpRequest(request('/api/progress', { authorization: [`Bearer ${token}`, 'Bearer second'] }), { secret: SECRET, ...verifyOptions }), 'MALFORMED_CREDENTIAL', '重复认证头拒绝');
denialOf(() => api.authenticateHttpRequest(request('/api/progress', { authorization: `Basic ${SENTINEL}` }), { secret: SECRET, ...verifyOptions }), 'MALFORMED_CREDENTIAL', '非 Bearer 认证拒绝且不回显值');
for (const query of [`?token=${encodeURIComponent(token)}`, `?api_key=${encodeURIComponent(token)}`, `?signature=${encodeURIComponent(token)}`]) {
  denialOf(() => api.authenticateHttpRequest(request(`/api/progress${query}`, { authorization: `Bearer ${token}` }), { secret: SECRET, ...verifyOptions }), 'MALFORMED_CREDENTIAL', `查询参数凭据禁止：${new URL(`http://local${query}`).search}`.split('=')[0]);
}
const fingerprint = 'AA:BB:CC:DD:EE:FF';
const tlsSocket = {
  authorized: true,
  getPeerCertificate: () => ({ fingerprint256: fingerprint }),
};
const mtls = api.authenticateMutualTls(
  request('/api/progress', {}, tlsSocket),
  { 'aabbccddeeff': { principalId: 'peer-dashboard', tenantIds: ['tenant-a'], capabilities: ['progress:read'] } },
  { now: () => fixedNow },
);
ok(mtls.principalId === 'peer-dashboard' && mtls.kind === 'peer', 'mTLS 证书指纹与显式主体映射绑定');
denialOf(() => api.authenticateMutualTls(request('/api/progress', {}, tlsSocket), {}, { now: () => fixedNow }), 'MTLS_UNTRUSTED', '未知证书指纹拒绝');
denialOf(() => api.authenticateMutualTls(request('/api/progress', {}, { authorized: false, getPeerCertificate: () => ({ fingerprint256: fingerprint }) }), { AABBCCDDEEFF: { principalId: 'x', tenantIds: ['tenant-a'], capabilities: [] } }), 'MISSING_CREDENTIAL', '未授权 TLS 对端拒绝');

section('租户、能力与进度通道授权');
ok(api.isTenantAllowed(principal, 'tenant-a'), '主体允许租户');
denialOf(() => api.assertTenantAccess(principal, 'tenant-b', 'memory:read'), 'TENANT_FORBIDDEN', '跨租户拒绝');
denialOf(() => api.assertTenantAccess(principal, undefined, 'memory:read'), 'TENANT_REQUIRED', '缺失租户拒绝');
denialOf(() => api.assertTenantAccess(principal, 'tenant-a', 'governance:write'), 'CAPABILITY_MISSING', '缺能力拒绝');
const channel = api.authorizeProgressChannel(principal, { topics: ['plan-a'], wantsSnapshot: true, offset: 10 });
ok(channel.topics.join(',') === 'plan-a', '授权话题返回规范化集合');
denialOf(() => api.authorizeProgressChannel(principal, { topics: ['plan-b'] }), 'CAPABILITY_MISSING', '未授权话题拒绝');
denialOf(() => api.authorizeProgressChannel(principal, {}), 'CAPABILITY_MISSING', '无话题且无全局读取能力拒绝');
const noSnapshot = api.verifyIngressToken(api.mintIngressToken(SECRET, { principalId: 'basic', kind: 'user', capabilities: ['progress:read'] }, mintOptions), SECRET, verifyOptions);
denialOf(() => api.authorizeProgressChannel(noSnapshot, { wantsSnapshot: true }), 'CAPABILITY_MISSING', '快照与回放需显式能力');

section('Origin 必须在 WebSocket 升级前通过');
ok(api.assertOriginAllowed('http://localhost:9877', 'localhost:9877') === 'http://localhost:9877', '同源 Origin 允许');
ok(api.assertOriginAllowed('https://console.example', 'localhost:9877', { allowedOrigins: ['https://console.example'] }) === 'https://console.example', '显式跨源白名单允许');
denialOf(() => api.assertOriginAllowed('https://evil.example', 'localhost:9877'), 'ORIGIN_DENIED', '跨源 Origin 拒绝');
denialOf(() => api.assertOriginAllowed(undefined, 'localhost:9877'), 'ORIGIN_DENIED', '缺失 Origin 默认拒绝');
denialOf(() => api.assertOriginAllowed('null', 'localhost:9877'), 'ORIGIN_DENIED', 'null Origin 拒绝');
denialOf(() => api.assertOriginAllowed('not a url', 'localhost:9877'), 'ORIGIN_DENIED', '畸形 Origin 拒绝');
ok(api.assertOriginAllowed(undefined, 'localhost:9877', { allowMissing: true }) === 'missing', '仅显式策略允许无 Origin');

section('Webhook HMAC：方法/路径/正文绑定、时间窗与重放');
const rawBody = JSON.stringify({ signal: SENTINEL });
const timestampSeconds = Math.floor(fixedNow / 1000);
const nonce = 'nonce-12345678';
const digest = crypto.createHash('sha256').update(rawBody).digest('hex');
const signed = `POST\n/webhook\n${timestampSeconds}\n${nonce}\n${digest}`;
const signature = crypto.createHmac('sha256', SECRET).update(signed).digest('hex');
const signedHeaders = {
  'content-type': 'application/json',
  'x-dsh-timestamp': String(timestampSeconds),
  'x-dsh-nonce': nonce,
  'x-dsh-signature': signature,
};
const guard = new api.NonceReplayGuard({ ttlMs: 10_000, now: () => fixedNow });
const signedResult = api.verifySignedIngressRequest({
  method: 'POST',
  path: '/webhook',
  headers: signedHeaders,
  rawBody,
  secret: SECRET,
  now: () => fixedNow,
  nonceGuard: guard,
  expectedMethod: 'POST',
  expectedContentTypes: ['application/json'],
});
ok(signedResult.bodySha256 === digest && guard.size === 1, '合法 webhook 签名验证并登记 nonce');
denialOf(() => api.verifySignedIngressRequest({ method: 'POST', path: '/webhook', headers: signedHeaders, rawBody, secret: SECRET, now: () => fixedNow, nonceGuard: guard }), 'REPLAY_DETECTED', '相同 nonce 重放拒绝');
denialOf(() => api.verifySignedIngressRequest({ method: 'GET', path: '/webhook', headers: signedHeaders, rawBody, secret: SECRET, now: () => fixedNow, expectedMethod: 'POST' }), 'METHOD_NOT_ALLOWED', '方法不符在签名前拒绝');
denialOf(() => api.verifySignedIngressRequest({ method: 'POST', path: '/other', headers: signedHeaders, rawBody, secret: SECRET, now: () => fixedNow }), 'INVALID_SIGNATURE', '路径绑定拒绝');
denialOf(() => api.verifySignedIngressRequest({ method: 'POST', path: '/webhook', headers: signedHeaders, rawBody: rawBody + ' ', secret: SECRET, now: () => fixedNow }), 'INVALID_SIGNATURE', '正文篡改拒绝');
denialOf(() => api.verifySignedIngressRequest({ method: 'POST', path: '/webhook', headers: signedHeaders, rawBody, secret: SECRET, now: () => fixedNow + 600_000 }), 'TIMESTAMP_STALE', '陈旧时间戳拒绝');
denialOf(() => api.verifySignedIngressRequest({ method: 'POST', path: '/webhook', headers: { ...signedHeaders, 'x-dsh-nonce': 'another-nonce' }, rawBody, secret: SECRET, now: () => fixedNow }), 'INVALID_SIGNATURE', 'nonce 篡改拒绝');
denialOf(() => api.verifySignedIngressRequest({ method: 'POST', path: '/webhook', headers: { ...signedHeaders, 'content-type': 'text/plain' }, rawBody, secret: SECRET, now: () => fixedNow, expectedContentTypes: ['application/json'] }), 'CONTENT_TYPE_UNSUPPORTED', '内容类型不符拒绝');
denialOf(() => api.verifySignedIngressRequest({ method: 'POST', path: '/webhook', headers: signedHeaders, rawBody, secret: SECRET, now: () => fixedNow, maxBodyBytes: rawBody.length - 1 }), 'BODY_TOO_LARGE', '超大 webhook 正文拒绝');
const ttlGuard = new api.NonceReplayGuard({ ttlMs: 1_000, now: () => fixedNow });
ok(ttlGuard.consume('nonce-abcdefgh') && !ttlGuard.consume('nonce-abcdefgh') && ttlGuard.consume('nonce-abcdefgh') === false, 'nonce 在窗口内不可重用');
const clockGuard = new api.NonceReplayGuard({ ttlMs: 1_000, now: () => fixedNow });
clockGuard.consume('nonce-expire1');
ok(clockGuard.consume('nonce-expire1') === false, 'nonce 过期前仍拒绝');
ok(clockGuard.size === 1 && clockGuard.consume('short') === false, '非法 nonce 不占用状态');

section('并发上限、有界正文、超时与无回显诊断');
const limiter = new api.IngressConcurrencyLimiter({ maxConcurrent: 2 });
const releaseA = limiter.tryAcquire();
const releaseB = limiter.tryAcquire();
ok(limiter.current === 2, '并发许可计数准确');
denialOf(() => limiter.tryAcquire(), 'CONCURRENCY_LIMIT', '第三并发请求 fail closed');
releaseA();
releaseA();
releaseB();
ok(limiter.current === 0, '释放幂等且不出现负数');
ok(typeof limiter.tryAcquire() === 'function' && limiter.current === 1, '释放后可重新获得许可');
const bounded = await api.readBoundedBody(Readable.from([Buffer.from('a'), Buffer.from(SENTINEL)]), { maxBytes: 1024, timeoutMs: 2_000 });
ok(bounded.toString() === `a${SENTINEL}`, '有界正文完整读取');
await denialAsync(api.readBoundedBody(Readable.from([Buffer.alloc(16), Buffer.alloc(16)]), { maxBytes: 16, timeoutMs: 2_000 }), 'BODY_TOO_LARGE', '超限正文拒绝');
const never = new PassThrough();
await denialAsync(api.readBoundedBody(never, { maxBytes: 1024, timeoutMs: 30 }), 'REQUEST_TIMEOUT', '缓慢正文超时拒绝');
never.destroy();

let diagnostic = '';
try {
  api.authenticateHttpRequest(request(`/api/progress?token=${encodeURIComponent(token)}`, { authorization: `Bearer ${token}` }), { secret: SECRET, ...verifyOptions });
} catch (error) {
  diagnostic = JSON.stringify(api.describeIngressDenial(error));
}
ok(diagnostic.includes('MALFORMED_CREDENTIAL') && !diagnostic.includes(token) && !diagnostic.includes(SENTINEL) && !diagnostic.includes(SECRET), '结构化诊断只含稳定码，绝无 token/密钥/正文');

section('WP03-02 Cookie、环回、递归租户投影与有限数值边界');
const cookiePrincipal = api.authenticateHttpRequest(request('/api/progress', { cookie: `other=1; dsh_ingress=${token}` }), { secret: SECRET, cookieName: 'dsh_ingress', ...verifyOptions });
ok(cookiePrincipal.principalId === 'host-dashboard', 'HttpOnly Cookie 可建立同等可信主体');
denialOf(() => api.authenticateHttpRequest(request('/api/progress', { cookie: `dsh_ingress=${token}; dsh_ingress=${token}` }), { secret: SECRET, cookieName: 'dsh_ingress', ...verifyOptions }), 'MALFORMED_CREDENTIAL', '重复会话 Cookie 拒绝');
denialOf(() => api.authenticateHttpRequest(request('/api/progress', { cookie: `dsh_ingress=${token}` }), { secret: SECRET, cookieName: 'bad name', ...verifyOptions }), 'CREDENTIAL_UNAVAILABLE', '非法 Cookie 名称 fail closed');
denialOf(() => api.authenticateHttpRequest(request('/api/progress', { cookie: Array.from({ length: 65 }, (_, i) => `k${i}=v`).join(';') }), { secret: SECRET, cookieName: 'dsh_ingress', ...verifyOptions }), 'MALFORMED_CREDENTIAL', '过量 Cookie 拒绝');
denialOf(() => api.assertCredentialFreeUrl(new URL(`http://local/health?token=${token}`)), 'MALFORMED_CREDENTIAL', '健康检查也不能经 URL 接收凭据');
ok(api.isLoopbackAddress('127.0.0.1') && api.isLoopbackAddress('::1') && api.isLoopbackAddress('::ffff:127.0.0.1'), '环回地址识别覆盖 IPv4/IPv6 映射');
ok(!api.isLoopbackAddress('10.0.0.1') && !api.isLoopbackAddress(undefined), '非环回或未知地址不获健康检查特权');
denialOf(() => api.assertLoopbackRequest(request('/', {}, { remoteAddress: '10.0.0.1' })), 'LOOPBACK_REQUIRED', '远程健康检查拒绝');
api.assertLoopbackRequest(request('/', {}, { remoteAddress: '127.0.0.1' }));
ok(true, '环回健康检查允许');

const nested = {
  tenantId: 'tenant-a',
  rows: [
    { tenantId: 'tenant-a', value: 'A' },
    { tenant_id: 'tenant-b', value: 'B' },
    { tenantId: 7, value: 'invalid' },
    { tenantId: 'tenant-a', tenant_id: 'tenant-b', value: 'conflict' },
    { tenantId: undefined, value: 'undefined-tenant' },
  ],
  metadata: { detail: { tenantId: 'tenant-b', value: 'hidden' }, keep: true },
};
const projected = api.filterTenantData(principal, nested);
ok(projected.tenantId === 'tenant-a' && projected.rows.length === 1 && projected.rows[0].value === 'A', '递归投影仅保留授权租户并剔除非法/冲突租户');
ok(projected.metadata.detail === undefined && projected.metadata.keep === true, '无租户字段的普通元数据保留，嵌套租户字段剔除');
const protoPayload = JSON.parse('{"tenantId":"tenant-a","__proto__":{"keep":true}}');
const protoProjected = api.filterTenantData(principal, protoPayload);
ok(Object.hasOwn(protoProjected, '__proto__') && protoProjected.__proto__.keep === true && ({}).polluted === undefined, '__proto__ 作为普通数据投影且不污染全局原型');
const topicOnly = api.verifyIngressToken(api.mintIngressToken(SECRET, { principalId: 'topic-only', kind: 'host', topics: ['plan-a'] }, mintOptions), SECRET, verifyOptions);
ok(api.authorizeProgressChannel(topicOnly, { topics: ['plan-a'] }).topics[0] === 'plan-a', '可信主体 topics 授权与 topic capability 等价');
denialOf(() => api.assertTenantAccess(principal, 'x'.repeat(257)), 'TENANT_REQUIRED', '超长租户标识拒绝');

for (const bad of [NaN, Infinity, -Infinity, 0, -1, 1.5]) {
  denialOf(() => new api.IngressConcurrencyLimiter({ maxConcurrent: bad }), 'CREDENTIAL_UNAVAILABLE', `并发上限拒绝非有限/非正整数值 ${String(bad)}`);
  denialOf(() => new api.NonceReplayGuard({ maxEntries: bad }), 'CREDENTIAL_UNAVAILABLE', `nonce 容量拒绝非法值 ${String(bad)}`);
  denialOf(() => api.readBoundedBody(Readable.from(['x']), { maxBytes: bad, timeoutMs: 100 }), 'CREDENTIAL_UNAVAILABLE', `正文上限拒绝非法值 ${String(bad)}`);
  denialOf(() => api.verifySignedIngressRequest({ method: 'POST', path: '/', headers: signedHeaders, rawBody, secret: SECRET, now: () => fixedNow, toleranceMs: bad }), 'CREDENTIAL_UNAVAILABLE', `时间窗拒绝非法值 ${String(bad)}`);
}
denialOf(() => api.mintIngressToken(SECRET, { principalId: 'bad-kind', kind: 'admin' }, mintOptions), 'MALFORMED_CREDENTIAL', '铸造时拒绝未知主体类型');
denialOf(() => api.verifyIngressToken(token, SECRET, { ...verifyOptions, clockSkewMs: NaN }), 'MALFORMED_CREDENTIAL', '时钟偏差 NaN 不放宽认证');
const mutableSecret = Buffer.from(SECRET);
const frozenSecret = api.assertIngressSecret(mutableSecret);
mutableSecret.fill(0);
ok(frozenSecret.toString() === SECRET, '入口密钥复制冻结，外部修改 Buffer 不影响已校验密钥');

console.log(`\nWP03-INGRESS RESULT ${failed === 0 ? 'PASS' : 'FAIL'} — assertions ${passed + failed}, passed ${passed}, failed ${failed}`);
process.exitCode = failed === 0 ? 0 : 1;
