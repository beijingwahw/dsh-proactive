import crypto from 'node:crypto';
import {
  INGRESS_MAX_TOKEN_TTL_MS,
  IngressDeniedError,
  NonceReplayGuard,
  assertIngressSecret,
  constantTimeEqual,
  hasCapability,
  mintIngressToken,
  positiveIntegerOption,
  verifyIngressToken,
} from '../security/ingress-auth.js';

export const RAFT_RPC_PROTOCOL_VERSION = 1;
export const RAFT_RPC_CAPABILITY = 'raft:rpc';
export const RAFT_ADMIN_CAPABILITY = 'raft:admin';

export const RAFT_RPC_METHODS = [
  'request-vote',
  'append-entries',
  'install-snapshot',
  'probe-log',
  'forward-propose',
  'status',
  'propose',
  'request-vote-response',
  'append-entries-response',
  'install-snapshot-response',
  'probe-log-response',
  'forward-propose-response',
  'status-response',
  'propose-response',
] as const;

export type RaftRpcMethod = typeof RAFT_RPC_METHODS[number];

export interface RaftRpcMessage<T = Record<string, unknown>> {
  protocolVersion: typeof RAFT_RPC_PROTOCOL_VERSION;
  method: RaftRpcMethod;
  senderId: string;
  term: number;
  nonce: string;
  timestamp: number;
  requestHash: string;
  credential: string;
  body: T;
}

export interface RaftRpcVerificationOptions {
  peerSecrets: Readonly<Record<string, string | Buffer>>;
  hostSecrets?: Readonly<Record<string, string | Buffer>>;
  allowedNodeIds: readonly string[];
  now?: () => number;
  clockSkewMs?: number;
  replayGuard?: NonceReplayGuard;
  expectedMethod?: RaftRpcMethod;
}

export interface VerifiedRaftRpc<T = Record<string, unknown>> {
  senderId: string;
  kind: 'host' | 'peer';
  capabilities: string[];
  method: RaftRpcMethod;
  term: number;
  nonce: string;
  requestHash: string;
  body: T;
}

export interface CreateRaftRpcMessageOptions<T> {
  secret: string | Buffer;
  method: RaftRpcMethod;
  senderId: string;
  term: number;
  body: T;
  nonce?: string;
  timestamp?: number;
  randomBytes?: (size: number) => Buffer;
}

function deny(code: ConstructorParameters<typeof IngressDeniedError>[0], message: string): never {
  throw new IngressDeniedError(code, message);
}

function canonicalize(value: unknown, ancestors = new Set<object>()): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) deny('MALFORMED_CREDENTIAL', 'Raft 正文包含非有限数值');
    return value;
  }
  if (typeof value !== 'object') deny('MALFORMED_CREDENTIAL', 'Raft 正文包含不可序列化值');
  if (ancestors.has(value)) deny('MALFORMED_CREDENTIAL', 'Raft 正文包含循环引用');
  ancestors.add(value);
  try {
    if (Array.isArray(value)) return value.map((entry) => canonicalize(entry, ancestors));
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) deny('MALFORMED_CREDENTIAL', 'Raft 正文类型非法');
    const source = value as Record<string, unknown>;
    const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(source).sort()) result[key] = canonicalize(source[key], ancestors);
    return result;
  } finally {
    ancestors.delete(value);
  }
}

export function canonicalRaftRpcBody(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function hashMessage(input: {
  protocolVersion: number;
  method: RaftRpcMethod;
  senderId: string;
  term: number;
  body: unknown;
}): string {
  return crypto.createHash('sha256').update(canonicalRaftRpcBody(input)).digest('hex');
}

function assertMethod(value: unknown): asserts value is RaftRpcMethod {
  if (typeof value !== 'string' || !(RAFT_RPC_METHODS as readonly string[]).includes(value)) {
    deny('MALFORMED_CREDENTIAL', 'Raft RPC 方法非法');
  }
}

function assertNonce(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9._~-]{8,128}$/.test(value)) {
    deny('MALFORMED_CREDENTIAL', 'Raft RPC nonce 非法');
  }
}

export function raftRpcResponseMethod(method: RaftRpcMethod): RaftRpcMethod {
  if (method === 'request-vote') return 'request-vote-response';
  if (method === 'append-entries') return 'append-entries-response';
  if (method === 'install-snapshot') return 'install-snapshot-response';
  if (method === 'probe-log') return 'probe-log-response';
  if (method === 'forward-propose') return 'forward-propose-response';
  if (method === 'status') return 'status-response';
  if (method === 'propose') return 'propose-response';
  deny('MALFORMED_CREDENTIAL', 'Raft RPC 方法不是请求');
}

function raftRpcCredential(method: RaftRpcMethod): { kind: 'host' | 'peer'; capability: string } {
  if (method === 'status' || method === 'propose'
    || method === 'status-response' || method === 'propose-response') {
    return { kind: 'host', capability: RAFT_ADMIN_CAPABILITY };
  }
  return { kind: 'peer', capability: RAFT_RPC_CAPABILITY };
}

export function createRaftRpcMessage<T>(options: CreateRaftRpcMessageOptions<T>): RaftRpcMessage<T> {
  const secret = assertIngressSecret(options.secret);
  assertMethod(options.method);
  if (typeof options.senderId !== 'string' || options.senderId.length === 0 || options.senderId.length > 256) {
    deny('MALFORMED_CREDENTIAL', 'Raft 发送者标识非法');
  }
  if (!Number.isSafeInteger(options.term) || options.term < 0) deny('MALFORMED_CREDENTIAL', 'Raft term 非法');
  const timestamp = options.timestamp ?? Date.now();
  if (!Number.isSafeInteger(timestamp)) deny('MALFORMED_CREDENTIAL', 'Raft 时间戳非法');
  const nonce = options.nonce ?? (options.randomBytes ?? crypto.randomBytes)(18).toString('base64url');
  assertNonce(nonce);
  const requestHash = hashMessage({
    protocolVersion: RAFT_RPC_PROTOCOL_VERSION,
    method: options.method,
    senderId: options.senderId,
    term: options.term,
    body: options.body,
  });
  const credentialRequirement = raftRpcCredential(options.method);
  const credential = mintIngressToken(secret, {
    principalId: options.senderId,
    kind: credentialRequirement.kind,
    capabilities: [credentialRequirement.capability],
    topics: [requestHash],
    ttlMs: INGRESS_MAX_TOKEN_TTL_MS,
    issuedAt: timestamp,
    nonce,
  }, { now: () => timestamp, maxTtlMs: INGRESS_MAX_TOKEN_TTL_MS });
  return {
    protocolVersion: RAFT_RPC_PROTOCOL_VERSION,
    method: options.method,
    senderId: options.senderId,
    term: options.term,
    nonce,
    timestamp,
    requestHash,
    credential,
    body: options.body,
  };
}

export function verifyRaftRpcMessage<T = Record<string, unknown>>(
  payload: unknown,
  options: RaftRpcVerificationOptions,
): VerifiedRaftRpc<T> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) deny('MALFORMED_CREDENTIAL', 'Raft RPC 信封非法');
  const message = payload as Record<string, unknown>;
  if (message.protocolVersion !== RAFT_RPC_PROTOCOL_VERSION) deny('MALFORMED_CREDENTIAL', 'Raft RPC 协议版本不支持');
  assertMethod(message.method);
  if (options.expectedMethod !== undefined && message.method !== options.expectedMethod) deny('MALFORMED_CREDENTIAL', 'Raft RPC 响应方法不匹配');
  if (typeof message.senderId !== 'string' || message.senderId.length === 0 || message.senderId.length > 256) {
    deny('MALFORMED_CREDENTIAL', 'Raft 发送者标识非法');
  }
  const credentialRequirement = raftRpcCredential(message.method);
  if (credentialRequirement.kind === 'peer' && !options.allowedNodeIds.includes(message.senderId)) {
    deny('CAPABILITY_MISSING', 'Raft 发送者不是配置成员');
  }
  const configuredSecret = credentialRequirement.kind === 'peer'
    ? options.peerSecrets[message.senderId]
    : options.hostSecrets?.[message.senderId];
  const secret = assertIngressSecret(configuredSecret);
  if (!Number.isSafeInteger(message.term) || (message.term as number) < 0) deny('MALFORMED_CREDENTIAL', 'Raft term 非法');
  if (!Number.isSafeInteger(message.timestamp)) deny('MALFORMED_CREDENTIAL', 'Raft 时间戳非法');
  assertNonce(message.nonce);
  if (typeof message.requestHash !== 'string' || !/^[a-f0-9]{64}$/.test(message.requestHash)) {
    deny('MALFORMED_CREDENTIAL', 'Raft 正文摘要非法');
  }
  if (typeof message.credential !== 'string' || message.credential.length === 0 || message.credential.length > 8192) {
    deny('MISSING_CREDENTIAL', 'Raft 凭据缺失或格式非法');
  }
  if (!message.body || typeof message.body !== 'object' || Array.isArray(message.body)) {
    deny('MALFORMED_CREDENTIAL', 'Raft 正文非法');
  }
  const now = options.now ? options.now() : Date.now();
  const clockSkewMs = positiveIntegerOption(options.clockSkewMs, 30_000, 'clockSkewMs');
  if (!Number.isSafeInteger(now) || Math.abs(now - (message.timestamp as number)) > clockSkewMs) {
    deny('TIMESTAMP_STALE', 'Raft 时间戳超出容忍窗口');
  }
  const principal = verifyIngressToken(message.credential, secret, {
    now: () => now,
    clockSkewMs,
    maxTtlMs: INGRESS_MAX_TOKEN_TTL_MS,
    expectedNonce: message.nonce,
  });
  if (principal.kind !== credentialRequirement.kind || principal.principalId !== message.senderId
    || !hasCapability(principal, credentialRequirement.capability)) {
    deny('CAPABILITY_MISSING', 'Raft 凭据权限不足');
  }
  if (!principal.topics?.includes(message.requestHash)) {
    deny('INVALID_SIGNATURE', 'Raft 凭据未绑定请求正文');
  }
  const expectedHash = hashMessage({
    protocolVersion: RAFT_RPC_PROTOCOL_VERSION,
    method: message.method,
    senderId: message.senderId,
    term: message.term as number,
    body: message.body,
  });
  if (!constantTimeEqual(expectedHash, message.requestHash as string)) deny('INVALID_SIGNATURE', 'Raft 正文摘要不匹配');
  const replayKey = crypto.createHash('sha256').update(`${message.senderId}\0${message.nonce}`).digest('base64url');
  if (options.replayGuard && !options.replayGuard.consume(replayKey, (message.timestamp as number) + clockSkewMs)) {
    deny('REPLAY_DETECTED', 'Raft nonce 已被使用');
  }
  return {
    senderId: message.senderId,
    kind: credentialRequirement.kind,
    capabilities: principal.capabilities,
    method: message.method,
    term: message.term as number,
    nonce: message.nonce,
    requestHash: message.requestHash,
    body: message.body as T,
  };
}
