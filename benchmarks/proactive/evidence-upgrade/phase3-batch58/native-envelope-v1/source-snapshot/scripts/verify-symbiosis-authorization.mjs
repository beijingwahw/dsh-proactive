/**
 * verify-symbiosis-authorization.mjs — WP-01 共生经济授权/原子性验收
 *
 * 覆盖（全部经真实类实例，不做源码文本断言）：
 *   ① 保留账户不可被智能体认领：treasury / burn / escrow / belief-pool
 *      以及任何既有账户；重复注册幂等拒绝。
 *   ② 注册原子性：开业注资失败 → 关闭刚开的账户、不进入名册、无半注册。
 *   ③ 否决 fail-closed：缺失/非法 justification 按否决处理；缺省论证化
 *      模式同样不可把否决变成许可（零 fail-open 旁路）。
 *   ④ 非法出价（NaN/±Infinity/负数）在执行、托管与市场变更之前被拒。
 *   ⑤ 行动结算逐笔回执对账：燃烧/退款失败时整笔事务回滚到托管态，
 *      不产生半结算；GrantOutcome 只报告真实提交的金额。
 *   ⑥ 处置中断（全额退回、迟到成功不燃烧）与同一提案 ID 在途互斥。
 *   ⑦ 处置后智能体取消语义：Evolver 中止在途宿主回调并丢弃迟到产出；
 *      Memory 不再维护记忆库；Optimizer 不再回调宿主成交通知。
 *
 * 运行：npm run build && node scripts/verify-symbiosis-authorization.mjs
 */

import {
  BELIEF_POOL,
  ESCROW,
  EvolverAgent,
  INCINERATOR,
  MemoryAgent,
  OptimizerAgent,
  SymbiosisRuntime,
  TREASURY,
} from '../dist/index.mjs';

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

function makeAgent(id, { bid = 10, success = true, kind = 'maintenance', proposals } = {}) {
  let mode = 'active';
  let executions = 0;
  const agent = {
    id,
    kind: 'evolver',
    goal: () => ({ objective: 'probe', metrics: [], survivalThreshold: 1 }),
    mode: () => mode,
    setMode: (next) => {
      mode = next;
    },
    reputation: () => ({
      tier: 'seed',
      effectiveSamples: 1,
      posteriorMean: 0.5,
      wilsonLower: 0.4,
      earnings: 0,
      spend: 0,
      netFlow: 0,
    }),
    perceive: () => {},
    propose: () => (proposals ? proposals() : [{ id: `proposal-${id}`, kind, description: 'probe', bid }]),
    execute: async () => {
      executions += 1;
      return { success, valueEstimate: success ? 5 : 0, summary: success ? 'ok' : 'failed' };
    },
    recordContribution: () => {},
    noteEarnings: () => {},
    noteSpend: () => {},
    executions: () => executions,
  };
  return agent;
}

section('① 保留账户与既有账户不可被认领');
{
  const runtime = new SymbiosisRuntime({ openingGrant: 100 });
  const before = new Map(
    [TREASURY, INCINERATOR, ESCROW, BELIEF_POOL].map((id) => [id, runtime.ledger.balance(id)]),
  );
  let allRejected = true;
  for (const reserved of [TREASURY, INCINERATOR, ESCROW, BELIEF_POOL]) {
    if (runtime.register(makeAgent(reserved)) !== false) allRejected = false;
  }
  ok(allRejected, 'treasury / burn / escrow / belief-pool 注册全部被拒');
  ok(runtime.stats().agents.length === 0, '被拒的保留账户不进入智能体名册');
  ok([TREASURY, INCINERATOR, ESCROW, BELIEF_POOL].every((id) => runtime.ledger.balance(id) === before.get(id)), '保留账户余额零变化');
  ok(runtime.register({}) === false && runtime.register({ id: '   ' }) === false, '空/空白智能体标识被拒');

  ok(runtime.ledger.openAccount('squatter') === true, '预置一个既有普通账户');
  ok(runtime.register(makeAgent('squatter')) === false, '既有账户不可被同名智能体认领');
  ok(runtime.ledger.balance('squatter') === 0, '既有账户余额未被注资');

  ok(runtime.register(makeAgent('alice')) === true, '合法智能体注册成功');
  ok(runtime.ledger.balance('alice') === 100, '开业注资恰为 100');
  ok(runtime.register(makeAgent('alice')) === false && runtime.ledger.balance('alice') === 100, '重复注册拒绝且不重复注资');
}

section('② 开业注资失败的注册原子性');
{
  const runtime = new SymbiosisRuntime({ initialSupply: 0, openingGrant: 100 });
  const outcome = runtime.register(makeAgent('bob'));
  ok(outcome === false, '国库不足时注册返回 false');
  ok(runtime.ledger.hasAccount('bob') === false, '失败的注册不留下账户');
  ok(runtime.stats().agents.length === 0, '失败的注册不进入名册');
  ok(runtime.ledger.balance(TREASURY) === 0, '国库余额零变化');
}

section('③ 否决 fail-closed 与论证留痕');
{
  const vetoCases = [
    { name: '缺失 justification', justification: undefined },
    { name: '损失估计非法', justification: { lossEstimate: Number.NaN, alternative: 'fallback' } },
    { name: '负损失估计', justification: { lossEstimate: -1, alternative: 'fallback' } },
    { name: '空白替代方案', justification: { lossEstimate: 5, alternative: '   ' } },
  ];
  for (const entry of vetoCases) {
    const runtime = new SymbiosisRuntime(
      { openingGrant: 100, justifiedVetoes: true, vetoFailClosed: true },
      { checkGate: () => ({ allowed: false, reason: 'governance-risk', justification: entry.justification }) },
    );
    const agent = makeAgent('veto-target', { bid: 10, success: true });
    runtime.register(agent);
    const report = await runtime.tick();
    const denied = report.governance?.blocked === true;
    ok(denied && agent.executions() === 0, `${entry.name} → 提案被否决且未执行`);
    ok(runtime.ledger.balance(ESCROW) === 0 && runtime.ledger.balance('veto-target') === 100, `${entry.name} → 托管与智能体余额零变化`);
  }

  const strict = new SymbiosisRuntime(
    { openingGrant: 100, justifiedVetoes: true, vetoFailClosed: true },
    { checkGate: () => ({ allowed: false, reason: 'governance-risk', justification: { lossEstimate: 7, alternative: 'do-smaller' } }) },
  );
  const strictAgent = makeAgent('strict-target', { bid: 10, success: true });
  strict.register(strictAgent);
  const strictReport = await strict.tick();
  ok(strictReport.governance?.justification?.alternative === 'do-smaller', '论证完备的否决保留 justification 留痕');
  ok(strictAgent.executions() === 0, '论证完备的否决仍然阻止执行');

  const defaultMode = new SymbiosisRuntime(
    { openingGrant: 100, justifiedVetoes: true },
    { checkGate: () => ({ allowed: false, reason: 'governance-risk' }) },
  );
  const defaultAgent = makeAgent('default-target', { bid: 10, success: true });
  defaultMode.register(defaultAgent);
  const defaultReport = await defaultMode.tick();
  ok(defaultReport.governance?.blocked === true, '缺省论证模式同样 fail-closed：缺失 justification 仍是否决');
  ok(defaultAgent.executions() === 0 && defaultMode.ledger.balance('default-target') === 100, '缺省论证模式不执行且账户零变化');
}

section('④ 非法出价在执行/托管/市场变更之前被拒');
{
  for (const bid of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -5]) {
    const runtime = new SymbiosisRuntime({ openingGrant: 100 });
    const agent = makeAgent('bad-bid', { bid, success: true, kind: 'maintenance' });
    runtime.register(agent);
    const treasuryBefore = runtime.ledger.balance(TREASURY);
    const report = await runtime.tick();
    const veto = report.vetoes.find((entry) => entry.agentId === 'bad-bid');
    ok(veto?.reason === 'invalid-bid', `出价 ${String(bid)} → invalid-bid`);
    ok(agent.executions() === 0, `出价 ${String(bid)} → 未执行`);
    ok(runtime.ledger.balance(ESCROW) === 0 && runtime.ledger.balance('bad-bid') === 100 && runtime.ledger.balance(TREASURY) === treasuryBefore, `出价 ${String(bid)} → 账本零变化`);
  }

  const runtime = new SymbiosisRuntime({ openingGrant: 100 });
  const seller = makeAgent('seller', { bid: 10 });
  const buyer = makeAgent('buyer', { bid: 10 });
  runtime.register(seller);
  runtime.register(buyer);
  const badList = runtime.market.list({
    seller: 'seller',
    kind: 'pattern',
    refId: 'ref-bad-ask',
    description: 'x',
    ask: Number.POSITIVE_INFINITY,
    claimedQuality: 0.5,
  });
  ok(badList.ok === false && badList.error === 'non-positive-ask', 'Infinity 要价在挂单费之前被拒');
  const goodList = runtime.market.list({
    seller: 'seller',
    kind: 'pattern',
    refId: 'ref-good-ask',
    description: 'x',
    ask: 10,
    claimedQuality: 0.5,
  });
  ok(goodList.ok === true, '合法挂单成功（对照）');
  const bidsBefore = runtime.market.snapshot().bidDepth;
  for (const price of [Number.NaN, Number.POSITIVE_INFINITY, -1]) {
    const placed = runtime.market.placeBid('buyer', goodList.assetId, price);
    ok(placed.ok === false && placed.error === 'non-positive-price', `出价 ${String(price)} → non-positive-price`);
  }
  ok(runtime.market.snapshot().bidDepth === bidsBefore, '非法出价不写入订单簿');
}

section('⑤ 结算回执对账');
{
  const normal = new SymbiosisRuntime({ openingGrant: 100 });
  const normalAgent = makeAgent('normal', { bid: 10, success: true });
  normal.register(normalAgent);
  const normalReport = await normal.tick();
  ok(normal.ledger.balance(ESCROW) === 0 && normal.ledger.balance('normal') === 90, '成功行动：托管清零、账户扣 10');
  ok(normalReport.grants[0]?.burned === 10 && normalReport.conservationIntact === true, '成功行动：燃烧 10 且守恒成立');

  const burnFault = new SymbiosisRuntime({ openingGrant: 100 });
  const burnAgent = makeAgent('burn-fault', { bid: 10, success: true });
  burnFault.register(burnAgent);
  const originalBurn = burnFault.ledger.burn.bind(burnFault.ledger);
  burnFault.ledger.burn = () => ({ ok: false, error: 'injected-burn-failure' });
  let burnRejected = false;
  try {
    await burnFault.tick();
  } catch {
    burnRejected = true;
  }
  ok(burnRejected, '燃烧失败：行动结算拒绝提交（原子回滚到托管态）');
  ok(burnFault.ledger.balance(ESCROW) === 10 && burnFault.ledger.balance('burn-fault') === 90, '燃烧失败：托管 10 与账户 90 保持可审计原状');
  ok(burnFault.ledger.burned() === 0 && burnFault.ledger.balance(TREASURY) === 9900, '燃烧失败：零燃烧、国库零回流');
  ok(burnFault.ledger.verifyConservation() && burnFault.ledger.verifyChain(), '燃烧失败：守恒与哈希链完整');
  burnFault.ledger.burn = originalBurn;
  burnFault.dispose();
  ok(burnFault.ledger.balance('burn-fault') === 100 && burnFault.ledger.balance(ESCROW) === 0, '恢复后处置全额退回托管');

  const refundFault = new SymbiosisRuntime({ openingGrant: 100 });
  const refundAgent = makeAgent('refund-fault', { bid: 10, success: false });
  refundFault.register(refundAgent);
  const originalTransfer = refundFault.ledger.transfer.bind(refundFault.ledger);
  refundFault.ledger.transfer = (from, to, amount, reason, refId) =>
    reason === 'action-refund' ? { ok: false, error: 'injected-refund-failure' } : originalTransfer(from, to, amount, reason, refId);
  let refundRejected = false;
  try {
    await refundFault.tick();
  } catch {
    refundRejected = true;
  }
  ok(refundRejected, '退款失败：行动结算拒绝提交（原子回滚到托管态）');
  ok(refundFault.ledger.balance(ESCROW) === 10 && refundFault.ledger.balance('refund-fault') === 90, '退款失败：托管不滞留半退款、账本保持原状');
  ok(refundFault.ledger.burned() === 0 && refundFault.ledger.balance(TREASURY) === 9900, '退款失败：不把失败成本伪装成已结算燃烧');
  ok(refundFault.ledger.verifyConservation() && refundFault.ledger.verifyChain(), '退款失败：守恒与哈希链完整');
  refundFault.ledger.transfer = originalTransfer;
  refundFault.dispose();
  ok(refundFault.ledger.balance('refund-fault') === 100 && refundFault.ledger.balance(ESCROW) === 0, '恢复后处置全额退回（失败行动不产生成本）');
}

section('⑥ 处置中断与在途单元互斥');
{
  const runtime = new SymbiosisRuntime({ openingGrant: 100 });
  let release;
  let enteredResolve;
  const entered = new Promise((resolve) => { enteredResolve = resolve; });
  const slow = makeAgent('slow', { bid: 10, success: true });
  slow.execute = async () => {
    enteredResolve();
    await new Promise((resolve) => { release = resolve; });
    return { success: true, valueEstimate: 5, summary: 'late-with-success' };
  };
  runtime.register(slow);
  const tickPromise = runtime.tick();
  await entered;
  ok(runtime.ledger.balance(ESCROW) === 10 && runtime.ledger.balance('slow') === 90, '执行中：托管 10、账户 90（prepare 已入账）');
  runtime.dispose();
  release();
  const report = await tickPromise;
  ok(runtime.isDisposed() === true, 'isDisposed 读数一致');
  ok(runtime.ledger.balance(ESCROW) === 0 && runtime.ledger.balance('slow') === 100, '处置中断：托管清零、全额退回 100');
  ok(runtime.ledger.burned() === 0, '处置中断：迟到成功不得触发燃烧');
  ok(report.grants.length === 0, '处置中断的行动不进入 grants');
  ok(report.conservationIntact === true, '处置回滚后守恒仍成立');
  let rejected = false;
  try {
    await runtime.tick();
  } catch {
    rejected = true;
  }
  ok(rejected, '处置后心跳拒绝继续变更');

  const concurrent = new SymbiosisRuntime({ openingGrant: 100 });
  let hold;
  let inFlightResolve;
  const inFlight = new Promise((resolve) => { inFlightResolve = resolve; });
  const dupAgent = makeAgent('dup-agent', { bid: 10, success: true });
  dupAgent.execute = async () => {
    inFlightResolve();
    await new Promise((resolve) => { hold = resolve; });
    return { success: true, valueEstimate: 5, summary: 'ok' };
  };
  concurrent.register(dupAgent);
  const firstTick = concurrent.tick();
  await inFlight;
  const secondReport = await concurrent.tick();
  ok(secondReport.grants.length === 0, '同一提案 ID 在途时并发重入不产生第二笔资助');
  ok(concurrent.ledger.balance(ESCROW) === 10, '并发重入未重复托管');
  hold();
  const firstReport = await firstTick;
  ok(firstReport.grants.length === 1 && concurrent.ledger.balance(ESCROW) === 0, '原始在途单元正常提交且托管清零');
  ok(concurrent.ledger.balance('dup-agent') === 90 && concurrent.ledger.burned() === 10, '互斥后账本恰好结算一次');
}

section('⑦ 处置后智能体取消语义（wrappers）');
{
  const runtime = new SymbiosisRuntime({ openingGrant: 100 });
  let cycleSignal;
  let releaseCycle;
  let enteredResolve;
  const entered = new Promise((resolve) => { enteredResolve = resolve; });
  const evolver = new EvolverAgent(
    'evo',
    async (signal) => {
      cycleSignal = signal;
      enteredResolve();
      await new Promise((resolve) => { releaseCycle = resolve; });
      return { deployed: true, bestGain: 0.8, policyId: 'gene-1', summary: 'late-evolution' };
    },
    { evolutionCost: 50, evolutionBalanceThreshold: 60 },
  );
  ok(runtime.register(evolver) === true, 'EvolverAgent 注册成功');
  const tickPromise = runtime.tick();
  await entered;
  ok(runtime.ledger.balance(ESCROW) === 50 && runtime.ledger.balance('evo') === 50, '进化执行中：托管 50、账户 50');
  runtime.dispose();
  ok(cycleSignal !== undefined && cycleSignal.aborted === true, '处置通过 AbortSignal 中止在途宿主回调');
  ok(evolver.isDisposed() === true, 'EvolverAgent 处置读数一致');
  releaseCycle();
  const report = await tickPromise;
  ok(runtime.ledger.balance(ESCROW) === 0 && runtime.ledger.balance('evo') === 100, '处置中断：托管清零、全额退回');
  ok(runtime.ledger.burned() === 0, '迟到进化不产生燃烧');
  ok(report.grants.length === 0, '迟到完成不进入 grants');
  ok(evolver.stats().deployCount === 0, '迟到产出不登记部署');
  const postEvolve = await evolver.execute({
    agentId: 'evo',
    proposal: { id: 'post-evo', kind: 'evolution', description: 'post-dispose', bid: 50 },
    budget: 50,
    approvedAt: Date.now(),
  });
  ok(postEvolve.success === false && postEvolve.summary === 'agent-disposed', '处置后 execute 直接拒绝');
  ok(evolver.stats().cyclesRun === 1, '处置后被拒的调用不增加周期计数');

  let memoryMutations = 0;
  const fakeMemory = {
    getTopPatterns: () => [],
    applyForgettingCurve: () => {
      memoryMutations += 1;
      return { decayed: 0, forgotten: 0 };
    },
    prune: () => {
      memoryMutations += 1;
      return 0;
    },
  };
  const memoryAgent = new MemoryAgent('mem', fakeMemory, { maintenanceInterval: 1 });
  memoryAgent.perceive({ tick: 1, ownBalance: 100, listings: [], signals: {}, beliefs: [] });
  ok(memoryAgent.propose().some((proposal) => proposal.kind === 'maintenance'), '未处置：到期维护提案正常产生（对照）');
  memoryAgent.dispose();
  ok(memoryAgent.propose().length === 0, '处置后不再产生任何提案');
  const postMaintenance = await memoryAgent.execute({
    agentId: 'mem',
    proposal: { id: 'post-mem', kind: 'maintenance', description: 'post-dispose', bid: 2 },
    budget: 2,
    approvedAt: Date.now(),
  });
  ok(postMaintenance.success === false && memoryMutations === 0, '处置后维护执行不触碰记忆库');

  let purchaseNotifications = 0;
  const optimizer = new OptimizerAgent('opt', {}, () => { purchaseNotifications += 1; });
  optimizer.notePurchase('asset-a', 'ref-a', 5);
  ok(purchaseNotifications === 1 && optimizer.purchases().length === 1, '未处置：成交通知正常回调（对照）');
  optimizer.dispose();
  optimizer.notePurchase('asset-b', 'ref-b', 7);
  ok(purchaseNotifications === 1 && optimizer.purchases().length === 1, '处置后成交不再通知宿主或登记');
}

console.log(`\n结果：PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exitCode = 1;