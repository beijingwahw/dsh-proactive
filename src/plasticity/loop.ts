/**
 * loop.ts — 可塑性学习闭环（双系统可塑性 · 第一阶段 τ1）
 *
 * 定位：把「能量账本的结算结局」变成「参数级在线学习信号」的闭合回路。
 * 此前 98 内核与结局的关系是「被编排」——本模块让其中三个天生支持在线
 * 更新的内核**从同一个结局流里持续改变自身状态**：
 *
 *   结局流（settleTaskOutcome / 直接观测）
 *     → ① Beta 后验（evidence.ts）：每臂成功率的可衰减贝叶斯信念
 *     → ② 门控校准器（online-calibration.ts）：预报 p ↔ 结局 y 的
 *          流式校准（失准确证前恒等直通——零漂移承诺）
 *     → ③ 预算赌徒路由（bandit-knapsack.ts）：由学到的臂画像驱动的
 *          乐观可行路由（探索半径随证据收缩）
 *
 * 防遗忘屏障（证伪标准②）：
 *   批次提交前跑冻结探针（probes.ts）；对数损失/ECE 退化超容差 →
 *   拒批回滚。回滚机制 = **完整批前检查点**：后验、校准器、消耗统计、
 *   事件保留段与审计锚点一起还原；有界日志裁剪不会删除恢复所需状态。
 *   这与账本哲学同构：不改历史，只追加与回放；审计与回滚是同一机制。
 *
 * 链式审计：每个结局事件携带 sha256(prevHash + 内容) 链哈希——
 * 学习信号流不可抵赖，verifyLearningChain() 重算全链。学习从此
 * 和能量一样：可审计、可回放。
 *
 * 零漂移：本模块不修改任何既有文件的行为；attachPlasticity 是
 * opt-in 的运行时包装（挂载才生效，卸载即还原）。
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, openSync, closeSync, fsyncSync } from 'node:fs';
import { dirname } from 'node:path';
import type { CounterfactualDecisionReceipt, DecisionOutcomeRecord } from '../runtime/counterfactual-decision-ledger.js';

import {
  type MemoryEvidence,
  initEvidence,
  observeEvidence,
  readEvidence,
} from '../core/evidence.js';
import {
  GatedCalibrator,
  gatedCalibrator,
  type GatedCalibratorOptions,
} from '../core/online-calibration.js';
import {
  BwKRouter,
  type BwKArmStat,
  type BwKBudgets,
  type BwKVerdict,
} from '../core/bandit-knapsack.js';
import { EnergyLedger } from '../symbiosis/ledger.js';
import {
  ForgettingProbeSet,
  freezeProbes,
  probeVerdict,
  type ProbeMetric,
  type ProbeVerdict,
  type ProbeTolerance,
} from './probes.js';

// ─────────────────────────── 信号与配置 ───────────────────────────

/** 单个贡献者（携带该任务的资源消耗——赌徒路由的消耗画像来源） */
export interface OutcomeContributor {
  agentId: string;
  /** 该任务消耗的 token 数（缺省不计入消耗统计） */
  tokens?: number;
  /** 可选第二资源：货币成本 */
  cost?: number;
  /**
   * 节点级真值 override（缺省用任务级 success）：宿主结算常携带
   * 逐节点成败（同一任务里模型A成功、模型B失败）——Beta 证据按节点
   * 真值学习，校准器仍按任务级预报 vs 任务级结局训练（各学各的口径）。
   */
  success?: boolean;
  /**
   * 创世纪 G1 · 失败分账：auth/network/timeout/integrity 是基础设施
   * 与完整性事件——只入可用性科目（计数），**永不触碰能力后验**；
   * quality（含无错误的失败）才是能力科目证据。
   */
  failureMode?: FailureMode;
}

/** 失败模式分型（G1 分账协议的科目分类） */
export type FailureMode = 'auth' | 'network' | 'timeout' | 'integrity' | 'quality';

/** 基础设施类失败（不入能力科目） */
export const INFRA_MODES: ReadonlySet<FailureMode> = new Set(['auth', 'network', 'timeout', 'integrity']);
const FAILURE_MODES: readonly FailureMode[] = ['auth', 'network', 'timeout', 'integrity', 'quality'];
const EVIDENCE_KINDS: readonly NonNullable<TaskOutcomeSignal['evidenceKind']>[] = [
  'tool-completed', 'tool-failed', 'capability-failure', 'infrastructure-failure', 'verified-goal', 'verified-observation', 'synthetic-feedback',
  'not-executed', 'result-missing', 'outcome-unknown', 'human-confirmed',
];
const LEARNING_SOURCES: readonly NonNullable<TaskOutcomeSignal['source']>[] = ['settle-wrapper', 'direct'];
const NON_LEARNING_EVIDENCE = new Set<NonNullable<TaskOutcomeSignal['evidenceKind']>>([
  // A generic tool failure has no independently classified capability label.
  // Only an explicit capability-failure event may update the ability model.
  'tool-failed', 'not-executed', 'result-missing', 'outcome-unknown', 'human-confirmed',
]);
function auditOnly(event: TaskOutcomeSignal): boolean {
  return event.evidenceKind === 'infrastructure-failure'
    || event.evidenceKind !== undefined && NON_LEARNING_EVIDENCE.has(event.evidenceKind);
}

/**
 * 从节点错误文本分型失败模式（纯函数；创世纪 G1）。
 * 判定次序：auth（凭证）→ timeout → network → integrity（执行器异常）
 * → quality（无错误或不匹配 = 真实质量失败）。
 */
export function classifyFailure(error: string | undefined): FailureMode {
  if (!error) return 'quality';
  const e = error.toLowerCase();
  if (/401|403|unauthorized|authorization|api.?key|身份验证|鉴权|invalid_api_key/.test(e)) return 'auth';
  // 429/限流是瞬态容量事件（稍后重试即恢复），归 timeout 科目——
  // 误归 quality 会让限流风暴毒化能力后验（实测：速率限制命中）
  if (/timeout|timed?\s*out|超时|deadline|etimedout|429|too\s*many\s*requests|rate.?limit|速率限制|频率/.test(e)) return 'timeout';
  // 端点级 HTTP 错误（404/405/5xx、路由不可达）是基础设施故障非模型能力
  if (/econnreset|econnrefused|enotfound|eai_again|fetch\s*failed|network|socket|connection|网络|\b40[45]\b|\b5\d{2}\b|no\s*route/.test(e)) return 'network';
  if (/cannot set properties|cannot read properties|typeerror|referenceerror|is not a function|undefined is not/.test(e)) return 'integrity';
  return 'quality';
}

/** 学习信号的最小单元：一次已结算的任务结局 */
export interface TaskOutcomeSignal {
  taskId: string;
  decisionId?: string;
  /**
   * 结局证据类别。`not-executed`、`result-missing`、`outcome-unknown` 和
   * `human-confirmed` 只进入审计事件流，不可直接改变能力后验或校准器。
   */
  evidenceKind?: 'tool-completed' | 'tool-failed' | 'capability-failure' | 'infrastructure-failure' | 'verified-goal' | 'verified-observation' | 'synthetic-feedback' | 'not-executed' | 'result-missing' | 'outcome-unknown' | 'human-confirmed';
  success: boolean;
  contributors: OutcomeContributor[];
  /** 决策时刻的原始预报 p∈(0,1)（校准器的训练对偶；由调用方在结算前给出） */
  forecastP: number;
  /** 结局时刻（ms）；显式注入保证重放确定性 */
  at: number;
  /** 上下文前提（如信号类型/任务类型）：τ2 固化按此分桶；缺省全局桶 */
  taskContext?: string;
  source?: 'settle-wrapper' | 'direct';
  /** 链哈希（追加时由本模块填充） */
  hash?: string;
}

export interface PlasticityConfig {
  /** 未见过的臂的缺省消耗均值（token；进入路由画像前占位） */
  defaultTokensMean?: number;
  /** 校准器配置（透传 GatedCalibrator） */
  calibrator?: GatedCalibratorOptions;
  /** 探针退化容差 */
  probeTolerance?: ProbeTolerance;
  /** 事件日志上限（审计窗口收缩，完整学习状态另存于检查点） */
  eventLimit?: number;
  /**
   * 自动遗忘门控（生产形态）：每 window 个事件自动执行一轮
   * 「冻结历史探针 → 批后评分 → 退化即回滚本窗口」。探针取自本窗口
   * 之前的历史（时间前向切分——考卷在开考前印好），种子固定保证
   * 门控决策可复现。未配置 = 逐事件直通（验证/实验口径）。
   */
  autoGate?: {
    /** 每多少事件开一次门 */
    window: number;
    /** 每轮冻结的探针数 */
    probeSize: number;
    /** 历史不足此数时本窗口直通（无考卷不判卷） */
    minHistory?: number;
    /** 探针采样种子（进实验记录才可复现） */
    seed?: number;
  };
  /**
   * 状态持久化路径（如 .scheduler/plasticity.json）：构造时自动加载，
   * 每次状态变更后原子落盘（tmp + rename）。缺省不持久化（内存态）。
   */
  persistPath?: string;
}

/** 单臂学习画像的精确读数（调度消费口径） */
export interface ArmProfileView {
  /** Beta 后验均值（时间衰减后） */
  posteriorMean: number;
  /** 门控校准后的成功率估计 */
  calibratedMean: number;
  effectiveSamples: number;
  /** 实测平均 token 消耗（无观测 0） */
  tokensMean: number;
  /** G1：基础设施事件计数（auth/network/timeout/integrity 累计） */
  availabilityIncidents: number;
}

export interface ArmLearningView {
  agentId: string;
  /** Beta 后验均值（时间衰减后） */
  posteriorMean: number;
  wilsonLower: number;
  effectiveSamples: number;
  /** 门控校准后的成功率估计（探针/路由消费的口径） */
  calibratedMean: number;
  tokensMean: number;
  tokensVar: number;
  costMean: number;
}

export interface PlasticityStats {
  events: number;
  arms: ArmLearningView[];
  calibrator: ReturnType<GatedCalibrator['status']>;
  /** 被探针拒批回滚的批次数 */
  rejectedBatches: number;
  chainHead: string;
  chainIntact: boolean;
}

export interface BatchDecision {
  /** false = 探针判退化，批次已被回滚 */
  committed: boolean;
  verdict: ProbeVerdict;
  rejectedEvents: number;
}

/** 单臂派生态：Beta 证据 + Welford 消耗统计 + 可用性科目（G1 分账） */
class ArmState {
  readonly evidence: MemoryEvidence;
  tokensN = 0;
  tokensMean = 0;
  tokensM2 = 0;
  costSum = 0;
  costN = 0;
  /** G1：基础设施事件计数（auth/network/timeout/integrity——能力科目之外的独立账本） */
  availabilityIncidents = 0;
  lastInfraAt = 0;

  snapshotState() {
    return { evidence: { ...this.evidence }, tokensN: this.tokensN, tokensMean: this.tokensMean, tokensM2: this.tokensM2,
      costSum: this.costSum, costN: this.costN, availabilityIncidents: this.availabilityIncidents, lastInfraAt: this.lastInfraAt };
  }

  static fromState(state: ReturnType<ArmState['snapshotState']>): ArmState {
    const arm = new ArmState(0);
    Object.assign(arm.evidence, state.evidence);
    arm.tokensN = state.tokensN; arm.tokensMean = state.tokensMean; arm.tokensM2 = state.tokensM2;
    arm.costSum = state.costSum; arm.costN = state.costN;
    arm.availabilityIncidents = state.availabilityIncidents; arm.lastInfraAt = state.lastInfraAt;
    return arm;
  }

  constructor(at: number) {
    this.evidence = initEvidence(1, 2, at);
  }

  observeInfra(at: number): void {
    this.availabilityIncidents += 1;
    this.lastInfraAt = at;
  }

  observeTokens(tokens: number): void {
    this.tokensN += 1;
    const delta = tokens - this.tokensMean;
    this.tokensMean += delta / this.tokensN;
    this.tokensM2 += delta * (tokens - this.tokensMean);
  }

  observeCost(cost: number): void {
    this.costSum += cost;
    this.costN += 1;
  }
}

const GENESIS_HASH = '0'.repeat(64);

interface LearningCheckpoint {
  events: TaskOutcomeSignal[];
  chainHead: string;
  chainAnchor: string;
  /** Historical receipt identities at this checkpoint. */
  received?: Array<[string, string]>;
  learner: {
    arms: Array<[string, ReturnType<ArmState['snapshotState']>]>;
    calibrator: ReturnType<GatedCalibrator['snapshotState']>;
  };
}

export interface PlasticitySnapshot extends LearningCheckpoint {
  version: 2;
  /** Received identities survive learner rollback and audit-window trimming. */
  received?: Array<[string, string]>;
  decisions?: CounterfactualDecisionReceipt[];
  rejections: number;
  randomState: number;
  autoWindowCount: number;
  batch?: { before: LearningCheckpoint; count: number; baseline: ProbeMetric; probes: ReturnType<ForgettingProbeSet['list']>;
    /** Audit suffix surviving a rejection even when the live tail wraps. */
    audit?: { events: TaskOutcomeSignal[]; anchor: string; head: string } };
}

// ─────────────────────────── 主回路 ───────────────────────────

export class PlasticityLoop {
  private readonly cfg: Required<Pick<PlasticityConfig, 'defaultTokensMean' | 'eventLimit'>>;
  private readonly calibratorOptions: GatedCalibratorOptions | undefined;
  private readonly probeTol: ProbeTolerance;
  private readonly autoGate: Required<NonNullable<PlasticityConfig['autoGate']>> | undefined;
  private readonly persistPath: string | undefined;
  private readonly autoRand: ReturnType<typeof mulberry32>;
  private events: TaskOutcomeSignal[] = [];
  private received = new Map<string,string>();
  private decisions = new Map<string,CounterfactualDecisionReceipt>();
  private chainHead = GENESIS_HASH;
  /** 链锚点：eventLimit 裁剪掉的最旧事件哈希（保留段的验证起点） */
  private chainAnchor = GENESIS_HASH;
  private arms = new Map<string, ArmState>();
  private calibrator: GatedCalibrator;
  private readonly router = new BwKRouter();
  private batchCheckpoint: LearningCheckpoint | undefined;
  private batchAudit?: NonNullable<PlasticitySnapshot['batch']>['audit'];
  private batchCount = 0;
  private batchBaseline: ProbeMetric | undefined;
  /** 自动门控当前窗口的冻结探针（手动 beginBatch 时与 baseline 同置） */
  private batchProbes: ForgettingProbeSet | undefined;
  private rejections: number = 0;
  /** 自动门控的窗口内事件计数（0 = 窗口关闭，待重启） */
  private autoWindowCount = 0;

  constructor(config: PlasticityConfig = {}) {
    const defaultTokensMean = config.defaultTokensMean ?? 1000;
    const eventLimit = config.eventLimit ?? 10_000;
    if (!Number.isFinite(defaultTokensMean) || defaultTokensMean < 1
      || !Number.isSafeInteger(eventLimit) || eventLimit < 10) throw new Error('invalid plasticity numeric configuration');
    this.cfg = {
      defaultTokensMean,
      eventLimit,
    };
    this.calibratorOptions = config.calibrator;
    this.probeTol = config.probeTolerance ?? { logLossTol: 0.02, eceTol: 0.05 };
    this.calibrator = gatedCalibrator(config.calibrator ?? {});
    this.persistPath = config.persistPath;
    if (config.autoGate) {
      const window = config.autoGate.window;
      const probeSize = config.autoGate.probeSize;
      const minHistory = config.autoGate.minHistory ?? window;
      const seed = config.autoGate.seed ?? 0x9e3779b9;
      if (![window, probeSize, minHistory, seed].every(Number.isSafeInteger)
        || window < 1 || probeSize < 1 || minHistory < 1 || seed < 0) {
        throw new Error('invalid plasticity autoGate configuration');
      }
      this.autoGate = {
        window, probeSize, minHistory, seed,
      };
      this.autoRand = mulberry32(this.autoGate.seed);
    } else {
      this.autoGate = undefined;
      this.autoRand = mulberry32(0);
    }
    if (this.persistPath) this.loadFromDisk();
  }

  // ── 读取面（纯查询，不产生学习副作用） ──

  /** 多贡献者的混合后验（按有效样本量加权——证据多的臂话语权大） */
  forecast(agentIds: readonly string[], now: number): number {
    const views = agentIds.map((id) => this.readArm(id, now));
    let wSum = 0;
    let acc = 0;
    for (const v of views) {
      const w = 1 + v.effectiveSamples;
      acc += w * v.posteriorMean;
      wSum += w;
    }
    return wSum === 0 ? 0.5 : acc / wSum;
  }

  /** 校准后的单臂成功率估计（探针 forecaster 的标准口径） */
  predict(agentId: string, now: number): number {
    const raw = this.readArm(agentId, now).posteriorMean;
    return this.calibrator.calibrate(raw);
  }

  /**
   * 单臂学习画像的精确读数（供调度消费——stats() 是四舍五入的观测口径）。
   * 未注册的臂返回 undefined（调用方自行决定回退语义）。
   */
  armProfile(agentId: string, now: number): ArmProfileView | undefined {
    const arm = this.arms.get(agentId);
    if (!arm) return undefined;
    const view = readEvidence(arm.evidence, now);
    return {
      posteriorMean: view.posteriorMean,
      calibratedMean: this.calibrator.calibrate(view.posteriorMean),
      effectiveSamples: view.effectiveSamples,
      tokensMean: arm.tokensMean,
      availabilityIncidents: arm.availabilityIncidents,
    };
  }

  /** Counts immutable evidence facts without turning them into rewards. */
  outcomeEvidenceCounts(): Readonly<Record<NonNullable<TaskOutcomeSignal['evidenceKind']> | 'unspecified', number>> {
    const counts: Record<string, number> = { unspecified: 0 };
    for (const event of this.events) {
      const kind = event.evidenceKind ?? 'unspecified';
      counts[kind] = (counts[kind] ?? 0) + 1;
    }
    return Object.freeze({ ...counts }) as Readonly<Record<NonNullable<TaskOutcomeSignal['evidenceKind']> | 'unspecified', number>>;
  }

  /** 全体臂的混合信念（有效样本加权；无任何证据时 0.5）——相对优势的中性锚 */
  mixtureMean(now: number): number {
    let wSum = 0;
    let acc = 0;
    for (const id of this.arms.keys()) {
      const v = this.readArm(id, now);
      const w = 1 + v.effectiveSamples;
      acc += w * v.posteriorMean;
      wSum += w;
    }
    return wSum === 0 ? 0.5 : acc / wSum;
  }

  /** 纯查询：外部预报的校准值（决策阈值消费） */
  calibrated(p: number): number {
    return this.calibrator.calibrate(p);
  }

  /** 由学习画像驱动的路由裁决（探索半径 = 后验不确定性的函数） */
  route(budgets: BwKBudgets, now: number): BwKVerdict {
    const arms: BwKArmStat[] = [...this.arms.keys()].map((id) => {
      const arm = this.arms.get(id)!;
      const view = readEvidence(arm.evidence, now);
      return {
        id,
        qualityMean: this.calibrator.calibrate(view.posteriorMean),
        tokensMean: arm.tokensMean > 0 ? arm.tokensMean : this.cfg.defaultTokensMean,
        costMean: arm.costN > 0 ? arm.costSum / arm.costN : undefined,
        samples: Math.max(0, Math.round(view.effectiveSamples)),
      };
    });
    return this.router.route(arms, budgets);
  }

  stats(now: number): PlasticityStats {
    return {
      events: this.events.length,
      arms: [...this.arms.keys()].map((id) => {
        const arm = this.arms.get(id)!;
        const view = readEvidence(arm.evidence, now);
        return {
          agentId: id,
          posteriorMean: Number(view.posteriorMean.toFixed(4)),
          wilsonLower: Number(view.wilsonLower.toFixed(4)),
          effectiveSamples: Number(view.effectiveSamples.toFixed(2)),
          calibratedMean: Number(this.calibrator.calibrate(view.posteriorMean).toFixed(4)),
          tokensMean: Number(arm.tokensMean.toFixed(1)),
          tokensVar: Number((arm.tokensM2 / Math.max(1, arm.tokensN - 1)).toFixed(1)),
          costMean: arm.costN > 0 ? Number((arm.costSum / arm.costN).toFixed(4)) : 0,
        };
      }),
      calibrator: this.calibrator.status(),
      rejectedBatches: this.rejections,
      chainHead: this.chainHead,
      chainIntact: this.verifyLearningChain(),
    };
  }

  /** 结局事件日志拷贝（审计导出） */
  eventLog(): TaskOutcomeSignal[] {
    return this.events.map((e) => ({ ...e, contributors: e.contributors.map((c) => ({ ...c })) }));
  }

  // ── 写入面（学习副作用） ──

  /**
   * 注册臂名册：为已知但尚未观测的智能体建立先验占位。
   * 模型/策略名册通常先于使用已知——不注册则路由只能从已观测臂中
   * 选择，新臂永不可发现（发现性依赖名册，不依赖偶然的首次使用）。
   */
  register(agentIds: readonly string[], at: number): void {
    for (const id of agentIds) this.armOf(id, at);
    this.persist();
  }

  /**
   * 观测一次任务结局：追加事件（链哈希）并增量更新三内核状态。
   * forecastP 必须由调用方在**结算前**给出（决策时刻的信念）——
   * 校准器学的是「当时的预报 vs 之后的现实」，事后预报是作弊。
   * 配置 autoGate 时自动按窗口执行遗忘门控（退化窗口原地下线）。
   */
  observeTask(signal: TaskOutcomeSignal): number {
    validateTaskOutcomeSignal(signal);
    const fingerprint=eventFingerprint(signal), previous=this.received.get(signal.taskId);
    if(previous!==undefined){
      // Trimmed v2 rows have no timestamp to upgrade from. Keep their old
      // tombstones and never replace a stored time with one supplied by a retry.
      if(previous!==fingerprint&&previous!==legacyEventFingerprint(signal))throw new Error('learning-event-identity-conflict');
      this.persist();return this.events.length;
    }
    const learnable = !auditOnly(signal);
    for(const c of signal.contributors){
      if(typeof c.agentId!=='string'||!c.agentId)throw new Error('invalid learning contributor');
      for(const amount of [c.tokens,c.cost])if(amount!==undefined&&(!Number.isFinite(amount)||amount<0))throw new Error('invalid learning cost');
    }
    if (learnable && this.autoGate && this.autoWindowCount === 0) this.openAutoWindow(signal.at);
    const entry = { ...signal, contributors: signal.contributors.map(c => ({ ...c })), hash: '' };
    entry.hash = hashEvent(this.chainHead, entry);
    this.chainHead = entry.hash;
    this.events.push(entry);
    if (this.events.length > this.cfg.eventLimit) {
      // 滑出最旧事件：锚点前移到最后一条被裁剪者（与账本 chainAnchor 同构）
      const overflow = this.events.length - this.cfg.eventLimit;
      this.chainAnchor = this.events[overflow - 1]!.hash!;
      this.events.splice(0, overflow);
    }
    this.applyEvent(entry);
    this.received.set(signal.taskId,fingerprint);
    if (!learnable && this.batchCheckpoint) this.retainBatchFact(entry);
    if (learnable && this.batchCheckpoint) this.batchCount += 1;
    if (learnable && this.autoGate) {
      this.autoWindowCount += 1;
      if (this.autoWindowCount >= this.autoGate.window) this.closeAutoWindow(entry.at);
    }
    this.persist();
    return this.events.length;
  }

  /** Store the host's action-before receipt before dispatch; never forecast here. */
  captureDecision(receipt: CounterfactualDecisionReceipt): void {
    const d=structuredClone(receipt); validateLearningDecision(d);
    const old=this.decisions.get(d.id);
    if(old&&JSON.stringify(old)!==JSON.stringify(d))throw new Error('learning-decision-identity-conflict');
    this.decisions.set(d.id,d);
    try{this.persist();}catch(e){if(old)this.decisions.set(d.id,old);else this.decisions.delete(d.id);throw e;}
  }
  /** Pure preflight used by settlement adapters before they trigger the host
   * side effect. It checks only the frozen decision identity and prediction. */
  canObserveDecisionOutcome(decisionId: string, modelId: string, nodeId: string): boolean {
    const d = this.decisions.get(decisionId);
    return d !== undefined && d.chosenModel === modelId && d.nodeId === nodeId
      && d.predictions[d.chosenModel] !== null && d.predictions[d.chosenModel] !== undefined;
  }
  observeDecisionOutcome(decisionId:string,outcome:{modelId:string;nodeId:string;success:boolean;at:number;tokens?:number;cost?:number;failureMode?:FailureMode;evidenceKind?:Extract<TaskOutcomeSignal['evidenceKind'], 'tool-completed'|'tool-failed'|'capability-failure'|'infrastructure-failure'|'verified-goal'|'verified-observation'|'synthetic-feedback'>}): number {
    const d=this.decisions.get(decisionId);
    if(!d||d.chosenModel!==outcome.modelId||d.nodeId!==outcome.nodeId)throw new Error('learning-outcome-decision-mismatch');
    if(outcome.at<d.at)throw new Error('learning outcome predates decision');
    const forecast=d.predictions[d.chosenModel];
    if(forecast===null||forecast===undefined)throw new Error('missing-action-before-forecast');
    return this.observeTask({taskId:`decision:${decisionId}`,decisionId,success:outcome.success,forecastP:forecast,at:outcome.at,
      taskContext:d.taskType,source:'direct',evidenceKind:outcome.success?'tool-completed':outcome.failureMode&&INFRA_MODES.has(outcome.failureMode)?'infrastructure-failure':'capability-failure',
      ...(outcome.evidenceKind === undefined ? {} : { evidenceKind: outcome.evidenceKind }),
      contributors:[{agentId:`model:${outcome.modelId}`,success:outcome.success,tokens:outcome.tokens,cost:outcome.cost,failureMode:outcome.success?undefined:outcome.failureMode}]});
  }
  /** Durable outbox consumer. Replay is idempotent across trimming and restart. */
  consumeDecisionOutcome(record:DecisionOutcomeRecord):void {
    if(!record.decision)throw new Error('learning delivery missing original receipt');
    // Preserve the frozen receipt even when the chosen arm had no probability.
    // Missing propensity/prediction is an identification failure, never a
    // license to insert a uniform value or to train from the resulting label.
    this.captureDecision(record.decision);
    if(record.decision.predictions[record.chosenModel]==null)return;
    // An unresolved or explicitly skipped action is an auditable fact, not a
    // capability label. Keep it in the outcome ledger, but do not synthesize a
    // false observation for the plasticity loop.
    if(record.outcome===null || record.evidenceKind==='outcome-unknown' || record.evidenceKind==='not-executed' || record.evidenceKind==='result-missing' || record.evidenceKind==='human-confirmed')return;
    if(record.outcome!==0 && record.outcome!==1)throw new Error('invalid binary outcome');
    if(record.evidenceKind==='tool-completed' && record.outcome!==1)throw new Error('tool completion must be one');
    if(record.evidenceKind==='tool-failed' && record.outcome!==0)throw new Error('tool-failed outcome must be zero');
    if(record.evidenceKind==='capability-failure' && record.outcome!==0)throw new Error('capability-failure outcome must be zero');
    if(record.evidenceKind==='infrastructure-failure' && record.outcome!==0)throw new Error('infrastructure-failure outcome must be zero');
    const evidenceKind = record.evidenceKind === 'tool-failed'
      ? 'tool-failed'
      : record.evidenceKind === 'capability-failure'
        ? 'capability-failure'
        : record.evidenceKind === 'infrastructure-failure'
          ? 'infrastructure-failure'
          : record.evidenceKind === 'goal-verified'
            ? 'verified-goal'
          : 'tool-completed';
    this.observeDecisionOutcome(record.decision.id,{modelId:record.chosenModel,nodeId:record.nodeId,success:record.outcome===1,at:record.at,
      tokens:record.costs?.tokens??undefined,cost:record.costs?.money??undefined,
      failureMode:record.failureMode??(record.evidenceKind==='infrastructure-failure'?'integrity':undefined), evidenceKind});
  }

  /** 批次开始：完整检查点 + 冻结探针基线。autoGate 启用时勿与手动批次混用 */
  beginBatch(probes: ForgettingProbeSet, now: number): void {
    if (this.batchCheckpoint) throw new Error('PlasticityLoop.beginBatch: batch already open');
    this.batchBaseline = probes.score((id) => this.predict(id, now));
    this.batchProbes = new ForgettingProbeSet(probes.list());
    this.batchCheckpoint = this.checkpoint();
    this.batchCount = 0;
    this.persist();
  }

  /**
   * 批次结束：冻结探针门控提交。退化时整体恢复批前检查点。
   */
  endBatch(probes: ForgettingProbeSet, now: number): BatchDecision {
    if (this.batchBaseline === undefined) throw new Error('PlasticityLoop.endBatch: 须先 beginBatch');
    if (JSON.stringify(probes.list()) !== JSON.stringify(this.batchProbes!.list())) {
      throw new Error('PlasticityLoop.endBatch: probes differ from frozen batch probes');
    }
    const after = this.batchProbes!.score((id) => this.predict(id, now));
    const verdict = probeVerdict(this.batchBaseline, after, this.probeTol);
    const rejectedEvents = verdict.degraded ? this.batchCount : 0;
    if (verdict.degraded) {
      // A rejected learning suffix must not erase attempt-state evidence that
      // arrived during the same window. Preserve only explicitly non-learning
      // facts, then rebuild the audit chain at the restored learning boundary.
      const received = this.received, audit = this.batchAudit;
      this.restoreCheckpoint(this.batchCheckpoint!);
      // Rejection is itself a final delivery decision. Replaying the outbox
      // must never sneak a rejected event back into a later batch.
      this.received = received;
      if (audit) {
        const prefix = audit.anchor === this.chainHead ? this.events : [];
        const combined = [...prefix, ...audit.events];
        const dropped = combined.length - this.cfg.eventLimit;
        if (dropped > 0) this.chainAnchor = combined[dropped - 1].hash!;
        else if (!prefix.length) this.chainAnchor = audit.anchor;
        this.events = combined.slice(-this.cfg.eventLimit);
        this.chainHead = audit.head;
      }
      this.rejections += 1;
    }
    this.clearBatch();
    this.persist();
    return { committed: !verdict.degraded, verdict, rejectedEvents };
  }

  // ── 自动遗忘门控（生产形态：每 window 事件一轮考卷） ──

  /** 开窗：从**本窗口之前**的历史冻结探针 + 记录批前基线（考卷在开考前印好） */
  private openAutoWindow(at: number): void {
    const gate = this.autoGate!;
    const eligible = this.events.filter(e => !auditOnly(e));
    if (eligible.length < gate.minHistory) return;
    const history = eligible.map((e) => ({
      contributors: e.contributors.map((c) => ({ agentId: c.agentId, success: c.success ?? e.success })),
      success: e.success,
    }));
    const probes = freezeProbes(history, Math.min(gate.probeSize, history.length), this.autoRand, at);
    if (this.batchCheckpoint) throw new Error('PlasticityLoop: cannot mix manual and automatic batches');
    this.batchBaseline = probes.score((id) => this.predict(id, at));
    this.batchProbes = probes;
    this.batchCheckpoint = this.checkpoint();
    this.batchCount = 0;
  }

  /** 关窗：批后评分，退化即回滚本窗口（与手动 endBatch 同一机制） */
  private closeAutoWindow(at: number): void {
    this.autoWindowCount = 0;
    const probes = this.batchProbes;
    if (probes && this.batchBaseline) this.endBatch(probes, at);
  }

  // ── 持久化（原子落盘：tmp + rename；构造时自动加载） ──

  private persist(): void {
    if (!this.persistPath) return;
    try {
      const dir = dirname(this.persistPath);
      mkdirSync(dir, { recursive: true });
      const tmp = `${this.persistPath}.tmp`;
      const fd=openSync(tmp,'w',0o600);
      try{writeFileSync(fd,JSON.stringify(this.snapshotState()),'utf8');fsyncSync(fd);}finally{closeSync(fd);}
      renameSync(tmp, this.persistPath);
    } catch (err) {
      // Keep facts in memory, but do not acknowledge durable ingestion.
      throw new Error(`Plasticity persistence failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private loadFromDisk(): void {
    const p = this.persistPath!;
    if (!existsSync(p)) return;
    try {
      const snap = JSON.parse(readFileSync(p, 'utf8')) as ReturnType<PlasticityLoop['snapshotState']>;
      if (!snap || !Array.isArray(snap.events)) throw new Error('快照结构不符');
      this.restoreState(snap);
    } catch (err) {
      throw new Error(`Plasticity recovery failed; snapshot preserved: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // ── 审计面 ──

  /** 学习链完整性：重算全链哈希（从裁剪锚点起验） */
  verifyLearningChain(): boolean {
    let prev = this.chainAnchor;
    for (const e of this.events) {
      if (hashEvent(prev, e) !== e.hash) return false;
      prev = e.hash;
    }
    return this.chainHead === prev;
  }

  /**
   * 审计窗口是否已发生裁剪：锚点离开创世值才是裁剪证据。
   */
  prunedWindow(): boolean {
    return this.chainAnchor !== GENESIS_HASH;
  }

  /** 可持久化快照（重启续学 / 审计篡改注入，与 ledger.snapshotState 同构） */
  snapshotState(): PlasticitySnapshot {
    return {
      ...this.checkpoint(), version: 2, rejections: this.rejections,
      received:[...this.received],decisions:structuredClone([...this.decisions.values()]),
      randomState: this.autoRand.state(), autoWindowCount: this.autoWindowCount,
      ...(this.batchCheckpoint && this.batchBaseline && this.batchProbes ? { batch: {
        before: structuredClone(this.batchCheckpoint), count: this.batchCount,
        ...(this.batchAudit ? { audit: structuredClone(this.batchAudit) } : {}),
        baseline: { ...this.batchBaseline }, probes: this.batchProbes.list(),
      } } : {}),
    };
  }

  /** v2 恢复完整检查点；旧格式只能从仍保留的事件重放，不可重建已丢弃历史。 */
  restoreState(snap: { events: TaskOutcomeSignal[]; chainHead?: string; chainAnchor?: string } | PlasticitySnapshot): void {
    if (!snap || typeof snap !== 'object' || Array.isArray(snap) || !Array.isArray(snap.events)) {
      throw new Error('invalid learning snapshot');
    }
    if (snap.events.length > this.cfg.eventLimit) throw new Error('learning snapshot exceeds event limit');
    for (const event of snap.events) validateTaskOutcomeSignal(event);
    if ('version' in snap) {
      if (snap.version !== 2) throw new Error('PlasticityLoop: unsupported snapshot version');
      for(const n of [snap.rejections,snap.autoWindowCount])if(!Number.isSafeInteger(n)||n<0)throw new Error('invalid learning recovery counters');
      if (!Number.isInteger(snap.randomState) || snap.randomState < -0x80000000 || snap.randomState > 0xffffffff)
        throw new Error('invalid learning random state');
      const received=new Map(snap.received??snap.events.map(e=>[e.taskId,eventFingerprint(e)] as [string,string]));
      if(snap.received&&received.size!==snap.received.length)throw new Error('duplicate received learning identity');
      for(const [id,hash] of received)if(!id||!/^[0-9a-f]{64}$/.test(hash))throw new Error('invalid received learning identity');
      for(const e of snap.events){
        const stored = received.get(e.taskId);
        if (stored !== eventFingerprint(e) && stored !== legacyEventFingerprint(e)) throw new Error('learning event differs from received identity');
        received.set(e.taskId, eventFingerprint(e));
      }
      const decisions=new Map<string,CounterfactualDecisionReceipt>();
      for(const d of snap.decisions??[]){validateLearningDecision(d);if(decisions.has(d.id))throw new Error('duplicate learning decision');decisions.set(d.id,structuredClone(d));}
      for(const e of snap.events)if(e.decisionId!==undefined){
        const d=decisions.get(e.decisionId);
        if(!d||e.taskId!==`decision:${d.id}`||e.forecastP!==d.predictions[d.chosenModel]||e.taskContext!==d.taskType||e.contributors.length!==1||e.contributors[0].agentId!==`model:${d.chosenModel}`||e.at<d.at)throw new Error('learning state contradicts original decision');
      }
      // Construct before swapping live state; pending windows retain their original
      // probe, checkpoint and event count even if the audit suffix was trimmed.
      const probes = snap.batch ? new ForgettingProbeSet(snap.batch.probes) : undefined;
      if(snap.batch){const probe=new PlasticityLoop();probe.restoreCheckpoint(snap.batch.before);if(!Number.isSafeInteger(snap.batch.count)||snap.batch.count<0)throw new Error('invalid batch event count');}
      const audit = snap.batch?.audit;
      if (audit && snap.batch) {
        const before = snap.batch.before;
        const prior = new Set(before.received?.map(([id]) => id) ?? before.events.map(e => e.taskId));
        if (!Array.isArray(audit.events) || !audit.events.length || audit.events.length > this.cfg.eventLimit
          || !/^[0-9a-f]{64}$/.test(audit.anchor)
          || audit.events.length < this.cfg.eventLimit && audit.anchor !== before.chainHead)
          throw new Error('invalid batch audit boundary');
        let hash = audit.anchor;
        for (const e of audit.events) {
          validateTaskOutcomeSignal(e);
          if (!auditOnly(e) || prior.has(e.taskId) || received.get(e.taskId) !== eventFingerprint(e)
            || hashEvent(hash, e) !== e.hash) throw new Error('invalid batch audit event');
          prior.add(e.taskId);
          hash = e.hash!;
        }
        if (hash !== audit.head) throw new Error('invalid batch audit head');
      }
      this.restoreCheckpoint(snap);
      this.received=received;this.decisions=decisions;
      this.clearBatch();
      this.rejections = snap.rejections;
      this.autoRand.restore(snap.randomState); this.autoWindowCount = snap.autoWindowCount;
      if (snap.batch) {
        this.batchCheckpoint = structuredClone(snap.batch.before); this.batchCount = snap.batch.count;
        if (audit) this.batchAudit = structuredClone(audit);
        else {
          // Legacy v2 carries only the retained live suffix.
          const before = snap.batch.before;
          const prior = new Set(before.received?.map(([id]) => id) ?? before.events.map(e => e.taskId));
          for (const e of this.events) if (!prior.has(e.taskId) && auditOnly(e)) this.retainBatchFact(e);
        }
        this.batchBaseline = { ...snap.batch.baseline }; this.batchProbes = probes;
      }
      return;
    }
    this.clearBatch(); this.autoWindowCount = 0;
    this.events = snap.events.map((e) => ({ ...e, contributors: e.contributors.map((c) => ({ ...c })) }));
    this.chainAnchor = snap.chainAnchor ?? GENESIS_HASH;
    if (this.chainAnchor !== GENESIS_HASH) {
      console.warn('[plasticity] legacy truncated snapshot: only retained-window learning can be recovered; full historical state is unavailable');
    }
    this.rebuildFromLog();
    this.received=new Map(this.events.map(e=>[e.taskId,eventFingerprint(e)]));this.decisions=new Map();
    if (snap.chainHead !== undefined) this.chainHead = snap.chainHead;
  }

  /**
   * 与能量账本对账：账本 'task-dividend' 铸币（任务成功的价值注入）与
   * 本回路观测到的成功事件数应一致——学习信号的完备性检查。
   */
  reconcile(ledger: EnergyLedger): { ledgerSuccessMints: number; loopSuccessEvents: number; match: boolean } {
    let ledgerSuccessMints = 0;
    for (const t of ledger.audit(this.cfg.eventLimit)) {
      if (t.reason === 'task-dividend') ledgerSuccessMints += 1;
    }
    const loopSuccessEvents = this.events.filter((e) => e.success
      && e.evidenceKind !== 'infrastructure-failure'
      && (e.evidenceKind === undefined || !NON_LEARNING_EVIDENCE.has(e.evidenceKind))).length;
    return { ledgerSuccessMints, loopSuccessEvents, match: ledgerSuccessMints === loopSuccessEvents };
  }

  // ── 内部：应用与重放 ──

  private readArm(id: string, now: number) {
    return readEvidence((this.arms.get(id) ?? new ArmState(now)).evidence, now);
  }

  private armOf(id: string, now: number): ArmState {
    let arm = this.arms.get(id);
    if (!arm) {
      arm = new ArmState(now);
      this.arms.set(id, arm);
    }
    return arm;
  }

  /** 单事件的三内核增量更新（重放与在线走同一条路——等价性由此保证） */
  private applyEvent(e: TaskOutcomeSignal): void {
    // These categories describe the state of the attempt, rather than a
    // verified model outcome. They remain in the immutable event chain and can
    // be consumed by recovery/audit code, while model posteriors stay unchanged.
    if (auditOnly(e)) return;
    const y = e.success ? 1 : 0;
    // G1 分账：任务被基础设施失败完全审查（task 失败且全体失败贡献者
    // 均为 infra）→ 删失观测，校准器不入账（预报学的是能力条件下的
    // 任务成功，瞬态环境故障不是能力信息）
    const censored = e.evidenceKind === 'infrastructure-failure' ||
      (!e.success && e.contributors.length > 0 && e.contributors.every((c) => (c.success ?? e.success) === false && c.failureMode !== undefined && INFRA_MODES.has(c.failureMode)));
    for (const c of e.contributors) {
      const arm = this.armOf(c.agentId, e.at);
      const nodeOk = c.success ?? e.success;
      const infra = !nodeOk && (e.evidenceKind === 'infrastructure-failure' || c.failureMode !== undefined && INFRA_MODES.has(c.failureMode));
      if (infra) {
        // 可用性科目：只计数，不碰能力后验（key 死了 ≠ 模型差了）
        arm.observeInfra(e.at);
      } else {
        // 能力科目：节点级真值优先（同任务里各模型各记各的账）
        observeEvidence(arm.evidence, nodeOk, e.at);
      }
      if (typeof c.tokens === 'number' && Number.isFinite(c.tokens) && c.tokens >= 0) arm.observeTokens(c.tokens);
      if (typeof c.cost === 'number' && Number.isFinite(c.cost) && c.cost >= 0) arm.observeCost(c.cost);
    }
    if (censored) return; // 删失观测：三科目分账完毕，校准器跳过
    // 校准器流协议：calibrateNext(p) → observe(y)（严格成对，任务级口径）
    this.calibrator.calibrateNext(e.forecastP);
    this.calibrator.observe(y);
  }

  /** 从事件日志确定性重建全部派生态（回滚路径；批前状态的精确还原） */
  private rebuildFromLog(): void {
    this.arms = new Map();
    this.calibrator = gatedCalibrator(this.calibratorOptions ?? {});
    this.chainHead = this.chainAnchor;
    for (const e of this.events) {
      // 保留事件原哈希：重建不改写历史，只重放学习状态
      this.chainHead = e.hash!;
      this.applyEvent(e);
    }
  }

  private checkpoint(): LearningCheckpoint {
    return { events: this.eventLog(), chainHead: this.chainHead, chainAnchor: this.chainAnchor,
      received: [...this.received],
      learner: { arms: [...this.arms].map(([id, arm]) => [id, arm.snapshotState()]), calibrator: this.calibrator.snapshotState() } };
  }

  private restoreCheckpoint(checkpoint: LearningCheckpoint): void {
    if (!Array.isArray(checkpoint.events)) throw new Error('invalid learning checkpoint events');
    for (const event of checkpoint.events) validateTaskOutcomeSignal(event);
    const arms = new Map(checkpoint.learner.arms.map(([id, state]) => [id, ArmState.fromState(state)]));
    const calibrator = GatedCalibrator.fromState(checkpoint.learner.calibrator);
    let hash=checkpoint.chainAnchor;
    if(!/^[0-9a-f]{64}$/.test(hash))throw new Error('invalid learning anchor');
    for(const e of checkpoint.events){if(hashEvent(hash,e)!==e.hash)throw new Error('invalid learning event chain');hash=e.hash!;}
    if(hash!==checkpoint.chainHead)throw new Error('invalid learning chain head');
    const received = new Map(checkpoint.received ?? checkpoint.events.map(e => [e.taskId, eventFingerprint(e)] as [string, string]));
    if(received.size!==(checkpoint.received??checkpoint.events).length
      ||new Set(checkpoint.events.map(e=>e.taskId)).size!==checkpoint.events.length)throw new Error('duplicate checkpoint identity');
    for(const [id,fingerprint] of received)if(!id||!/^[0-9a-f]{64}$/.test(fingerprint))throw new Error('invalid checkpoint identity');
    for (const event of checkpoint.events) {
      const stored = received.get(event.taskId);
      if (stored !== eventFingerprint(event) && stored !== legacyEventFingerprint(event)) throw new Error('learning checkpoint identity conflict');
      received.set(event.taskId, eventFingerprint(event));
    }
    this.events = structuredClone(checkpoint.events);
    this.chainHead = checkpoint.chainHead; this.chainAnchor = checkpoint.chainAnchor;
    this.received = received;
    this.arms = arms; this.calibrator = calibrator;
  }

  private clearBatch(): void {
    this.batchAudit = undefined;
    this.batchCheckpoint = undefined; this.batchCount = 0;
    this.batchBaseline = undefined; this.batchProbes = undefined;
  }

  /** Re-attach immutable non-learning evidence after a learning rollback. The
   * semantic payload and identity remain unchanged. Only its chain position is
   * re-hashed because the rejected learning suffix is no longer part of the
   * accepted audit history. */
  private retainBatchFact(signal: TaskOutcomeSignal): void {
    const start = this.batchCheckpoint!.chainHead;
    const audit: NonNullable<typeof this.batchAudit> = this.batchAudit ?? { anchor: start, head: start, events: [] };
    const entry = structuredClone(signal);
    entry.hash = hashEvent(audit.head, entry);
    audit.head = entry.hash;
    audit.events.push(entry);
    if (audit.events.length > this.cfg.eventLimit) audit.anchor = audit.events.shift()!.hash!;
    this.batchAudit = audit;
  }
}

// ─────────────────────────── 挂载（零漂移） ───────────────────────────

/** 与 SymbiosisRuntime.settleTaskOutcome 同形的宿主（鸭子类型，便于测试替身） */
export interface SettleHost {
  settleTaskOutcome(success: boolean, contributors: Array<{ agentId: string; weight?: number }>, learning?: {decisionId:string;nodeId:string;modelId:string}): unknown;
}

/**
 * 把学习闭环挂到结算口上（opt-in，零漂移）：
 * - 只从调用方预先保存的决策凭据学习；旧两参调用保留结算，不补造预测。
 * - 返回 detach——卸载后宿主方法逐位还原（含「自身属性 vs 原型方法」的
 *   归位），未挂载时系统行为与本模块不存在完全一致。
 */
export function attachPlasticity(
  host: SettleHost,
  loop: PlasticityLoop,
  now: () => number = Date.now,
): () => void {
  const orig = host.settleTaskOutcome.bind(host);
  const hadOwn = Object.prototype.hasOwnProperty.call(host, 'settleTaskOutcome');
  (host as { settleTaskOutcome: SettleHost['settleTaskOutcome'] }).settleTaskOutcome = (success, contributors, learning) => {
    const t = now();
    if(learning){
      if(contributors.length!==1||contributors[0].agentId!==`model:${learning.modelId}`)throw new Error('settlement contributors do not match decision');
      if(!loop.canObserveDecisionOutcome(learning.decisionId,learning.modelId,learning.nodeId))throw new Error('settlement decision receipt unavailable');
    }
    const result = orig(success, contributors);
    if(learning) loop.observeDecisionOutcome(learning.decisionId,{modelId:learning.modelId,nodeId:learning.nodeId,success,at:t});
    return result;
  };
  return () => {
    if (hadOwn) {
      (host as { settleTaskOutcome: SettleHost['settleTaskOutcome'] }).settleTaskOutcome = orig as SettleHost['settleTaskOutcome'];
    } else {
      delete (host as Partial<Record<'settleTaskOutcome', unknown>>).settleTaskOutcome;
    }
  };
}

// ─────────────────────────── 链哈希 ───────────────────────────

function hashEvent(prevHash: string, e: Omit<TaskOutcomeSignal, 'hash'>): string {
  const agents = e.contributors
    .map((c) => `${c.agentId}:${c.tokens ?? ''}:${c.cost ?? ''}:${c.success === undefined ? '' : c.success ? 1 : 0}:${c.failureMode ?? ''}`)
    .join(',');
  return createHash('sha256')
    // Preserve the deployed decision suffix and the unsuffixed legacy rows.
    .update(`${prevHash}|${e.taskId}|${agents}|${e.success ? 1 : 0}|${e.forecastP}|${e.at}|${e.taskContext ?? ''}`)
    .update(e.decisionId === undefined ? '' : '|decision:' + JSON.stringify([e.decisionId, e.evidenceKind ?? null]))
    .digest('hex');
}

function eventFingerprint(e:TaskOutcomeSignal):string {
  return createHash('sha256').update(JSON.stringify([
    e.taskId, e.decisionId ?? null, e.evidenceKind ?? null, e.source ?? null,
    e.success, e.forecastP, e.at, e.taskContext ?? null,
    e.contributors.map(c => [c.agentId, c.success ?? null, c.failureMode ?? null, c.tokens ?? null, c.cost ?? null]),
  ])).digest('hex');
}
export function legacyEventFingerprint(e:TaskOutcomeSignal):string { return hashEvent(GENESIS_HASH,{...e,at:0}); }
function validateTaskOutcomeSignal(signal: TaskOutcomeSignal): void {
  if (!signal || typeof signal !== 'object' || Array.isArray(signal)
    || typeof signal.taskId !== 'string' || !signal.taskId
    || !Number.isSafeInteger(signal.at) || signal.at < 0
    || typeof signal.success !== 'boolean'
    || !Number.isFinite(signal.forecastP) || signal.forecastP < 0 || signal.forecastP > 1
    || !Array.isArray(signal.contributors) || signal.contributors.length === 0
    || signal.evidenceKind !== undefined && !EVIDENCE_KINDS.includes(signal.evidenceKind)
    || signal.source !== undefined && !LEARNING_SOURCES.includes(signal.source)) {
    throw new Error('invalid learning event');
  }
  if (signal.decisionId !== undefined && (typeof signal.decisionId !== 'string' || !signal.decisionId)) {
    throw new Error('invalid learning decision identity');
  }
  if ((signal.evidenceKind === 'tool-failed' || signal.evidenceKind === 'capability-failure' || signal.evidenceKind === 'infrastructure-failure') && signal.success) {
    throw new Error('failure evidence cannot report success');
  }
  if (signal.evidenceKind === 'not-executed' && signal.success) throw new Error('not-executed evidence cannot report success');
  if ((signal.evidenceKind === 'tool-completed' || signal.evidenceKind === 'human-confirmed') && !signal.success) throw new Error('positive evidence cannot report failure');
  for (const contributor of signal.contributors) {
    if (!contributor || typeof contributor !== 'object' || Array.isArray(contributor)
      || typeof contributor.agentId !== 'string' || !contributor.agentId
      || contributor.success !== undefined && typeof contributor.success !== 'boolean'
      || contributor.failureMode !== undefined && !FAILURE_MODES.includes(contributor.failureMode)) {
      throw new Error('invalid learning contributor');
    }
    for (const amount of [contributor.tokens, contributor.cost]) {
      if (amount !== undefined && (!Number.isFinite(amount) || amount < 0)) throw new Error('invalid learning cost');
    }
  }
}
function validateLearningDecision(d:CounterfactualDecisionReceipt):void {
  if(!d||typeof d.id!=='string'||!d.id||typeof d.nodeId!=='string'||!d.nodeId||typeof d.chosenModel!=='string'||!d.chosenModel||typeof d.taskType!=='string'||!d.taskType||!Number.isSafeInteger(d.at)||d.at<0)throw new Error('invalid learning decision');
  const p=d.predictions?.[d.chosenModel];if(p!==null && (typeof p!=='number'||!Number.isFinite(p)||p<0||p>1))throw new Error('invalid action-before forecast');
}

/** 与内核验证脚本共用口径的确定性 PRNG（autoGate 探针采样用） */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return Object.assign(next, { state: () => a >>> 0, restore: (state: number) => { a = state | 0; } });
}
