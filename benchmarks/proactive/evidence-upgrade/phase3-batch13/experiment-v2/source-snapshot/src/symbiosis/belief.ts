/**
 * belief.ts — 信念市场（共生进化架构 Phase 2：市场即心智）
 *
 * 质变定位：Phase 1 让知识有了价格；本层让**信念**有了价格。
 *
 * 系统里所有"对未来的判断"（模型成功率、策略增益、知识有效性）原本是
 * 被动统计量——不可问责、不可聚合、不可对赌。本层把它们变成可交易的
 * 二元信念资产：
 *
 * - **LMSR 做市商**（对数市场评分规则，Hanson 2003）：
 *   成本函数 C(q) = b·ln(e^{q1/b} + e^{q2/b})，价格 = sigmoid((q1−q2)/b)。
 *   无需对手方即可成交；国库提供有界流动性补贴（最坏损失 b·ln2）；
 *   成本函数路径无关 → 买卖往返净成本恒为 0（无摩擦）。
 *
 * - **信息聚合**：持有私有信息的智能体（记忆层知道历史、进化器知道沙盒
 *   LCB）下注 → 价格移动到其估计 → 信息劣势者被套利。错的信念自动
 *   亏钱给对的信念——信念进化有了牙齿。
 *
 * - **结算即审计**：到期按实现结果结算（realized > threshold = YES），
 *   每份 YES/NO 份额支付 1 能量；赢家从流动性池领取，亏家血本无归。
 *
 * - **激励相容**：LMSR 本质是 proper scoring rule 的市场化——
 *   把价格推到自己真实估计是最优策略（谎报即送钱给套利者）。
 *
 * 能量流：买单成本 → belief-pool（流动性池）→ 结算赔付；
 * 池 shortfall 由国库有界补贴，盈余扫回国库。全程复式记账、守恒可审计。
 * 信念市场允许分数能量（连续价格机制的数学需要；账本不限制粒度）。
 *
 * 三轮升级（LMSR 价格=后验）：
 * - 损失上界记账：makerExposure() 实时给出敞口 = max(q1,q2) − 净收与
 *   经典上界 b·ln2 的对照（Hanson 最坏损失的运行时可审计版本）；
 *   fund()/withdrawSurplus() 让注资/提现走账本并受上界硬约束——
 *   提现绝不使储备跌破最坏兑付需要；
 * - 价格一致性检验：checkPricing() 逐位验证 q 与价格互逆
 *   （q1−q2 = b·logit(p)）、YES/NO 对称、价格=边际成本——
 *   「LMSR 定价公式恢复后验」成为每笔可查的机器性质。
 */

import { TREASURY, type AccountId, type EnergyLedger } from './ledger.js';

/** 信念流动性池账户（收集买单成本、支付结算赔付） */
export const BELIEF_POOL: AccountId = 'belief-pool';

export type BeliefOutcome = 'YES' | 'NO';
export type BeliefStatus = 'open' | 'settled' | 'cancelled';

/** 信念资产：一条可机器核验的未来断言 */
export interface BeliefAsset {
  id: string;
  /** 人类可读断言 */
  claim: string;
  /** 结算主体键（运行时信号表的键，如 'task.successRate' / 'evolution:agent-x:3'） */
  subject: string;
  /** 断言阈值：到期 realized > threshold 判 YES */
  threshold: number;
  /** 结算心跳轮（<= 该轮时由运行时结算） */
  settleAtTick: number;
  creator: AccountId;
  /** LMSR 流动性参数 b（越大价格越稳、做市最坏补贴 b·ln2 越大） */
  liquidityB: number;
  /** 流通 YES 份额 */
  yesShares: number;
  /** 流通 NO 份额 */
  noShares: number;
  status: BeliefStatus;
  /** 结算结果（true = YES 兑付） */
  outcome?: boolean;
  /** 结算时的实测值 */
  realizedValue?: number;
  /** 累计净流入成本（= 池内该资产储备） */
  volume: number;
  createdAt: number;
  /** ── 三轮升级：做市商损失上界记账 ── */
  /** 显式注资累计（央行/流动性提供者向该资产池注入的储备；缺省 0） */
  fundedTotal?: number;
  /** 显式提现累计（已提取的盈余；缺省 0） */
  withdrawnTotal?: number;
}

/** 感知用脱敏视图（含当前隐含概率） */
export interface BeliefView {
  assetId: string;
  claim: string;
  subject: string;
  threshold: number;
  settleAtTick: number;
  /** 市场隐含 YES 概率 = 当前价格 */
  impliedProbYes: number;
  yesShares: number;
  noShares: number;
  volume: number;
  status: BeliefStatus;
}

/** 智能体持仓（审计可查） */
export interface BeliefPosition {
  agentId: string;
  assetId: string;
  yesShares: number;
  noShares: number;
  /** 累计净支出（取消退款的精确基数） */
  netPaid: number;
}

export interface BetReceipt {
  ok: boolean;
  error?: string;
  /** 买入 = 成本（正）；卖出 = 退款（负） */
  cost?: number;
  shares?: number;
  priceAfter?: number;
}

export interface SettlementReport {
  assetId: string;
  /** true = YES 兑付 */
  outcome: boolean;
  realized: number;
  payouts: Array<{ agentId: string; amount: number }>;
  /** 国库有界补贴（最坏 b·ln2 口径内） */
  subsidyFromTreasury: number;
  /** 池盈余扫回国库 */
  sweptToTreasury: number;
}

export interface CancelReport {
  assetId: string;
  refunds: Array<{ agentId: string; amount: number }>;
  /** 池余额不足等原因退款失败的持仓（审计可查：谁的钱没退成、应退多少） */
  failedRefunds?: Array<{ agentId: string; requested: number }>;
}

/**
 * 做市商敞口视图（三轮升级：注资与提现的损失上界记账）。
 *
 * 经典结果（Hanson 2003）：LMSR 做市商最坏损失 ≤ b·ln2——
 * 成本函数 C(q) = b·ln(e^{q1/b}+e^{q2/b}) 恒满足
 *   max(q1,q2) ≤ C(q) ≤ max(q1,q2) + b·ln2，
 * 交易者从 (0,0) 起累计净付 C(q)−b·ln2，兑付只需 max(q1,q2)，
 * 故敞口 = max(q1,q2) − 净收 ≤ b·ln2（与交易路径无关，含卖回）。
 */
export interface MakerExposureView {
  assetId: string;
  liquidityB: number;
  /** 最坏兑付 = max(流通 YES, 流通 NO)（每份 1 能量） */
  worstCasePayout: number;
  /** 交易者累计净付（volume）+ 显式注资 − 已提现 */
  reserve: number;
  /** 敞口 = 最坏兑付 − 储备（可为负 = 盈余） */
  exposure: number;
  /** 理论损失上界 = b·ln2（显式注资不改变上界，只提供缓冲） */
  lossBound: number;
  /** 敞口 ≤ 上界（经典不变量；1e-6 浮点余量） */
  withinBound: boolean;
}

/** 价格一致性检验视图（q 与价格互逆 + 价格=边际成本） */
export interface PricingConsistencyView {
  assetId: string;
  /** 当前隐含 YES 概率 */
  price: number;
  /** |q1 − q2 − b·logit(price)|：份额差与价格的互逆误差 */
  inverseLogitError: number;
  /** |impliedProb(q2,q1) − (1 − price)|：YES/NO 对称性误差 */
  symmetryError: number;
  /** |∂C/∂q1 − price|：价格 = YES 份额边际成本（LMSR 定义性质） */
  marginalCostError: number;
  consistent: boolean;
}

// ── LMSR 数学核心（数值稳定实现） ──

function logSumExp(a: number, b: number): number {
  const m = Math.max(a, b);
  return m + Math.log(Math.exp(a - m) + Math.exp(b - m));
}

/** 做市商成本函数 C(q1,q2) = b·ln(e^{q1/b} + e^{q2/b}) */
function cost(q1: number, q2: number, b: number): number {
  return b * logSumExp(q1 / b, q2 / b);
}

function sigmoid(x: number): number {
  return x >= 0 ? 1 / (1 + Math.exp(-x)) : Math.exp(x) / (1 + Math.exp(x));
}

/** 隐含 YES 概率 = sigmoid((q1−q2)/b) */
function impliedProbYes(q1: number, q2: number, b: number): number {
  return sigmoid((q1 - q2) / b);
}

let beliefCounter = 0;

export interface BeliefMarketConfig {
  /** 默认流动性参数 b（缺省 10） */
  defaultB?: number;
}

/**
 * 信念市场：LMSR 做市的二元断言交易场所。
 *
 * 权限模型：仅 SymbiosisRuntime 持有实例；智能体经感知视图（BeliefView）
 * 只读价格，经 bet-belief 提案由运行时代为成交。
 */
export class BeliefMarket {
  private assets = new Map<string, BeliefAsset>();
  private positions = new Map<string, BeliefPosition>(); // key: `${assetId}|${agentId}`
  private readonly defaultB: number;

  constructor(
    private readonly ledger: EnergyLedger,
    config: BeliefMarketConfig = {},
  ) {
    this.defaultB = Math.max(0.5, config.defaultB ?? 10);
    if (!ledger.hasAccount(BELIEF_POOL)) ledger.openAccount(BELIEF_POOL);
  }

  /** 上市新信念（创建即开放交易；国库隐性承担做市补贴义务） */
  create(input: {
    claim: string;
    subject: string;
    threshold: number;
    settleAtTick: number;
    creator: AccountId;
    liquidityB?: number;
  }): { ok: boolean; error?: string; assetId?: string } {
    if (!input.subject) return { ok: false, error: 'missing-subject' };
    if (!Number.isFinite(input.threshold)) return { ok: false, error: 'invalid-threshold' };
    if (!(input.settleAtTick > 0)) return { ok: false, error: 'invalid-settle-tick' };
    beliefCounter += 1;
    const asset: BeliefAsset = {
      id: `belief-${beliefCounter}`,
      claim: input.claim,
      subject: input.subject,
      threshold: input.threshold,
      settleAtTick: input.settleAtTick,
      creator: input.creator,
      liquidityB: Math.max(0.5, input.liquidityB ?? this.defaultB),
      yesShares: 0,
      noShares: 0,
      status: 'open',
      volume: 0,
      fundedTotal: 0,
      withdrawnTotal: 0,
      createdAt: Date.now(),
    };
    this.assets.set(asset.id, asset);
    return { ok: true, assetId: asset.id };
  }

  /** 隐含 YES 概率（当前价格） */
  price(assetId: string): number | undefined {
    const a = this.assets.get(assetId);
    return a && a.status === 'open' ? impliedProbYes(a.yesShares, a.noShares, a.liquidityB) : undefined;
  }

  view(assetId: string): BeliefView | undefined {
    const a = this.assets.get(assetId);
    return a ? this.toView(a) : undefined;
  }

  views(): BeliefView[] {
    return [...this.assets.values()].map((a) => this.toView(a));
  }

  /** 持仓查询（审计/测试用，拷贝） */
  positionOf(agentId: string, assetId: string): BeliefPosition | undefined {
    const p = this.positions.get(`${assetId}|${agentId}`);
    return p ? { ...p } : undefined;
  }

  /**
   * 精确份额买入：成本 = C(q+Δ) − C(q)（LMSR 定价）。
   * 能量 agent → belief-pool。
   */
  buyShares(agentId: AccountId, assetId: string, outcome: BeliefOutcome, shares: number): BetReceipt {
    const asset = this.assets.get(assetId);
    if (!asset) return { ok: false, error: 'unknown-asset' };
    if (asset.status !== 'open') return { ok: false, error: 'not-open' };
    if (!(shares > 0) || !Number.isFinite(shares)) return { ok: false, error: 'non-positive-shares' };

    const b = asset.liquidityB;
    const newYes = asset.yesShares + (outcome === 'YES' ? shares : 0);
    const newNo = asset.noShares + (outcome === 'NO' ? shares : 0);
    const price = cost(newYes, newNo, b) - cost(asset.yesShares, asset.noShares, b);
    if (!(price > 0)) return { ok: false, error: 'non-positive-cost' };
    if (this.ledger.balance(agentId) < price) return { ok: false, error: 'insufficient-funds' };

    const receipt = this.ledger.transfer(agentId, BELIEF_POOL, price, 'belief-buy', assetId);
    if (!receipt.ok) return { ok: false, error: receipt.error };

    asset.yesShares = newYes;
    asset.noShares = newNo;
    asset.volume += price;
    this.updatePosition(agentId, assetId, outcome, shares, price);
    return { ok: true, cost: price, shares, priceAfter: impliedProbYes(newYes, newNo, b) };
  }

  /**
   * 卖回做市商（结算前平仓）：退款 = C(q) − C(q−Δ)。
   * LMSR 成本函数路径无关 → 买卖往返净成本恒为 0（零摩擦）。
   */
  sellShares(agentId: AccountId, assetId: string, outcome: BeliefOutcome, shares: number): BetReceipt {
    const asset = this.assets.get(assetId);
    if (!asset) return { ok: false, error: 'unknown-asset' };
    if (asset.status !== 'open') return { ok: false, error: 'not-open' };
    const pos = this.positions.get(`${assetId}|${agentId}`);
    const held = outcome === 'YES' ? pos?.yesShares ?? 0 : pos?.noShares ?? 0;
    if (!(shares > 0) || shares > held + 1e-9) return { ok: false, error: 'insufficient-shares' };

    const b = asset.liquidityB;
    const newYes = asset.yesShares - (outcome === 'YES' ? shares : 0);
    const newNo = asset.noShares - (outcome === 'NO' ? shares : 0);
    const refund = cost(asset.yesShares, asset.noShares, b) - cost(newYes, newNo, b);
    if (!(refund > 0)) return { ok: false, error: 'non-positive-refund' };

    const receipt = this.ledger.transfer(BELIEF_POOL, agentId, refund, 'belief-sell', assetId);
    if (!receipt.ok) return { ok: false, error: receipt.error };

    asset.yesShares = newYes;
    asset.noShares = newNo;
    asset.volume = Math.max(0, asset.volume - refund);
    this.updatePosition(agentId, assetId, outcome, -shares, -refund);
    return { ok: true, cost: -refund, shares, priceAfter: impliedProbYes(newYes, newNo, b) };
  }

  /**
   * 目标价格买入：把市场价格推到自己的真实估计（激励相容动作）。
   * 份额 = 使 implied = target 所需；预算封顶（不足时二分收缩）。
   * @param targetProb 该结果方向的估计概率 ∈ (0.01, 0.99)
   */
  buyToPrice(agentId: AccountId, assetId: string, outcome: BeliefOutcome, targetProb: number, budget: number): BetReceipt {
    const asset = this.assets.get(assetId);
    if (!asset) return { ok: false, error: 'unknown-asset' };
    if (asset.status !== 'open') return { ok: false, error: 'not-open' };
    if (!(targetProb > 0.01 && targetProb < 0.99)) return { ok: false, error: 'invalid-target' };
    if (!(budget > 0)) return { ok: false, error: 'non-positive-budget' };

    const b = asset.liquidityB;
    const targetYes = outcome === 'YES' ? targetProb : 1 - targetProb;
    const logit = Math.log(targetYes / (1 - targetYes));
    let shares: number;
    if (outcome === 'YES') {
      const q1star = asset.noShares + b * logit;
      shares = q1star - asset.yesShares;
    } else {
      const q2star = asset.yesShares + b * Math.log((1 - targetYes) / targetYes);
      shares = q2star - asset.noShares;
    }
    if (shares <= 1e-9) return { ok: false, error: 'no-impact-needed' };

    const costOf = (s: number) => {
      const ny = asset.yesShares + (outcome === 'YES' ? s : 0);
      const nn = asset.noShares + (outcome === 'NO' ? s : 0);
      return cost(ny, nn, b) - cost(asset.yesShares, asset.noShares, b);
    };
    let actual = shares;
    if (costOf(shares) > budget) {
      let lo = 0;
      let hi = shares;
      for (let i = 0; i < 40; i += 1) {
        const mid = (lo + hi) / 2;
        if (costOf(mid) <= budget) lo = mid;
        else hi = mid;
      }
      actual = lo;
      if (actual < 1e-6) return { ok: false, error: 'budget-too-small' };
    }
    return this.buyShares(agentId, assetId, outcome, actual);
  }

  /**
   * 结算：realized > threshold → YES 兑付。
   * 每份命中份额支付 1 能量（scoring 结算）；池缺口国库有界补贴，盈余扫回。
   *
   * 浮点鲁棒性：补贴额加 1e-6 余量对冲 ulp 舍入差（「缺口恰好补齐」在
   * 浮点回加后仍可能差 1e-7，导致赔付/清扫转账静默失败、赢家拿不到钱）；
   * 赔付与清扫均钳制到池实际余额——共享池 + 舍入路径差异下永不透支。
   */
  settle(assetId: string, realized: number): SettlementReport | undefined {
    const asset = this.assets.get(assetId);
    if (!asset || asset.status !== 'open') return undefined;
    const outcome = realized > asset.threshold;
    const payouts: Array<{ agentId: string; amount: number }> = [];
    for (const pos of this.positions.values()) {
      if (pos.assetId !== assetId) continue;
      const amount = outcome ? pos.yesShares : pos.noShares;
      if (amount > 1e-9) payouts.push({ agentId: pos.agentId, amount });
    }
    const totalPayout = payouts.reduce((a, p) => a + p.amount, 0);

    let subsidy = 0;
    let sweep = 0;
    this.ledger.transaction(() => {
      if (totalPayout > asset.volume + 1e-9) {
        subsidy = totalPayout - asset.volume + 1e-6;
        const top = this.ledger.transfer(TREASURY, BELIEF_POOL, subsidy, 'belief-subsidy', assetId);
        if (!top.ok) subsidy = 0;
      }
      // 赔付：不足时等比收缩 + 逐笔钳制到余额。
      // 池污染修复：赔付上限只认本资产自身储备（volume + 国库补贴）——
      // 共享池余额里混着其他在市资产的储备，以池总额为上限会让先结算
      // 的资产静默挪用后来者的流动性，把自身缺口社会化给无辜资产
      const ownReserve = asset.volume + subsidy;
      const scale = totalPayout > ownReserve ? Math.max(0, ownReserve / totalPayout) : 1;
      for (const p of payouts) {
        p.amount = Math.min(p.amount * scale, this.ledger.balance(BELIEF_POOL));
        if (p.amount > 1e-9) {
          const receipt = this.ledger.transfer(BELIEF_POOL, p.agentId, p.amount, 'belief-payout', assetId);
          if (!receipt.ok) throw new Error(`belief-payout-failed:${receipt.error ?? 'unknown'}`);
        }
      }
      const paidNow = payouts.reduce((a, p) => a + p.amount, 0);
      sweep = Math.max(0, Math.min(asset.volume + subsidy - paidNow, this.ledger.balance(BELIEF_POOL)));
      if (sweep > 1e-9) {
        const receipt = this.ledger.transfer(BELIEF_POOL, TREASURY, sweep, 'belief-sweep', assetId);
        if (!receipt.ok) throw new Error(`belief-sweep-failed:${receipt.error ?? 'unknown'}`);
      }
      asset.status = 'settled';
      asset.outcome = outcome;
      asset.realizedValue = realized;
    });
    return { assetId, outcome, realized, payouts, subsidyFromTreasury: subsidy, sweptToTreasury: sweep };
  }

  /** 取消：全额退还净支出（不可结算的悬空信念，如信号永缺失） */
  cancel(assetId: string): CancelReport | undefined {
    const asset = this.assets.get(assetId);
    if (!asset || asset.status !== 'open') return undefined;
    const refunds: Array<{ agentId: string; amount: number }> = [];
    const requested: Array<{ agentId: string; amount: number }> = [];
    for (const pos of this.positions.values()) {
      if (pos.assetId === assetId && pos.netPaid > 1e-9) requested.push({ agentId: pos.agentId, amount: pos.netPaid });
    }
    const totalRequested = requested.reduce((sum, entry) => sum + entry.amount, 0);
    if (totalRequested > this.ledger.balance(BELIEF_POOL) + 1e-9) {
      return { assetId, refunds, failedRefunds: requested.map((entry) => ({ ...entry, requested: entry.amount })) };
    }
    this.ledger.transaction(() => {
      for (const entry of requested) {
        const receipt = this.ledger.transfer(BELIEF_POOL, entry.agentId, entry.amount, 'belief-refund', assetId);
        if (!receipt.ok) throw new Error(`belief-refund-failed:${receipt.error ?? 'unknown'}`);
        refunds.push({ agentId: entry.agentId, amount: entry.amount });
      }
      asset.status = 'cancelled';
    });
    return { assetId, refunds };
  }

  /** 池余额（审计用；全部结算/取消后应回到 0） */
  poolBalance(): number {
    return this.ledger.balance(BELIEF_POOL);
  }

  // ─────────────── 三轮升级：损失上界记账 + 价格一致性检验 ───────────────

  /** 流动性池直接注资（该资产的最坏兑付储备缓冲；能量 from → belief-pool） */
  fund(assetId: string, amount: number, from: AccountId = TREASURY): { ok: boolean; error?: string; funded?: number } {
    const asset = this.assets.get(assetId);
    if (!asset) return { ok: false, error: 'unknown-asset' };
    if (asset.status !== 'open') return { ok: false, error: 'not-open' };
    if (!(amount > 0) || !Number.isFinite(amount)) return { ok: false, error: 'non-positive-amount' };
    const receipt = this.ledger.transfer(from, BELIEF_POOL, amount, 'belief-fund', assetId);
    if (!receipt.ok) return { ok: false, error: receipt.error };
    asset.fundedTotal = (asset.fundedTotal ?? 0) + amount;
    return { ok: true, funded: amount };
  }

  /**
   * 提现盈余（仅可提取「超出最坏兑付需要」的部分——损失上界记账的
   * 硬约束：提现后该资产仍能独立覆盖 max(YES,NO) 的全额兑付，
   * 绝不把敞口社会化给共享池或国库）。无盈余 → no-surplus 拒绝。
   */
  withdrawSurplus(assetId: string, to: AccountId = TREASURY): { ok: boolean; error?: string; withdrawn?: number } {
    const asset = this.assets.get(assetId);
    if (!asset) return { ok: false, error: 'unknown-asset' };
    if (asset.status !== 'open') return { ok: false, error: 'not-open' };
    const surplus = (asset.volume ?? 0) + (asset.fundedTotal ?? 0) - (asset.withdrawnTotal ?? 0) - Math.max(asset.yesShares, asset.noShares);
    if (surplus <= 1e-9) return { ok: false, error: 'no-surplus', withdrawn: 0 };
    const clamped = Math.min(surplus, this.ledger.balance(BELIEF_POOL));
    if (clamped <= 1e-9) return { ok: false, error: 'pool-empty', withdrawn: 0 };
    const receipt = this.ledger.transfer(BELIEF_POOL, to, clamped, 'belief-withdraw', assetId);
    if (!receipt.ok) return { ok: false, error: receipt.error, withdrawn: 0 };
    asset.withdrawnTotal = (asset.withdrawnTotal ?? 0) + clamped;
    return { ok: true, withdrawn: clamped };
  }

  /** 做市商敞口视图（损失上界 b·ln2 的实时记账与检验） */
  makerExposure(assetId: string): MakerExposureView | undefined {
    const a = this.assets.get(assetId);
    if (!a) return undefined;
    const worstCasePayout = Math.max(a.yesShares, a.noShares);
    const reserve = a.volume + (a.fundedTotal ?? 0) - (a.withdrawnTotal ?? 0);
    const exposure = worstCasePayout - reserve;
    const lossBound = a.liquidityB * Math.LN2;
    return {
      assetId,
      liquidityB: a.liquidityB,
      worstCasePayout,
      reserve,
      exposure,
      lossBound,
      withinBound: exposure <= lossBound + 1e-6,
    };
  }

  /**
   * 价格一致性检验：LMSR 三条定义性质在当前 (q1,q2,b) 下同时成立——
   * ① 互逆：q1 − q2 = b·logit(p)（从价格恢复份额差，逐位往返）；
   * ② 对称：impliedProb(q2,q1) = 1 − p（YES/NO 份额互换即概率互补）；
   * ③ 边际成本：∂C/∂q1 = p（价格即买 1 份 YES 的瞬时成本）。
   */
  checkPricing(assetId: string): PricingConsistencyView | undefined {
    const a = this.assets.get(assetId);
    if (!a) return undefined;
    const b = a.liquidityB;
    const p = impliedProbYes(a.yesShares, a.noShares, b);
    const logit = Math.log(p / (1 - p));
    const inverseLogitError = Math.abs(a.yesShares - a.noShares - b * logit);
    const pSwapped = impliedProbYes(a.noShares, a.yesShares, b);
    const symmetryError = Math.abs(pSwapped - (1 - p));
    // 独立代码路径重算边际成本（softmax 口径而非 sigmoid 口径）
    const marginal = Math.exp(a.yesShares / b - logSumExp(a.yesShares / b, a.noShares / b));
    const marginalCostError = Math.abs(marginal - p);
    return {
      assetId,
      price: p,
      inverseLogitError,
      symmetryError,
      marginalCostError,
      consistent: p > 0 && p < 1 && inverseLogitError < 1e-9 && symmetryError < 1e-9 && marginalCostError < 1e-9,
    };
  }

  snapshot(): { open: number; settled: number; cancelled: number; volume: number; poolBalance: number } {
    let settled = 0;
    let cancelled = 0;
    let volume = 0;
    for (const a of this.assets.values()) {
      if (a.status === 'settled') settled += 1;
      else if (a.status === 'cancelled') cancelled += 1;
      else volume += a.volume;
    }
    return {
      open: this.assets.size - settled - cancelled,
      settled,
      cancelled,
      volume,
      poolBalance: this.poolBalance(),
    };
  }

  private updatePosition(agentId: string, assetId: string, outcome: BeliefOutcome, shares: number, paid: number): void {
    const key = `${assetId}|${agentId}`;
    const pos = this.positions.get(key) ?? { agentId, assetId, yesShares: 0, noShares: 0, netPaid: 0 };
    if (outcome === 'YES') pos.yesShares = Math.max(0, pos.yesShares + shares);
    else pos.noShares = Math.max(0, pos.noShares + shares);
    pos.netPaid = Math.max(0, pos.netPaid + paid);
    this.positions.set(key, pos);
  }

  private toView(a: BeliefAsset): BeliefView {
    return {
      assetId: a.id,
      claim: a.claim,
      subject: a.subject,
      threshold: a.threshold,
      settleAtTick: a.settleAtTick,
      impliedProbYes: a.status === 'open' ? impliedProbYes(a.yesShares, a.noShares, a.liquidityB) : (a.outcome ? 1 : 0),
      yesShares: a.yesShares,
      noShares: a.noShares,
      volume: a.volume,
      status: a.status,
    };
  }
}
