import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

if (!process.execArgv.some((argument) => argument.includes('tsx'))) {
  const result = spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(import.meta.url)], { stdio: 'inherit' });
  process.exit(result.status ?? 1);
}

const { SymbiosisRuntime } = await import('../src/symbiosis/runtime.ts');
const { SafetyGovernor } = await import('../src/safety-governor.ts');
const { ExecutionContextManager } = await import('../src/runtime/execution-context.ts');
const { ESCROW, TREASURY } = await import('../src/symbiosis/ledger.ts');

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
async function denied(promise) {
  try {
    await promise;
    return false;
  } catch {
    return true;
  }
}

function makeAgent(id, { bid = 10, kind = 'maintenance' } = {}) {
  let mode = 'active';
  let executions = 0;
  let contributions = 0;
  let perceptions = 0;
  let proposals = 0;
  return {
    id,
    kind: 'evolver',
    goal: () => ({ objective: 'probe', metrics: [], survivalThreshold: 1 }),
    mode: () => mode,
    setMode: (next) => { mode = next; },
    reputation: () => ({ tier: 'seed', effectiveSamples: 1, posteriorMean: 0.5, wilsonLower: 0.4, earnings: 0, spend: 0, netFlow: 0 }),
    perceive: () => { perceptions += 1; },
    propose: () => {
      proposals += 1;
      return [{ id: `proposal-${id}`, kind, description: 'probe', bid }];
    },
    execute: async () => {
      executions += 1;
      return { success: true, valueEstimate: 5, summary: 'ok' };
    },
    recordContribution: () => { contributions += 1; },
    noteEarnings: () => {},
    noteSpend: () => {},
    counts: () => ({ executions, contributions, perceptions, proposals }),
  };
}

section('① 缺失/空/非有限/负 justification 永不把治理否决变成许可');
{
  const cases = [
    ['missing', undefined, 'missing-justification'],
    ['NaN', { lossEstimate: Number.NaN, alternative: 'fallback' }, 'invalid-loss-estimate'],
    ['Infinity', { lossEstimate: Number.POSITIVE_INFINITY, alternative: 'fallback' }, 'invalid-loss-estimate'],
    ['negative', { lossEstimate: -1, alternative: 'fallback' }, 'invalid-loss-estimate'],
    ['empty-alternative', { lossEstimate: 1, alternative: '   ' }, 'empty-alternative'],
  ];
  for (const [name, justification, why] of cases) {
    const runtime = new SymbiosisRuntime(
      { openingGrant: 100, justifiedVetoes: true },
      { checkGate: () => ({ allowed: false, reason: 'governance-risk', justification }) },
    );
    const agent = makeAgent(`veto-${name}`);
    runtime.register(agent);
    const before = runtime.ledger.snapshotState();
    const report = await runtime.tick();
    const counts = agent.counts();
    ok(report.governance?.blocked === true && report.governance?.vetoRejectedWhy === why, `${name} → fail-closed 且留下稳定拒因`);
    ok(counts.executions === 0 && counts.contributions === 0 && counts.perceptions === 0 && counts.proposals === 0, `${name} → 智能体动作/贡献/感知/提案均未发生`);
    ok(JSON.stringify(runtime.ledger.snapshotState()) === JSON.stringify(before), `${name} → 账本与凭证零变化`);
    ok(runtime.ledger.balance(ESCROW) === 0 && runtime.ledger.balance(agent.id) === 100 && report.tick === 0, `${name} → 无托管、无余额变化、心跳未推进`);
  }

  let rejected = false;
  try {
    new SymbiosisRuntime({ vetoFailClosed: false });
  } catch {
    rejected = true;
  }
  ok(rejected, '显式 vetoFailClosed=false 的安全旁路被拒绝');
}

section('② 完整论证仍是否决；合法放行对照仍可执行');
{
  const blocked = new SymbiosisRuntime(
    { openingGrant: 100, justifiedVetoes: true },
    { checkGate: () => ({ allowed: false, reason: 'risk', justification: { lossEstimate: 5, alternative: 'smaller-action' } }) },
  );
  const blockedAgent = makeAgent('blocked-valid');
  blocked.register(blockedAgent);
  const blockedBefore = blocked.ledger.snapshotState();
  const blockedReport = await blocked.tick();
  ok(blockedReport.governance?.blocked === true && blockedAgent.counts().executions === 0, '完整 justification 保留否决语义');
  ok(JSON.stringify(blocked.ledger.snapshotState()) === JSON.stringify(blockedBefore), '完整论证的否决同样零副作用');

  const allowed = new SymbiosisRuntime({ openingGrant: 100 }, { checkGate: () => ({ allowed: true }) });
  const allowedAgent = makeAgent('allowed');
  allowed.register(allowedAgent);
  const allowedReport = await allowed.tick();
  ok(allowedReport.grants.length === 1 && allowedAgent.counts().executions === 1, '合法放行对照：真实执行一次');
  ok(allowedReport.burnedThisTick === 10 && allowed.ledger.balance(ESCROW) === 0, '合法放行对照：按回执燃烧并清空托管');
}

section('③ 监管异常、畸形返回与异步超时在生存救济和结算之前拒绝');
{
  const gates = [
    ['throws', { checkGate: () => { throw new Error('synthetic-governor-failure'); } }, 'governance-unavailable'],
    ['malformed', { checkGate: () => ({ allowed: 'false' }) }, 'governance-invalid'],
    ['timeout', { checkGate: () => new Promise(() => {}) }, 'governance-unavailable'],
  ];
  for (const [name, gate, reason] of gates) {
    const runtime = new SymbiosisRuntime({ openingGrant: 100, reliefAmount: 30 }, gate);
    const agent = makeAgent(`gate-${name}`);
    runtime.register(agent);
    agent.setMode('dormant');
    const before = runtime.ledger.snapshotState();
    const report = await runtime.tick();
    ok(report.governance?.blocked === true && report.governance?.reason === reason, `${name} → 治理失败按拒绝处理`);
    ok(report.reliefs.length === 0 && agent.counts().executions === 0 && agent.mode() === 'dormant', `${name} → 救济复活与执行均未发生`);
    ok(JSON.stringify(runtime.ledger.snapshotState()) === JSON.stringify(before), `${name} → 账本保持逐字节相同`);
  }

  const timeout = new SymbiosisRuntime(
    { openingGrant: 100, governanceTimeoutMs: 5 },
    { checkGate: () => new Promise(() => {}) },
  );
  timeout.register(makeAgent('bounded-timeout'));
  const started = Date.now();
  const report = await timeout.tick();
  ok(report.governance?.blocked === true && Date.now() - started < 1_000, '超时有界且拒绝，不等待无限期监管结果');
}

section('④ 直接任务/资产结算入口同样先检查治理');
{
  const runtime = new SymbiosisRuntime(
    { openingGrant: 100 },
    { checkGate: () => ({ allowed: false, reason: 'kill-switch' }) },
  );
  const agent = makeAgent('settlement-target');
  runtime.register(agent);
  const before = runtime.ledger.snapshotState();
  const taskDenied = await denied(Promise.resolve().then(() => runtime.settleTaskOutcome(true, [{ agentId: agent.id }])));
  const usageDenied = await denied(Promise.resolve().then(() => runtime.reportAssetUsage('unknown-asset', true)));
  ok(taskDenied && usageDenied, 'settleTaskOutcome / reportAssetUsage 在治理拒绝时抛错');
  ok(agent.counts().contributions === 0 && JSON.stringify(runtime.ledger.snapshotState()) === JSON.stringify(before), '直接结算拒绝发生在贡献、铸币和账本副作用之前');
  ok(runtime.ledger.balance(TREASURY) === before.balances.find(([id]) => id === TREASURY)?.[1], '直接结算拒绝后国库余额不变');
}

section('⑤ Kill Switch 撤销全部可信上下文且幂等');
{
  const governor = new SafetyGovernor();
  const contexts = new ExecutionContextManager({ now: () => 1_000 });
  const first = contexts.issue({ scope: 'system', principal: { kind: 'host-operator', id: 'operator' }, capabilities: ['test'], audience: 'test', purpose: 'governance-verification' });
  const second = contexts.issue({ scope: 'system', principal: { kind: 'host-session', id: 'session' }, capabilities: ['test'], audience: 'test', purpose: 'governance-verification' });
  let revocations = 0;
  const remove = governor.onKillSwitch(() => { revocations += contexts.revokeAll('kill-switch'); });
  governor.engageKillSwitch();
  governor.engageKillSwitch();
  ok(revocations === 2 && !contexts.isActive(first) && !contexts.isActive(second), '首次 engage 撤销两个在途上下文，重复 engage 不重复记账');
  remove();
  governor.disengageKillSwitch();
  governor.engageKillSwitch();
  ok(revocations === 2, '注销钩子后不再接收撤销事件');
  contexts.dispose();
}

console.log(`\nWP-03 governance fail-closed: ${passed} passed / ${failed} failed`);
if (failed > 0) process.exitCode = 1;
