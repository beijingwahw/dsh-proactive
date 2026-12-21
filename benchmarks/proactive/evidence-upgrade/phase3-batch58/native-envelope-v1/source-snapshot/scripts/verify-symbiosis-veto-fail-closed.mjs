/**
 * verify-symbiosis-veto-fail-closed.mjs — WP-03 P0-GOVERNANCE
 *
 * 证明（对应 P0-GOVERNANCE 控制项）：
 * 1. justifiedVetoes 模式：缺失 / NaN / ±Infinity / 负数 / 非数值 / 空替代
 *    的 justification 全部保持否决语义，拒因稳定入账，零执行零账本变化
 * 2. 完整 justification 仍是否决（论证只影响留痕，不改变许可语义）
 * 3. 缺省模式（justifiedVetoes=false）同样不把否决转成许可
 * 4. 监管异常 / 畸形返回 / 异步超时在生存救济与结算之前 fail-closed
 * 5. 同步副作用入口（settleTaskOutcome）：异步/抛错/拒绝的监管门控
 *    在结算前拒绝，账本逐字节不变
 * 6. 合法放行对照真实执行，证明拒绝是治理结论而非全局阻断
 *
 * 运行：npm run build && node scripts/verify-symbiosis-veto-fail-closed.mjs
 */

import { ESCROW, INCINERATOR, SymbiosisRuntime, TREASURY } from '../dist/index.mjs';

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
function mustThrowSync(operation, label, pattern) {
  try {
    operation();
    ok(false, label);
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    ok(pattern ? pattern.test(text) : true, `${label}（${text.slice(0, 60)}）`);
  }
}
function makeAgent(id, { bid = 10, success = true } = {}) {
  let mode = 'active';
  let executions = 0;
  return {
    id,
    kind: 'evolver',
    goal: () => ({ objective: 'probe', metrics: [], survivalThreshold: 1 }),
    mode: () => mode,
    setMode: (next) => {
      mode = next;
    },
    reputation: () => ({ tier: 'seed', effectiveSamples: 1, posteriorMean: 0.5, wilsonLower: 0.4, earnings: 0, spend: 0, netFlow: 0 }),
    perceive: () => {},
    propose: () => [{ id: `proposal-${id}`, kind: 'maintenance', description: 'probe', bid }],
    execute: async () => {
      executions += 1;
      return { success, valueEstimate: success ? 5 : 0, summary: success ? 'ok' : 'failed' };
    },
    recordContribution: () => {},
    noteEarnings: () => {},
    noteSpend: () => {},
    executions: () => executions,
  };
}

// ═══════════ ① 非法 justification 矩阵 ═══════════
section('① 非法 justification：稳定拒因 + 零副作用');

const malformed = [
  ['missing', undefined, 'missing-justification'],
  ['null', null, 'missing-justification'],
  ['nan', { lossEstimate: Number.NaN, alternative: 'fallback' }, 'invalid-loss-estimate'],
  ['infinity', { lossEstimate: Number.POSITIVE_INFINITY, alternative: 'fallback' }, 'invalid-loss-estimate'],
  ['negative-infinity', { lossEstimate: Number.NEGATIVE_INFINITY, alternative: 'fallback' }, 'invalid-loss-estimate'],
  ['negative', { lossEstimate: -1, alternative: 'fallback' }, 'invalid-loss-estimate'],
  ['string-estimate', { lossEstimate: '5', alternative: 'fallback' }, 'invalid-loss-estimate'],
  ['empty-object', {}, 'invalid-loss-estimate'],
  ['empty-alternative', { lossEstimate: 1, alternative: '' }, 'empty-alternative'],
  ['blank-alternative', { lossEstimate: 1, alternative: '   ' }, 'empty-alternative'],
];
for (const [name, justification, why] of malformed) {
  const runtime = new SymbiosisRuntime(
    { openingGrant: 100, justifiedVetoes: true },
    { checkGate: () => ({ allowed: false, reason: 'governance-risk', justification }) },
  );
  const agent = makeAgent(`malformed-${name}`);
  runtime.register(agent);
  const before = JSON.stringify(runtime.ledger.snapshotState());
  const report = await runtime.tick();
  ok(report.governance?.blocked === true, `${name} → 提案被否决`);
  ok(report.governance?.vetoRejectedWhy === why, `${name} → 稳定拒因 ${why}`);
  ok(agent.executions() === 0 && runtime.ledger.balance(ESCROW) === 0, `${name} → 未执行且托管为空`);
  ok(JSON.stringify(runtime.ledger.snapshotState()) === before, `${name} → 账本逐字节不变`);
}

// ═══════════ ② 完整论证与缺省模式 ═══════════
section('② 完整论证仍否决；缺省模式不可 fail-open');

const strict = new SymbiosisRuntime(
  { openingGrant: 100, justifiedVetoes: true },
  {
    checkGate: () => ({
      allowed: false,
      reason: 'governance-risk',
      justification: { lossEstimate: 7, alternative: 'do-smaller' },
    }),
  },
);
const strictAgent = makeAgent('strict-valid');
strict.register(strictAgent);
const strictBefore = JSON.stringify(strict.ledger.snapshotState());
const strictReport = await strict.tick();
ok(strictReport.governance?.blocked === true && strictReport.governance?.vetoRejectedWhy === undefined, '完整 justification：否决成立且无拒因');
ok(strictReport.governance?.justification?.alternative === 'do-smaller', '完整 justification 留痕可审计');
ok(strictAgent.executions() === 0 && JSON.stringify(strict.ledger.snapshotState()) === strictBefore, '完整论证的否决零执行零账本变化');

const defaultMode = new SymbiosisRuntime(
  { openingGrant: 100 },
  { checkGate: () => ({ allowed: false, reason: '', justification: { lossEstimate: Number.NaN } }) },
);
const defaultAgent = makeAgent('default-mode');
defaultMode.register(defaultAgent);
const defaultBefore = JSON.stringify(defaultMode.ledger.snapshotState());
const defaultReport = await defaultMode.tick();
ok(defaultReport.governance?.blocked === true && defaultReport.governance?.reason === 'governance', '缺省模式：空 reason 归一为 governance，否决不被转成许可');
ok(defaultAgent.executions() === 0 && JSON.stringify(defaultMode.ledger.snapshotState()) === defaultBefore, '缺省模式：畸形 justification 不产生执行或账本副作用');

// ═══════════ ③ 监管异常 / 畸形 / 超时 ═══════════
section('③ 监管异常、畸形返回与超时在救济/结算前拒绝');

const gateFailures = [
  ['throws', { checkGate: () => { throw new Error('synthetic-governor-failure'); } }, 'governance-unavailable'],
  ['null', { checkGate: () => null }, 'governance-invalid'],
  ['non-boolean', { checkGate: () => ({ allowed: 'yes' }) }, 'governance-invalid'],
  ['missing-allowed', { checkGate: () => ({ reason: 'x' }) }, 'governance-invalid'],
];
for (const [name, governor, reason] of gateFailures) {
  const runtime = new SymbiosisRuntime({ openingGrant: 100 }, governor);
  const agent = makeAgent(`gate-${name}`);
  runtime.register(agent);
  const before = JSON.stringify(runtime.ledger.snapshotState());
  const report = await runtime.tick();
  ok(report.governance?.blocked === true && report.governance?.reason === reason, `${name} → ${reason}`);
  ok(agent.executions() === 0 && runtime.ledger.balance(ESCROW) === 0, `${name} → 零执行零托管`);
  ok(JSON.stringify(runtime.ledger.snapshotState()) === before, `${name} → 账本逐字节不变`);
}

const timeoutRuntime = new SymbiosisRuntime(
  { openingGrant: 100, governanceTimeoutMs: 20 },
  { checkGate: () => new Promise(() => {}) },
);
const timeoutAgent = makeAgent('gate-timeout');
timeoutRuntime.register(timeoutAgent);
const timeoutBefore = JSON.stringify(timeoutRuntime.ledger.snapshotState());
const startedAt = Date.now();
const timeoutReport = await timeoutRuntime.tick();
const elapsed = Date.now() - startedAt;
ok(timeoutReport.governance?.blocked === true && timeoutReport.governance?.reason === 'governance-unavailable', '异步不返回：超时后 governance-unavailable');
ok(elapsed >= 15 && elapsed < 2000, `超时有界（${elapsed}ms）`);
ok(timeoutAgent.executions() === 0 && JSON.stringify(timeoutRuntime.ledger.snapshotState()) === timeoutBefore, '超时后零执行零账本变化');

// ═══════════ ④ 同步副作用入口的结算前拒绝 ═══════════
section('④ settleTaskOutcome：异常/异步/拒绝在结算前中断');

const syncCases = [
  ['throws', { checkGate: () => { throw new Error('sync-entry-failure'); } }, /不可用|synthetic|sync-entry/],
  ['async', { checkGate: async () => ({ allowed: true }) }, /异步结果/],
  ['denied', { checkGate: () => ({ allowed: false, reason: 'kill-switch' }) }, /治理门控拒绝/],
  ['malformed', { checkGate: () => ({ allowed: 1 }) }, /治理门控拒绝|不可用/],
];
for (const [name, governor, pattern] of syncCases) {
  const runtime = new SymbiosisRuntime({ openingGrant: 100 }, governor);
  const agent = makeAgent(`settle-${name}`);
  runtime.register(agent);
  const before = JSON.stringify(runtime.ledger.snapshotState());
  mustThrowSync(
    () => runtime.settleTaskOutcome(true, [{ agentId: agent.id, weight: 1 }]),
    `${name} → 同步结算入口拒绝`,
    pattern,
  );
  ok(agent.executions() === 0 && JSON.stringify(runtime.ledger.snapshotState()) === before, `${name} → 结算副作用未发生（账本逐字节不变）`);
}

// ═══════════ ⑤ 合法放行对照 ═══════════
section('⑤ 合法放行对照：治理允许时真实执行');

const allowance = new SymbiosisRuntime({ openingGrant: 100 }, { checkGate: () => ({ allowed: true }) });
const allowedAgent = makeAgent('allowed-control');
allowance.register(allowedAgent);
const treasuryBefore = allowance.ledger.balance(TREASURY);
const incineratedBefore = allowance.ledger.balance(INCINERATOR);
const allowedReport = await allowance.tick();
ok(allowedReport.governance === undefined || allowedReport.governance.blocked === false, '治理允许：报告无 blocked 结论');
ok(allowedReport.grants.length === 1 && allowedAgent.executions() === 1, '治理允许：提案真实执行一次');
ok(allowedReport.burnedThisTick === 10 && allowance.ledger.balance(ESCROW) === 0, '治理允许：按回执燃烧并清空托管');
ok(allowance.ledger.balance(INCINERATOR) === incineratedBefore + 10 && allowance.ledger.balance(TREASURY) === treasuryBefore, '治理允许：燃烧能量进入焚化账户（拒绝路径未走到的对照）');

console.log('\n' + '═'.repeat(60));
if (failed === 0) {
  console.log(`WP03-SYMBIOSIS-VETO RESULT PASS — assertions ${passed}, passed ${passed}, failed 0`);
} else {
  console.error(`WP03-SYMBIOSIS-VETO RESULT FAIL — assertions ${passed + failed}, passed ${passed}, failed ${failed}`);
  process.exit(1);
}