import crypto from 'node:crypto';
import type http from 'node:http';
import {
  assertCapability,
  assertTenantAccess,
  describeIngressDenial,
  IngressDeniedError,
  isIngressDeniedError,
  readBoundedBody,
  type IngressPrincipal,
} from '../security/ingress-auth.js';
import type { ChangeEntry, DistributedSync, SyncBatch } from './distributed-sync.js';

export const SYNC_PROTOCOL_VERSION = 1;
export const SYNC_MAX_BATCH_BYTES = 1024 * 1024;
export const SYNC_MAX_CHANGES = 5_000;
export const SYNC_MAX_STRING = 65_536;

const CHANGE_TYPES = new Set<ChangeEntry['type']>([
  'pattern-created',
  'pattern-updated',
  'pattern-deleted',
  'model-profile-updated',
  'feedback-created',
  'stats-updated',
]);
const OUTCOMES = new Set(['excellent', 'good', 'acceptable', 'poor', 'failed']);
const STATS_FIELDS = [
  'totalExecutions',
  'totalSuccesses',
  'totalFailures',
  'totalTokensUsed',
  'totalCostEstimate',
  'averageQualityScore',
  'averageExecutionTime',
] as const;

export class SyncContractError extends Error {
  constructor(message = '同步契约非法') {
    super(message);
    this.name = 'SyncContractError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertString(value: unknown, max = SYNC_MAX_STRING): asserts value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new SyncContractError();
  }
}

export function assertSyncIdentifier(value: unknown): asserts value is string {
  if (typeof value !== 'string' || value.length > 256 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)) {
    throw new SyncContractError('同步节点标识非法');
  }
}

function assertFingerprint(value: unknown): asserts value is string {
  assertString(value, 512);
}

function assertInteger(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): asserts value is number {
  if (!Number.isSafeInteger(value) || (value as number) < min || (value as number) > max) {
    throw new SyncContractError();
  }
}

function assertNumber(value: unknown, min = 0, max = Number.MAX_VALUE): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new SyncContractError();
  }
}

function assertArray(value: unknown, max: number): asserts value is unknown[] {
  if (!Array.isArray(value) || value.length > max) throw new SyncContractError();
}

function assertStringMap(value: unknown, maxEntries = 4096): asserts value is Record<string, string> {
  if (!isRecord(value) || Object.keys(value).length > maxEntries) throw new SyncContractError();
  for (const [key, entry] of Object.entries(value)) {
    assertString(key, 512);
    assertString(entry, 4096);
  }
}

function assertNumberMap(value: unknown, maxEntries = 4096): asserts value is Record<string, number> {
  if (!isRecord(value) || Object.keys(value).length > maxEntries) throw new SyncContractError();
  for (const [key, entry] of Object.entries(value)) {
    assertString(key, 512);
    assertNumber(entry);
  }
}

export function canonicalSyncJson(value: unknown): string {
  const active = new WeakSet<object>();
  const visit = (entry: unknown): unknown => {
    if (entry === null || typeof entry === 'string' || typeof entry === 'boolean') return entry;
    if (typeof entry === 'number') {
      if (!Number.isFinite(entry)) throw new SyncContractError();
      return entry;
    }
    if (typeof entry !== 'object') throw new SyncContractError();
    if (active.has(entry)) throw new SyncContractError();
    active.add(entry);
    try {
      if (Array.isArray(entry)) return entry.map(visit);
      const prototype = Object.getPrototypeOf(entry);
      if (prototype !== Object.prototype && prototype !== null) throw new SyncContractError();
      const record = entry as Record<string, unknown>;
      const keys = Object.keys(record).sort();
      return Object.fromEntries(keys.map((key) => [key, visit(record[key])]));
    } finally {
      active.delete(entry);
    }
  };
  return JSON.stringify(visit(value));
}

export function computeSyncPayloadHash(payload: unknown): string {
  return crypto.createHash('sha256').update(canonicalSyncJson(payload)).digest('hex');
}

export function computeSyncBatchHash(batch: Omit<SyncBatch, 'batchHash'>): string {
  const { batchHash: _batchHash, ...unsigned } = batch as SyncBatch;
  return crypto.createHash('sha256').update(canonicalSyncJson(unsigned)).digest('hex');
}

export function verifySyncBatchHash(batch: SyncBatch): boolean {
  return batch.batchHash === computeSyncBatchHash(batch);
}

function assertPattern(payload: unknown, fingerprint: string): void {
  if (!isRecord(payload) || payload.fingerprint !== fingerprint) throw new SyncContractError();
  assertString(payload.taskSummary);
  assertInteger(payload.frequency, 0);
  assertInteger(payload.firstSeenAt, 0);
  assertInteger(payload.lastSeenAt, payload.firstSeenAt as number);
  assertArray(payload.successfulPlans, 1000);
  assertArray(payload.failureRecords, 1000);
  assertNumber(payload.confidence, 0, 1);
  assertNumber(payload.avgExecutionTime);
  assertNumber(payload.avgQualityScore);
  if (payload.lastDecayAt !== undefined) assertInteger(payload.lastDecayAt, 0);
  if (payload.bestModelCombination !== undefined) assertStringMap(payload.bestModelCombination);
  for (const raw of payload.successfulPlans) {
    if (!isRecord(raw)) throw new SyncContractError();
    assertInteger(raw.timestamp, 0);
    if (!isRecord(raw.plan)) throw new SyncContractError();
    assertString(raw.plan.objective);
    assertString(raw.plan.parallelismStrategy, 4096);
    assertArray(raw.plan.nodes, 1000);
    for (const node of raw.plan.nodes) {
      if (!isRecord(node)) throw new SyncContractError();
      assertString(node.id, 512);
      assertString(node.description);
      assertString(node.type, 512);
      assertArray(node.dependsOn, 1000);
      for (const dependency of node.dependsOn) assertString(dependency, 512);
    }
    assertStringMap(raw.modelAssignments);
    assertNumberMap(raw.qualityScores);
    assertNumber(raw.totalLatency);
    assertNumber(raw.tokenCost);
  }
  for (const raw of payload.failureRecords) {
    if (!isRecord(raw)) throw new SyncContractError();
    assertInteger(raw.timestamp, 0);
    assertString(raw.reason);
    assertString(raw.failedNodeId, 512);
    assertString(raw.failedModelId, 512);
    assertString(raw.errorMessage);
  }
}

function assertModelProfile(payload: unknown, fingerprint: string): void {
  if (!isRecord(payload) || payload.id !== fingerprint) throw new SyncContractError();
  assertString(payload.name);
  assertString(payload.bestTaskType, 512);
  assertString(payload.worstTaskType, 512);
  assertNumber(payload.stability, 0, 1);
  if (!isRecord(payload.taskHistory) || Object.keys(payload.taskHistory).length > 4096) throw new SyncContractError();
  for (const stats of Object.values(payload.taskHistory)) {
    if (!isRecord(stats)) throw new SyncContractError();
    for (const field of ['totalCalls', 'successCount', 'totalLatency', 'totalQualityScore', 'avgQualityScore', 'lastCalledAt']) {
      assertNumber(stats[field]);
    }
    for (const field of ['weightedSuccesses', 'weightedFailures', 'emaQuality', 'lastDecayedAt']) {
      if (stats[field] !== undefined) assertNumber(stats[field]);
    }
  }
  if (!isRecord(payload.costEfficiency) || Object.keys(payload.costEfficiency).length > 4096) throw new SyncContractError();
  for (const value of Object.values(payload.costEfficiency)) assertNumber(value);
}

function assertFeedback(payload: unknown, fingerprint: string): void {
  if (!isRecord(payload) || payload.id !== fingerprint) throw new SyncContractError();
  assertInteger(payload.timestamp, 0);
  assertString(payload.signalType, 512);
  assertString(payload.signalDescription);
  assertString(payload.decision);
  if (typeof payload.outcome !== 'string' || !OUTCOMES.has(payload.outcome)) throw new SyncContractError();
  assertString(payload.outcomeReason);
  // Local host observations cannot be imported as authenticated goal measurements.
  if (payload.goalObservation !== undefined) throw new SyncContractError();
  if (payload.executionPlanId !== undefined) {
    assertString(payload.executionPlanId, 256);
    if (payload.decision !== 'execute') throw new SyncContractError();
  }
  if (payload.lesson !== undefined) assertString(payload.lesson);
  if (payload.chosenModelId !== undefined) assertString(payload.chosenModelId, 512);
  if (payload.predictedConfidence !== undefined) assertNumber(payload.predictedConfidence, 0, 1);
  if (payload.exploration !== undefined && typeof payload.exploration !== 'boolean') throw new SyncContractError();
}

function assertStats(payload: unknown): void {
  if (!isRecord(payload)) throw new SyncContractError();
  for (const field of STATS_FIELDS) assertNumber(payload[field]);
}

function assertChange(change: unknown, sourceNodeId: string, tenantId: string): asserts change is ChangeEntry {
  if (!isRecord(change)) throw new SyncContractError();
  assertString(change.id, 512);
  if (typeof change.type !== 'string' || !CHANGE_TYPES.has(change.type as ChangeEntry['type'])) throw new SyncContractError();
  assertFingerprint(change.fingerprint);
  assertInteger(change.timestamp, 0);
  if (change.sourceNodeId !== sourceNodeId || change.tenantId !== tenantId) throw new SyncContractError();
  assertInteger(change.logicalClock, 1);
  if (typeof change.dataHash !== 'string' || !/^[a-f0-9]{64}$/.test(change.dataHash)) throw new SyncContractError();
  switch (change.type as ChangeEntry['type']) {
    case 'pattern-created':
    case 'pattern-updated':
      assertPattern(change.payload, change.fingerprint);
      break;
    case 'pattern-deleted':
      if (change.payload !== null) throw new SyncContractError();
      break;
    case 'model-profile-updated':
      assertModelProfile(change.payload, change.fingerprint);
      break;
    case 'feedback-created':
      assertFeedback(change.payload, change.fingerprint);
      break;
    case 'stats-updated':
      assertStats(change.payload);
      break;
  }
  if (computeSyncPayloadHash(change.payload) !== change.dataHash) throw new SyncContractError();
}

export function assertValidChangeEntry(change: unknown, sourceNodeId: string, tenantId: string): asserts change is ChangeEntry {
  assertChange(change, sourceNodeId, tenantId);
  if (Buffer.byteLength(canonicalSyncJson(change), 'utf8') > SYNC_MAX_BATCH_BYTES) throw new SyncContractError();
}

export function assertValidSyncBatch(value: unknown): asserts value is SyncBatch {
  if (!isRecord(value)) throw new SyncContractError();
  if (value.protocolVersion !== SYNC_PROTOCOL_VERSION) throw new SyncContractError();
  assertString(value.batchId, 512);
  assertSyncIdentifier(value.sourceNodeId);
  assertSyncIdentifier(value.tenantId);
  assertInteger(value.timestamp, 0);
  assertInteger(value.logicalClock, 1);
  assertArray(value.changes, SYNC_MAX_CHANGES);
  if (value.changes.length === 0) throw new SyncContractError();
  const ids = new Set<string>();
  for (const change of value.changes) {
    assertChange(change, value.sourceNodeId, value.tenantId);
    if (ids.has(change.id) || change.logicalClock > (value.logicalClock as number)) throw new SyncContractError();
    ids.add(change.id);
  }
  if (typeof value.batchHash !== 'string' || !/^[a-f0-9]{64}$/.test(value.batchHash)) throw new SyncContractError();
  const batch = value as unknown as SyncBatch;
  if (Buffer.byteLength(canonicalSyncJson(batch), 'utf8') > SYNC_MAX_BATCH_BYTES || !verifySyncBatchHash(batch)) {
    throw new SyncContractError();
  }
}

export type SyncHttpHandler = (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  principal: IngressPrincipal | null,
) => boolean;

function respondJson(res: http.ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  const contentType = req.headers['content-type'];
  if (typeof contentType !== 'string' || contentType.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    throw new IngressDeniedError('CONTENT_TYPE_UNSUPPORTED', '同步请求必须使用 application/json');
  }
  const body = await readBoundedBody(req, { maxBytes: SYNC_MAX_BATCH_BYTES, timeoutMs: 10_000 });
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    throw new SyncContractError();
  }
}

export function createSyncHttpHandler(sync: DistributedSync): SyncHttpHandler {
  const handlers = sync.createSyncHandlers();
  return (req, res, principal) => {
    const url = new URL(req.url ?? '/', 'http://sync.local');
    if (!url.pathname.startsWith('/sync/')) return false;
    if (!principal) {
      respondJson(res, 401, { ok: false, error: 'MISSING_CREDENTIAL' });
      return true;
    }
    if (url.pathname === '/sync/status') {
      if (req.method !== 'GET') throw new IngressDeniedError('METHOD_NOT_ALLOWED', '状态端点仅支持 GET');
      assertTenantAccess(principal, sync.getStatus().tenantId, 'sync:read');
      respondJson(res, 200, handlers.handleStatus());
      return true;
    }
    if (url.pathname === '/sync/pull') {
      if (req.method !== 'GET') throw new IngressDeniedError('METHOD_NOT_ALLOWED', '拉取端点仅支持 GET');
      void (async () => {
        try {
          const peerId = url.searchParams.get('peerId') ?? '';
          assertTenantAccess(principal, sync.getStatus().tenantId, 'sync:read');
          if (principal.kind === 'peer') {
            if (principal.principalId !== peerId) throw new IngressDeniedError('CAPABILITY_MISSING', '对等体身份不匹配');
          } else {
            assertCapability(principal, 'sync:admin');
          }
          if (!sync.getPeerAvailability(peerId).allowed) {
            throw new IngressDeniedError('CAPABILITY_MISSING', '对等体不可同步');
          }
          const result = handlers.handlePull({ peerId });
          respondJson(res, result.ok ? 200 : 403, {
            protocolVersion: SYNC_PROTOCOL_VERSION,
            tenantId: sync.getStatus().tenantId,
            ...result,
          });
        } catch (error) {
          const denial = isIngressDeniedError(error) ? describeIngressDenial(error) : null;
          respondJson(res, denial?.httpStatus ?? (error instanceof SyncContractError ? 400 : 500), {
            ok: false,
            error: denial?.code ?? (error instanceof SyncContractError ? 'SYNC_CONTRACT_INVALID' : 'SYNC_INTERNAL_ERROR'),
          });
        }
      })();
      return true;
    }
    if (url.pathname === '/sync/push') {
      if (req.method !== 'POST') throw new IngressDeniedError('METHOD_NOT_ALLOWED', '推送端点仅支持 POST');
      void (async () => {
        try {
          const body = await readJsonBody(req);
          assertValidSyncBatch(body);
          assertTenantAccess(principal, sync.getStatus().tenantId, 'sync:write');
          if (principal.kind === 'peer') {
            if (principal.principalId !== body.sourceNodeId) throw new IngressDeniedError('CAPABILITY_MISSING', '对等体身份不匹配');
          } else {
            assertCapability(principal, 'sync:admin');
          }
          if (!sync.getPeerAvailability(body.sourceNodeId).allowed) {
            throw new IngressDeniedError('CAPABILITY_MISSING', '对等体不可同步');
          }
          const result = await handlers.handlePush(body);
          respondJson(res, 200, { protocolVersion: SYNC_PROTOCOL_VERSION, tenantId: sync.getStatus().tenantId, ...result });
        } catch (error) {
          const denial = isIngressDeniedError(error) ? describeIngressDenial(error) : null;
          respondJson(res, denial?.httpStatus ?? (error instanceof SyncContractError ? 400 : 500), {
            ok: false,
            error: denial?.code ?? (error instanceof SyncContractError ? 'SYNC_CONTRACT_INVALID' : 'SYNC_INTERNAL_ERROR'),
          });
        }
      })();
      return true;
    }
    if (url.pathname === '/sync/ack') {
      if (req.method !== 'POST') throw new IngressDeniedError('METHOD_NOT_ALLOWED', '回执端点仅支持 POST');
      void (async () => {
        try {
          const body = await readJsonBody(req);
          if (!isRecord(body)) throw new SyncContractError();
          const peerId = body.peerId;
          assertString(peerId, 256);
          assertInteger(body.clock, 0);
          if (body.protocolVersion !== SYNC_PROTOCOL_VERSION || body.tenantId !== sync.getStatus().tenantId) {
            throw new SyncContractError();
          }
          assertTenantAccess(principal, sync.getStatus().tenantId, 'sync:write');
          if (principal.kind === 'peer') {
            if (principal.principalId !== peerId) throw new IngressDeniedError('CAPABILITY_MISSING', '对等体身份不匹配');
          } else {
            assertCapability(principal, 'sync:admin');
          }
          if (!sync.getPeerAvailability(peerId).allowed) {
            throw new IngressDeniedError('CAPABILITY_MISSING', '对等体不可同步');
          }
          const result = handlers.handleAck({ peerId, clock: body.clock });
          respondJson(res, result.ok ? 200 : 400, { protocolVersion: SYNC_PROTOCOL_VERSION, tenantId: sync.getStatus().tenantId, ...result });
        } catch (error) {
          const denial = isIngressDeniedError(error) ? describeIngressDenial(error) : null;
          respondJson(res, denial?.httpStatus ?? (error instanceof SyncContractError ? 400 : 500), {
            ok: false,
            error: denial?.code ?? (error instanceof SyncContractError ? 'SYNC_CONTRACT_INVALID' : 'SYNC_INTERNAL_ERROR'),
          });
        }
      })();
      return true;
    }
    return false;
  };
}
