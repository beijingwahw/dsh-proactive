/**
 * audit-store.ts — WP-01 最小持久审计 sink
 *
 * 约束：
 * - 只接受白名单字段；原始参数、凭据、异常消息一律不得落盘。
 * - append 为同步追加 + fsync；写失败抛出，由网关在产生效果前拒绝。
 * - 审计不可用时拒绝新效果，而不是静默放行。
 */

import fs from 'node:fs';
import { appendJournalRecord } from './durable-jsonl.js';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { OperationPersistenceError, type OperationLedger } from './operation-ledger.js';

export const AUDIT_SCHEMA_VERSION = 'wp01.audit.v1';

export type AuditPhase = 'intent' | 'outcome' | 'denial' | 'replay';
export type AuditOutcome = 'pending' | 'committed' | 'failed' | 'cancelled' | 'indeterminate' | 'denied' | 'replayed';

export interface AuditBudget {
  readonly tokens: number;
  readonly cost: number;
  readonly wallClockMs: number;
}

export interface RedactedAuditRecord {
  readonly schemaVersion: typeof AUDIT_SCHEMA_VERSION;
  readonly phase: AuditPhase;
  readonly decisionId: string;
  readonly recordedAt: number;
  readonly traceId: string;
  readonly contextId?: string;
  readonly principalKind?: string;
  readonly principalId?: string;
  readonly tenantId?: string;
  readonly tool: string;
  readonly action: string;
  readonly toolVersion: string;
  readonly generation: number;
  readonly requestHash: string;
  readonly idempotencyKeyHash?: string;
  readonly budget?: AuditBudget;
  readonly outcome: AuditOutcome;
  readonly denyCode?: string;
  readonly errorName?: string;
  readonly errorCode?: string;
  readonly durationMs?: number;
  readonly committed?: boolean;
}

const RECORD_FIELDS = new Set([
  'schemaVersion', 'phase', 'decisionId', 'recordedAt', 'traceId', 'contextId', 'principalKind', 'principalId',
  'tenantId', 'tool', 'action', 'toolVersion', 'generation', 'requestHash', 'idempotencyKeyHash', 'budget',
  'outcome', 'denyCode', 'errorName', 'errorCode', 'durationMs', 'committed',
]);

const PHASES = new Set<AuditPhase>(['intent', 'outcome', 'denial', 'replay']);
const OUTCOMES = new Set<AuditOutcome>(['pending', 'committed', 'failed', 'cancelled', 'indeterminate', 'denied', 'replayed']);
const SAFE_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const SAFE_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

export class AuditUnavailableError extends Error {
  readonly code = 'AUDIT_UNAVAILABLE';

  constructor(message: string) {
    super(message);
    this.name = 'AuditUnavailableError';
  }
}

function assertFiniteNonNegative(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new AuditUnavailableError(`审计记录字段 ${field} 必须为非负有限数`);
  }
  return value;
}

function sanitizeBudget(input: RedactedAuditRecord['budget']): Readonly<AuditBudget> | undefined {
  if (input === undefined) return undefined;
  if (input === null || typeof input !== 'object') throw new AuditUnavailableError('审计预算字段非法');
  return Object.freeze({
    tokens: assertFiniteNonNegative(input.tokens, 'budget.tokens'),
    cost: assertFiniteNonNegative(input.cost, 'budget.cost'),
    wallClockMs: assertFiniteNonNegative(input.wallClockMs, 'budget.wallClockMs'),
  });
}

function sanitizeString(value: unknown, field: string, pattern?: RegExp): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) {
    throw new AuditUnavailableError(`审计记录字段 ${field} 必须为非空短字符串`);
  }
  if (pattern !== undefined && !pattern.test(value)) throw new AuditUnavailableError(`审计记录字段 ${field} 格式非法`);
  return value;
}

export function sanitizeAuditRecord(input: RedactedAuditRecord): RedactedAuditRecord {
  if (input === null || typeof input !== 'object') throw new AuditUnavailableError('审计记录必须为对象');
  for (const key of Object.keys(input)) {
    if (!RECORD_FIELDS.has(key)) throw new AuditUnavailableError(`审计记录含未声明字段：${key}`);
  }
  if (input.schemaVersion !== AUDIT_SCHEMA_VERSION) throw new AuditUnavailableError('审计记录 schemaVersion 不符');
  if (!PHASES.has(input.phase)) throw new AuditUnavailableError('审计记录 phase 非法');
  if (!OUTCOMES.has(input.outcome)) throw new AuditUnavailableError('审计记录 outcome 非法');
  if (!Number.isInteger(input.generation) || input.generation < 0) throw new AuditUnavailableError('审计记录 generation 非法');
  const record: RedactedAuditRecord = Object.freeze({
    schemaVersion: AUDIT_SCHEMA_VERSION,
    phase: input.phase,
    decisionId: sanitizeString(input.decisionId, 'decisionId'),
    recordedAt: assertFiniteNonNegative(input.recordedAt, 'recordedAt'),
    traceId: sanitizeString(input.traceId, 'traceId'),
    ...(input.contextId !== undefined ? { contextId: sanitizeString(input.contextId, 'contextId') } : {}),
    ...(input.principalKind !== undefined ? { principalKind: sanitizeString(input.principalKind, 'principalKind') } : {}),
    ...(input.principalId !== undefined ? { principalId: sanitizeString(input.principalId, 'principalId') } : {}),
    ...(input.tenantId !== undefined ? { tenantId: sanitizeString(input.tenantId, 'tenantId') } : {}),
    tool: sanitizeString(input.tool, 'tool'),
    action: sanitizeString(input.action, 'action'),
    toolVersion: sanitizeString(input.toolVersion, 'toolVersion'),
    generation: input.generation,
    requestHash: sanitizeString(input.requestHash, 'requestHash', /^[a-f0-9]{64}$/),
    ...(input.idempotencyKeyHash !== undefined ? { idempotencyKeyHash: sanitizeString(input.idempotencyKeyHash, 'idempotencyKeyHash', /^[a-f0-9]{64}$/) } : {}),
    ...(input.budget !== undefined ? { budget: sanitizeBudget(input.budget) } : {}),
    outcome: input.outcome,
    ...(input.denyCode !== undefined ? { denyCode: sanitizeString(input.denyCode, 'denyCode', SAFE_CODE) } : {}),
    ...(input.errorName !== undefined ? { errorName: sanitizeString(input.errorName, 'errorName', SAFE_NAME) } : {}),
    ...(input.errorCode !== undefined ? { errorCode: sanitizeString(input.errorCode, 'errorCode', SAFE_CODE) } : {}),
    ...(input.durationMs !== undefined ? { durationMs: assertFiniteNonNegative(input.durationMs, 'durationMs') } : {}),
    ...(input.committed !== undefined ? { committed: input.committed === true } : {}),
  });
  return record;
}

export interface RedactedAuditSink {
  append(record: RedactedAuditRecord): void;
}

export class ClosedRedactedAuditSink implements RedactedAuditSink {
  append(): never {
    throw new AuditUnavailableError('审计 sink 未配置（fail-closed）');
  }
}

export class InMemoryRedactedAuditSink implements RedactedAuditSink {
  private readonly entries: RedactedAuditRecord[] = [];

  append(record: RedactedAuditRecord): void {
    this.entries.push(sanitizeAuditRecord(record));
  }

  records(): readonly RedactedAuditRecord[] {
    return [...this.entries];
  }
}

function fsyncAppend(filePath: string, line: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const fd = fs.openSync(filePath, 'a', 0o600);
  try {
    fs.writeSync(fd, line, null, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/** 单文件追加式 JSONL 审计存储；每次 append 同步 fsync 后才返回。 */
export class DurableRedactedAuditSink implements RedactedAuditSink {
  readonly filePath: string;

  constructor(filePath: string) {
    if (typeof filePath !== 'string' || filePath.trim().length === 0) throw new AuditUnavailableError('审计文件路径不能为空');
    this.filePath = path.resolve(filePath);
  }

  append(record: RedactedAuditRecord): void {
    const sanitized = sanitizeAuditRecord(record);
    fsyncAppend(this.filePath, `${JSON.stringify(sanitized)}\n`);
  }
}

export interface CheckpointFact {
  readonly operationId: string;
  readonly binding: string;
  readonly attemptHash: string;
  readonly state: 'tool-completed' | 'effect-confirmed';
}

function checkpointFact(value: unknown): CheckpointFact | undefined {
  if (!value || typeof value !== 'object') return;
  const f = value as Partial<CheckpointFact>;
  if (typeof f.operationId !== 'string' || !/^op1\.[a-f0-9]{64}$/.test(f.operationId) ||
      typeof f.binding !== 'string' || !/^[a-f0-9]{64}$/.test(f.binding) ||
      typeof f.attemptHash !== 'string' || !/^[a-f0-9]{64}$/.test(f.attemptHash) ||
      (f.state !== 'tool-completed' && f.state !== 'effect-confirmed')) return;
  return {operationId: f.operationId, binding: f.binding, attemptHash: f.attemptHash, state: f.state};
}

export interface ReconciliationEntry {
  readonly schemaVersion: 'wp01.reconciliation.v1';
  readonly decisionId: string;
  readonly recordedAt: number;
  readonly tool: string;
  readonly action: string;
  readonly requestHash: string;
  readonly effectStatus: 'committed' | 'failed' | 'unknown';
  readonly checkpointFact?: CheckpointFact;
  readonly reason: string;
}

export interface ReconciliationJournal {
  record(entry: ReconciliationEntry): void;
}

export class ClosedReconciliationJournal implements ReconciliationJournal {
  record(): never {
    throw new AuditUnavailableError('对账日志未配置（fail-closed）');
  }
}

function matchesCheckpointEntry(entry: Partial<ReconciliationEntry>, fact: CheckpointFact): boolean {
  return entry.schemaVersion === 'wp01.reconciliation.v1' && entry.reason === 'OPERATION_PERSIST_FAILED'
    && entry.effectStatus === (fact.state === 'effect-confirmed' ? 'committed' : 'unknown');
}

export class DurableReconciliationJournal implements ReconciliationJournal {
  readonly filePath: string;

  constructor(filePath: string) {
    if (typeof filePath !== 'string' || filePath.trim().length === 0) throw new AuditUnavailableError('对账文件路径不能为空');
    this.filePath = path.resolve(filePath);
  }

  /** Positive local evidence applies only to the attempt that produced it. Legacy rows
   * and incomplete writes cannot authorize either execution or a no-effect transition. */
  recoverOperationFacts(operations: OperationLedger): void {
    let raw: string;
    try { raw = fs.readFileSync(this.filePath, 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      let entry: Partial<ReconciliationEntry> | null;
      try { entry = JSON.parse(line); } catch { continue; }
      const fact = checkpointFact(entry?.checkpointFact);
      if (!entry || !fact || !matchesCheckpointEntry(entry, fact)) continue;
      const record = operations.get(fact.operationId);
      if (!record || record.binding !== fact.binding) continue;
      const attempt = record.attempts.find(a => createHash('sha256').update(a.id).digest('hex') === fact.attemptHash);
      if (!attempt || attempt.state === 'goal-verified' || attempt.state === 'effect-confirmed' || attempt.state === fact.state) continue;
      try {
        operations.finish(record.id, attempt.id, fact.state, 'verified-local-checkpoint-journal');
      } catch (error) {
        // The journal survives a second unavailable checkpoint; the ledger keeps the fact in memory.
        if (!(error instanceof OperationPersistenceError)) throw error;
      }
    }
  }

  record(entry: ReconciliationEntry): void {
    if (entry === null || typeof entry !== 'object' || entry.schemaVersion !== 'wp01.reconciliation.v1') {
      throw new AuditUnavailableError('对账记录非法');
    }
    if (entry.effectStatus !== 'committed' && entry.effectStatus !== 'failed' && entry.effectStatus !== 'unknown') {
      throw new AuditUnavailableError('对账记录 effectStatus 非法');
    }
    const fact = checkpointFact(entry.checkpointFact);
    if (entry.checkpointFact !== undefined && (!fact || !matchesCheckpointEntry(entry, fact)))
      throw new AuditUnavailableError('invalid checkpoint fact');
    const sanitized: ReconciliationEntry = Object.freeze({
      schemaVersion: 'wp01.reconciliation.v1',
      decisionId: sanitizeString(entry.decisionId, 'decisionId'),
      recordedAt: assertFiniteNonNegative(entry.recordedAt, 'recordedAt'),
      tool: sanitizeString(entry.tool, 'tool'),
      action: sanitizeString(entry.action, 'action'),
      requestHash: sanitizeString(entry.requestHash, 'requestHash', /^[a-f0-9]{64}$/),
      effectStatus: entry.effectStatus,
      reason: sanitizeString(entry.reason, 'reason', SAFE_CODE),
      ...(fact ? { checkpointFact: fact } : {}),
    });
    appendJournalRecord(this.filePath, sanitized);
  }
}

export function readAuditJsonl(filePath: string): Array<Record<string, unknown>> {
  if (!fs.existsSync(filePath)) return [];
  return fs.readFileSync(filePath, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}
