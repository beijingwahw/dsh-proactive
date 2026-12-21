/**
 * query-memory-adapter.ts — query_memory 租户安全垂直（WP-02）
 *
 * 不变量：
 * - 五种基线记忆读取按作用域路由：tenant → 该租户运行时记忆；system → 全局记忆。
 *   租户不可用时直接拒绝，绝不回退到全局记忆。
 * - 十三个系统专用查询只允许 system 作用域；keys 额外要求 secrets:metadata-read，
 *   且输出经边界最小化为 health/userOrder/sources 元数据视图。
 * - 身份、能力、租户只取自网关注入的不可变上下文快照，绝不相信 args。
 * - 所有输入校验在触碰任何记忆之前完成。
 */

import type { IMemoryStore, QueryMemoryKeyMetadataView, QueryMemoryReader } from '../contracts.js';
import type {
  DecisionFeedback,
  DistilledStrategy,
  ModelLongTermProfile,
  TaskPatternMemory,
} from '../memory/long-term-memory.js';
import type { TenantManager, TenantRuntime } from '../tenant/tenant-manager.js';
import type { ExecutionContextSnapshot } from './execution-context.js';
import { InvocationDeniedError } from './invocation-gateway.js';

export const TENANT_QUERY_TYPES = Object.freeze([
  'overview',
  'patterns',
  'model-profile',
  'feedback',
  'strategies',
] as const);

export const SYSTEM_QUERY_TYPES = Object.freeze([
  'lessons',
  'trends',
  'decision-stats',
  'goals',
  'health',
  'evolution',
  'autonomy-status',
  'world-model',
  'curiosity',
  'governance',
  'introspect',
  'topology',
  'influence',
] as const);

export type TenantQueryType = (typeof TENANT_QUERY_TYPES)[number];
export type SystemQueryType = (typeof SYSTEM_QUERY_TYPES)[number];

export interface QueryMemoryRequest {
  query_type: string;
  limit?: number;
  task_type?: string;
}

export type QueryMemoryResult = Record<string, unknown>;

export interface QueryMemoryAccessProfile {
  readonly capability: string;
  readonly systemOnly: boolean;
}

/** 系统专用查询的宿主侧数据端口；返回值即旧实现的完整输出形状。 */
export interface QueryMemorySystemPort {
  lessons(taskType: string | undefined, limit: number): QueryMemoryResult;
  trends(): QueryMemoryResult;
  decisionStats(limit: number): QueryMemoryResult;
  goals(limit: number): QueryMemoryResult;
  health(limit: number): QueryMemoryResult;
  evolution(limit: number): QueryMemoryResult;
  autonomyStatus(limit: number): QueryMemoryResult;
  worldModel(limit: number): QueryMemoryResult;
  curiosity(limit: number): QueryMemoryResult;
  governance(limit: number): QueryMemoryResult;
  introspect(): QueryMemoryResult;
  topology(fraction: number): QueryMemoryResult;
  influence(limit: number): QueryMemoryResult;
  keyMetadata(): QueryMemoryKeyMetadataView;
}

export interface QueryMemoryAdapterOptions {
  readonly tenantManager: Pick<TenantManager, 'resolveEnabledTenant'>;
  readonly globalMemory: IMemoryStore;
  readonly systemPort: QueryMemorySystemPort;
}

const TENANT_SET: ReadonlySet<string> = new Set(TENANT_QUERY_TYPES);
const SYSTEM_SET: ReadonlySet<string> = new Set(SYSTEM_QUERY_TYPES);

const SYSTEM_CAPABILITY: Readonly<Record<string, string>> = Object.freeze({
  governance: 'governance:read',
  topology: 'memory:read',
  influence: 'memory:read',
});

const DEFAULT_LIMIT = 10;
const MIN_LIMIT = 1;
const MAX_LIMIT = 1000;
const DEFAULT_INFLUENCE_LIMIT = 8;
const DEFAULT_TOPOLOGY_FRACTION = 0.2;
const MAX_TASK_TYPE_LENGTH = 200;

const LIST_QUERY_TYPES: ReadonlySet<string> = new Set([
  'patterns', 'feedback', 'strategies', 'lessons', 'decision-stats', 'goals',
  'health', 'evolution', 'autonomy-status', 'world-model', 'curiosity', 'governance',
]);

function deny(code: ConstructorParameters<typeof InvocationDeniedError>[0], message: string, details?: Record<string, unknown>): never {
  throw new InvocationDeniedError(code, message, details === undefined ? {} : { details });
}

function invalid(message: string): never {
  deny('SCHEMA_INVALID', message);
}

function normalizeListLimit(raw: unknown): number {
  if (raw === undefined) return DEFAULT_LIMIT;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < MIN_LIMIT || raw > MAX_LIMIT) {
    invalid(`limit 必须为 ${MIN_LIMIT}..${MAX_LIMIT} 的整数`);
  }
  return raw;
}

function normalizeInfluenceLimit(raw: unknown): number {
  if (raw === undefined) return DEFAULT_INFLUENCE_LIMIT;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < MIN_LIMIT || raw > MAX_LIMIT) {
    invalid(`limit 必须为 ${MIN_LIMIT}..${MAX_LIMIT} 的整数`);
  }
  return raw;
}

function normalizeTopologyFraction(raw: unknown): number {
  if (raw === undefined) return DEFAULT_TOPOLOGY_FRACTION;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0 || raw >= 1) {
    invalid('topology 的 limit 必须为 (0, 1) 内的有限小数');
  }
  return raw;
}

function normalizeTaskType(raw: unknown): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') invalid('task_type 必须为字符串');
  const trimmed = (raw as string).trim();
  if (trimmed.length === 0) invalid('task_type 不得为空');
  if (trimmed.length > MAX_TASK_TYPE_LENGTH) invalid(`task_type 不得超过 ${MAX_TASK_TYPE_LENGTH} 字符`);
  return trimmed;
}

/** 作用域绑定的基线阅读器：同一份实现服务全局记忆与租户记忆。 */
class StoreReader implements QueryMemoryReader {
  constructor(private readonly store: IMemoryStore) {}

  readOverview(): { globalStats: ReturnType<IMemoryStore['getGlobalStats']>; summary: string } {
    return { globalStats: this.store.getGlobalStats(), summary: this.store.getMemorySummary() };
  }

  readPatterns(limit: number): TaskPatternMemory[] {
    return this.store.getTopPatterns(limit);
  }

  readModelProfiles(): ModelLongTermProfile[] {
    return this.store.getAllModelProfiles();
  }

  readFeedback(limit: number): DecisionFeedback[] {
    return this.store.getRecentFeedback(limit);
  }

  readStrategies(taskType: string | undefined, limit: number): DistilledStrategy[] {
    return taskType === undefined
      ? this.store.getAllStrategies().slice(0, limit)
      : this.store.getStrategies(taskType, limit);
  }
}

function sanitizeKeyMetadata(view: QueryMemoryKeyMetadataView): QueryMemoryResult {
  const clone = (value: unknown): unknown => {
    if (value === undefined) return null;
    try {
      return JSON.parse(JSON.stringify(value)) as unknown;
    } catch {
      return null;
    }
  };
  const userOrder = Array.isArray(view.userOrder) ? view.userOrder.filter((id): id is string => typeof id === 'string') : [];
  const sources: Record<string, unknown> = {};
  if (view.sources !== null && typeof view.sources === 'object') {
    for (const [id, value] of Object.entries(view.sources)) sources[String(id)] = clone(value);
  }
  return { health: clone(view.health), userOrder, sources };
}

export class QueryMemoryAdapter {
  private readonly tenantManager: QueryMemoryAdapterOptions['tenantManager'];
  private readonly globalReader: StoreReader;
  private readonly systemPort: QueryMemorySystemPort;

  constructor(options: QueryMemoryAdapterOptions) {
    this.tenantManager = options.tenantManager;
    this.globalReader = new StoreReader(options.globalMemory);
    this.systemPort = options.systemPort;
  }

  static describeAccess(queryType: string): QueryMemoryAccessProfile | undefined {
    if (queryType === 'keys') return { capability: 'secrets:metadata-read', systemOnly: true };
    if (TENANT_SET.has(queryType)) return { capability: 'memory:read', systemOnly: false };
    if (SYSTEM_SET.has(queryType)) {
      return { capability: SYSTEM_CAPABILITY[queryType] ?? 'cognition:read', systemOnly: true };
    }
    return undefined;
  }

  /** 唯一入口：上下文快照来自网关 ExecutionControl，请求参数只提供查询内容。 */
  read(context: ExecutionContextSnapshot, request: QueryMemoryRequest): QueryMemoryResult {
    if (request === null || typeof request !== 'object') invalid('query_memory 参数必须为对象');
    const queryType = request.query_type;
    if (typeof queryType !== 'string') invalid('query_type 必须为字符串');
    const profile = QueryMemoryAdapter.describeAccess(queryType);
    if (profile === undefined) deny('ACTION_NOT_ALLOWED', `不支持的 query_type：${queryType}`);

    if (profile.systemOnly && context.scope !== 'system') {
      deny('SCOPE_MISMATCH', `query_type ${queryType} 仅允许 system 作用域`, { actual: context.scope });
    }
    if (!context.capabilities.includes(profile.capability)) {
      deny('CAPABILITY_MISSING', `缺少能力：${profile.capability}`, { queryType });
    }

    const taskType = queryType === 'strategies' || queryType === 'lessons'
      ? normalizeTaskType(request.task_type)
      : undefined;
    const limit = LIST_QUERY_TYPES.has(queryType) ? normalizeListLimit(request.limit) : undefined;

    if (queryType === 'keys') return this.readKeys();

    if (!profile.systemOnly) {
      if (context.scope === 'system') return this.readTenantTypes(this.globalReader, queryType, taskType, limit!);
      return this.readTenant(context, queryType, taskType, limit!);
    }

    switch (queryType) {
      case 'lessons': return this.systemPort.lessons(taskType, limit!);
      case 'trends': return this.systemPort.trends();
      case 'decision-stats': return this.systemPort.decisionStats(limit!);
      case 'goals': return this.systemPort.goals(limit!);
      case 'health': return this.systemPort.health(limit!);
      case 'evolution': return this.systemPort.evolution(limit!);
      case 'autonomy-status': return this.systemPort.autonomyStatus(limit!);
      case 'world-model': return this.systemPort.worldModel(limit!);
      case 'curiosity': return this.systemPort.curiosity(limit!);
      case 'governance': return this.systemPort.governance(limit!);
      case 'introspect': return this.systemPort.introspect();
      case 'topology': return this.systemPort.topology(normalizeTopologyFraction(request.limit));
      case 'influence': return this.systemPort.influence(normalizeInfluenceLimit(request.limit));
      default: return deny('ACTION_NOT_ALLOWED', `不支持的 query_type：${queryType}`);
    }
  }

  private readKeys(): QueryMemoryResult {
    return sanitizeKeyMetadata(this.systemPort.keyMetadata());
  }

  private readTenant(context: ExecutionContextSnapshot, queryType: string, taskType: string | undefined, limit: number): QueryMemoryResult {
    const tenantId = context.tenantId;
    if (typeof tenantId !== 'string' || tenantId.trim().length === 0) {
      deny('TENANT_MISMATCH', 'tenant 作用域缺少 tenantId');
    }
    const runtime: TenantRuntime | undefined = this.tenantManager.resolveEnabledTenant(tenantId);
    if (runtime === undefined) {
      deny('TENANT_DISABLED', `租户不可用：${tenantId}`, { tenantId });
    }
    return this.readTenantTypes(new StoreReader(runtime.memory), queryType, taskType, limit);
  }

  private readTenantTypes(reader: StoreReader, queryType: string, taskType: string | undefined, limit: number): QueryMemoryResult {
    switch (queryType) {
      case 'overview': {
        const overview = reader.readOverview();
        return { globalStats: overview.globalStats, summary: overview.summary };
      }
      case 'patterns': return { patterns: reader.readPatterns(limit) };
      case 'model-profile': return { profiles: reader.readModelProfiles() };
      case 'feedback': return { feedback: reader.readFeedback(limit) };
      case 'strategies': return { strategies: reader.readStrategies(taskType, limit) };
      default: return deny('ACTION_NOT_ALLOWED', `不支持的 query_type：${queryType}`);
    }
  }
}