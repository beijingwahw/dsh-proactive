/**
 * invocation-gateway.ts — WP-01 唯一调用网关
 *
 * 一条授权内核，两个显式入口：
 * - invoke(...)：异步入口；可等待异步策略/审批，跨 await 后重新校验上下文与注册代际。
 * - invokeSync(...)：同步入口；策略、预算、幂等、审计必须同步完成，绝不返回 Promise。
 *
 * fail-closed：未配置策略/预算/幂等/审计时拒绝；拒绝发生在原始 handler 之前。
 * 审计只写白名单字段；原始参数、凭据与异常消息不落盘。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  ExecutionContextDeniedError,
  executionContextStorage,
  getExecutionContext,
} from './execution-context.js';
import type {
  ExecutionBudget,
  ExecutionContextManager,
  ExecutionContextSnapshot,
  ExecutionScope,
  OpaqueExecutionContext,
} from './execution-context.js';
import { AUDIT_SCHEMA_VERSION } from './audit-store.js';
import type {
  AuditOutcome,
  RedactedAuditRecord,
  RedactedAuditSink,
  ReconciliationJournal,
} from './audit-store.js';
import { ClosedReconciliationJournal } from './audit-store.js';
import { OperationLedger, OperationBlockedError, operationBinding, operationId, type OperationIdentity, type OperationLease } from './operation-ledger.js';

export type GatewayDenyCode =
  | 'UNAUTHENTICATED'
  | 'MISSING_CONTEXT'
  | 'CONTEXT_INVALID'
  | 'CONTEXT_EXPIRED'
  | 'CONTEXT_REVOKED'
  | 'SCOPE_MISMATCH'
  | 'TENANT_MISMATCH'
  | 'TENANT_DISABLED'
  | 'CAPABILITY_MISSING'
  | 'AUDIENCE_MISMATCH'
  | 'PURPOSE_MISMATCH'
  | 'ACTION_NOT_ALLOWED'
  | 'SCHEMA_INVALID'
  | 'BUDGET_EXCEEDED'
  | 'APPROVAL_REQUIRED'
  | 'POLICY_UNAVAILABLE'
  | 'TOOL_DISPOSED'
  | 'GENERATION_MISMATCH'
  | 'AUDIT_UNAVAILABLE'
  | 'IDEMPOTENCY_CONFLICT'
  | 'IDEMPOTENCY_UNAVAILABLE'
  | 'CANCELLED'
  | 'TIMEOUT';

const GATEWAY_DENY_CODES = new Set<GatewayDenyCode>([
  'UNAUTHENTICATED', 'MISSING_CONTEXT', 'CONTEXT_INVALID', 'CONTEXT_EXPIRED', 'CONTEXT_REVOKED', 'SCOPE_MISMATCH',
  'TENANT_MISMATCH', 'TENANT_DISABLED', 'CAPABILITY_MISSING', 'AUDIENCE_MISMATCH', 'PURPOSE_MISMATCH', 'ACTION_NOT_ALLOWED', 'SCHEMA_INVALID', 'BUDGET_EXCEEDED',
  'APPROVAL_REQUIRED', 'POLICY_UNAVAILABLE', 'TOOL_DISPOSED', 'GENERATION_MISMATCH', 'AUDIT_UNAVAILABLE',
  'IDEMPOTENCY_CONFLICT', 'IDEMPOTENCY_UNAVAILABLE', 'CANCELLED', 'TIMEOUT',
]);

export class InvocationDeniedError extends Error {
  readonly code: GatewayDenyCode;
  readonly effectCommitted: boolean;
  readonly executionNotStarted: boolean;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(code: GatewayDenyCode, message: string, options: { effectCommitted?: boolean; executionNotStarted?: boolean; details?: Record<string, unknown> } = {}) {
    super(message);
    this.name = 'InvocationDeniedError';
    this.code = code;
    this.effectCommitted = options.effectCommitted === true;
    this.executionNotStarted = !this.effectCommitted && options.executionNotStarted === true;
    if (options.details !== undefined) this.details = Object.freeze({ ...options.details });
  }
}

export type EffectKind = 'read' | 'write' | 'external';
export type IdempotencyMode = 'none' | 'request-hash' | 'required';

export interface EffectManifest {
  readonly tool: string;
  readonly action: string;
  readonly version: string;
  readonly effect: EffectKind;
  readonly scopes: readonly ExecutionScope[];
  readonly capabilities: readonly string[];
  readonly budget: ExecutionBudget;
  readonly audience?: string;
  readonly purpose?: string;
  readonly tenantScoped?: boolean;
  readonly idempotency?: IdempotencyMode;
  readonly cancellable?: boolean;
}

export interface PolicyRequest {
  readonly tool: string;
  readonly action: string;
  readonly version: string;
  readonly generation: number;
  readonly requestHash: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly context: ExecutionContextSnapshot;
  readonly manifest: EffectManifest;
}

export type PolicyDecision =
  | {
      readonly effect: 'allow';
      readonly budget?: Partial<ExecutionBudget>;
      readonly idempotencyKey?: string;
      readonly approvalRequired?: boolean;
    }
  | {
      readonly effect: 'deny';
      readonly code: GatewayDenyCode;
      readonly reason: string;
    };

export interface PolicyEngine {
  decide(request: PolicyRequest): PolicyDecision | Promise<PolicyDecision>;
}

export interface ApprovalVerifier {
  verify(token: string, requestHash: string, request: PolicyRequest): boolean | Promise<boolean>;
}

export interface BudgetReservationRequest {
  readonly decisionId: string;
  readonly context: ExecutionContextSnapshot;
  readonly tool: string;
  readonly action: string;
  readonly budget: ExecutionBudget;
}

export interface BudgetReservation {
  readonly id: string;
  settle(outcome: 'committed' | 'failed' | 'aborted'): void;
}

export interface BudgetReservationPort {
  reserve(request: BudgetReservationRequest): BudgetReservation;
}

export type IdempotencyBegin =
  | { readonly status: 'fresh' }
  | { readonly status: 'replay'; readonly result: unknown }
  | { readonly status: 'pending' }
  | { readonly status: 'conflict' };

export interface IdempotencyReservationPort {
  begin(key: string, requestHash: string): IdempotencyBegin;
  complete(key: string, requestHash: string, result: unknown): void;
  abort(key: string, requestHash: string): void;
}

export class ClosedPolicyEngine implements PolicyEngine {
  decide(): never {
    throw new Error('策略引擎未配置（fail-closed）');
  }
}

export class ClosedBudgetReservationPort implements BudgetReservationPort {
  reserve(): never {
    throw new Error('预算端口未配置（fail-closed）');
  }
}

/**
 * 本地预算预留：授权额度由上下文与清单共同约束，网关在预留前已做上下界检查；
 * 本端口只保证预留/结算生命周期成对出现，不做跨请求配额池。
 */
export class LocalBudgetReservationPort implements BudgetReservationPort {
  private sequence = 0;

  reserve(): BudgetReservation {
    this.sequence += 1;
    return {
      id: `budget-${this.sequence}`,
      settle: () => undefined,
    };
  }
}

export class ClosedIdempotencyReservationPort implements IdempotencyReservationPort {
  begin(): never {
    throw new Error('幂等端口未配置（fail-closed）');
  }

  complete(): never {
    throw new Error('幂等端口未配置（fail-closed）');
  }

  abort(): never {
    throw new Error('幂等端口未配置（fail-closed）');
  }
}

interface IdempotencyEntry {
  requestHash: string;
  status: 'pending' | 'committed';
  result?: unknown;
  completedAt?: number;
}

/** 进程内幂等存储（测试/单进程缺省；跨进程持久化由后续工作包提供）。 */
export class InMemoryIdempotencyStore implements IdempotencyReservationPort {
  private readonly entries = new Map<string, IdempotencyEntry>();
  private readonly now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? Date.now;
  }

  begin(key: string, requestHash: string): IdempotencyBegin {
    const existing = this.entries.get(key);
    if (existing === undefined) {
      this.entries.set(key, { requestHash, status: 'pending' });
      return { status: 'fresh' };
    }
    if (existing.requestHash !== requestHash) return { status: 'conflict' };
    if (existing.status === 'pending') return { status: 'pending' };
    return { status: 'replay', result: existing.result };
  }

  complete(key: string, requestHash: string, result: unknown): void {
    const existing = this.entries.get(key);
    if (existing === undefined || existing.requestHash !== requestHash) {
      throw new Error('幂等完成记录缺失或请求哈希不符');
    }
    existing.status = 'committed';
    existing.result = result;
    existing.completedAt = this.now();
  }

  abort(key: string, requestHash: string): void {
    const existing = this.entries.get(key);
    if (existing !== undefined && existing.requestHash === requestHash && existing.status === 'pending') {
      this.entries.delete(key);
    }
  }

  prune(maxAgeMs: number): number {
    const cutoff = this.now() - maxAgeMs;
    let removed = 0;
    for (const [key, entry] of this.entries) {
      if (entry.completedAt !== undefined && entry.completedAt < cutoff) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }
}

interface IdempotencyJournalEntry {
  readonly schemaVersion: 'wp01.idempotency.v1';
  readonly key: string;
  readonly requestHash: string;
  readonly op: 'begin' | 'complete' | 'abort';
  readonly at: number;
  readonly result?: unknown;
}

/**
 * 持久化幂等存储：begin/complete/abort 逐笔同步追加并 fsync 到 JSONL，
 * 重启时顺序重放恢复。半行/损坏行跳过（崩溃写尾），未完成的 begin
 * 保持 pending —— 恢复后同键重试一律 IDEMPOTENCY_CONFLICT（fail-closed）。
 * 结果按 JSON 回放；非 JSON 值在回放侧降级为 undefined 并由冲突口径拦下。
 */
export class DurableIdempotencyStore implements IdempotencyReservationPort {
  private readonly entries = new Map<string, IdempotencyEntry>();
  private readonly journalPath: string;
  private readonly now: () => number;

  constructor(options: { path: string; now?: () => number }) {
    this.journalPath = options.path;
    this.now = options.now ?? Date.now;
    this.recover();
  }

  begin(key: string, requestHash: string): IdempotencyBegin {
    const existing = this.entries.get(key);
    if (existing !== undefined) {
      if (existing.requestHash !== requestHash) return { status: 'conflict' };
      if (existing.status === 'pending') return { status: 'pending' };
      return { status: 'replay', result: existing.result };
    }
    this.append({ schemaVersion: 'wp01.idempotency.v1', key, requestHash, op: 'begin', at: this.now() });
    this.entries.set(key, { requestHash, status: 'pending' });
    return { status: 'fresh' };
  }

  complete(key: string, requestHash: string, result: unknown): void {
    const existing = this.entries.get(key);
    if (existing === undefined || existing.requestHash !== requestHash) {
      throw new Error('幂等完成记录缺失或请求哈希不符');
    }
    this.append({ schemaVersion: 'wp01.idempotency.v1', key, requestHash, op: 'complete', at: this.now(), result });
    existing.status = 'committed';
    existing.result = result;
    existing.completedAt = this.now();
  }

  abort(key: string, requestHash: string): void {
    const existing = this.entries.get(key);
    if (existing === undefined || existing.requestHash !== requestHash || existing.status !== 'pending') return;
    this.append({ schemaVersion: 'wp01.idempotency.v1', key, requestHash, op: 'abort', at: this.now() });
    this.entries.delete(key);
  }

  prune(maxAgeMs: number): number {
    const cutoff = this.now() - maxAgeMs;
    let removed = 0;
    for (const [key, entry] of this.entries) {
      if (entry.completedAt !== undefined && entry.completedAt < cutoff) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  private recover(): void {
    let raw: string;
    try {
      raw = fs.readFileSync(this.journalPath, 'utf8');
    } catch {
      return; // 首次运行：无日志
    }
    for (const line of raw.split(/\r?\n/)) {
      if (line.trim().length === 0) continue;
      let entry: IdempotencyJournalEntry;
      try {
        entry = JSON.parse(line) as IdempotencyJournalEntry;
      } catch {
        continue; // 崩溃写尾：跳过半行
      }
      if (entry === null || typeof entry !== 'object' || entry.schemaVersion !== 'wp01.idempotency.v1') continue;
      if (typeof entry.key !== 'string' || typeof entry.requestHash !== 'string') continue;
      if (entry.op === 'begin') {
        this.entries.set(entry.key, { requestHash: entry.requestHash, status: 'pending' });
      } else if (entry.op === 'complete') {
        const existing = this.entries.get(entry.key);
        if (existing !== undefined && existing.requestHash === entry.requestHash) {
          existing.status = 'committed';
          existing.result = entry.result;
          existing.completedAt = entry.at;
        }
      } else if (entry.op === 'abort') {
        const existing = this.entries.get(entry.key);
        if (existing !== undefined && existing.requestHash === entry.requestHash && existing.status === 'pending') {
          this.entries.delete(entry.key);
        }
      }
    }
  }

  private append(entry: IdempotencyJournalEntry): void {
    fs.mkdirSync(path.dirname(this.journalPath), { recursive: true });
    const line = `${JSON.stringify(entry)}\n`;
    const fd = fs.openSync(this.journalPath, 'a');
    try {
      fs.writeSync(fd, line, null, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  }
}

export type GenerationStatus = 'current' | 'stale' | 'disposed';
export type GenerationGuard = (tool: string, generation: number) => GenerationStatus;

export interface ExecutionControl {
  readonly decisionId: string;
  readonly attemptId: string;
  /** Stable remote idempotency key when the adapter actually supports it. */
  readonly operationId?: string;
  readonly context: ExecutionContextSnapshot;
  readonly signal?: AbortSignal;
  readonly deadlineAt?: number;
}

export type ToolExecutor<T = unknown> = (
  args: Readonly<Record<string, unknown>>,
  control: ExecutionControl,
) => T | Promise<T>;

export interface InvocationRequest {
  readonly operation?: OperationIdentity;
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly manifest: EffectManifest;
  readonly generation: number;
  readonly context?: OpaqueExecutionContext;
  readonly validate?: (args: Readonly<Record<string, unknown>>) => string | undefined;
  readonly approvalToken?: string;
  readonly idempotencyKey?: string;
  readonly signal?: AbortSignal;
  readonly deadlineMs?: number;
}

interface PreparedInvocation {
  readonly operation?: OperationIdentity;
  readonly legacyRequestHash: string;
  readonly request: InvocationRequest;
  readonly handle: OpaqueExecutionContext;
  readonly context: ExecutionContextSnapshot;
  readonly args: Readonly<Record<string, unknown>>;
  readonly requestHash: string;
  readonly decisionId: string;
  readonly startedAt: number;
  readonly deadlineAt?: number;
}

interface AllowedInvocation {
  operationLease?: OperationLease;
  readonly prepared: PreparedInvocation;
  readonly budget: ExecutionBudget;
  readonly idempotencyKey?: string;
  readonly reservation?: BudgetReservation;
  readonly idempotencyStarted: boolean;
}

export interface InvocationGatewayOptions {
  readonly operations?: OperationLedger;
  readonly contexts: ExecutionContextManager;
  readonly policy?: PolicyEngine;
  readonly budget?: BudgetReservationPort;
  readonly idempotency?: IdempotencyReservationPort;
  readonly audit?: RedactedAuditSink;
  readonly approval?: ApprovalVerifier;
  readonly reconciliation?: ReconciliationJournal;
  readonly generationGuard?: GenerationGuard;
  readonly now?: () => number;
  readonly policyTimeoutMs?: number;
}

const MAX_DEPTH = 32;
const MAX_KEYS = 4096;
const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

function deny(code: GatewayDenyCode, message: string, options: { effectCommitted?: boolean; details?: Record<string, unknown> } = {}): never {
  throw new InvocationDeniedError(code, message, options);
}

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.keys(value as Record<string, unknown>).sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

function canonicalize(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) deny('SCHEMA_INVALID', '入参嵌套深度超限');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) deny('SCHEMA_INVALID', '入参数字必须为有限数');
    return value;
  }
  if (Array.isArray(value)) {
    const keys = Reflect.ownKeys(value);
    if (keys.length !== value.length + 1 || !keys.includes('length')) deny('SCHEMA_INVALID', '入参数组必须为稠密 JSON 数组');
    const clone: unknown[] = [];
    for (let index = 0; index < value.length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) deny('SCHEMA_INVALID', '入参数组包含非 JSON 属性');
      const item = descriptor.value;
      clone.push(item === undefined ? null : canonicalize(item, depth + 1));
    }
    return Object.freeze(clone);
  }
  if (typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) deny('SCHEMA_INVALID', '入参只允许纯 JSON 对象');
    const keys = Reflect.ownKeys(value);
    if (keys.length > MAX_KEYS) deny('SCHEMA_INVALID', '入参键数量超限');
    const clone: Record<string, unknown> = {};
    for (const key of keys) {
      if (typeof key !== 'string') deny('SCHEMA_INVALID', '入参对象包含符号键');
      if (UNSAFE_KEYS.has(key)) deny('SCHEMA_INVALID', '入参对象包含不安全键');
      const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
      if (!('value' in descriptor) || !descriptor.enumerable) deny('SCHEMA_INVALID', '入参对象包含非 JSON 属性');
      const item = descriptor.value;
      if (item === undefined) continue;
      clone[key] = canonicalize(item, depth + 1);
    }
    return Object.freeze(clone);
  }
  deny('SCHEMA_INVALID', `入参含不支持的类型：${typeof value}`);
}

function normalizeBudget(input: Partial<ExecutionBudget> | undefined, fallback: ExecutionBudget): ExecutionBudget {
  const budget: ExecutionBudget = {
    tokens: input?.tokens ?? fallback.tokens,
    cost: input?.cost ?? fallback.cost,
    wallClockMs: input?.wallClockMs ?? fallback.wallClockMs,
  };
  for (const key of ['tokens', 'cost', 'wallClockMs'] as const) {
    const value = budget[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      deny('POLICY_UNAVAILABLE', `策略返回的预算 ${key} 非法`);
    }
  }
  return Object.freeze(budget);
}

function minBudget(a: ExecutionBudget, b: ExecutionBudget): ExecutionBudget {
  return Object.freeze({
    tokens: Math.min(a.tokens, b.tokens),
    cost: Math.min(a.cost, b.cost),
    wallClockMs: Math.min(a.wallClockMs, b.wallClockMs),
  });
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return value !== null && (typeof value === 'object' || typeof value === 'function') && typeof (value as PromiseLike<unknown>).then === 'function';
}

function redactError(error: unknown): { name: string; code?: string } {
  if (error instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(error.name)) {
    const rawCode = (error as Error & { code?: unknown }).code;
    const code = typeof rawCode === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(rawCode) ? rawCode : undefined;
    return { name: error.name, ...(code !== undefined ? { code } : {}) };
  }
  return { name: 'Error' };
}

function validateManifest(manifest: EffectManifest): void {
  if (manifest === null || typeof manifest !== 'object') deny('ACTION_NOT_ALLOWED', '缺少 effect manifest');
  for (const field of ['tool', 'action', 'version'] as const) {
    const value = manifest[field];
    if (typeof value !== 'string' || value.trim().length === 0) deny('ACTION_NOT_ALLOWED', `effect manifest 缺少 ${field}`);
  }
  if (!['read', 'write', 'external'].includes(manifest.effect)) deny('ACTION_NOT_ALLOWED', 'effect manifest effect 非法');
  if (!Array.isArray(manifest.scopes) || manifest.scopes.length === 0) deny('ACTION_NOT_ALLOWED', 'effect manifest scopes 为空');
  if (!Array.isArray(manifest.capabilities)) deny('ACTION_NOT_ALLOWED', 'effect manifest capabilities 非法');
  normalizeBudget(manifest.budget, { tokens: 0, cost: 0, wallClockMs: 0 });
}

function mapContextDenial(error: unknown): never {
  if (error instanceof ExecutionContextDeniedError) {
    const code: GatewayDenyCode = error.code === 'DISPOSED' ? 'TOOL_DISPOSED' : error.code;
    throw new InvocationDeniedError(code, error.message);
  }
  throw error;
}

export class InvocationGateway {
  private readonly operations: OperationLedger;
  private readonly contexts: ExecutionContextManager;
  private readonly policy: PolicyEngine;
  private readonly budgetPort: BudgetReservationPort;
  private readonly idempotencyPort: IdempotencyReservationPort;
  private readonly audit: RedactedAuditSink;
  private readonly approval?: ApprovalVerifier;
  private readonly reconciliation: ReconciliationJournal;
  private readonly generationGuard?: GenerationGuard;
  private readonly now: () => number;
  private readonly policyTimeoutMs: number;
  private sequence = 0;
  private closed = false;

  constructor(options: InvocationGatewayOptions) {
    this.operations = options.operations ?? new OperationLedger({ now: options.now });
    this.contexts = options.contexts;
    this.policy = options.policy ?? new ClosedPolicyEngine();
    this.budgetPort = options.budget ?? new ClosedBudgetReservationPort();
    this.idempotencyPort = options.idempotency ?? new ClosedIdempotencyReservationPort();
    this.audit = options.audit ?? {
      append: () => {
        throw new Error('审计 sink 未配置（fail-closed）');
      },
    };
    this.approval = options.approval;
    this.reconciliation = options.reconciliation ?? new ClosedReconciliationJournal();
    this.generationGuard = options.generationGuard;
    this.now = options.now ?? Date.now;
    this.policyTimeoutMs = options.policyTimeoutMs ?? 5_000;
  }

  async invoke<T = unknown>(request: InvocationRequest, execute: ToolExecutor<T>): Promise<T> {
    let started = false;
    try {
      const prepared = this.prepare(request);
      return await this.runAsync(prepared, (args, control) => { started = true; return execute(args, control); });
    } catch (error) {
      if (!started && error instanceof InvocationDeniedError) {
        throw new InvocationDeniedError(error.code, error.message, { effectCommitted: error.effectCommitted, executionNotStarted: true, details: error.details });
      }
      if (started && error instanceof InvocationDeniedError && error.executionNotStarted) {
        throw new InvocationDeniedError(error.code, error.message, { effectCommitted: error.effectCommitted, details: error.details });
      }
      throw error;
    }
  }

  invokeSync<T = unknown>(request: InvocationRequest, execute: ToolExecutor<T>): T {
    let started = false;
    try {
      const prepared = this.prepare(request);
      return this.runSync(prepared, (args, control) => { started = true; return execute(args, control); });
    } catch (error) {
      if (!started && error instanceof InvocationDeniedError) {
        throw new InvocationDeniedError(error.code, error.message, { effectCommitted: error.effectCommitted, executionNotStarted: true, details: error.details });
      }
      if (started && error instanceof InvocationDeniedError && error.executionNotStarted) {
        throw new InvocationDeniedError(error.code, error.message, { effectCommitted: error.effectCommitted, details: error.details });
      }
      throw error;
    }
  }

  dispose(): void {
    this.closed = true;
  }

  requireContext(requirements: {
    readonly scope?: ExecutionScope;
    readonly tenantId?: string;
    readonly capabilities?: readonly string[];
    readonly audience?: string;
    readonly purpose?: string;
    readonly maxBudget?: Partial<ExecutionBudget>;
  } = {}): ExecutionContextSnapshot {
    if (this.closed) deny('TOOL_DISPOSED', '调用网关已销毁');
    const handle = getExecutionContext();
    if (handle === undefined) deny('MISSING_CONTEXT', '缺少可信执行上下文（拒绝在无授权下操作）');
    try {
      return this.contexts.resolve(handle, requirements);
    } catch (error) {
      mapContextDenial(error);
    }
  }

  private prepare(request: InvocationRequest): PreparedInvocation {
    if (this.closed) deny('TOOL_DISPOSED', '调用网关已销毁');
    validateManifest(request.manifest);
    if (request.manifest.tool !== request.tool) deny('ACTION_NOT_ALLOWED', 'effect manifest 与 Tool 名不符');
    if (!Number.isInteger(request.generation) || request.generation < 0) deny('GENERATION_MISMATCH', '注册代际非法');

    const handle = request.context ?? getExecutionContext();
    if (handle === undefined) deny('MISSING_CONTEXT', '缺少可信执行上下文（拒绝在无授权下调用）');

    let context: ExecutionContextSnapshot;
    try {
      context = this.contexts.resolve(handle!, {
        capabilities: request.manifest.capabilities,
        ...(request.manifest.audience !== undefined ? { audience: request.manifest.audience } : {}),
        ...(request.manifest.purpose !== undefined ? { purpose: request.manifest.purpose } : {}),
        maxBudget: request.manifest.budget,
      });
    } catch (error) {
      mapContextDenial(error);
    }
    if (!request.manifest.scopes.includes(context.scope)) {
      deny('SCOPE_MISMATCH', `Tool ${request.tool} 不接受 ${context.scope} 作用域`);
    }
    if (request.manifest.tenantScoped === true && context.tenantId === undefined) {
      deny('TENANT_MISMATCH', `Tool ${request.tool} 需要 tenant 作用域`);
    }
    if (request.signal?.aborted === true) deny('CANCELLED', '调用已取消');
    this.assertGeneration(request.tool, request.generation);

    const frozenArgs = canonicalize(request.args ?? {}) as Readonly<Record<string, unknown>>;
    if (request.validate !== undefined) {
      const rejection = request.validate(frozenArgs);
      if (typeof rejection === 'string') deny('SCHEMA_INVALID', `Tool ${request.tool} 入参校验失败: ${rejection}`);
    }
    const suppliedOperation = request.operation ?? this.operations.pendingIdentity(operationBinding(request.tool, frozenArgs));
    const legacyRequestHash = sha256(stableStringify({ tool: request.tool, action: request.manifest.action, version: request.manifest.version, args: frozenArgs }));
    const requestHash = sha256(stableStringify({
      tool: request.tool,
      action: request.manifest.action,
      version: request.manifest.version,
      args: frozenArgs,
      ...(context.tenantId === undefined ? {} : { tenantId: context.tenantId }),
      ...(suppliedOperation ? { operation: { ...suppliedOperation, ...(context.tenantId === undefined ? {} : { tenantId: context.tenantId }) } } : {}),
    }));
    if (suppliedOperation?.tenantId !== undefined && suppliedOperation.tenantId !== context.tenantId) {
      deny('TENANT_MISMATCH', 'business operation tenant does not match execution context');
    }
    const operation = suppliedOperation ? { ...suppliedOperation, ...(context.tenantId === undefined ? {} : { tenantId: context.tenantId }) }
      : request.manifest.effect === 'read' ? undefined : {
        ...(context.tenantId === undefined ? {} : { tenantId: context.tenantId }),
        instanceId: request.idempotencyKey ? `legacy:${request.tool}:${sha256(request.idempotencyKey)}` : `invocation:${crypto.randomUUID()}`,
        occurrence: 'once',
      };
    if (operation) operationId(operation); // Validate before any effect or reservation.

    const startedAt = this.now();
    this.sequence += 1;
    const decisionId = `dec-${startedAt.toString(36)}-${this.sequence.toString(36)}`;
    const deadlineMs = request.deadlineMs ?? request.manifest.budget.wallClockMs;
    const deadlineAt = deadlineMs > 0 ? startedAt + deadlineMs : undefined;
    return {
      request,
      ...(operation ? { operation } : {}),
      legacyRequestHash,
      handle: handle!,
      context,
      args: frozenArgs,
      requestHash,
      decisionId,
      startedAt,
      ...(deadlineAt !== undefined ? { deadlineAt } : {}),
    };
  }

  private async runAsync<T>(prepared: PreparedInvocation, execute: ToolExecutor<T>): Promise<T> {
    let decision: PolicyDecision;
    try {
      decision = await this.decideAsync(prepared);
      if (decision.effect === 'deny') this.denyWithAudit(prepared, decision.code, decision.reason);
    } catch (error) {
      if (error instanceof InvocationDeniedError) throw error;
      this.denyWithAudit(prepared, 'POLICY_UNAVAILABLE', '策略评估异常（fail-closed）');
    }
    let allowed: AllowedInvocation;
    try {
      allowed = await this.authorizeAsync(prepared, decision!);
    } catch (error) {
      if (isReplaySignal(error)) return error.result as T;
      throw error;
    }
    return this.executeAsync(prepared, allowed, execute);
  }

  private runSync<T>(prepared: PreparedInvocation, execute: ToolExecutor<T>): T {
    let decision: PolicyDecision;
    try {
      const raw = this.policy.decide(this.policyRequest(prepared));
      if (isThenable(raw)) {
        void Promise.resolve(raw).catch(() => undefined);
        this.denyWithAudit(prepared, 'POLICY_UNAVAILABLE', '同步入口不允许 Promise 策略（fail-closed）');
      }
      decision = raw as PolicyDecision;
      if (decision === null || typeof decision !== 'object') deny('POLICY_UNAVAILABLE', '策略返回非法决策');
      if (decision.effect === 'deny') this.denyWithAudit(prepared, decision.code, decision.reason);
      if (decision.effect !== 'allow') deny('POLICY_UNAVAILABLE', '策略返回非法决策');
    } catch (error) {
      if (error instanceof InvocationDeniedError) throw error;
      this.denyWithAudit(prepared, 'POLICY_UNAVAILABLE', '策略评估异常（fail-closed）');
    }
    let allowed: AllowedInvocation;
    try {
      allowed = this.authorizeSync(prepared, decision!);
    } catch (error) {
      if (isReplaySignal(error)) return error.result as T;
      throw error;
    }
    return this.executeSync(prepared, allowed, execute);
  }

  private policyRequest(prepared: PreparedInvocation): PolicyRequest {
    return {
      tool: prepared.request.tool,
      action: prepared.request.manifest.action,
      version: prepared.request.manifest.version,
      generation: prepared.request.generation,
      requestHash: prepared.requestHash,
      args: prepared.args,
      context: prepared.context,
      manifest: prepared.request.manifest,
    };
  }

  private async decideAsync(prepared: PreparedInvocation): Promise<PolicyDecision> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const decision = this.policy.decide(this.policyRequest(prepared));
      if (!isThenable(decision)) return this.assertDecision(decision);
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('policy-timeout')), Math.max(1, this.policyTimeoutMs));
      });
      const resolved = await Promise.race([Promise.resolve(decision), timeout]);
      return this.assertDecision(resolved);
    } catch {
      throw new InvocationDeniedError('POLICY_UNAVAILABLE', '策略评估异常或超时（fail-closed）');
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private assertDecision(decision: PolicyDecision): PolicyDecision {
    if (decision === null || typeof decision !== 'object') deny('POLICY_UNAVAILABLE', '策略返回非法决策');
    if (decision.effect === 'allow') return decision;
    if (decision.effect === 'deny') {
      if (!GATEWAY_DENY_CODES.has(decision.code)) deny('POLICY_UNAVAILABLE', '策略拒绝码非法');
      return decision;
    }
    deny('POLICY_UNAVAILABLE', '策略返回未知决策');
  }

  private async authorizeAsync(prepared: PreparedInvocation, decision: PolicyDecision): Promise<AllowedInvocation> {
    this.revalidate(prepared);
    await this.assertApprovalAsync(prepared, decision);
    this.revalidate(prepared);
    const allowed = this.reserve(prepared, decision);
    this.appendIntent(prepared, allowed);
    return allowed;
  }

  private authorizeSync(prepared: PreparedInvocation, decision: PolicyDecision): AllowedInvocation {
    this.revalidate(prepared);
    this.assertApprovalSync(prepared, decision);
    this.revalidate(prepared);
    const allowed = this.reserve(prepared, decision);
    this.appendIntent(prepared, allowed);
    return allowed;
  }

  private revalidate(prepared: PreparedInvocation): void {
    try {
      this.contexts.resolve(prepared.handle, {
        capabilities: prepared.request.manifest.capabilities,
        ...(prepared.request.manifest.audience !== undefined ? { audience: prepared.request.manifest.audience } : {}),
        ...(prepared.request.manifest.purpose !== undefined ? { purpose: prepared.request.manifest.purpose } : {}),
        maxBudget: prepared.request.manifest.budget,
      });
    } catch (error) {
      mapContextDenial(error);
    }
    this.assertGeneration(prepared.request.tool, prepared.request.generation);
    if (prepared.request.signal?.aborted === true) this.denyWithAudit(prepared, 'CANCELLED', '调用已取消');
    if (prepared.deadlineAt !== undefined && this.now() >= prepared.deadlineAt) {
      this.denyWithAudit(prepared, 'TIMEOUT', '调用超出截止时间');
    }
  }

  private assertApprovalSync(prepared: PreparedInvocation, decision: PolicyDecision): void {
    if (decision.effect !== 'allow' || decision.approvalRequired !== true) return;
    const token = prepared.request.approvalToken;
    const verifier = this.approval;
    if (verifier === undefined || typeof token !== 'string' || token.length === 0) {
      this.denyWithAudit(prepared, 'APPROVAL_REQUIRED', '该动作需要绑定请求哈希的审批');
    }
    const verdict = verifier!.verify(token!, prepared.requestHash, this.policyRequest(prepared));
    if (isThenable(verdict)) {
      void Promise.resolve(verdict).catch(() => undefined);
      this.denyWithAudit(prepared, 'APPROVAL_REQUIRED', '同步入口不允许 Promise 审批');
    }
    if (verdict !== true) this.denyWithAudit(prepared, 'APPROVAL_REQUIRED', '审批未通过');
  }

  private async assertApprovalAsync(prepared: PreparedInvocation, decision: PolicyDecision): Promise<void> {
    if (decision.effect !== 'allow' || decision.approvalRequired !== true) return;
    const token = prepared.request.approvalToken;
    const verifier = this.approval;
    if (verifier === undefined || typeof token !== 'string' || token.length === 0) {
      this.denyWithAudit(prepared, 'APPROVAL_REQUIRED', '该动作需要绑定请求哈希的审批');
    }
    let verdict: boolean;
    try {
      verdict = await verifier!.verify(token!, prepared.requestHash, this.policyRequest(prepared));
    } catch {
      this.denyWithAudit(prepared, 'APPROVAL_REQUIRED', '审批校验异常（fail-closed）');
    }
    if (verdict! !== true) this.denyWithAudit(prepared, 'APPROVAL_REQUIRED', '审批未通过');
  }

  private reserve(prepared: PreparedInvocation, decision: PolicyDecision): AllowedInvocation {
    if (decision.effect !== 'allow') deny('POLICY_UNAVAILABLE', '内部错误：非 allow 决策进入预留阶段');
    const budget = minBudget(normalizeBudget(decision.budget, prepared.request.manifest.budget), prepared.request.manifest.budget);
    for (const key of ['tokens', 'cost', 'wallClockMs'] as const) {
      if (budget[key] > prepared.context.budget[key]) {
        this.denyWithAudit(prepared, 'BUDGET_EXCEEDED', `执行预算 ${key} 超出上下文额度`);
      }
    }

    const explicitOperation = prepared.request.operation ?? this.operations.pendingIdentity(operationBinding(prepared.request.tool, prepared.args));
    const configuredKey = prepared.request.idempotencyKey ?? decision.idempotencyKey ?? (explicitOperation && prepared.operation ? operationId(prepared.operation) : undefined);
    const mode = prepared.request.manifest.idempotency ?? 'none';
    if (mode === 'required' && (typeof configuredKey !== 'string' || configuredKey.length === 0)) {
      this.denyWithAudit(prepared, 'IDEMPOTENCY_UNAVAILABLE', '该动作要求幂等键');
    }
    const rawKey = typeof configuredKey === 'string' && configuredKey.length > 0
      ? configuredKey
      : mode === 'request-hash' ? prepared.legacyRequestHash : undefined;
    if (rawKey !== undefined && rawKey.length > 512) {
      this.denyWithAudit(prepared, 'IDEMPOTENCY_UNAVAILABLE', '幂等键过长');
    }
    // Preserve persisted legacy keys. Renaming them would bypass existing effects.
    // Tenant/business identity is in requestHash; old unscoped entries conflict
    // until reconciled. New business keys are already scoped operation IDs.
    const idempotencyKey = rawKey;

    if (idempotencyKey !== undefined) {
      let begin: IdempotencyBegin;
      try {
        begin = this.idempotencyPort.begin(idempotencyKey, prepared.requestHash);
      } catch {
        this.denyWithAudit(prepared, 'IDEMPOTENCY_UNAVAILABLE', '幂等存储不可用（fail-closed）');
      }
      if (begin!.status === 'pending') this.denyWithAudit(prepared, 'IDEMPOTENCY_CONFLICT', '同一幂等键的请求仍在执行');
      if (begin!.status === 'conflict') this.denyWithAudit(prepared, 'IDEMPOTENCY_CONFLICT', '同一幂等键绑定了不同请求');
      if (begin!.status === 'replay') {
        this.appendReplay(prepared, idempotencyKey);
        throw new ReplaySignal(begin!.result);
      }
    }

    let reservation: BudgetReservation;
    try {
      reservation = this.budgetPort.reserve({
        decisionId: prepared.decisionId,
        context: prepared.context,
        tool: prepared.request.tool,
        action: prepared.request.manifest.action,
        budget,
      });
    } catch {
      if (idempotencyKey !== undefined) this.safeAbortIdempotency(idempotencyKey, prepared.requestHash);
      this.denyWithAudit(prepared, 'BUDGET_EXCEEDED', '预算预留失败（fail-closed）');
    }
    return {
      prepared,
      budget,
      ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
      reservation: reservation!,
      idempotencyStarted: idempotencyKey !== undefined,
    };
  }

  private appendIntent(prepared: PreparedInvocation, allowed: AllowedInvocation): void {
    try {
      this.audit.append(this.buildRecord(prepared, 'intent', 'pending', {
        budget: allowed.budget,
        ...(allowed.idempotencyKey !== undefined ? { idempotencyKeyHash: sha256(allowed.idempotencyKey) } : {}),
      }));
    } catch {
      this.abortAllowed(allowed);
      this.denyWithAudit(prepared, 'AUDIT_UNAVAILABLE', '效果前审计写入失败（fail-closed）');
    }
  }

  private async executeAsync<T>(prepared: PreparedInvocation, allowed: AllowedInvocation, execute: ToolExecutor<T>): Promise<T> {
    this.startOperation(prepared, allowed);
    const control: ExecutionControl = {
      decisionId: prepared.decisionId,
      attemptId: allowed.operationLease?.attemptId ?? prepared.context.attemptId ?? prepared.decisionId,
      ...(allowed.operationLease ? { operationId: allowed.operationLease.operationId } : {}),
      context: prepared.context,
      ...(prepared.request.signal !== undefined ? { signal: prepared.request.signal } : {}),
      ...(prepared.deadlineAt !== undefined ? { deadlineAt: prepared.deadlineAt } : {}),
    };
    let result: T;
    try {
      result = await executionContextStorage.run(prepared.handle, () => Promise.resolve(execute(prepared.args, control))) as T;
    } catch (error) {
      this.finishFailure(prepared, allowed, error);
      throw error;
    }
    return this.finishSuccess(prepared, allowed, result);
  }

  private executeSync<T>(prepared: PreparedInvocation, allowed: AllowedInvocation, execute: ToolExecutor<T>): T {
    this.startOperation(prepared, allowed);
    const control: ExecutionControl = {
      decisionId: prepared.decisionId,
      attemptId: allowed.operationLease?.attemptId ?? prepared.context.attemptId ?? prepared.decisionId,
      ...(allowed.operationLease ? { operationId: allowed.operationLease.operationId } : {}),
      context: prepared.context,
      ...(prepared.request.signal !== undefined ? { signal: prepared.request.signal } : {}),
      ...(prepared.deadlineAt !== undefined ? { deadlineAt: prepared.deadlineAt } : {}),
    };
    let result: T;
    let pendingPromise = false;
    try {
      const raw = executionContextStorage.run(prepared.handle, () => execute(prepared.args, control));
      if (isThenable(raw)) {
        pendingPromise = true;
        // 同步调用者立即收到拒绝，但 handler 的效果尚未结算：幂等预留必须保持 pending，
        // 直至 Promise 兑现或拒绝，避免同一请求在首次副作用进行中并发重跑。
        void Promise.resolve(raw).then(
          (result) => {
            try {
              this.finishSuccess(prepared, allowed, result);
            } catch {
              // 提交/审计失败已对账；同步调用者已收到结果尚未知的拒绝。
            }
          },
          (error) => {
            try {
              this.finishFailure(prepared, allowed, error);
            } catch {
              // 结算回调不得产生无人处理的拒绝；原始拒绝已由调用方获知。
            }
          },
        );
        this.denyWithAudit(prepared, 'ACTION_NOT_ALLOWED', '同步入口的 handler 返回了 Promise；执行结果尚未知', false);
      }
      result = raw as T;
    } catch (error) {
      if (!pendingPromise) this.finishFailure(prepared, allowed, error);
      throw error;
    }
    return this.finishSuccess(prepared, allowed, result);
  }

  private finishSuccess<T>(prepared: PreparedInvocation, allowed: AllowedInvocation, result: T): T {
    this.finishOperation(allowed, 'tool-completed', 'handler-returned-success');
    if (allowed.idempotencyKey !== undefined) {
      try {
        this.idempotencyPort.complete(allowed.idempotencyKey, prepared.requestHash, result);
      } catch {
        this.reconcile(prepared, 'committed', 'IDEMPOTENCY_COMMIT_FAILED');
        this.settleBudget(allowed, 'committed');
        this.denyWithAudit(prepared, 'IDEMPOTENCY_UNAVAILABLE', '幂等完成写入失败（效果已提交）', true);
      }
    }
    try {
      this.audit.append(this.buildRecord(prepared, 'outcome', 'committed', {
        budget: allowed.budget,
        committed: true,
        ...(allowed.idempotencyKey !== undefined ? { idempotencyKeyHash: sha256(allowed.idempotencyKey) } : {}),
      }));
    } catch {
      this.reconcile(prepared, 'committed', 'AUDIT_OUTCOME_FAILED');
      this.settleBudget(allowed, 'committed');
      this.denyWithAudit(prepared, 'AUDIT_UNAVAILABLE', '提交后审计写入失败，已记录对账状态', true);
    }
    this.settleBudget(allowed, 'committed');
    return result;
  }

  private finishFailure(prepared: PreparedInvocation, allowed: AllowedInvocation, error: unknown): void {
    const committed = error !== null && typeof error === 'object' && 'effectCommitted' in error && error.effectCommitted === true;
    const state = committed ? 'effect-confirmed' : prepared.request.manifest.effect === 'read' ? 'not-executed' : 'outcome-unknown';
    this.finishOperation(allowed, state, committed ? 'handler-confirmed-effect' : 'handler-threw');
    if (state === 'not-executed' && allowed.idempotencyKey !== undefined) this.safeAbortIdempotency(allowed.idempotencyKey, prepared.requestHash);
    this.settleBudget(allowed, committed ? 'committed' : 'failed');
    const redacted = redactError(error);
    try {
      this.audit.append(this.buildRecord(prepared, 'outcome', committed ? 'committed' : state === 'outcome-unknown' ? 'indeterminate' : 'failed', {
        budget: allowed.budget,
        errorName: redacted.name,
        committed,
        ...(redacted.code !== undefined ? { errorCode: redacted.code } : {}),
      }));
    } catch {
      this.reconcile(prepared, committed ? 'committed' : 'unknown', 'AUDIT_OUTCOME_FAILED');
    }
  }

  private startOperation(prepared: PreparedInvocation, allowed: AllowedInvocation): void {
    if (!prepared.operation) return;
    try {
      const binding = operationBinding(prepared.request.tool, prepared.args);
      allowed.operationLease = this.operations.claimInvocation(binding, prepared.operation) ?? this.operations.begin(prepared.operation, binding);
    } catch (error) {
      this.abortAllowed(allowed);
      this.denyWithAudit(prepared, error instanceof OperationBlockedError ? 'IDEMPOTENCY_CONFLICT' : 'IDEMPOTENCY_UNAVAILABLE',
        error instanceof OperationBlockedError ? error.message : 'operation ledger unavailable or identity conflict');
    }
  }

  private finishOperation(allowed: AllowedInvocation, state: 'tool-completed' | 'effect-confirmed' | 'outcome-unknown' | 'not-executed', evidence: string): void {
    if (!allowed.operationLease) return;
    try { this.operations.finish(allowed.operationLease.operationId, allowed.operationLease.attemptId, state, evidence); }
    catch {
      this.reconcile(allowed.prepared, state === 'effect-confirmed' ? 'committed' : 'unknown', 'OPERATION_PERSIST_FAILED');
      this.denyWithAudit(allowed.prepared, 'IDEMPOTENCY_UNAVAILABLE', 'operation fact retained; persistence failed', state === 'effect-confirmed');
    }
  }

  private settleBudget(allowed: AllowedInvocation, outcome: 'committed' | 'failed' | 'aborted'): void {
    if (allowed.reservation === undefined) return;
    try {
      allowed.reservation.settle(outcome);
    } catch {
      this.reconcile(allowed.prepared, outcome === 'committed' ? 'committed' : 'failed', 'BUDGET_SETTLE_FAILED');
    }
  }

  private abortAllowed(allowed: AllowedInvocation): void {
    if (allowed.idempotencyKey !== undefined) this.safeAbortIdempotency(allowed.idempotencyKey, allowed.prepared.requestHash);
    this.settleBudget(allowed, 'aborted');
  }

  private safeAbortIdempotency(key: string, requestHash: string): void {
    try {
      this.idempotencyPort.abort(key, requestHash);
    } catch {
      // 幂等回滚失败不能恢复效果；拒绝仍成立，审计 intent 已留痕。
    }
  }

  private reconcile(prepared: PreparedInvocation, effectStatus: 'committed' | 'failed' | 'unknown', reason: string): void {
    try {
      this.reconciliation.record({
        schemaVersion: 'wp01.reconciliation.v1',
        decisionId: prepared.decisionId,
        recordedAt: this.now(),
        tool: prepared.request.tool,
        action: prepared.request.manifest.action,
        requestHash: prepared.requestHash,
        effectStatus,
        reason,
      });
    } catch {
      // 对账日志也不可用时，调用方收到的拒绝携带 effectCommitted=true 作为最后提示。
    }
  }

  private appendReplay(prepared: PreparedInvocation, idempotencyKey: string): void {
    try {
      this.audit.append(this.buildRecord(prepared, 'replay', 'replayed', {
        idempotencyKeyHash: sha256(idempotencyKey),
      }));
    } catch {
      this.denyWithAudit(prepared, 'AUDIT_UNAVAILABLE', '幂等重放审计写入失败（fail-closed）');
    }
  }

  private denyWithAudit(
    prepared: PreparedInvocation,
    code: GatewayDenyCode,
    message: string,
    effectCommitted = false,
  ): never {
    try {
      this.audit.append(this.buildRecord(prepared, 'denial', 'denied', { denyCode: code }));
    } catch {
      // 拒绝路径不依赖审计可用性；审计缺失不能把拒绝变成放行。
    }
    deny(code, message, { effectCommitted });
  }

  private buildRecord(
    prepared: PreparedInvocation,
    phase: RedactedAuditRecord['phase'],
    outcome: AuditOutcome,
    extra: Partial<RedactedAuditRecord> = {},
  ): RedactedAuditRecord {
    return {
      schemaVersion: AUDIT_SCHEMA_VERSION,
      phase,
      decisionId: prepared.decisionId,
      recordedAt: this.now(),
      traceId: prepared.context.traceId,
      contextId: prepared.context.contextId,
      principalKind: prepared.context.principal.kind,
      principalId: prepared.context.principal.id,
      ...(prepared.context.tenantId !== undefined ? { tenantId: prepared.context.tenantId } : {}),
      tool: prepared.request.tool,
      action: prepared.request.manifest.action,
      toolVersion: prepared.request.manifest.version,
      generation: prepared.request.generation,
      requestHash: prepared.requestHash,
      outcome,
      durationMs: Math.max(0, this.now() - prepared.startedAt),
      ...extra,
    };
  }

  private assertGeneration(tool: string, generation: number): void {
    if (this.generationGuard === undefined) return;
    const status = this.generationGuard(tool, generation);
    if (status === 'disposed') deny('TOOL_DISPOSED', 'Tool 注册表已销毁');
    if (status !== 'current') deny('GENERATION_MISMATCH', 'Tool 注册代际已失效');
  }
}

class ReplaySignal {
  readonly result: unknown;

  constructor(result: unknown) {
    this.result = result;
  }
}

export function isReplaySignal(value: unknown): value is ReplaySignal {
  return value instanceof ReplaySignal;
}

export interface ManifestPolicyRule {
  readonly approvalRequired?: boolean;
  readonly maxBudget?: Partial<ExecutionBudget>;
  readonly idempotencyKey?: string;
}

/**
 * 依据注册清单精确匹配 tool/action/version 的策略。
 * 未知清单、拒绝码非法或规则预算非法一律拒绝；授权来源是受信任签发的能力句柄。
 */
export class ManifestPolicyEngine implements PolicyEngine {
  private readonly rules: Readonly<Record<string, ManifestPolicyRule>>;

  constructor(rules: Readonly<Record<string, ManifestPolicyRule>> = {}) {
    this.rules = Object.freeze({ ...rules });
  }

  decide(request: PolicyRequest): PolicyDecision {
    if (request.manifest.tool !== request.tool
      || request.manifest.action !== request.action
      || request.manifest.version !== request.version) {
      return { effect: 'deny', code: 'ACTION_NOT_ALLOWED', reason: 'effect manifest 与请求不一致' };
    }
    const key = `${request.tool}:${request.action}:${request.version}`;
    const rule = this.rules[key] ?? this.rules[request.tool];
    const budget = normalizeBudget(rule?.maxBudget, request.manifest.budget);
    return {
      effect: 'allow',
      budget: minBudget(budget, request.manifest.budget),
      ...(rule?.approvalRequired === true ? { approvalRequired: true } : {}),
      ...(rule?.idempotencyKey !== undefined ? { idempotencyKey: rule.idempotencyKey } : {}),
    };
  }
}

export function createEffectManifest(tool: string, overrides: Partial<Omit<EffectManifest, 'tool'>> = {}): EffectManifest {
  if (typeof tool !== 'string' || tool.trim().length === 0) deny('ACTION_NOT_ALLOWED', 'effect manifest 缺少 tool');
  const manifest: EffectManifest = Object.freeze({
    tool,
    action: overrides.action ?? tool,
    version: overrides.version ?? '1',
    effect: overrides.effect ?? 'write',
    scopes: Object.freeze([...(overrides.scopes ?? ['system', 'tenant'])]),
    capabilities: Object.freeze([...(overrides.capabilities ?? [`tool:invoke:${tool}`])]),
    budget: Object.freeze({ ...(overrides.budget ?? { tokens: 0, cost: 0, wallClockMs: 0 }) }),
    ...(overrides.audience !== undefined ? { audience: overrides.audience } : {}),
    ...(overrides.purpose !== undefined ? { purpose: overrides.purpose } : {}),
    ...(overrides.tenantScoped !== undefined ? { tenantScoped: overrides.tenantScoped } : {}),
    ...(overrides.idempotency !== undefined ? { idempotency: overrides.idempotency } : {}),
    ...(overrides.cancellable !== undefined ? { cancellable: overrides.cancellable } : {}),
  });
  validateManifest(manifest);
  return manifest;
}
