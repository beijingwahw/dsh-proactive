import { BELIEF_POOL, ESCROW, SymbiosisRuntime, TREASURY } from '../dist/index.mjs';

let passed = 0;
let failed = 0;
function ok(condition, label) {
  if (condition) {
    passed += 1;
    console.log(`  ✓ ${label}`);
  } else {
    failed += 1;
    console.error(`  ✗ ${label}`);
  }
}
function section(title) {
  console.log(`\n■ ${title}`);
}
function mustThrow(operation, label) {
  try {
    operation();
    ok(false, label);
    return undefined;
  } catch (error) {
    ok(true, label);
    return error;
  }
}
async function mustReject(operation, label) {
  try {
    await operation();
    ok(false, label);
    return undefined;
  } catch (error) {
    ok(true, label);
    return error;
  }
}
function makeAgent(id, { bid = 10, success = true } = {}) {
  let contributions = 0;
  let earnings = 0;
  let spend = 0;
  let executions = 0;
  return {
    id,
    kind: 'maintenance',
    goal: () => ({ objective: 'atomicity-probe', metrics: [], survivalThreshold: 1 }),
    mode: () => 'active',
    setMode: () => {},
    reputation: () => ({ tier: 'seed', effectiveSamples: 1, posteriorMean: 0.5, wilsonLower: 0.4, earnings, spend, netFlow: earnings - spend }),
    perceive: () => {},
    propose: () => [{ id: `proposal-${id}`, kind: 'maintenance', description: 'probe', bid }],
    execute: async () => {
      executions += 1;
      return { success, valueEstimate: success ? 5 : 0, summary: success ? 'ok' : 'failed' };
    },
    recordContribution: () => { contributions += 1; },
    noteEarnings: (amount) => { earnings += amount; },
    noteSpend: (amount) => { spend += amount; },
    executions: () => executions,
    contributions: () => contributions,
    earnings: () => earnings,
  };
}
function ledgerText(runtime) {
  return JSON.stringify(runtime.ledger.snapshotState());
}
function marketText(runtime) {
  return JSON.stringify({
    assets: runtime.market.listAssets(),
    contracts: runtime.market.deliveryContracts(),
    snapshot: runtime.market.snapshot(),
  });
}
function beliefText(runtime, assetId, agentIds) {
  return JSON.stringify({
    view: runtime.beliefMarket.view(assetId),
    positions: agentIds.map((id) => runtime.beliefMarket.positionOf(id, assetId)),
    snapshot: runtime.beliefMarket.snapshot(),
  });
}
function createBelief(runtime, agentIds) {
  const created = runtime.beliefMarket.create({ claim: 'atomic probe', subject: 'atomic.probe', threshold: 0, settleAtTick: 1, creator: agentIds[0] });
  if (!created.ok) throw new Error(`belief-create-failed:${created.error}`);
  for (const [index, id] of agentIds.entries()) {
    const bet = runtime.beliefMarket.buyShares(id, created.assetId, 'YES', index === 0 ? 4 : 3);
    if (!bet.ok) throw new Error(`belief-bet-failed:${bet.error}`);
  }
  return created.assetId;
}
function deliverySetup() {
  const runtime = new SymbiosisRuntime({ openingGrant: 500 });
  const seller = makeAgent('seller');
  const buyer = makeAgent('buyer');
  runtime.register(seller);
  runtime.register(buyer);
  const listed = runtime.market.list({ seller: 'seller', kind: 'pattern', refId: 'delivery-asset', description: 'probe', ask: 100, claimedQuality: 0.8 });
  if (!listed.ok) throw new Error(`list-failed:${listed.error}`);
  return { runtime, assetId: listed.assetId };
}

section('① 交付合约开立：第二笔托管失败时第一笔与合约台账一起回滚');
{
  const { runtime, assetId } = deliverySetup();
  const original = runtime.ledger.transfer.bind(runtime.ledger);
  runtime.ledger.transfer = (from, to, amount, reason, refId) => reason === 'contract-stake'
    ? { ok: false, error: 'injected-stake-failure' }
    : original(from, to, amount, reason, refId);
  const beforeLedger = ledgerText(runtime);
  const beforeMarket = marketText(runtime);
  mustThrow(() => runtime.market.openDeliveryContract('buyer', assetId), '卖方保证金失败使开立抛错而非返回半成功');
  ok(ledgerText(runtime) === beforeLedger, '买方货款托管被完整回滚（账本逐字段相同）');
  ok(marketText(runtime) === beforeMarket, '失败开立不留下合约台账');
  runtime.ledger.transfer = original;
  const opened = runtime.market.openDeliveryContract('buyer', assetId);
  ok(opened.ok && opened.contractId === 'contract-1', '失败开立不消耗合约序号（可审计 ID 连续）');
  ok(runtime.ledger.balance(ESCROW) === 110 && runtime.ledger.balance('buyer') === 400 && runtime.ledger.balance('seller') === 480, '成功对照：货款 100 与保证金 10 同时托管');
}

section('② 交付结算：任何一笔释放失败都保持合约 open 与托管不变');
{
  const { runtime, assetId } = deliverySetup();
  const opened = runtime.market.openDeliveryContract('buyer', assetId);
  const contractId = opened.contractId;
  const original = runtime.ledger.transfer.bind(runtime.ledger);
  runtime.ledger.transfer = (from, to, amount, reason, refId) => reason === 'contract-unstake'
    ? { ok: false, error: 'injected-unstake-failure' }
    : original(from, to, amount, reason, refId);
  const beforeLedger = ledgerText(runtime);
  const beforeMarket = marketText(runtime);
  mustThrow(() => runtime.market.settleDelivery(contractId, 1), '货款已释放但保证金释放失败时结算抛错');
  ok(ledgerText(runtime) === beforeLedger, '已发生的货款释放被回滚，凭证序列与链头恢复');
  ok(marketText(runtime) === beforeMarket, '合约仍 open，质量/结算金额/时间均未写入');
  ok(runtime.market.auditContracts().conserved, '回滚后交付托管守恒审计通过');
  runtime.ledger.transfer = original;
  const settled = runtime.market.settleDelivery(contractId, 1);
  ok(settled?.mode === 'full' && settled.toSeller === 100 && settled.depositReturned === 10, '恢复后全额结算对照成功');
  ok(runtime.ledger.balance(ESCROW) === 0 && runtime.ledger.balance('seller') === 590 && runtime.ledger.balance('buyer') === 400, '成功结算后买卖双方与托管余额精确');
  ok(runtime.market.auditContracts().violations.length === 0, '成功结算后合约账实审计无违规');
}

section('③ 信念结算：第二笔赔付失败不吞首笔赔付、不结算资产');
{
  const runtime = new SymbiosisRuntime({ openingGrant: 500 });
  const ids = ['believer-a', 'believer-b'];
  for (const id of ids) runtime.register(makeAgent(id));
  const assetId = createBelief(runtime, ids);
  const original = runtime.ledger.transfer.bind(runtime.ledger);
  let payouts = 0;
  runtime.ledger.transfer = (from, to, amount, reason, refId) => {
    if (reason === 'belief-payout') {
      payouts += 1;
      if (payouts === 2) return { ok: false, error: 'injected-second-payout-failure' };
    }
    return original(from, to, amount, reason, refId);
  };
  const beforeLedger = ledgerText(runtime);
  const beforeBelief = beliefText(runtime, assetId, ids);
  mustThrow(() => runtime.beliefMarket.settle(assetId, 1), '第二笔信念赔付失败使整体结算抛错');
  ok(ledgerText(runtime) === beforeLedger, '补贴、首笔赔付与可能的清扫全部回滚');
  ok(beliefText(runtime, assetId, ids) === beforeBelief, '信念仍 open，持仓与池快照保持原样');
  ok(runtime.ledger.verifyConservation() && runtime.ledger.verifyChain(), '失败结算后守恒与哈希链仍完整');
  runtime.ledger.transfer = original;
  const report = runtime.beliefMarket.settle(assetId, 1);
  ok(report?.outcome === true && runtime.beliefMarket.view(assetId)?.status === 'settled', '恢复后信念结算对照成功');
  ok(report.payouts.length === 2 && report.payouts.every((entry) => entry.amount > 0), '两名赢家都获得真实赔付');
}

section('④ 信念取消：部分退款失败不报告取消、不留下部分退款');
{
  const runtime = new SymbiosisRuntime({ openingGrant: 500 });
  const ids = ['cancel-a', 'cancel-b'];
  for (const id of ids) runtime.register(makeAgent(id));
  const assetId = createBelief(runtime, ids);
  const original = runtime.ledger.transfer.bind(runtime.ledger);
  let refunds = 0;
  runtime.ledger.transfer = (from, to, amount, reason, refId) => {
    if (reason === 'belief-refund') {
      refunds += 1;
      if (refunds === 2) return { ok: false, error: 'injected-second-refund-failure' };
    }
    return original(from, to, amount, reason, refId);
  };
  const beforeLedger = ledgerText(runtime);
  const beforeBelief = beliefText(runtime, assetId, ids);
  mustThrow(() => runtime.beliefMarket.cancel(assetId), '第二笔取消退款失败使取消抛错');
  ok(ledgerText(runtime) === beforeLedger, '首笔退款被回滚，账本逐字段相同');
  ok(beliefText(runtime, assetId, ids) === beforeBelief, '取消失败后信念仍 open 且持仓不变');
  runtime.ledger.transfer = original;
  const cancelled = runtime.beliefMarket.cancel(assetId);
  ok(cancelled?.refunds.length === 2 && !cancelled.failedRefunds && runtime.beliefMarket.view(assetId)?.status === 'cancelled', '恢复后取消对照成功');
  ok(runtime.beliefMarket.poolBalance() === 0, '成功取消后退款池归零');
}

section('⑤ 信念取消：池储备不足时显式失败且零副作用');
{
  const runtime = new SymbiosisRuntime({ openingGrant: 500 });
  const ids = ['reserve-a', 'reserve-b'];
  for (const id of ids) runtime.register(makeAgent(id));
  const assetId = createBelief(runtime, ids);
  const drained = runtime.ledger.transfer(BELIEF_POOL, TREASURY, runtime.ledger.balance(BELIEF_POOL), 'test-drain');
  ok(drained.ok, '测试设置：抽走共享池储备');
  const beforeLedger = ledgerText(runtime);
  const beforeBelief = beliefText(runtime, assetId, ids);
  const report = runtime.beliefMarket.cancel(assetId);
  ok(report?.failedRefunds?.length === 2 && report.refunds.length === 0, '储备不足返回逐笔 failedRefunds');
  ok(ledgerText(runtime) === beforeLedger && beliefText(runtime, assetId, ids) === beforeBelief, '储备不足的取消对账本与信念状态零变更');
}

section('⑥ 任务分红：第二笔铸币失败不记录贡献观测、不留下半分红');
{
  const runtime = new SymbiosisRuntime({ openingGrant: 100, incomePerSuccess: 40 });
  const a = makeAgent('task-a');
  const b = makeAgent('task-b');
  runtime.register(a);
  runtime.register(b);
  const original = runtime.ledger.mint.bind(runtime.ledger);
  let mints = 0;
  runtime.ledger.mint = (to, amount, reason, refId) => {
    if (reason === 'task-dividend') {
      mints += 1;
      if (mints === 2) return { ok: false, error: 'injected-second-mint-failure' };
    }
    return original(to, amount, reason, refId);
  };
  const beforeLedger = ledgerText(runtime);
  mustThrow(() => runtime.settleTaskOutcome(true, [{ agentId: 'task-a', weight: 1 }, { agentId: 'task-b', weight: 1 }]), '第二笔任务铸币失败使结算抛错');
  ok(ledgerText(runtime) === beforeLedger, '首笔分红铸币被回滚，铸币总量与链头恢复');
  ok(a.contributions() === 0 && b.contributions() === 0, '失败结算不记录贡献观测');
  ok(a.earnings() === 0 && b.earnings() === 0, '失败结算不发送收入通知');
  runtime.ledger.mint = original;
  const report = runtime.settleTaskOutcome(true, [{ agentId: 'task-a', weight: 1 }, { agentId: 'task-b', weight: 1 }]);
  ok(report.totalDistributed === 40 && report.shares.length === 2 && report.shares.every((share) => share.amount === 20), '恢复后任务分红按权重精确提交');
  ok(a.contributions() === 1 && b.contributions() === 1 && a.earnings() === 20 && b.earnings() === 20, '成功提交后才记录贡献与真实收入');
  ok(runtime.ledger.minted() === 40 && runtime.ledger.verifyConservation(), '成功任务结算铸币总量与守恒一致');
}

section('⑦ 货币政策：收缩燃烧失败时不铸币、不采样、不记录贡献');
{
  const runtime = new SymbiosisRuntime({
    openingGrant: 100,
    incomePerSuccess: 40,
    monetaryPolicy: { targetCirculating: 100, contractionSensitivity: 1, maxTaxRate: 0.5 },
  });
  const a = makeAgent('policy-a');
  const b = makeAgent('policy-b');
  runtime.register(a);
  runtime.register(b);
  const original = runtime.ledger.burn.bind(runtime.ledger);
  runtime.ledger.burn = (from, amount, reason, refId) => reason === 'monetary-contraction'
    ? { ok: false, error: 'injected-contraction-failure' }
    : original(from, amount, reason, refId);
  const beforeLedger = ledgerText(runtime);
  mustThrow(() => runtime.settleTaskOutcome(true, [{ agentId: 'policy-a', weight: 1 }, { agentId: 'policy-b', weight: 1 }]), '收缩燃烧失败使任务结算抛错');
  ok(ledgerText(runtime) === beforeLedger, '收缩失败后账本逐字段恢复到结算前');
  ok(runtime.monetaryTrend()?.samples === 0, '失败结算不写入货币政策采样史');
  ok(a.contributions() === 0 && b.contributions() === 0 && a.earnings() === 0 && b.earnings() === 0, '失败结算不产生观测或收入副作用');
  runtime.ledger.burn = original;
  const report = runtime.settleTaskOutcome(true, [{ agentId: 'policy-a', weight: 1 }, { agentId: 'policy-b', weight: 1 }]);
  ok(report.monetary?.contraction === 9800 && runtime.ledger.burned() === 9800, '恢复后真实收缩量被燃烧并如实报告');
  ok(report.totalDistributed === 20 && runtime.monetaryTrend()?.samples === 1, '税收后的真实分红与单次政策采样一致');
  ok(runtime.ledger.verifyConservation() && runtime.ledger.verifyChain(), '政策结算后守恒与链完整');
}

section('⑧ 行动结算：燃烧/退款失败保持已托管状态，不产生半结算');
{
  for (const success of [true, false]) {
    const runtime = new SymbiosisRuntime({ openingGrant: 100 });
    const agent = makeAgent(`action-${success}`, { success });
    runtime.register(agent);
    const originalTransfer = runtime.ledger.transfer.bind(runtime.ledger);
    const originalBurn = runtime.ledger.burn.bind(runtime.ledger);
    runtime.ledger.transfer = (from, to, amount, reason, refId) => reason === 'action-refund'
      ? { ok: false, error: 'injected-action-refund-failure' }
      : originalTransfer(from, to, amount, reason, refId);
    runtime.ledger.burn = (from, amount, reason, refId) => reason === 'action-cost'
      ? { ok: false, error: 'injected-action-burn-failure' }
      : originalBurn(from, amount, reason, refId);
    await mustReject(() => runtime.tick(), `${success ? '成功' : '失败'}行动的回执失败向宿主暴露错误`);
    ok(runtime.ledger.balance('action-' + success) === 90 && runtime.ledger.balance(ESCROW) === 10, `${success ? '成功' : '失败'}行动：只保留 prepare 的账户 90 / 托管 10`);
    ok(runtime.ledger.burned() === 0 && !runtime.ledger.audit(100).some((entry) => entry.reason === 'action-cost'), `${success ? '成功' : '失败'}行动：无燃烧、无失败成本凭证`);
    ok(runtime.ledger.verifyConservation() && runtime.ledger.verifyChain(), `${success ? '成功' : '失败'}行动：回滚后守恒与链完整`);
    runtime.ledger.transfer = originalTransfer;
    runtime.ledger.burn = originalBurn;
    runtime.dispose();
    ok(runtime.ledger.balance('action-' + success) === 100 && runtime.ledger.balance(ESCROW) === 0, `${success ? '成功' : '失败'}行动：恢复后处置全额退回托管`);
  }
}

section('⑨ 处置撤回：退款失败不吞账、不把在途资金转入燃烧池');
{
  const runtime = new SymbiosisRuntime({ openingGrant: 100 });
  let release;
  let enteredResolve;
  const entered = new Promise((resolve) => { enteredResolve = resolve; });
  const agent = makeAgent('abort-fault');
  agent.execute = async () => {
    enteredResolve();
    await new Promise((resolve) => { release = resolve; });
    return { success: true, valueEstimate: 5, summary: 'late' };
  };
  runtime.register(agent);
  const tick = runtime.tick();
  await entered;
  const original = runtime.ledger.transfer.bind(runtime.ledger);
  runtime.ledger.transfer = (from, to, amount, reason, refId) => reason === 'action-abort'
    ? { ok: false, error: 'injected-abort-failure' }
    : original(from, to, amount, reason, refId);
  mustThrow(() => runtime.dispose(), '处置撤回失败向宿主暴露错误');
  ok(runtime.isDisposed() && runtime.ledger.balance('abort-fault') === 90 && runtime.ledger.balance(ESCROW) === 10, '处置失败不假装完成：账户与托管保持可审计原状');
  ok(runtime.ledger.burned() === 0, '处置退款失败不燃烧在途资金');
  runtime.ledger.transfer = original;
  release();
  const lateReport = await tick;
  ok(lateReport.grants.length === 0, '迟到完成不提交资助单元');
  ok(runtime.ledger.balance('abort-fault') === 100 && runtime.ledger.balance(ESCROW) === 0 && runtime.ledger.burned() === 0, '迟到路径恢复后全额退回且不燃烧');
}

section('⑩ 版税：转账失败同时回滚账本与资产使用证据');
{
  const { runtime } = deliverySetup();
  const listed = runtime.market.list({ seller: 'seller', kind: 'pattern', refId: 'royalty-asset', description: 'probe', ask: 100, claimedQuality: 0.8 });
  if (!listed.ok) throw new Error(`royalty-list-failed:${listed.error}`);
  runtime.market.placeBid('buyer', listed.assetId, 100);
  ok(runtime.market.match().length === 1, '版税测试设置：真实成交产生 lastPrice');
  const original = runtime.ledger.transfer.bind(runtime.ledger);
  runtime.ledger.transfer = (from, to, amount, reason, refId) => reason === 'royalty'
    ? { ok: false, error: 'injected-royalty-failure' }
    : original(from, to, amount, reason, refId);
  const beforeLedger = ledgerText(runtime);
  const beforeAsset = JSON.stringify(runtime.market.getAsset(listed.assetId));
  mustThrow(() => runtime.reportAssetUsage(listed.assetId, true), '版税转账失败向运行时暴露错误');
  ok(ledgerText(runtime) === beforeLedger, '版税失败后账本逐字段相同');
  ok(JSON.stringify(runtime.market.getAsset(listed.assetId)) === beforeAsset, '版税失败后成功使用证据不落账');
  runtime.ledger.transfer = original;
  runtime.reportAssetUsage(listed.assetId, true);
  const asset = runtime.market.getAsset(listed.assetId);
  ok(asset?.evidence.weightedSuccesses === 1 && asset.evidence.weightedFailures === 0, '恢复后真实成功使用证据只记录一次');
  ok(runtime.ledger.audit(100).filter((entry) => entry.reason === 'royalty').length === 1, '恢复后版税凭证恰好一笔');
  ok(runtime.ledger.verifyConservation() && runtime.market.lastAuditReport()?.violations.length === 0, '版税路径最终守恒且市场不变量无违规');
}

console.log(`\nWP-03/07 settlement atomicity: PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exitCode = 1;
