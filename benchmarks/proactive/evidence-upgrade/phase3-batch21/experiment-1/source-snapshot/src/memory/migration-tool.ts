/**
 * migration-tool.ts — 记忆迁移工具（能力层，依赖 long-term-memory）
 *
 * 职责：
 * - 将记忆库导出为自包含的迁移包（MigrationPackage），支持文件落盘
 * - 将迁移包导入目标记忆库，支持四种冲突合并策略
 * - dryRun 预演冲突与统计，不产生任何写入
 * - 跨租户记忆迁移（源记忆库 → 目标记忆库）
 *
 * 升级点（相对基础实现的质的提升）：
 * 1. 完整性保护：迁移包携带 data 段的 SHA-256 校验和，导入前强制校验，
 *    防止传输/存储过程中的静默损坏与人为篡改
 * 2. 语义化冲突检测：pattern 按 fingerprint、model-profile 按 id、
 *    feedback 按 id 建立冲突键，冲突双方数据完整保留在 MigrationConflict 中供审计
 * 3. newer-wins 策略基于 lastSeenAt/timestamp 做时间戳仲裁，而非盲目覆盖
 * 4. merge 策略对任务模式做深度合并（成功方案并集 + 失败记录并集 + 统计重算），
 *    而非简单二选一，最大化保留双方经验
 * 5. 全程错误隔离：单条记录导入失败不中断整体迁移，错误收集进 MigrationReport.errors
 *
 * 4.0 修复（数据丢失）：语义记忆与程序记忆此前完全不参与导出/导入——跨实例/
 * 跨租户迁移后蒸馏出的规律与 if-then 规则全部丢失。现补全：
 * - 导出包含 semanticMemories / proceduralMemories（可分别关闭）
 * - 导入按 id 建冲突键，四种策略仲裁；merge 复用记忆库自身的
 *   证据合并语义（支撑累加 + 证据继承），newer-wins 按 distilledAt/lastAppliedAt 仲裁
 * - dryRun 同步预演语义/程序记忆的冲突与新增量
 *
 * 第三轮升级：dry-run 差异报告 + 迁移往返一致性校验
 * - diff()：本地库 vs 迁移包的 增/删/改/不变 四态计数（removed = 本地多出的键
 *   ——源库已删而本地残留的清单；changed 用规范化序列化判定，键序无关），
 *   dryRun 返回值直接携带 diff（旧字段原样保留）
 * - verifyRoundTrip()：source →（export → import）→ target 后五类记录逐条
 *   规范化比对，lossless + mismatches 明细——迁移「不丢东西」的机械判据
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MemoryError } from '../errors.js';
import { resolveContainedPath } from '../security/path-containment.js';
import type {
  LongTermMemory,
  TaskPatternMemory,
  ModelLongTermProfile,
  DecisionFeedback,
  SemanticMemory,
  ProceduralMemory,
  MemoryStore,
} from './long-term-memory.js';
import type { TenantConfig } from '../tenant/tenant-manager.js';

/** 迁移冲突中可保留的记录版本（按冲突类型判别） */
export type MigrationRecordVersion = TaskPatternMemory | ModelLongTermProfile | DecisionFeedback | SemanticMemory | ProceduralMemory;

/** 迁移包（自包含、可校验、可审计） */
export interface MigrationPackage {
  version: number;
  exportedAt: number;
  source: {
    instanceId: string;
    instanceName?: string;
    pluginVersion: string;
  };
  scope: {
    includePatterns: boolean;
    includeModelProfiles: boolean;
    includeFeedback: boolean;
    includeSemanticMemories: boolean;
    includeProceduralMemories: boolean;
    includeGlobalStats: boolean;
    tenantFilter?: string[];
    /** 包数据所属租户（导出租户；无租户语义的实例可省略） */
    tenantId?: string;
  };
  /** data 段 JSON 序列化后的 SHA-256（hex），导入前强制校验 */
  checksum: string;
  data: {
    taskPatterns?: TaskPatternMemory[];
    modelProfiles?: ModelLongTermProfile[];
    decisionFeedback?: DecisionFeedback[];
    /** 4.0：语义记忆（跨任务规律）——此前缺失导致迁移丢数据 */
    semanticMemories?: SemanticMemory[];
    /** 4.0：程序记忆（if-then 规则）——此前缺失导致迁移丢数据 */
    proceduralMemories?: ProceduralMemory[];
    globalStats?: MemoryStore['globalStats'];
    tenants?: TenantConfig[];
  };
}

/** 冲突合并策略 */
export type MergeStrategy = 'overwrite' | 'merge' | 'skip' | 'newer-wins';

/** 迁移冲突记录（保留双方数据供审计） */
export interface MigrationConflict {
  type: 'pattern' | 'model-profile' | 'feedback' | 'semantic' | 'procedural';
  key: string;
  localVersion: MigrationRecordVersion;
  remoteVersion: MigrationRecordVersion;
  resolution?: MergeStrategy;
}

/** 迁移结果报告 */
export interface MigrationReport {
  success: boolean;
  strategy: MergeStrategy;
  imported: {
    patterns: number;
    modelProfiles: number;
    feedback: number;
    semantic: number;
    procedural: number;
  };
  skipped: number;
  /** 被租户过滤排除的入站记录数（越权记录永远不会进入写入阶段） */
  excluded: number;
  conflicts: MigrationConflict[];
  errors: string[];
  duration: number;
  /** 发生中段失败且已回滚到导入前快照（写入计数归零） */
  rolledBack: boolean;
  /** 本次迁移的租户授权口径（无租户语义时为 undefined） */
  tenant?: {
    packageTenantId?: string;
    targetTenantId?: string;
    crossTenant: boolean;
  };
}

/** 导出选项 */
export interface ExportOptions {
  includePatterns?: boolean;
  includeModelProfiles?: boolean;
  includeFeedback?: boolean;
  includeSemanticMemories?: boolean;
  includeProceduralMemories?: boolean;
  includeGlobalStats?: boolean;
  tenantFilter?: string[];
  /** 包数据所属租户（导出租户；提供后导入侧必须显式授权目标租户） */
  tenantId?: string;
  instanceName?: string;
}

/**
 * 迁移授权：导入前必须显式声明目标租户与被授权租户集合。
 * 包内声明的租户与目标不一致时，仅 allowCrossTenant 且两端都在授权集合内才放行。
 */
export interface MigrationAuthorization {
  targetTenantId: string;
  allowedTenantIds: string[];
  /** 缺省 false：禁止跨租户数据流动 */
  allowCrossTenant?: boolean;
}

/** 版本/来源闸门与租户授权（写入前校验） */
export interface MigrationGateOptions {
  /** 支持的包版本（缺省 [1]） */
  supportedVersions?: number[];
  /** 允许的源实例白名单（提供后 source.instanceId 必须在列） */
  allowedSourceInstances?: string[];
  authorization?: MigrationAuthorization;
}

/** 文件迁移 I/O 选项：pathRoot 提供后所有文件路径必须真实位于根内 */
export interface MigrationIoOptions extends MigrationGateOptions {
  pathRoot?: string;
}

/** 导入选项（也接受 'merge' 等字符串形式的旧签名） */
export interface ImportOptions extends MigrationIoOptions {
  strategy?: MergeStrategy;
}

/**
 * 差异四态计数（第三轮升级：dry-run 差异报告的原子口径）
 * - added：包有本地无（导入将新增）
 * - removed：本地有包无（导入后本地将多出——提示源库可能已删）
 * - changed：同键两侧内容深度不等（将按策略仲裁）
 * - unchanged：同键内容深度相等（任何策略下都无操作必要）
 */
export interface DiffSummary {
  added: number;
  removed: number;
  changed: number;
  unchanged: number;
}

/** 迁移差异报告（增/删/改计数 + 每类抽样键，dry-run 的人类可读底账） */
export interface MigrationDiffReport {
  patterns: DiffSummary;
  modelProfiles: DiffSummary;
  feedback: DiffSummary;
  semantic: DiffSummary;
  procedural: DiffSummary;
  /** 五类合计 */
  total: DiffSummary;
  /** 每类抽 3 个键（审计定位用，非全量清单） */
  samples: {
    added: string[];
    removed: string[];
    changed: string[];
  };
}

/**
 * 往返一致性报告（第三轮升级：导出 → 导入后源/目标逐条比对）
 *
 * 迁移「不丢东西」的机械判据：五类记录的键集合完全一致 + 每条记录
 * 的规范化序列化（canonical stringify，键序无关）完全相等。
 * lossless=false 时 mismatches 逐条列出差异（键缺失 / 内容漂移）。
 */
export interface RoundTripReport {
  lossless: boolean;
  checked: {
    patterns: number;
    modelProfiles: number;
    feedback: number;
    semantic: number;
    procedural: number;
  };
  mismatches: string[];
}

/** 迁移包格式版本 */
const PACKAGE_VERSION = 1;
/** 可接受的迁移包版本（写入前拒绝一切不支持版本） */
const SUPPORTED_PACKAGE_VERSIONS = [PACKAGE_VERSION] as const;
/** 插件版本（与 package.json 对齐） */
const PLUGIN_VERSION = '0.1.0';

/** 内部：聚合逐条写入错误以触发整批回滚（不对外导出） */
class ImportRollbackSignal extends Error {
  readonly errors: string[];

  constructor(errors: string[]) {
    super(`导入中段失败，已回滚（${errors.length} 条错误）`);
    this.name = 'ImportRollbackSignal';
    this.errors = errors;
  }
}

/**
 * 记忆迁移工具
 *
 * 被 index.ts 的 memory_migration Tool 调用（export/import/dry-run/migrate-tenant）。
 */
export class MigrationTool {
  private instanceId: string;

  /**
   * @param instanceId 当前实例标识（写入迁移包 source），缺省自动生成
   */
  constructor(instanceId?: string) {
    this.instanceId = instanceId ?? `instance-${crypto.randomBytes(4).toString('hex')}`;
  }

  /**
   * 从记忆库实例导出迁移包
   * @param memory 源记忆库
   * @param options 导出范围选项（缺省全量导出）
   */
  exportFromMemory(memory: LongTermMemory, options?: ExportOptions): MigrationPackage {
    const opts: Required<Omit<ExportOptions, 'tenantFilter' | 'instanceName' | 'tenantId'>> &
      Pick<ExportOptions, 'tenantFilter' | 'instanceName' | 'tenantId'> = {
      includePatterns: options?.includePatterns ?? true,
      includeModelProfiles: options?.includeModelProfiles ?? true,
      includeFeedback: options?.includeFeedback ?? true,
      includeSemanticMemories: options?.includeSemanticMemories ?? true,
      includeProceduralMemories: options?.includeProceduralMemories ?? true,
      includeGlobalStats: options?.includeGlobalStats ?? true,
      tenantFilter: options?.tenantFilter,
      tenantId: options?.tenantId,
      instanceName: options?.instanceName,
    };

    const data: MigrationPackage['data'] = {};
    // tenantFilter 是可执行的导出围栏（不再只记录不生效）：过滤作用于每个
    // 记录类别与 data.tenants；导出实例声明的租户不在过滤集内时直接拒绝。
    if (opts.tenantFilter !== undefined) {
      if (!Array.isArray(opts.tenantFilter) || opts.tenantFilter.some((id) => typeof id !== 'string' || id.trim().length === 0)) {
        throw new MemoryError('tenantFilter 非法：必须是非空租户 id 数组');
      }
      if (opts.tenantId !== undefined && !opts.tenantFilter.includes(opts.tenantId)) {
        throw new MemoryError(`导出授权拒绝：租户 ${opts.tenantId} 不在 tenantFilter 内`);
      }
    }
    const tenantSet = opts.tenantFilter ? new Set(opts.tenantFilter) : undefined;
    const keep = <T extends object>(records: T[]): T[] => this.filterByTenant(records, tenantSet, opts.tenantId);
    if (opts.includePatterns) data.taskPatterns = keep(memory.getAllTaskPatterns());
    if (opts.includeModelProfiles) data.modelProfiles = keep(memory.getAllModelProfiles());
    if (opts.includeFeedback) data.decisionFeedback = keep(memory.getAllDecisionFeedback());
    if (opts.includeSemanticMemories) data.semanticMemories = keep(memory.getAllSemanticMemories());
    if (opts.includeProceduralMemories) data.proceduralMemories = keep(memory.getAllProceduralMemories());
    if (opts.includeGlobalStats) data.globalStats = memory.getGlobalStats();

    return this.buildPackage(data, opts);
  }

  /**
   * 从磁盘文件读取迁移包（含校验和验证）
   * @param filePath 迁移包文件路径
   * @param options 路径围栏根 / 版本与来源闸门
   * @throws MemoryError 文件不存在 / JSON 非法 / 校验和不匹配 / 版本来源不受支持
   */
  exportFromFile(filePath: string, options?: { pathRoot?: string; supportedVersions?: number[]; allowedSourceInstances?: string[] }): MigrationPackage {
    const resolved = this.resolveIoPath(filePath, options?.pathRoot);
    if (!fs.existsSync(resolved)) {
      throw new MemoryError(`迁移包文件不存在: ${resolved}`);
    }
    if (!fs.statSync(resolved).isFile()) {
      throw new MemoryError(`迁移包路径不是文件: ${resolved}`);
    }
    let pkg: MigrationPackage;
    try {
      pkg = JSON.parse(fs.readFileSync(resolved, 'utf-8')) as MigrationPackage;
    } catch (err) {
      throw new MemoryError(`迁移包解析失败: ${resolved}`, {
        cause: err instanceof Error ? err.message : String(err),
      });
    }
    this.verifyPackageEnvelope(pkg, options);
    return pkg;
  }

  /**
   * 导出迁移包并写入文件（临时文件 + 原子重命名；失败清理临时区）
   * @param memory 源记忆库
   * @param outputPath 输出路径（提供 pathRoot 时必须真实位于根内）
   * @param options 导出范围选项 + 路径围栏
   */
  exportToFile(memory: LongTermMemory, outputPath: string, options?: ExportOptions & { pathRoot?: string }): void {
    const pkg = this.exportFromMemory(memory, options);
    const resolved = this.resolveIoPath(outputPath, options?.pathRoot);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    // mkdir 之后复核真实路径：父目录可能在两步之间被替换为符号链接/联接
    const verified = options?.pathRoot ? this.resolveIoPath(resolved, options.pathRoot) : resolved;
    const tmp = `${verified}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(pkg, null, 2), 'utf-8');
      fs.renameSync(tmp, verified);
    } catch (err) {
      try {
        if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true });
      } catch {
        /* 临时区清理尽力而为，不掩盖写出失败本体 */
      }
      throw new MemoryError(`迁移包写出失败（主文件未切换）: ${verified}`, {
        cause: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * 将迁移包导入目标记忆库
   *
   * 写入前校验（顺序固定，全部在第一次写入之前）：
   * 1. 结构 + SHA-256 校验和
   * 2. 包版本（不支持版本直接拒绝，如 999）
   * 3. 来源元数据（instanceId / pluginVersion / exportedAt）
   * 4. 租户授权（目标租户显式、跨租户需显式允许、tenantFilter 生效）
   *
   * 写入阶段在 memory.transaction 内执行：任一条记录失败 → 整批回滚到
   * 导入前快照，写入计数归零、不落盘；报告 success=false 且 rolledBack=true。
   *
   * @param memory 目标记忆库
   * @param pkg 迁移包
   * @param strategyOrOptions 冲突合并策略（旧签名）或 ImportOptions
   */
  importToMemory(memory: LongTermMemory, pkg: MigrationPackage, strategyOrOptions: MergeStrategy | ImportOptions = 'merge'): MigrationReport {
    const startedAt = Date.now();
    const options: ImportOptions = typeof strategyOrOptions === 'string' ? {} : strategyOrOptions;
    const strategy: MergeStrategy = typeof strategyOrOptions === 'string' ? strategyOrOptions : (strategyOrOptions.strategy ?? 'merge');
    const report: MigrationReport = {
      success: true,
      strategy,
      imported: { patterns: 0, modelProfiles: 0, feedback: 0, semantic: 0, procedural: 0 },
      skipped: 0,
      excluded: 0,
      conflicts: [],
      errors: [],
      duration: 0,
      rolledBack: false,
    };
    const targetTenantId = options.authorization?.targetTenantId;
    if (pkg?.scope?.tenantId !== undefined || targetTenantId !== undefined) {
      report.tenant = {
        packageTenantId: pkg?.scope?.tenantId,
        targetTenantId,
        crossTenant: Boolean(pkg?.scope?.tenantId && targetTenantId && pkg.scope.tenantId !== targetTenantId),
      };
    }

    try {
      this.verifyPackageEnvelope(pkg, options);
      const inbound = this.scopedInboundData(pkg);
      report.excluded = inbound.excluded;
      // 先按 tenantFilter 裁剪，再对“实际将写入的记录”做租户授权：
      // 被排除的租户不需要（也不应要求）导入方持有其访问权。
      this.assertTenantAuthorized(pkg, options.authorization, inbound.data);

      memory.transaction(() => {
        this.applyImport(memory, pkg, inbound.data, strategy, report);
        if (report.errors.length > 0) {
          throw new ImportRollbackSignal(report.errors.slice());
        }
      });
      report.success = true;
    } catch (err) {
      report.success = false;
      if (err instanceof ImportRollbackSignal) {
        report.rolledBack = true;
        report.errors = err.errors;
        report.imported = { patterns: 0, modelProfiles: 0, feedback: 0, semantic: 0, procedural: 0 };
      } else {
        report.errors.push(err instanceof Error ? err.message : String(err));
      }
    }

    report.duration = Date.now() - startedAt;
    return report;
  }

  /**
   * 从文件读取迁移包并导入（文件路径受 pathRoot 围栏、包受版本/来源/租户闸门）
   * @param memory 目标记忆库
   * @param filePath 迁移包文件路径
   * @param strategyOrOptions 合并策略或 ImportOptions
   */
  importFromFile(memory: LongTermMemory, filePath: string, strategyOrOptions: MergeStrategy | ImportOptions = 'merge'): MigrationReport {
    const options: ImportOptions = typeof strategyOrOptions === 'string' ? {} : strategyOrOptions;
    const pkg = this.exportFromFile(filePath, options);
    return this.importToMemory(memory, pkg, typeof strategyOrOptions === 'string' ? strategyOrOptions : options);
  }

  /**
   * 预演导入：检测冲突与统计，不产生任何写入
   * @param memory 目标记忆库
   * @param pkg 迁移包
   * @param options 版本/来源闸门（dry-run 只读，不要求租户授权）
   */
  dryRun(memory: LongTermMemory, pkg: MigrationPackage, options?: MigrationGateOptions): { conflicts: MigrationConflict[]; summary: Record<string, number>; diff: MigrationDiffReport } {
    this.verifyPackageEnvelope(pkg, options);
    const inbound = this.scopedInboundData(pkg).data;
    const conflicts: MigrationConflict[] = [];
    let newPatterns = 0;
    let newProfiles = 0;
    let newFeedback = 0;
    let newSemantic = 0;
    let newProcedural = 0;
    let duplicates = 0;

    const localPatterns = new Map(memory.getAllTaskPatterns().map((p) => [p.fingerprint, p]));
    const localFeedbackIds = new Set(memory.getAllDecisionFeedback().map((f) => f.id));
    const localSemanticById = new Map(memory.getAllSemanticMemories().map((m) => [m.id, m]));
    const localProceduralById = new Map(memory.getAllProceduralMemories().map((p) => [p.id, p]));

    for (const remote of inbound.taskPatterns ?? []) {
      const local = localPatterns.get(remote.fingerprint);
      if (local) {
        conflicts.push({ type: 'pattern', key: remote.fingerprint, localVersion: local, remoteVersion: remote });
      } else {
        newPatterns += 1;
      }
    }
    for (const remote of inbound.modelProfiles ?? []) {
      const local = memory.getModelProfile(remote.id);
      if (local) {
        conflicts.push({ type: 'model-profile', key: remote.id, localVersion: local, remoteVersion: remote });
      } else {
        newProfiles += 1;
      }
    }
    for (const remote of inbound.decisionFeedback ?? []) {
      if (localFeedbackIds.has(remote.id)) {
        duplicates += 1;
      } else {
        newFeedback += 1;
      }
    }
    for (const remote of inbound.semanticMemories ?? []) {
      const local = localSemanticById.get(remote.id);
      if (local) {
        conflicts.push({ type: 'semantic', key: remote.id, localVersion: local, remoteVersion: remote });
      } else {
        newSemantic += 1;
      }
    }
    for (const remote of inbound.proceduralMemories ?? []) {
      const local = localProceduralById.get(remote.id);
      if (local) {
        conflicts.push({ type: 'procedural', key: remote.id, localVersion: local, remoteVersion: remote });
      } else {
        newProcedural += 1;
      }
    }

    return {
      conflicts,
      summary: {
        newPatterns,
        newProfiles,
        newFeedback,
        newSemantic,
        newProcedural,
        conflicts: conflicts.length,
        duplicates,
        totalIncoming:
          (inbound.taskPatterns?.length ?? 0) +
          (inbound.modelProfiles?.length ?? 0) +
          (inbound.decisionFeedback?.length ?? 0) +
          (inbound.semanticMemories?.length ?? 0) +
          (inbound.proceduralMemories?.length ?? 0),
      },
      // 第三轮升级：dry-run 直接携带增/删/改差异报告（与逐条冲突明细互补的计数口径）
      diff: this.diff(memory, pkg),
    };
  }

  /**
   * 差异报告（第三轮升级）：本地库 vs 迁移包的增/删/改/不变计数。
   *
   * 与 dryRun 的冲突检测互补：冲突只看「同键」，diff 还看「本地多出的键」
   * （removed——源库已删而本地残留）与「内容深度等价」（unchanged——任何
   * 策略下都无需操作，可从迁移热点中排除）。「改」的判定用规范化序列化
   * （键序无关），键同内容异即 changed。
   */
  diff(memory: LongTermMemory, pkg: MigrationPackage): MigrationDiffReport {
    const inbound = this.scopedInboundData(pkg).data;
    const samples = { added: [] as string[], removed: [] as string[], changed: [] as string[] };
    const note = (kind: 'added' | 'removed' | 'changed', label: string, key: string): void => {
      // 五类各留最多 3 个样本键（每类 9 封顶即整体安全上限）
      if (samples[kind].filter((s) => s.startsWith(`${label}[`)).length < 3) samples[kind].push(`${label}[${key}]`);
    };
    const diffSection = <T extends object>(label: string, localEntries: T[], remoteEntries: T[], keyOf: (item: T) => string): DiffSummary => {
      const summary: DiffSummary = { added: 0, removed: 0, changed: 0, unchanged: 0 };
      const localByKey = new Map(localEntries.map((e) => [keyOf(e), e]));
      const remoteByKey = new Map(remoteEntries.map((e) => [keyOf(e), e]));
      for (const [key, remote] of remoteByKey) {
        const local = localByKey.get(key);
        if (!local) {
          summary.added += 1;
          note('added', label, key);
        } else if (this.canonicalStringify(local) !== this.canonicalStringify(remote)) {
          summary.changed += 1;
          note('changed', label, key);
        } else {
          summary.unchanged += 1;
        }
      }
      for (const key of localByKey.keys()) {
        if (!remoteByKey.has(key)) {
          summary.removed += 1;
          note('removed', label, key);
        }
      }
      return summary;
    };

    const patterns = diffSection('pattern', memory.getAllTaskPatterns(), inbound.taskPatterns ?? [], (p) => p.fingerprint);
    const modelProfiles = diffSection('model-profile', memory.getAllModelProfiles(), inbound.modelProfiles ?? [], (p) => p.id);
    const feedback = diffSection('feedback', memory.getAllDecisionFeedback(), inbound.decisionFeedback ?? [], (f) => f.id);
    const semantic = diffSection('semantic', memory.getAllSemanticMemories(), inbound.semanticMemories ?? [], (m) => m.id);
    const procedural = diffSection('procedural', memory.getAllProceduralMemories(), inbound.proceduralMemories ?? [], (p) => p.id);
    const sum = (sections: DiffSummary[]): DiffSummary => ({
      added: sections.reduce((s, x) => s + x.added, 0),
      removed: sections.reduce((s, x) => s + x.removed, 0),
      changed: sections.reduce((s, x) => s + x.changed, 0),
      unchanged: sections.reduce((s, x) => s + x.unchanged, 0),
    });

    return {
      patterns,
      modelProfiles,
      feedback,
      semantic,
      procedural,
      total: sum([patterns, modelProfiles, feedback, semantic, procedural]),
      samples,
    };
  }

  /**
   * 迁移往返一致性校验（第三轮升级）：source →（export → import）→ target 后，
   * 机械证明「没丢东西、没改东西」——五类记录键集合一致 + 每条规范化序列化相等。
   *
   * 典型用法（无损口径）：export 用 includeGlobalStats: false（globalStats 的
   * 导入是合并累加语义，往返必然翻倍，不参与无损判定）。
   *
   * @param source 源记忆库（导出方）
   * @param target 目标记忆库（导入方）
   * @param options.compareGlobalStats 额外比对 globalStats（默认 false，见上）
   */
  verifyRoundTrip(
    source: LongTermMemory,
    target: LongTermMemory,
    options?: { compareGlobalStats?: boolean },
  ): RoundTripReport {
    const mismatches: string[] = [];
    const compare = (
      label: string,
      localList: Array<{ key: string; canonical: string }>,
      remoteList: Array<{ key: string; canonical: string }>,
    ): number => {
      const localMap = new Map(localList.map((e) => [e.key, e.canonical]));
      const remoteMap = new Map(remoteList.map((e) => [e.key, e.canonical]));
      for (const [key, canonical] of localMap) {
        if (!remoteMap.has(key)) mismatches.push(`${label}[${key}]: 目标库缺失`);
        else if (remoteMap.get(key) !== canonical) mismatches.push(`${label}[${key}]: 内容漂移`);
      }
      for (const key of remoteMap.keys()) {
        if (!localMap.has(key)) mismatches.push(`${label}[${key}]: 目标库多出`);
      }
      return localList.length;
    };

    const asPairs = <T extends object>(items: T[], key: (item: T) => string): Array<{ key: string; canonical: string }> =>
      items.map((item) => ({ key: key(item), canonical: this.canonicalStringify(item) }));

    const checked = {
      patterns: compare(
        'pattern',
        asPairs(source.getAllTaskPatterns(), (p) => p.fingerprint),
        asPairs(target.getAllTaskPatterns(), (p) => p.fingerprint),
      ),
      modelProfiles: compare(
        'model-profile',
        asPairs(source.getAllModelProfiles(), (p) => p.id),
        asPairs(target.getAllModelProfiles(), (p) => p.id),
      ),
      feedback: compare(
        'feedback',
        asPairs(source.getAllDecisionFeedback(), (f) => f.id),
        asPairs(target.getAllDecisionFeedback(), (f) => f.id),
      ),
      semantic: compare(
        'semantic',
        asPairs(source.getAllSemanticMemories(), (m) => m.id),
        asPairs(target.getAllSemanticMemories(), (m) => m.id),
      ),
      procedural: compare(
        'procedural',
        asPairs(source.getAllProceduralMemories(), (p) => p.id),
        asPairs(target.getAllProceduralMemories(), (p) => p.id),
      ),
    };

    if (options?.compareGlobalStats) {
      const a = this.canonicalStringify(source.getGlobalStats());
      const b = this.canonicalStringify(target.getGlobalStats());
      if (a !== b) mismatches.push('globalStats: 内容漂移');
    }

    return { lossless: mismatches.length === 0, checked, mismatches };
  }

  /**
   * 跨租户迁移：源记忆库 → 目标记忆库
   * @param sourceMemory 源租户记忆库
   * @param targetMemory 目标租户记忆库
   * @param options 迁移选项（范围 + 策略）
   */
  migrateBetweenTenants(
    sourceMemory: LongTermMemory,
    targetMemory: LongTermMemory,
    options?: ExportOptions & {
      strategy?: MergeStrategy;
      sourceTenantId?: string;
      targetTenantId?: string;
      authorization?: MigrationAuthorization;
    },
  ): MigrationReport {
    const sourceTenantId = options?.sourceTenantId ?? options?.tenantId;
    const explicitTarget = options?.targetTenantId ?? options?.authorization?.targetTenantId;
    const authorization =
      options?.authorization ??
      (sourceTenantId !== undefined && explicitTarget !== undefined
        ? {
            targetTenantId: explicitTarget,
            allowedTenantIds: [...new Set([sourceTenantId, explicitTarget])],
            allowCrossTenant: sourceTenantId !== explicitTarget,
          }
        : undefined);
    const pkg = this.exportFromMemory(sourceMemory, { ...options, tenantId: sourceTenantId });
    return this.importToMemory(targetMemory, pkg, {
      strategy: options?.strategy ?? 'merge',
      ...(authorization ? { authorization } : {}),
    });
  }

  // ─────────────────────────── 内部实现 ───────────────────────────

  /**
   * 文件路径围栏：提供 root 时，候选路径（相对按 root 解析）必须真实位于
   * root 内（不存在的叶子由其最近真实祖先裁定，符号链接/联接逃逸一律拒绝）。
   */
  private resolveIoPath(candidate: string, root?: string): string {
    if (!root) return path.resolve(candidate);
    const absolute = path.isAbsolute(candidate) ? path.resolve(candidate) : path.resolve(root, candidate);
    const relative = path.relative(path.resolve(root), absolute);
    if (relative.length === 0 || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new MemoryError(`路径越出允许的迁移根目录: ${candidate}`);
    }
    return resolveContainedPath(root, relative);
  }

  /** 记录租户标记（可选字段；未标记视为导出实例租户继承） */
  private recordTenantOf(record: unknown): string | undefined {
    if (record === null || typeof record !== 'object') return undefined;
    const value = (record as { tenantId?: unknown }).tenantId;
    return typeof value === 'string' ? value : undefined;
  }

  /** 按租户过滤记录（无过滤返回原数组；未标记记录仅在实例租户获授权时保留） */
  private filterByTenant<T extends object>(records: T[], tenantSet: Set<string> | undefined, instanceTenant: string | undefined): T[] {
    if (!tenantSet) return records;
    return records.filter((record) => {
      const tagged = this.recordTenantOf(record);
      if (tagged !== undefined) return tenantSet.has(tagged);
      return instanceTenant !== undefined && tenantSet.has(instanceTenant);
    });
  }

  /** 包内全部记录级租户标记（用于授权校验） */
  private collectRecordTenants(pkg: MigrationPackage): Set<string> {
    const out = new Set<string>();
    const categories: unknown[] = [
      ...(pkg.data.taskPatterns ?? []),
      ...(pkg.data.modelProfiles ?? []),
      ...(pkg.data.decisionFeedback ?? []),
      ...(pkg.data.semanticMemories ?? []),
      ...(pkg.data.proceduralMemories ?? []),
    ];
    for (const record of categories) {
      const tagged = this.recordTenantOf(record);
      if (tagged !== undefined) out.add(tagged);
    }
    return out;
  }

  /**
   * 导入前的包闸门：结构/校验和 → 版本 → 来源 → 作用域 → 记录形状。
   * 任何一项失败都在第一次写入之前抛出（目标库零改动）。
   */
  private verifyPackageEnvelope(pkg: MigrationPackage, options?: MigrationGateOptions): void {
    this.verifyChecksum(pkg);
    const supported = options?.supportedVersions ?? [...SUPPORTED_PACKAGE_VERSIONS];
    if (!Number.isInteger(pkg.version) || !supported.includes(pkg.version)) {
      throw new MemoryError(`不支持的迁移包版本: ${String(pkg.version)}（支持: ${supported.join(', ')}）`);
    }
    const source = pkg.source;
    if (
      !source ||
      typeof source !== 'object' ||
      typeof source.instanceId !== 'string' ||
      source.instanceId.trim().length === 0 ||
      typeof source.pluginVersion !== 'string' ||
      source.pluginVersion.trim().length === 0
    ) {
      throw new MemoryError('迁移包来源元数据缺失或非法（instanceId / pluginVersion 必填）');
    }
    if (options?.allowedSourceInstances && !options.allowedSourceInstances.includes(source.instanceId)) {
      throw new MemoryError(`迁移包来源实例未获授权: ${source.instanceId}`);
    }
    if (!Number.isFinite(pkg.exportedAt) || pkg.exportedAt <= 0) {
      throw new MemoryError('迁移包导出时间非法');
    }
    const scope = pkg.scope;
    if (!scope || typeof scope !== 'object') {
      throw new MemoryError('迁移包作用域缺失');
    }
    if (scope.tenantId !== undefined && (typeof scope.tenantId !== 'string' || scope.tenantId.trim().length === 0)) {
      throw new MemoryError('迁移包租户声明非法');
    }
    if (scope.tenantFilter !== undefined) {
      if (!Array.isArray(scope.tenantFilter) || scope.tenantFilter.some((id) => typeof id !== 'string' || id.trim().length === 0)) {
        throw new MemoryError('迁移包 tenantFilter 非法');
      }
    }
    const taggedTenants = this.collectRecordTenants(pkg);
    for (const tenant of taggedTenants) {
      if (scope.tenantId !== undefined && tenant !== scope.tenantId) {
        throw new MemoryError(`记录租户标记与包声明不一致: ${tenant} ≠ ${scope.tenantId}`);
      }
    }
    if (pkg.data.tenants !== undefined) {
      if (!Array.isArray(pkg.data.tenants)) throw new MemoryError('迁移包 tenants 结构非法');
      for (const tenant of pkg.data.tenants) {
        if (!tenant || typeof tenant.id !== 'string' || tenant.id.trim().length === 0) {
          throw new MemoryError('迁移包 tenants 条目缺少 id');
        }
      }
    }
    if (pkg.data.globalStats !== undefined) {
      const stats = pkg.data.globalStats as Record<string, unknown>;
      if (!stats || typeof stats !== 'object') throw new MemoryError('迁移包 globalStats 结构非法');
      const numericFields = [
        'totalExecutions',
        'totalSuccesses',
        'totalFailures',
        'totalTokensUsed',
        'totalCostEstimate',
        'averageQualityScore',
        'averageExecutionTime',
      ];
      for (const field of numericFields) {
        const value = stats[field];
        if (value !== undefined && (!Number.isFinite(value) || (value as number) < 0)) {
          throw new MemoryError(`迁移包 globalStats.${field} 非法: ${String(value)}`);
        }
      }
    }
  }

  /**
   * 租户授权闸门：目标租户显式；跨租户需 allowCrossTenant 且源/目标都在
   * 授权集合内。未提供授权时只接受无租户标记的旧式包（同实例直连迁移）。
   */
  private assertTenantAuthorized(
    pkg: MigrationPackage,
    authorization?: MigrationAuthorization,
    retainedData: MigrationPackage['data'] = pkg.data,
  ): void {
    const packageTenant = pkg.scope.tenantId;
    const taggedTenants = [...this.collectRecordTenants({
      ...pkg,
      data: retainedData,
    } as MigrationPackage)];

    if (!authorization) {
      if (packageTenant !== undefined) {
        throw new MemoryError(`迁移包声明租户 ${packageTenant}：导入必须显式提供 targetTenantId 授权`);
      }
      if (taggedTenants.length > 0) {
        throw new MemoryError(`迁移包含租户标记记录（${taggedTenants.join(', ')}）：导入必须显式授权`);
      }
      return;
    }
    if (typeof authorization.targetTenantId !== 'string' || authorization.targetTenantId.trim().length === 0) {
      throw new MemoryError('迁移授权缺少目标租户');
    }
    if (!Array.isArray(authorization.allowedTenantIds) || authorization.allowedTenantIds.some((id) => typeof id !== 'string' || id.trim().length === 0)) {
      throw new MemoryError('迁移授权集合非法');
    }
    if (!authorization.allowedTenantIds.includes(authorization.targetTenantId)) {
      throw new MemoryError(`目标租户不在授权集合内: ${authorization.targetTenantId}`);
    }
    const crossTenant = (sourceTenant: string): boolean => {
      if (sourceTenant === authorization.targetTenantId) return true;
      if (!authorization.allowCrossTenant) {
        throw new MemoryError(`跨租户迁移未授权: ${sourceTenant} → ${authorization.targetTenantId}`);
      }
      if (!authorization.allowedTenantIds.includes(sourceTenant)) {
        throw new MemoryError(`源租户不在授权集合内: ${sourceTenant}`);
      }
      return true;
    };
    if (packageTenant !== undefined) crossTenant(packageTenant);
    for (const tenant of taggedTenants) crossTenant(tenant);
  }

  /** 按包 tenantFilter 裁剪入站数据（不修改原包；统计被排除条数） */
  private scopedInboundData(pkg: MigrationPackage): { data: MigrationPackage['data']; excluded: number } {
    const filter = pkg.scope.tenantFilter ? new Set(pkg.scope.tenantFilter) : undefined;
    if (!filter) return { data: pkg.data, excluded: 0 };
    const packageTenant = pkg.scope.tenantId;
    let excluded = 0;
    const keep = <T extends object>(records: T[] | undefined): T[] | undefined => {
      if (records === undefined) return undefined;
      const kept = this.filterByTenant(records, filter, packageTenant);
      excluded += records.length - kept.length;
      return kept;
    };
    const data: MigrationPackage['data'] = {
      ...(pkg.data.taskPatterns !== undefined ? { taskPatterns: keep(pkg.data.taskPatterns) } : {}),
      ...(pkg.data.modelProfiles !== undefined ? { modelProfiles: keep(pkg.data.modelProfiles) } : {}),
      ...(pkg.data.decisionFeedback !== undefined ? { decisionFeedback: keep(pkg.data.decisionFeedback) } : {}),
      ...(pkg.data.semanticMemories !== undefined ? { semanticMemories: keep(pkg.data.semanticMemories) } : {}),
      ...(pkg.data.proceduralMemories !== undefined ? { proceduralMemories: keep(pkg.data.proceduralMemories) } : {}),
      ...(pkg.data.globalStats !== undefined ? { globalStats: pkg.data.globalStats } : {}),
      ...(pkg.data.tenants !== undefined
        ? { tenants: pkg.data.tenants.filter((tenant) => filter.has(tenant.id)) }
        : {}),
    };
    if (pkg.data.tenants !== undefined) excluded += pkg.data.tenants.length - (data.tenants?.length ?? 0);
    return { data, excluded };
  }

  /**
   * 写入阶段（必须在外层 memory.transaction 内调用）：
   * 逐条错误收入 report.errors 而不立即中断，以便聚合报告；
   * 调用方在返回后检查 errors 并抛出 ImportRollbackSignal 触发整批回滚。
   */
  private applyImport(
    memory: LongTermMemory,
    pkg: MigrationPackage,
    data: MigrationPackage['data'],
    strategy: MergeStrategy,
    report: MigrationReport,
  ): void {
    // 1. 任务模式（本地键索引一次构建、写入后同步维护）
    const localPatternById = new Map(memory.getAllTaskPatterns().map((p) => [p.fingerprint, p]));
    for (const remote of data.taskPatterns ?? []) {
      try {
        const local = localPatternById.get(remote.fingerprint);
        if (!local) {
          memory.upsertPattern(remote);
          localPatternById.set(remote.fingerprint, remote);
          report.imported.patterns += 1;
          continue;
        }
        report.conflicts.push({
          type: 'pattern',
          key: remote.fingerprint,
          localVersion: local,
          remoteVersion: remote,
          resolution: strategy,
        });
        const winner = this.resolvePatternConflict(local, remote, strategy);
        if (winner === null) {
          report.skipped += 1;
        } else {
          memory.upsertPattern(winner);
          localPatternById.set(winner.fingerprint, winner);
          report.imported.patterns += 1;
        }
      } catch (err) {
        report.errors.push(`pattern[${remote?.fingerprint}]: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // 2. 模型画像
    for (const remote of data.modelProfiles ?? []) {
      try {
        const local = memory.getModelProfile(remote.id);
        if (!local) {
          memory.upsertModelProfile(remote);
          report.imported.modelProfiles += 1;
          continue;
        }
        report.conflicts.push({
          type: 'model-profile',
          key: remote.id,
          localVersion: local,
          remoteVersion: remote,
          resolution: strategy,
        });
        const winner = this.resolveProfileConflict(local, remote, strategy);
        if (winner === null) {
          report.skipped += 1;
        } else {
          memory.upsertModelProfile(winner);
          report.imported.modelProfiles += 1;
        }
      } catch (err) {
        report.errors.push(`model-profile[${remote?.id}]: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // 3. 语义记忆（新条目直插绕过冲突门槛——迁移是传输不是裁决）
    for (const remote of data.semanticMemories ?? []) {
      try {
        const local = memory.getAllSemanticMemories().find((m) => m.id === remote.id);
        if (!local) {
          memory.upsertSemanticMemory(remote, { bypassConflictGate: true });
          report.imported.semantic += 1;
          continue;
        }
        report.conflicts.push({
          type: 'semantic',
          key: remote.id,
          localVersion: local,
          remoteVersion: remote,
          resolution: strategy,
        });
        const winner = this.resolveSemanticConflict(local, remote, strategy);
        if (winner === null) {
          report.skipped += 1;
        } else {
          memory.upsertSemanticMemory(winner);
          report.imported.semantic += 1;
        }
      } catch (err) {
        report.errors.push(`semantic[${remote?.id}]: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // 4. 程序记忆
    for (const remote of data.proceduralMemories ?? []) {
      try {
        const local = memory.getAllProceduralMemories().find((p) => p.id === remote.id);
        if (!local) {
          memory.upsertProceduralMemory(remote, { bypassConflictGate: true });
          report.imported.procedural += 1;
          continue;
        }
        report.conflicts.push({
          type: 'procedural',
          key: remote.id,
          localVersion: local,
          remoteVersion: remote,
          resolution: strategy,
        });
        const winner = this.resolveProceduralConflict(local, remote, strategy);
        if (winner === null) {
          report.skipped += 1;
        } else {
          memory.upsertProceduralMemory(winner);
          report.imported.procedural += 1;
        }
      } catch (err) {
        report.errors.push(`procedural[${remote?.id}]: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // 5. 决策反馈（按 id 去重，天然幂等）
    for (const remote of data.decisionFeedback ?? []) {
      try {
        const written = memory.appendFeedback(remote);
        if (written) {
          report.imported.feedback += 1;
        } else {
          report.skipped += 1;
        }
      } catch (err) {
        report.errors.push(`feedback[${remote?.id}]: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // 6. 合并全局统计（仅 merge / overwrite；失败同样触发整批回滚）
    if (data.globalStats && (strategy === 'merge' || strategy === 'overwrite')) {
      try {
        memory.mergeGlobalStats(data.globalStats);
      } catch (err) {
        report.errors.push(`globalStats: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  /** 构建带校验和的迁移包 */
  private buildPackage(data: MigrationPackage['data'], opts: ExportOptions): MigrationPackage {
    const pkg: MigrationPackage = {
      version: PACKAGE_VERSION,
      exportedAt: Date.now(),
      source: {
        instanceId: this.instanceId,
        instanceName: opts.instanceName,
        pluginVersion: PLUGIN_VERSION,
      },
      scope: {
        includePatterns: opts.includePatterns ?? true,
        includeModelProfiles: opts.includeModelProfiles ?? true,
        includeFeedback: opts.includeFeedback ?? true,
        includeSemanticMemories: opts.includeSemanticMemories ?? true,
        includeProceduralMemories: opts.includeProceduralMemories ?? true,
        includeGlobalStats: opts.includeGlobalStats ?? true,
        tenantFilter: opts.tenantFilter,
        tenantId: opts.tenantId,
      },
      checksum: this.computeChecksum(data),
      data,
    };
    return pkg;
  }

  /** 计算 data 段的 SHA-256（深度键序规范化序列化，与键序无关） */
  private computeChecksum(data: MigrationPackage['data']): string {
    return crypto.createHash('sha256').update(this.canonicalStringify(data)).digest('hex');
  }

  /** 递归按键名排序的规范化 JSON 序列化（保证任意嵌套层级的确定性） */
  private canonicalStringify(value: unknown): string {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) {
      return `[${value.map((v) => this.canonicalStringify(v)).join(',')}]`;
    }
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${this.canonicalStringify(record[k])}`).join(',')}}`;
  }

  /** 校验迁移包完整性 */
  private verifyChecksum(pkg: MigrationPackage): void {
    if (!pkg || typeof pkg !== 'object' || !pkg.data || typeof pkg.checksum !== 'string') {
      throw new MemoryError('迁移包结构非法：缺少 data 或 checksum');
    }
    const expected = this.computeChecksum(pkg.data);
    // timingSafeEqual 对不等长缓冲直接抛 RangeError：先做长度检查，
    // 保证任何形态的不匹配都落到 MemoryError 契约（而非裸 RangeError）
    if (expected.length !== pkg.checksum.length || !crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(pkg.checksum, 'hex'))) {
      throw new MemoryError('迁移包校验和不匹配：数据可能已损坏或被篡改');
    }
  }

  /**
   * 任务模式冲突仲裁
   * @returns 胜出者；skip 策略返回 null 表示保留本地
   */
  private resolvePatternConflict(local: TaskPatternMemory, remote: TaskPatternMemory, strategy: MergeStrategy): TaskPatternMemory | null {
    switch (strategy) {
      case 'overwrite':
        return remote;
      case 'skip':
        return null;
      case 'newer-wins':
        return remote.lastSeenAt >= local.lastSeenAt ? remote : local;
      case 'merge':
      default:
        return this.mergePatterns(local, remote);
    }
  }

  /** 深度合并两个任务模式：方案并集 + 记录并集 + 统计重算 */
  private mergePatterns(local: TaskPatternMemory, remote: TaskPatternMemory): TaskPatternMemory {
    // 成功方案按 timestamp 去重合并
    const planKey = (p: { timestamp: number; totalLatency: number; tokenCost: number }) =>
      `${p.timestamp}:${p.totalLatency}:${p.tokenCost}`;
    const planMap = new Map<string, (typeof local.successfulPlans)[number]>();
    for (const p of [...local.successfulPlans, ...remote.successfulPlans]) {
      planMap.set(planKey(p), p);
    }
    const successfulPlans = [...planMap.values()].sort((a, b) => b.timestamp - a.timestamp);

    // 失败记录按 timestamp+errorMessage 去重合并
    const failKey = (f: { timestamp: number; errorMessage: string }) => `${f.timestamp}:${f.errorMessage}`;
    const failMap = new Map<string, (typeof local.failureRecords)[number]>();
    for (const f of [...local.failureRecords, ...remote.failureRecords]) {
      failMap.set(failKey(f), f);
    }
    const failureRecords = [...failMap.values()].sort((a, b) => b.timestamp - a.timestamp);

    const avg = (values: number[]): number =>
      values.length > 0 ? values.reduce((s, v) => s + v, 0) / values.length : 0;

    return {
      fingerprint: local.fingerprint,
      taskSummary: local.taskSummary,
      frequency: local.frequency + remote.frequency,
      firstSeenAt: Math.min(local.firstSeenAt, remote.firstSeenAt),
      lastSeenAt: Math.max(local.lastSeenAt, remote.lastSeenAt),
      // 衰减基准随合并保留（缺省口径 = lastSeenAt）：原实现丢弃该字段会让
      // 下次遗忘曲线从合并后的 lastSeenAt 重新起算，已衰减过的置信度被二次衰减
      lastDecayAt: Math.max(local.lastDecayAt ?? local.lastSeenAt, remote.lastDecayAt ?? remote.lastSeenAt),
      successfulPlans,
      failureRecords,
      // 置信度取加权平均（按频率加权）
      confidence:
        (local.confidence * local.frequency + remote.confidence * remote.frequency) /
        Math.max(1, local.frequency + remote.frequency),
      bestModelCombination: remote.lastSeenAt >= local.lastSeenAt ? remote.bestModelCombination : local.bestModelCombination,
      avgExecutionTime: avg(successfulPlans.map((p) => p.totalLatency)),
      avgQualityScore: avg(
        successfulPlans.map((p) => {
          const values = Object.values(p.qualityScores);
          return values.length > 0 ? values.reduce((s, v) => s + v, 0) / values.length : 0;
        }),
      ),
    };
  }

  /**
   * 模型画像冲突仲裁
   * @returns 胜出者；skip 策略返回 null 表示保留本地
   */
  private resolveProfileConflict(local: ModelLongTermProfile, remote: ModelLongTermProfile, strategy: MergeStrategy): ModelLongTermProfile | null {
    switch (strategy) {
      case 'overwrite':
        return remote;
      case 'skip':
        return null;
      case 'newer-wins': {
        const localLast = Math.max(0, ...Object.values(local.taskHistory).map((h) => h.lastCalledAt));
        const remoteLast = Math.max(0, ...Object.values(remote.taskHistory).map((h) => h.lastCalledAt));
        return remoteLast >= localLast ? remote : local;
      }
      case 'merge':
      default:
        return this.mergeProfiles(local, remote);
    }
  }

  /** 深度合并两个模型画像：taskHistory 按任务类型累加 */
  private mergeProfiles(local: ModelLongTermProfile, remote: ModelLongTermProfile): ModelLongTermProfile {
    const taskHistory: ModelLongTermProfile['taskHistory'] = {};
    const types = new Set([...Object.keys(local.taskHistory), ...Object.keys(remote.taskHistory)]);
    for (const type of types) {
      const l = local.taskHistory[type];
      const r = remote.taskHistory[type];
      if (l && r) {
        taskHistory[type] = {
          totalCalls: l.totalCalls + r.totalCalls,
          successCount: l.successCount + r.successCount,
          totalLatency: l.totalLatency + r.totalLatency,
          totalQualityScore: l.totalQualityScore + r.totalQualityScore,
          avgQualityScore:
            l.successCount + r.successCount > 0
              ? (l.totalQualityScore + r.totalQualityScore) / (l.successCount + r.successCount)
              : 0,
          lastCalledAt: Math.max(l.lastCalledAt, r.lastCalledAt),
          // 2.0 证据字段随合并保留（缺失侧按裸计数折算）：原实现重建对象时
          // 丢弃加权证据与 EMA——迁移后画像被降级为 legacy 口径（0.5 折价），
          // 证据量静默减半、漂移检测样本不足
          weightedSuccesses: (l.weightedSuccesses ?? l.successCount) + (r.weightedSuccesses ?? r.successCount),
          weightedFailures:
            (l.weightedFailures ?? l.totalCalls - l.successCount) + (r.weightedFailures ?? r.totalCalls - r.successCount),
          lastDecayedAt: Math.max(l.lastDecayedAt ?? 0, r.lastDecayedAt ?? 0),
          emaQuality: l.emaQuality ?? r.emaQuality,
        };
      } else {
        taskHistory[type] = { ...(l ?? r)! };
      }
    }

    // 成本效率取双方均值
    const costEfficiency: Record<string, number> = { ...local.costEfficiency };
    for (const [type, value] of Object.entries(remote.costEfficiency)) {
      costEfficiency[type] = costEfficiency[type] !== undefined ? (costEfficiency[type] + value) / 2 : value;
    }

    // best/worst 从合并后的历史重新推导
    const ranked = Object.entries(taskHistory)
      .filter(([, h]) => h.totalCalls >= 2)
      .sort((a, b) => b[1].successCount / b[1].totalCalls - a[1].successCount / a[1].totalCalls);

    return {
      id: local.id,
      name: local.name,
      taskHistory,
      costEfficiency,
      bestTaskType: ranked[0]?.[0] ?? local.bestTaskType,
      worstTaskType: ranked[ranked.length - 1]?.[0] ?? local.worstTaskType,
      stability: (local.stability + remote.stability) / 2,
    };
  }

  /**
   * 语义记忆冲突仲裁（4.0 补全）
   *
   * merge 不做二选一：交给记忆库 upsert 的证据合并语义（同 id 覆盖时
   * 继承既有 evidence 与应用反馈统计；同 statement 时支撑累加合并）。
   * newer-wins 按 max(distilledAt, lastAppliedAt) 仲裁。
   * @returns 胜出者；skip 策略返回 null 表示保留本地
   */
  private resolveSemanticConflict(local: SemanticMemory, remote: SemanticMemory, strategy: MergeStrategy): SemanticMemory | null {
    switch (strategy) {
      case 'overwrite':
        return remote;
      case 'skip':
        return null;
      case 'newer-wins': {
        const freshness = (m: SemanticMemory): number => Math.max(m.distilledAt, m.lastAppliedAt ?? 0);
        return freshness(remote) >= freshness(local) ? remote : local;
      }
      case 'merge':
      default:
        return remote;
    }
  }

  /**
   * 程序记忆冲突仲裁（4.0 补全；语义同 resolveSemanticConflict）
   * @returns 胜出者；skip 策略返回 null 表示保留本地
   */
  private resolveProceduralConflict(local: ProceduralMemory, remote: ProceduralMemory, strategy: MergeStrategy): ProceduralMemory | null {
    switch (strategy) {
      case 'overwrite':
        return remote;
      case 'skip':
        return null;
      case 'newer-wins': {
        const freshness = (m: ProceduralMemory): number => Math.max(m.distilledAt, m.lastAppliedAt ?? 0);
        return freshness(remote) >= freshness(local) ? remote : local;
      }
      case 'merge':
      default:
        return remote;
    }
  }
}
