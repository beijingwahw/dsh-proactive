/**
 * execution-context.ts — 可信执行上下文内核（WP-01）
 *
 * 不变量：
 * - 句柄只能由 ExecutionContextManager 签发；普通对象字面量无法伪造。
 * - 句柄不可变、会过期、可撤销；每次解析都对照登记表而不是信任调用方字段。
 * - 子上下文只能收窄父上下文：同租户、能力交集、预算取小、过期取早。
 * - 异步上下文隔离由 AsyncLocalStorage 承担；跨 await 后由网关重新校验。
 *
 * 本模块不依赖 cordis 或具体引擎；没有导入方时不会改变任何既有行为。
 */

import { AsyncLocalStorage } from 'node:async_hooks';

export const EXECUTION_CONTEXT_DENY_CODES = [
  'MISSING_CONTEXT',
  'CONTEXT_INVALID',
  'CONTEXT_EXPIRED',
  'CONTEXT_REVOKED',
  'DISPOSED',
  'UNAUTHENTICATED',
  'SCOPE_MISMATCH',
  'TENANT_MISMATCH',
  'TENANT_DISABLED',
  'CAPABILITY_MISSING',
  'BUDGET_EXCEEDED',
  'AUDIENCE_MISMATCH',
  'PURPOSE_MISMATCH',
] as const;

export type ExecutionContextDenyCode = (typeof EXECUTION_CONTEXT_DENY_CODES)[number];

export class ExecutionContextDeniedError extends Error {
  readonly code: ExecutionContextDenyCode;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(code: ExecutionContextDenyCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ExecutionContextDeniedError';
    this.code = code;
    if (details !== undefined) this.details = Object.freeze({ ...details });
  }
}

export type ExecutionScope = 'system' | 'tenant';
export type ExecutionPrincipalKind = 'host-operator' | 'host-session' | 'agent' | 'model' | 'internal-tool';

export interface ExecutionPrincipal {
  readonly kind: ExecutionPrincipalKind;
  readonly id: string;
}

export interface ExecutionBudget {
  readonly tokens: number;
  readonly cost: number;
  readonly wallClockMs: number;
}

export interface ExecutionContextSnapshot {
  readonly contextId: string;
  readonly scope: ExecutionScope;
  readonly principal: ExecutionPrincipal;
  readonly tenantId?: string;
  readonly capabilities: readonly string[];
  readonly budget: ExecutionBudget;
  readonly issuedAt: number;
  readonly expiresAt?: number;
  readonly audience: string;
  readonly purpose: string;
  readonly traceId: string;
  readonly causationId?: string;
  readonly parentContextId?: string;
  readonly attemptId?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface IssueExecutionContextOptions {
  readonly scope: ExecutionScope;
  readonly principal: ExecutionPrincipal;
  readonly tenantId?: string;
  readonly capabilities?: readonly string[];
  readonly budget?: Partial<ExecutionBudget>;
  readonly issuedAt?: number;
  readonly expiresAt?: number;
  readonly audience: string;
  readonly purpose: string;
  readonly traceId?: string;
  readonly causationId?: string;
  readonly parentContextId?: string;
  readonly attemptId?: string;
  readonly metadata?: Record<string, unknown>;
}

export interface ResolveRequirements {
  readonly scope?: ExecutionScope;
  readonly tenantId?: string;
  readonly capabilities?: readonly string[];
  readonly audience?: string;
  readonly purpose?: string;
  readonly maxBudget?: Partial<ExecutionBudget>;
}

export interface DeriveExecutionContextOptions {
  readonly principal?: ExecutionPrincipal;
  readonly capabilities?: readonly string[];
  readonly budget?: Partial<ExecutionBudget>;
  readonly expiresAt?: number;
  readonly attemptId?: string;
  readonly metadata?: Record<string, unknown>;
}

const HANDLE_TOKEN = Symbol('dsh.execution-context.handle');
const DEFAULT_BUDGET: ExecutionBudget = Object.freeze({ tokens: 0, cost: 0, wallClockMs: 0 });

function deny(code: ExecutionContextDenyCode, message: string, details?: Record<string, unknown>): never {
  throw new ExecutionContextDeniedError(code, message, details);
}

function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) deny('CONTEXT_INVALID', `执行上下文字段 ${field} 必须为非空字符串`);
  return value as string;
}

function normalizeBudget(input: Partial<ExecutionBudget> | undefined): ExecutionBudget {
  const normalized: ExecutionBudget = {
    tokens: input?.tokens ?? DEFAULT_BUDGET.tokens,
    cost: input?.cost ?? DEFAULT_BUDGET.cost,
    wallClockMs: input?.wallClockMs ?? DEFAULT_BUDGET.wallClockMs,
  };
  for (const key of ['tokens', 'cost', 'wallClockMs'] as const) {
    const value = normalized[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      deny('CONTEXT_INVALID', `执行预算 ${key} 必须为非负有限数`);
    }
  }
  return Object.freeze(normalized);
}

function normalizeCapabilities(input: readonly string[] | undefined): readonly string[] {
  if (input === undefined) return Object.freeze([]);
  if (!Array.isArray(input)) deny('CONTEXT_INVALID', '能力集必须为字符串数组');
  const unique = new Set<string>();
  for (const capability of input) {
    if (typeof capability !== 'string' || capability.trim().length === 0) deny('CONTEXT_INVALID', '能力名必须为非空字符串');
    unique.add(capability);
  }
  return Object.freeze([...unique].sort());
}

function freezeMetadata(input: Record<string, unknown> | undefined): Readonly<Record<string, unknown>> | undefined {
  if (input === undefined) return undefined;
  const cloned: Record<string, unknown> = {};
  for (const key of Object.keys(input).sort()) {
    const value = input[key];
    if (value !== null && typeof value === 'object') {
      cloned[key] = Object.freeze({ ...(value as Record<string, unknown>) });
    } else {
      cloned[key] = value;
    }
  }
  return Object.freeze(cloned);
}

function validatePrincipal(principal: ExecutionPrincipal): ExecutionPrincipal {
  if (principal === null || typeof principal !== 'object') deny('UNAUTHENTICATED', '缺少执行主体');
  const kinds: readonly ExecutionPrincipalKind[] = ['host-operator', 'host-session', 'agent', 'model', 'internal-tool'];
  if (!kinds.includes(principal.kind)) deny('UNAUTHENTICATED', `未知执行主体类型：${String(principal.kind)}`);
  return Object.freeze({ kind: principal.kind, id: assertNonEmptyString(principal.id, 'principal.id') });
}

function freezeContext(snapshot: ExecutionContextSnapshot): ExecutionContextSnapshot {
  return Object.freeze({
    ...snapshot,
    principal: Object.freeze(snapshot.principal),
    capabilities: Object.freeze([...snapshot.capabilities]),
    budget: Object.freeze(snapshot.budget),
    ...(snapshot.metadata !== undefined ? { metadata: snapshot.metadata } : {}),
  });
}

/**
 * 不透明授权句柄：运行时以管理器 WeakMap 登记为准，字段拷贝不产生权限。
 */
export class ExecutionContextHandle {
  readonly context: ExecutionContextSnapshot;
  readonly #brand: symbol;

  constructor(context: ExecutionContextSnapshot, token?: symbol) {
    if (token !== HANDLE_TOKEN) deny('CONTEXT_INVALID', '执行上下文句柄只能由受信任的上下文管理器签发');
    this.context = freezeContext(context);
    this.#brand = token;
    Object.freeze(this);
  }
}

export type OpaqueExecutionContext = ExecutionContextHandle;

export const executionContextStorage = new AsyncLocalStorage<OpaqueExecutionContext>();
export const ExecutionContextStorage = executionContextStorage;

export function getExecutionContext(): OpaqueExecutionContext | undefined {
  return executionContextStorage.getStore();
}

export function runWithExecutionContext<T>(handle: OpaqueExecutionContext, operation: () => T): T {
  if (!(handle instanceof ExecutionContextHandle)) deny('MISSING_CONTEXT', '缺少可信执行上下文句柄');
  return executionContextStorage.run(handle, operation);
}

interface IssuedRecord {
  readonly context: ExecutionContextSnapshot;
  readonly handle: ExecutionContextHandle;
  revoked: boolean;
  revokeReason?: string;
}

export interface ExecutionContextManagerOptions {
  readonly now?: () => number;
  readonly clockSkewMs?: number;
}

export class ExecutionContextManager {
  private readonly records = new WeakMap<ExecutionContextHandle, IssuedRecord>();
  private readonly recordsById = new Map<string, IssuedRecord>();
  private readonly disabledTenants = new Map<string, string>();
  private readonly now: () => number;
  private readonly clockSkewMs: number;
  private sequence = 0;
  private disposed = false;

  constructor(options: ExecutionContextManagerOptions = {}) {
    this.now = options.now ?? Date.now;
    this.clockSkewMs = options.clockSkewMs ?? 0;
  }

  issue(options: IssueExecutionContextOptions): OpaqueExecutionContext {
    this.assertNotDisposed();
    this.sweepExpired();
    const scope = options.scope;
    if (scope !== 'system' && scope !== 'tenant') deny('SCOPE_MISMATCH', `未知执行作用域：${String(scope)}`);
    const principal = validatePrincipal(options.principal);
    if (scope === 'tenant') {
      if (typeof options.tenantId !== 'string' || options.tenantId.trim().length === 0) {
        deny('TENANT_MISMATCH', 'tenant 作用域必须提供 tenantId');
      }
      if (this.disabledTenants.has(options.tenantId)) {
        deny('TENANT_DISABLED', '租户已被禁用', { tenantId: options.tenantId });
      }
    } else {
      if (options.tenantId !== undefined) deny('TENANT_MISMATCH', 'system 作用域不接受 tenantId');
      if (principal.kind !== 'host-operator' && principal.kind !== 'host-session' && principal.kind !== 'internal-tool') {
        deny('SCOPE_MISMATCH', `主体 ${principal.kind} 不得获得 system 作用域`);
      }
    }

    const issuedAt = options.issuedAt ?? this.now();
    if (typeof issuedAt !== 'number' || !Number.isFinite(issuedAt)) deny('CONTEXT_INVALID', 'issuedAt 必须为有限数');
    if (options.expiresAt !== undefined) {
      if (typeof options.expiresAt !== 'number' || !Number.isFinite(options.expiresAt)) deny('CONTEXT_INVALID', 'expiresAt 必须为有限数');
      if (options.expiresAt <= issuedAt) deny('CONTEXT_EXPIRED', '执行上下文签发即过期');
    }

    this.sequence += 1;
    const contextId = `ctx-${issuedAt.toString(36)}-${this.sequence.toString(36)}`;
    const snapshot: ExecutionContextSnapshot = {
      contextId,
      scope,
      principal,
      ...(scope === 'tenant' ? { tenantId: options.tenantId } : {}),
      capabilities: normalizeCapabilities(options.capabilities),
      budget: normalizeBudget(options.budget),
      issuedAt,
      ...(options.expiresAt !== undefined ? { expiresAt: options.expiresAt } : {}),
      audience: assertNonEmptyString(options.audience, 'audience'),
      purpose: assertNonEmptyString(options.purpose, 'purpose'),
      traceId: options.traceId === undefined ? `trace-${contextId}` : assertNonEmptyString(options.traceId, 'traceId'),
      ...(options.causationId !== undefined ? { causationId: assertNonEmptyString(options.causationId, 'causationId') } : {}),
      ...(options.parentContextId !== undefined ? { parentContextId: assertNonEmptyString(options.parentContextId, 'parentContextId') } : {}),
      ...(options.attemptId !== undefined ? { attemptId: assertNonEmptyString(options.attemptId, 'attemptId') } : {}),
      ...(options.metadata !== undefined ? { metadata: freezeMetadata(options.metadata) } : {}),
    };
    const handle = new ExecutionContextHandle(snapshot, HANDLE_TOKEN);
    const record: IssuedRecord = { context: handle.context, handle, revoked: false };
    this.records.set(handle, record);
    this.recordsById.set(contextId, record);
    return handle;
  }

  resolve(handle: OpaqueExecutionContext, requirements: ResolveRequirements = {}): ExecutionContextSnapshot {
    this.sweepExpired();
    const record = this.lookup(handle);
    this.assertActive(record);
    this.assertRequirements(record.context, requirements);
    return record.context;
  }

  isActive(handle: OpaqueExecutionContext): boolean {
    try {
      this.resolve(handle);
      return true;
    } catch {
      return false;
    }
  }

  revoke(handle: OpaqueExecutionContext, reason = 'context-revoked'): boolean {
    return this.revokeRecord(this.records.get(handle), reason);
  }

  revokeById(contextId: string, reason = 'context-revoked'): boolean {
    return this.revokeRecord(this.recordsById.get(contextId), reason);
  }

  revokeAll(reason = 'context-revoked-all'): number {
    let count = 0;
    for (const record of this.recordsById.values()) {
      if (this.revokeRecord(record, reason)) count += 1;
    }
    this.recordsById.clear();
    return count;
  }

  /** 禁用租户：既有上下文解析与新发票立即拒绝；重复禁用返回 false。 */
  disableTenant(tenantId: string, reason = 'tenant-disabled'): boolean {
    if (typeof tenantId !== 'string' || tenantId.trim().length === 0) {
      deny('CONTEXT_INVALID', '禁用租户需提供非空 tenantId');
    }
    if (this.disabledTenants.has(tenantId)) return false;
    this.disabledTenants.set(tenantId, reason);
    return true;
  }

  isTenantDisabled(tenantId: string): boolean {
    return this.disabledTenants.has(tenantId);
  }

  dispose(): number {
    if (this.disposed) return 0;
    this.disposed = true;
    return this.revokeAll('context-manager-disposed');
  }

  deriveChild(parent: OpaqueExecutionContext, options: DeriveExecutionContextOptions = {}): OpaqueExecutionContext {
    this.assertNotDisposed();
    const parentContext = this.resolve(parent);
    const now = this.now();
    if (parentContext.expiresAt !== undefined && now >= parentContext.expiresAt) {
      deny('CONTEXT_EXPIRED', '父上下文已过期，不能派生子上下文', { parentContextId: parentContext.contextId });
    }

    const principal = options.principal === undefined ? parentContext.principal : validatePrincipal(options.principal);
    if (principal.kind === 'agent' || principal.kind === 'model') {
      if (parentContext.scope === 'system') deny('SCOPE_MISMATCH', 'system 上下文不能派生出 agent/model 主体');
    }

    const parentCapabilities = new Set(parentContext.capabilities);
    const requestedCapabilities = options.capabilities === undefined ? parentContext.capabilities : normalizeCapabilities(options.capabilities);
    const capabilities = requestedCapabilities.filter((capability) => parentCapabilities.has(capability));

    const requestedBudget = {
      tokens: options.budget?.tokens ?? parentContext.budget.tokens,
      cost: options.budget?.cost ?? parentContext.budget.cost,
      wallClockMs: options.budget?.wallClockMs ?? parentContext.budget.wallClockMs,
    };
    const budget = normalizeBudget({
      tokens: Math.min(requestedBudget.tokens, parentContext.budget.tokens),
      cost: Math.min(requestedBudget.cost, parentContext.budget.cost),
      wallClockMs: Math.min(requestedBudget.wallClockMs, parentContext.budget.wallClockMs),
    });

    let expiresAt = parentContext.expiresAt;
    if (options.expiresAt !== undefined) {
      if (typeof options.expiresAt !== 'number' || !Number.isFinite(options.expiresAt)) deny('CONTEXT_INVALID', 'expiresAt 必须为有限数');
      if (options.expiresAt <= now) deny('CONTEXT_EXPIRED', '子上下文签发即过期');
      expiresAt = parentContext.expiresAt === undefined ? options.expiresAt : Math.min(parentContext.expiresAt, options.expiresAt);
    }

    return this.issue({
      scope: parentContext.scope,
      principal,
      ...(parentContext.tenantId !== undefined ? { tenantId: parentContext.tenantId } : {}),
      capabilities,
      budget,
      issuedAt: now,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      audience: parentContext.audience,
      purpose: parentContext.purpose,
      traceId: parentContext.traceId,
      causationId: parentContext.contextId,
      parentContextId: parentContext.contextId,
      ...(options.attemptId !== undefined ? { attemptId: options.attemptId } : {}),
      ...(options.metadata !== undefined ? { metadata: options.metadata } : {}),
    });
  }

  run<T>(handle: OpaqueExecutionContext, operation: () => T, requirements: ResolveRequirements = {}): T {
    this.resolve(handle, requirements);
    return executionContextStorage.run(handle, operation);
  }

  private lookup(handle: OpaqueExecutionContext): IssuedRecord {
    if (!(handle instanceof ExecutionContextHandle)) deny('MISSING_CONTEXT', '缺少可信执行上下文句柄');
    const record = this.records.get(handle);
    if (record === undefined) deny('CONTEXT_INVALID', '执行上下文句柄未由本管理器签发');
    return record!;
  }

  private assertActive(record: IssuedRecord): void {
    if (this.disposed) deny('DISPOSED', '执行上下文管理器已销毁');
    if (record.revoked) deny('CONTEXT_REVOKED', '执行上下文已撤销', { contextId: record.context.contextId, reason: record.revokeReason });
    if (record.context.expiresAt !== undefined && this.now() + this.clockSkewMs >= record.context.expiresAt) {
      deny('CONTEXT_EXPIRED', '执行上下文已过期', { contextId: record.context.contextId, expiresAt: record.context.expiresAt });
    }
    if (record.context.tenantId !== undefined && this.disabledTenants.has(record.context.tenantId)) {
      deny('TENANT_DISABLED', '租户已被禁用', { tenantId: record.context.tenantId });
    }
  }

  private assertRequirements(context: ExecutionContextSnapshot, requirements: ResolveRequirements): void {
    if (requirements.scope !== undefined && context.scope !== requirements.scope) {
      deny('SCOPE_MISMATCH', `执行作用域不符：需要 ${requirements.scope}`, { actual: context.scope });
    }
    if (requirements.tenantId !== undefined && context.tenantId !== requirements.tenantId) {
      deny('TENANT_MISMATCH', '租户不符', { expected: requirements.tenantId, actual: context.tenantId });
    }
    if (requirements.audience !== undefined && context.audience !== requirements.audience) {
      deny('AUDIENCE_MISMATCH', '上下文受众不符', { expected: requirements.audience, actual: context.audience });
    }
    if (requirements.purpose !== undefined && context.purpose !== requirements.purpose) {
      deny('PURPOSE_MISMATCH', '上下文用途不符', { expected: requirements.purpose, actual: context.purpose });
    }
    const owned = new Set(context.capabilities);
    for (const capability of requirements.capabilities ?? []) {
      if (!owned.has(capability)) deny('CAPABILITY_MISSING', `缺少能力：${capability}`);
    }
    if (requirements.maxBudget !== undefined) {
      for (const key of ['tokens', 'cost', 'wallClockMs'] as const) {
        const requested = requirements.maxBudget[key];
        if (requested !== undefined && requested > context.budget[key]) {
          deny('BUDGET_EXCEEDED', `执行预算 ${key} 不足`, { requested, available: context.budget[key] });
        }
      }
    }
  }

  private revokeRecord(record: IssuedRecord | undefined, reason: string): boolean {
    if (record === undefined || record.revoked) return false;
    record.revoked = true;
    record.revokeReason = reason;
    // Keep the weak handle entry so resolution still reports CONTEXT_REVOKED,
    // while the strong id index must not retain revoked authorization records.
    this.recordsById.delete(record.context.contextId);
    return true;
  }

  private sweepExpired(): void {
    const now = this.now() + this.clockSkewMs;
    for (const [contextId, record] of this.recordsById) {
      if (record.context.expiresAt !== undefined && now >= record.context.expiresAt) {
        // The weak entry preserves CONTEXT_EXPIRED for callers holding a handle.
        this.recordsById.delete(contextId);
      }
    }
  }

  private assertNotDisposed(): void {
    if (this.disposed) deny('DISPOSED', '执行上下文管理器已销毁');
  }
}