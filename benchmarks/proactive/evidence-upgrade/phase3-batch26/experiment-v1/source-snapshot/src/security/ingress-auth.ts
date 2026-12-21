import crypto from 'node:crypto';
import type http from 'node:http';

export type IngressPrincipalKind = 'host' | 'user' | 'peer' | 'service';

export interface IngressPrincipal {
  principalId: string;
  kind: IngressPrincipalKind;
  tenantIds: string[];
  capabilities: string[];
  topics?: string[];
  issuedAt: number;
  expiresAt: number;
}

export type IngressDenyCode =
  | 'MISSING_CREDENTIAL'
  | 'MALFORMED_CREDENTIAL'
  | 'INVALID_SIGNATURE'
  | 'CREDENTIAL_EXPIRED'
  | 'CREDENTIAL_NOT_YET_VALID'
  | 'CREDENTIAL_UNAVAILABLE'
  | 'MTLS_UNTRUSTED'
  | 'LOOPBACK_REQUIRED'
  | 'ORIGIN_DENIED'
  | 'TENANT_REQUIRED'
  | 'TENANT_FORBIDDEN'
  | 'CAPABILITY_MISSING'
  | 'REPLAY_DETECTED'
  | 'TIMESTAMP_STALE'
  | 'BODY_TOO_LARGE'
  | 'REQUEST_TIMEOUT'
  | 'CONCURRENCY_LIMIT'
  | 'METHOD_NOT_ALLOWED'
  | 'CONTENT_TYPE_UNSUPPORTED';

const HTTP_STATUS_BY_CODE: Record<IngressDenyCode, number> = {
  MISSING_CREDENTIAL: 401,
  MALFORMED_CREDENTIAL: 401,
  INVALID_SIGNATURE: 401,
  CREDENTIAL_EXPIRED: 401,
  CREDENTIAL_NOT_YET_VALID: 401,
  CREDENTIAL_UNAVAILABLE: 503,
  MTLS_UNTRUSTED: 403,
  LOOPBACK_REQUIRED: 403,
  ORIGIN_DENIED: 403,
  TENANT_REQUIRED: 400,
  TENANT_FORBIDDEN: 403,
  CAPABILITY_MISSING: 403,
  REPLAY_DETECTED: 409,
  TIMESTAMP_STALE: 401,
  BODY_TOO_LARGE: 413,
  REQUEST_TIMEOUT: 408,
  CONCURRENCY_LIMIT: 429,
  METHOD_NOT_ALLOWED: 405,
  CONTENT_TYPE_UNSUPPORTED: 415,
};

export class IngressDeniedError extends Error {
  readonly code: IngressDenyCode;
  readonly httpStatus: number;

  constructor(code: IngressDenyCode, message: string) {
    super(message);
    this.name = 'IngressDeniedError';
    this.code = code;
    this.httpStatus = HTTP_STATUS_BY_CODE[code];
  }
}

export function isIngressDeniedError(error: unknown): error is IngressDeniedError {
  return error instanceof IngressDeniedError || (typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'IngressDeniedError');
}

/** 结构化的拒绝描述：只含稳定码与固定文案，绝不回显凭据/载荷。 */
export function describeIngressDenial(error: unknown): { code: string; httpStatus: number; message: string } {
  if (isIngressDeniedError(error)) {
    return { code: error.code, httpStatus: error.httpStatus, message: error.message };
  }
  return { code: 'INGRESS_INTERNAL_ERROR', httpStatus: 500, message: '入口认证内部错误' };
}

const MIN_SECRET_BYTES = 32;
const TOKEN_PREFIX = 'dsh1';
const DEFAULT_TOKEN_TTL_MS = 5 * 60 * 1000;
export const INGRESS_MAX_TOKEN_TTL_MS = 5 * 60 * 1000;
const DEFAULT_CLOCK_SKEW_MS = 5_000;

function normalizePositiveInteger(value: number | undefined, fallback: number, field: string): number {
  const candidate = value ?? fallback;
  if (!Number.isSafeInteger(candidate) || candidate <= 0) {
    throw new IngressDeniedError('CREDENTIAL_UNAVAILABLE', `入口配置 ${field} 必须是正整数`);
  }
  return candidate;
}

function secretBuffer(secret: string | Buffer | undefined): Buffer {
  const buffer = typeof secret === 'string' ? Buffer.from(secret, 'utf-8') : secret;
  if (!Buffer.isBuffer(buffer) || buffer.length < MIN_SECRET_BYTES) {
    throw new IngressDeniedError('CREDENTIAL_UNAVAILABLE', '入口签名密钥未配置或长度不足');
  }
  return Buffer.from(buffer);
}

export function constantTimeEqual(left: string | Buffer, right: string | Buffer): boolean {
  const leftBuffer = typeof left === 'string' ? Buffer.from(left, 'utf-8') : left;
  const rightBuffer = typeof right === 'string' ? Buffer.from(right, 'utf-8') : right;
  if (leftBuffer.length !== rightBuffer.length) return false;
  return crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function base64url(buffer: Buffer): string {
  return buffer.toString('base64url');
}

function signatureFor(secret: Buffer, signedPart: string): Buffer {
  return crypto.createHmac('sha256', secret).update(signedPart).digest();
}

export interface IngressTokenInput {
  principalId: string;
  kind: IngressPrincipalKind;
  tenantIds?: string[];
  capabilities?: string[];
  topics?: string[];
  ttlMs?: number;
  issuedAt?: number;
  nonce?: string;
}

export interface IngressTokenOptions {
  now?: () => number;
  clockSkewMs?: number;
  maxTtlMs?: number;
  expectedNonce?: string;
}

function assertStringArray(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || item.length === 0 || item.length > 512)) {
    throw new IngressDeniedError('MALFORMED_CREDENTIAL', `凭据字段 ${field} 非法`);
  }
  return [...new Set(value as string[])];
}

function normalizeClaims(raw: unknown): { principal: IngressPrincipal; nonce?: string } {
  if (!raw || typeof raw !== 'object') {
    throw new IngressDeniedError('MALFORMED_CREDENTIAL', '凭据载荷非法');
  }
  const record = raw as Record<string, unknown>;
  if (typeof record.sub !== 'string' || record.sub.length === 0 || record.sub.length > 256) {
    throw new IngressDeniedError('MALFORMED_CREDENTIAL', '凭据主体非法');
  }
  const kinds: IngressPrincipalKind[] = ['host', 'user', 'peer', 'service'];
  if (typeof record.kind !== 'string' || !kinds.includes(record.kind as IngressPrincipalKind)) {
    throw new IngressDeniedError('MALFORMED_CREDENTIAL', '凭据主体类型非法');
  }
  const issuedAt = typeof record.iat === 'number' && Number.isSafeInteger(record.iat) ? record.iat : NaN;
  const expiresAt = typeof record.exp === 'number' && Number.isSafeInteger(record.exp) ? record.exp : NaN;
  if (!Number.isFinite(issuedAt) || !Number.isFinite(expiresAt) || expiresAt <= issuedAt) {
    throw new IngressDeniedError('MALFORMED_CREDENTIAL', '凭据有效期非法');
  }
  const topics = record.topics === undefined ? undefined : assertStringArray(record.topics, 'topics');
  const nonce = typeof record.jti === 'string' && record.jti.length > 0 && record.jti.length <= 128 ? record.jti : undefined;
  return {
    principal: {
      principalId: record.sub,
      kind: record.kind as IngressPrincipalKind,
      tenantIds: assertStringArray(record.tenants, 'tenants'),
      capabilities: assertStringArray(record.caps, 'caps'),
      topics,
      issuedAt,
      expiresAt,
    },
    nonce,
  };
}

export function mintIngressToken(secret: string | Buffer, input: IngressTokenInput, options: IngressTokenOptions = {}): string {
  const key = secretBuffer(secret);
  const now = options.now ? options.now() : Date.now();
  const issuedAt = input.issuedAt ?? now;
  const ttlMs = input.ttlMs ?? DEFAULT_TOKEN_TTL_MS;
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0 || !Number.isSafeInteger(issuedAt)) {
    throw new IngressDeniedError('MALFORMED_CREDENTIAL', '凭据 TTL 非法');
  }
  const maxTtlMs = options.maxTtlMs ?? 24 * 60 * 60 * 1000;
  if (!Number.isSafeInteger(maxTtlMs) || maxTtlMs <= 0 || ttlMs > maxTtlMs) {
    throw new IngressDeniedError('MALFORMED_CREDENTIAL', '凭据 TTL 超出上限');
  }
  if (typeof input.principalId !== 'string' || input.principalId.length === 0 || input.principalId.length > 256) {
    throw new IngressDeniedError('MALFORMED_CREDENTIAL', '凭据主体非法');
  }
  if (!['host', 'user', 'peer', 'service'].includes(input.kind)) {
    throw new IngressDeniedError('MALFORMED_CREDENTIAL', '凭据主体类型非法');
  }
  const payload = {
    sub: input.principalId,
    kind: input.kind,
    tenants: assertStringArray(input.tenantIds ?? [], 'tenantIds'),
    caps: assertStringArray(input.capabilities ?? [], 'capabilities'),
    ...(input.topics ? { topics: assertStringArray(input.topics, 'topics') } : {}),
    iat: issuedAt,
    exp: issuedAt + ttlMs,
    ...(input.nonce ? { jti: input.nonce } : {}),
  };
  const body = base64url(Buffer.from(JSON.stringify(payload), 'utf-8'));
  const signedPart = `${TOKEN_PREFIX}.${body}`;
  const signature = base64url(signatureFor(key, signedPart));
  return `${signedPart}.${signature}`;
}

export function verifyIngressToken(token: string, secret: string | Buffer, options: IngressTokenOptions = {}): IngressPrincipal {
  const key = secretBuffer(secret);
  if (typeof token !== 'string' || token.length === 0 || token.length > 8192) {
    throw new IngressDeniedError('MALFORMED_CREDENTIAL', '凭据格式非法');
  }
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) {
    throw new IngressDeniedError('MALFORMED_CREDENTIAL', '凭据格式非法');
  }
  let payloadBuffer: Buffer;
  let presentedSignature: Buffer;
  try {
    payloadBuffer = Buffer.from(parts[1], 'base64url');
    presentedSignature = Buffer.from(parts[2], 'base64url');
  } catch {
    throw new IngressDeniedError('MALFORMED_CREDENTIAL', '凭据编码非法');
  }
  if (presentedSignature.length !== 32) {
    throw new IngressDeniedError('INVALID_SIGNATURE', '凭据签名无效');
  }
  const expected = signatureFor(key, `${TOKEN_PREFIX}.${parts[1]}`);
  if (!crypto.timingSafeEqual(expected, presentedSignature)) {
    throw new IngressDeniedError('INVALID_SIGNATURE', '凭据签名无效');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadBuffer.toString('utf-8'));
  } catch {
    throw new IngressDeniedError('MALFORMED_CREDENTIAL', '凭据载荷非法');
  }
  const { principal, nonce } = normalizeClaims(parsed);
  if (options.expectedNonce !== undefined && (typeof options.expectedNonce !== 'string'
    || nonce === undefined || nonce !== options.expectedNonce)) {
    throw new IngressDeniedError('INVALID_SIGNATURE', '凭据与请求 nonce 不匹配');
  }
  const now = options.now ? options.now() : Date.now();
  const skew = options.clockSkewMs ?? DEFAULT_CLOCK_SKEW_MS;
  if (!Number.isFinite(now) || !Number.isSafeInteger(skew) || skew < 0) {
    throw new IngressDeniedError('MALFORMED_CREDENTIAL', '凭据校验时钟非法');
  }
  if (principal.expiresAt <= now - skew) {
    throw new IngressDeniedError('CREDENTIAL_EXPIRED', '凭据已过期');
  }
  if (principal.issuedAt > now + skew) {
    throw new IngressDeniedError('CREDENTIAL_NOT_YET_VALID', '凭据尚未生效');
  }
  if (options.maxTtlMs !== undefined && (!Number.isSafeInteger(options.maxTtlMs) || options.maxTtlMs <= 0 || principal.expiresAt - principal.issuedAt > options.maxTtlMs)) {
    throw new IngressDeniedError('CREDENTIAL_EXPIRED', '凭据有效期超出上限');
  }
  return principal;
}

const CREDENTIAL_QUERY_KEYS = new Set([
  'token',
  'access_token',
  'accesstoken',
  'apikey',
  'api_key',
  'key',
  'secret',
  'sig',
  'signature',
  'auth',
  'authorization',
  'credential',
  'password',
]);

export function assertCredentialFreeUrl(url: URL): void {
  for (const key of url.searchParams.keys()) {
    if (CREDENTIAL_QUERY_KEYS.has(key.toLowerCase())) {
      throw new IngressDeniedError('MALFORMED_CREDENTIAL', '凭据不得经查询参数传递');
    }
  }
}

export interface HttpAuthenticationOptions extends IngressTokenOptions {
  secret: string | Buffer;
  mtlsPrincipals?: Record<string, { principalId: string; kind?: IngressPrincipalKind; tenantIds: string[]; capabilities: string[] }>;
  cookieName?: string;
}

export function assertIngressSecret(secret: string | Buffer | undefined): Buffer {
  return secretBuffer(secret);
}

export function positiveIntegerOption(value: number | undefined, fallback: number, field: string): number {
  return normalizePositiveInteger(value, fallback, field);
}

export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  const normalized = address.toLowerCase();
  return normalized === '127.0.0.1' || normalized === '::1' || normalized === '::ffff:127.0.0.1';
}

export function assertLoopbackRequest(req: http.IncomingMessage): void {
  if (!isLoopbackAddress(req.socket.remoteAddress)) {
    throw new IngressDeniedError('LOOPBACK_REQUIRED', '健康检查仅允许环回访问');
  }
}

export function authenticateAuthorizationHeader(header: string | string[] | undefined, options: IngressTokenOptions & { secret: string | Buffer }): IngressPrincipal {
  if (header === undefined) {
    throw new IngressDeniedError('MISSING_CREDENTIAL', '缺少认证凭据');
  }
  if (Array.isArray(header)) {
    throw new IngressDeniedError('MALFORMED_CREDENTIAL', '认证头重复');
  }
  const match = /^Bearer[ \t]+([A-Za-z0-9._~+/=-]+)$/.exec(header.trim());
  if (!match) {
    throw new IngressDeniedError('MALFORMED_CREDENTIAL', '认证头格式非法');
  }
  return verifyIngressToken(match[1], options.secret, options);
}

function peerFingerprint(req: http.IncomingMessage): string | undefined {
  const socket = req.socket as import('node:tls').TLSSocket;
  if (!socket || socket.authorized !== true || typeof socket.getPeerCertificate !== 'function') return undefined;
  const certificate = socket.getPeerCertificate();
  const fingerprint = certificate && typeof certificate.fingerprint256 === 'string' ? certificate.fingerprint256 : '';
  return fingerprint ? fingerprint.replace(/:/g, '').toUpperCase() : undefined;
}

export function authenticateMutualTls(
  req: http.IncomingMessage,
  principals: NonNullable<HttpAuthenticationOptions['mtlsPrincipals']>,
  options: { now?: () => number } = {},
): IngressPrincipal {
  const fingerprint = peerFingerprint(req);
  if (!fingerprint) {
    throw new IngressDeniedError('MISSING_CREDENTIAL', '未提供受信客户端证书');
  }
  const normalized = Object.entries(principals).find(([key]) => key.replace(/:/g, '').toUpperCase() === fingerprint);
  const entry = normalized?.[1];
  if (!entry) {
    throw new IngressDeniedError('MTLS_UNTRUSTED', '客户端证书不受信');
  }
  const now = options.now ? options.now() : Date.now();
  return {
    principalId: entry.principalId,
    kind: entry.kind ?? 'peer',
    tenantIds: [...entry.tenantIds],
    capabilities: [...entry.capabilities],
    issuedAt: now,
    expiresAt: now + 60_000,
  };
}

function credentialFromCookie(header: string | undefined, cookieName: string): string | undefined {
  if (!cookieName || !/^[A-Za-z0-9_-]{1,64}$/.test(cookieName)) {
    throw new IngressDeniedError('CREDENTIAL_UNAVAILABLE', '会话 Cookie 名称未配置或非法');
  }
  if (!header) return undefined;
  const cookies = header.split(';');
  if (cookies.length > 64) throw new IngressDeniedError('MALFORMED_CREDENTIAL', '会话 Cookie 过多');
  let found: string | undefined;
  for (const item of cookies) {
    const separator = item.indexOf('=');
    if (separator < 0) continue;
    const name = item.slice(0, separator).trim();
    if (name !== cookieName) continue;
    if (found !== undefined) throw new IngressDeniedError('MALFORMED_CREDENTIAL', '会话 Cookie 重复');
    found = item.slice(separator + 1).trim();
  }
  return found;
}

export function authenticateHttpRequest(req: http.IncomingMessage, options: HttpAuthenticationOptions): IngressPrincipal {
  let url: URL;
  try {
    url = new URL(req.url ?? '/', 'http://ingress.local');
  } catch {
    throw new IngressDeniedError('MALFORMED_CREDENTIAL', '请求地址非法');
  }
  assertCredentialFreeUrl(url);
  const header = req.headers.authorization;
  if (header !== undefined) {
    return authenticateAuthorizationHeader(header, options);
  }
  if (options.cookieName) {
    const cookie = credentialFromCookie(req.headers.cookie, options.cookieName);
    if (cookie !== undefined) return verifyIngressToken(cookie, options.secret, options);
  }
  if (options.mtlsPrincipals) {
    return authenticateMutualTls(req, options.mtlsPrincipals, options);
  }
  throw new IngressDeniedError('MISSING_CREDENTIAL', '缺少认证凭据');
}

export function capabilityMatches(granted: string, required: string): boolean {
  if (granted === required || granted === '*') return true;
  return granted.endsWith(':*') && required.startsWith(granted.slice(0, -1));
}

export function hasCapability(principal: IngressPrincipal, capability: string): boolean {
  return principal.capabilities.some((granted) => capabilityMatches(granted, capability));
}

export function assertCapability(principal: IngressPrincipal, capability: string): void {
  if (typeof capability !== 'string' || capability.length === 0) {
    throw new IngressDeniedError('CAPABILITY_MISSING', '所需能力非法');
  }
  if (!hasCapability(principal, capability)) {
    throw new IngressDeniedError('CAPABILITY_MISSING', `缺少能力：${capability}`);
  }
}

export function isTenantAllowed(principal: IngressPrincipal, tenantId: string): boolean {
  return principal.tenantIds.includes('*') || principal.tenantIds.includes(tenantId);
}

export function assertTenantAccess(principal: IngressPrincipal, tenantId: string | undefined, capability?: string): void {
  if (typeof tenantId !== 'string' || tenantId.length === 0 || tenantId.length > 256) {
    throw new IngressDeniedError('TENANT_REQUIRED', '缺少或非法租户标识');
  }
  if (!isTenantAllowed(principal, tenantId)) {
    throw new IngressDeniedError('TENANT_FORBIDDEN', '租户不在授权范围');
  }
  if (capability !== undefined) {
    assertCapability(principal, capability);
  }
}

export function authorizeTopics(principal: IngressPrincipal, requested: string[] | undefined): string[] {
  if (requested === undefined || requested.length === 0) return [];
  const allowed = new Set<string>();
  for (const topic of requested) {
    if (typeof topic !== 'string' || topic.length === 0 || topic.length > 256) {
      throw new IngressDeniedError('CAPABILITY_MISSING', '话题标识非法');
    }
    if (hasCapability(principal, 'progress:read') || hasCapability(principal, `progress:topic:${topic}`) || principal.topics?.includes('*') || principal.topics?.includes(topic)) {
      allowed.add(topic);
      continue;
    }
    throw new IngressDeniedError('CAPABILITY_MISSING', '无权订阅该话题');
  }
  return [...allowed];
}

export interface ProgressChannelRequest {
  topics?: string[];
  offset?: number | null;
  wantsSnapshot?: boolean;
}

export function authorizeProgressChannel(principal: IngressPrincipal, request: ProgressChannelRequest): { topics: string[] } {
  const globalRead = hasCapability(principal, 'progress:read');
  const topicRead = request.topics !== undefined && request.topics.length > 0 && request.topics.every((topic) =>
    hasCapability(principal, `progress:topic:${topic}`) || principal.topics?.includes('*') || principal.topics?.includes(topic));
  if (!globalRead && !topicRead) {
    throw new IngressDeniedError('CAPABILITY_MISSING', '缺少进度读取能力');
  }
  if (request.wantsSnapshot) assertCapability(principal, 'progress:snapshot');
  if (request.offset !== undefined && request.offset !== null) assertCapability(principal, 'progress:replay');
  return { topics: authorizeTopics(principal, request.topics) };
}

export function filterTenantData(principal: IngressPrincipal, value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => filterTenantData(principal, entry)).filter((entry) => entry !== undefined);
  }
  if (value === null || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  const hasTenantId = Object.hasOwn(record, 'tenantId');
  const hasTenantAlias = Object.hasOwn(record, 'tenant_id');
  if (hasTenantId || hasTenantAlias) {
    const tenants = [
      ...(hasTenantId ? [record.tenantId] : []),
      ...(hasTenantAlias ? [record.tenant_id] : []),
    ];
    if (tenants.length === 0 || tenants.some((entry) => typeof entry !== 'string' || !isTenantAllowed(principal, entry))) return undefined;
    if (tenants.some((entry) => entry !== tenants[0])) return undefined;
  }
  const entries: Array<[string, unknown]> = [];
  for (const [key, entry] of Object.entries(record)) {
    const projected = filterTenantData(principal, entry);
    if (projected !== undefined) entries.push([key, projected]);
  }
  return Object.fromEntries(entries);
}

export interface OriginPolicy {
  allowedOrigins?: string[];
  allowSameOrigin?: boolean;
  allowLoopbackOrigins?: boolean;
  allowMissing?: boolean;
}

function normalizeOrigin(value: string): string | undefined {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    if (parsed.username || parsed.password) return undefined;
    return parsed.origin.toLowerCase();
  } catch {
    return undefined;
  }
}

function normalizeHost(value: string | undefined): string | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  const trimmed = value.trim().toLowerCase();
  if (trimmed.includes('/') || trimmed.includes('\\')) return undefined;
  return trimmed;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function assertOriginAllowed(origin: string | undefined, hostHeader: string | undefined, policy: OriginPolicy = {}): string {
  if (origin === undefined || origin === '') {
    if (policy.allowMissing) return 'missing';
    throw new IngressDeniedError('ORIGIN_DENIED', '缺少 Origin');
  }
  if (origin === 'null') {
    throw new IngressDeniedError('ORIGIN_DENIED', 'Origin 非法');
  }
  const normalized = normalizeOrigin(origin);
  if (!normalized) {
    throw new IngressDeniedError('ORIGIN_DENIED', 'Origin 非法');
  }
  const normalizedHost = normalizeHost(hostHeader);
  if (policy.allowSameOrigin !== false && normalizedHost !== undefined) {
    const parsed = new URL(normalized);
    if (parsed.host.toLowerCase() === normalizedHost) return normalized;
    const hostWithoutDefaultPort = normalizedHost.replace(/:(80|443)$/, '');
    if (parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '') + (parsed.port ? `:${parsed.port}` : '') === hostWithoutDefaultPort) return normalized;
  }
  const allowlist = policy.allowedOrigins?.map((entry) => normalizeOrigin(entry));
  if (allowlist?.includes(normalized)) return normalized;
  if (policy.allowLoopbackOrigins) {
    const parsed = new URL(normalized);
    if (LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) return normalized;
  }
  throw new IngressDeniedError('ORIGIN_DENIED', 'Origin 不在允许范围');
}

export interface NonceReplayGuardOptions {
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
}

export class NonceReplayGuard {
  private readonly entries = new Map<string, number>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(options: NonceReplayGuardOptions = {}) {
    this.ttlMs = normalizePositiveInteger(options.ttlMs, 5 * 60 * 1000, 'nonce ttl');
    this.maxEntries = normalizePositiveInteger(options.maxEntries, 10_000, 'nonce capacity');
    this.now = options.now ?? (() => Date.now());
  }

  consume(nonce: string, expiresAt?: number): boolean {
    const now = this.now();
    this.prune(now);
    if (typeof nonce !== 'string' || !/^[A-Za-z0-9._~-]{8,128}$/.test(nonce)) return false;
    if (this.entries.has(nonce)) return false;
    if (this.entries.size >= this.maxEntries) return false;
    const ttlExpiry = now + this.ttlMs;
    this.entries.set(nonce, Math.max(ttlExpiry, Number.isFinite(expiresAt) ? (expiresAt as number) : ttlExpiry));
    return true;
  }

  private prune(now: number): void {
    for (const [nonce, expiry] of this.entries) {
      if (expiry <= now) this.entries.delete(nonce);
    }
  }

  get size(): number {
    return this.entries.size;
  }
}

export interface SignedRequestInput {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  rawBody: Buffer | string;
  secret: string | Buffer;
  now?: () => number;
  toleranceMs?: number;
  maxBodyBytes?: number;
  nonceGuard?: NonceReplayGuard;
  expectedMethod?: string;
  expectedContentTypes?: string[];
}

export interface SignedRequestResult {
  timestampSeconds: number;
  nonce: string;
  bodySha256: string;
}

function singleHeader(value: string | string[] | undefined): string | undefined {
  if (typeof value === 'string') return value;
  return undefined;
}

export function verifySignedIngressRequest(input: SignedRequestInput): SignedRequestResult {
  const key = secretBuffer(input.secret);
  const method = typeof input.method === 'string' ? input.method.toUpperCase() : '';
  if (input.expectedMethod !== undefined && method !== input.expectedMethod.toUpperCase()) {
    throw new IngressDeniedError('METHOD_NOT_ALLOWED', '请求方法不允许');
  }
  if (input.expectedContentTypes && input.expectedContentTypes.length > 0) {
    const contentType = singleHeader(input.headers['content-type'])?.split(';')[0]?.trim().toLowerCase();
    if (!contentType || !input.expectedContentTypes.some((allowed) => allowed.toLowerCase() === contentType)) {
      throw new IngressDeniedError('CONTENT_TYPE_UNSUPPORTED', '请求内容类型不允许');
    }
  }
  const body = typeof input.rawBody === 'string' ? Buffer.from(input.rawBody, 'utf-8') : input.rawBody;
  if (!Buffer.isBuffer(body)) {
    throw new IngressDeniedError('MALFORMED_CREDENTIAL', '请求体非法');
  }
  const maxBodyBytes = normalizePositiveInteger(input.maxBodyBytes, 1024 * 1024, 'body bytes');
  if (body.length > maxBodyBytes) {
    throw new IngressDeniedError('BODY_TOO_LARGE', '请求体超出上限');
  }
  const timestampHeader = singleHeader(input.headers['x-dsh-timestamp']);
  const nonce = singleHeader(input.headers['x-dsh-nonce']);
  const signature = singleHeader(input.headers['x-dsh-signature']);
  if (!timestampHeader || !nonce || !signature) {
    throw new IngressDeniedError('MISSING_CREDENTIAL', '缺少签名凭据');
  }
  if (!/^\d{1,12}$/.test(timestampHeader)) {
    throw new IngressDeniedError('MALFORMED_CREDENTIAL', '签名时间戳非法');
  }
  if (!/^[A-Za-z0-9._~-]{8,128}$/.test(nonce)) {
    throw new IngressDeniedError('MALFORMED_CREDENTIAL', '签名随机数非法');
  }
  if (!/^[A-Fa-f0-9]{64}$/.test(signature)) {
    throw new IngressDeniedError('MALFORMED_CREDENTIAL', '签名格式非法');
  }
  const now = input.now ? input.now() : Date.now();
  const timestampMs = Number(timestampHeader) * 1000;
  const toleranceMs = normalizePositiveInteger(input.toleranceMs, 5 * 60 * 1000, 'timestamp tolerance');
  if (!Number.isFinite(now) || !Number.isSafeInteger(timestampMs) || Math.abs(now - timestampMs) > toleranceMs) {
    throw new IngressDeniedError('TIMESTAMP_STALE', '签名时间戳超出容忍窗口');
  }
  const digest = crypto.createHash('sha256').update(body).digest('hex');
  const signed = `${method}\n${input.path}\n${timestampHeader}\n${nonce}\n${digest}`;
  const expected = crypto.createHmac('sha256', key).update(signed).digest('hex');
  if (!constantTimeEqual(expected.toLowerCase(), signature.toLowerCase())) {
    throw new IngressDeniedError('INVALID_SIGNATURE', '请求签名无效');
  }
  if (input.nonceGuard && !input.nonceGuard.consume(nonce, timestampMs + toleranceMs)) {
    throw new IngressDeniedError('REPLAY_DETECTED', '请求随机数已被使用');
  }
  return { timestampSeconds: Number(timestampHeader), nonce, bodySha256: digest };
}

export interface IngressConcurrencyLimiterOptions {
  maxConcurrent: number;
}

export class IngressConcurrencyLimiter {
  private readonly maxConcurrent: number;
  private inFlight = 0;

  constructor(options: IngressConcurrencyLimiterOptions) {
    this.maxConcurrent = normalizePositiveInteger(options.maxConcurrent, 1, 'concurrency');
  }

  tryAcquire(): () => void {
    if (this.inFlight >= this.maxConcurrent) {
      throw new IngressDeniedError('CONCURRENCY_LIMIT', '并发请求超出上限');
    }
    this.inFlight += 1;
    return this.releaseOnce();
  }

  private releaseOnce(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.inFlight = Math.max(0, this.inFlight - 1);
    };
  }

  get current(): number {
    return this.inFlight;
  }
}

export interface ReadBoundedBodyOptions {
  maxBytes: number;
  timeoutMs: number;
  onTooLarge?: () => void;
}

export function readBoundedBody(stream: NodeJS.ReadableStream, options: ReadBoundedBodyOptions): Promise<Buffer> {
  const maxBytes = normalizePositiveInteger(options.maxBytes, 1, 'body bytes');
  const timeoutMs = normalizePositiveInteger(options.timeoutMs, 1, 'body timeout');
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const timer = setTimeout(() => {
      fail(new IngressDeniedError('REQUEST_TIMEOUT', '请求体读取超时'));
    }, timeoutMs);

    const cleanup = (): void => {
      clearTimeout(timer);
      stream.removeListener('data', onData);
      stream.removeListener('end', onEnd);
      stream.removeListener('error', onError);
      stream.removeListener('aborted', onAborted);
    };
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      stream.pause?.();
      reject(error);
    };
    const onData = (chunk: Buffer | string): void => {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk, 'utf-8') : chunk;
      total += buffer.length;
      if (total > maxBytes) {
        options.onTooLarge?.();
        fail(new IngressDeniedError('BODY_TOO_LARGE', '请求体超出上限'));
        return;
      }
      chunks.push(buffer);
    };
    const onEnd = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(Buffer.concat(chunks));
    };
    const onError = (): void => fail(new IngressDeniedError('MALFORMED_CREDENTIAL', '请求体读取失败'));
    const onAborted = (): void => fail(new IngressDeniedError('REQUEST_TIMEOUT', '请求体读取中断'));
    stream.on('data', onData);
    stream.on('end', onEnd);
    stream.on('error', onError);
    stream.on('aborted', onAborted);
  });
}