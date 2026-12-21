/**
 * verify-policy-canary.mjs — WP-03 P0-GOVERNANCE：金丝雀覆盖/回滚回调失败
 *
 * 证明（对应 P0-GOVERNANCE 控制项）：
 * 1. 进化/观察/部署串行化：金丝雀未终结时新部署被拒绝，状态零漂移
 * 2. 已独立验证的 stable policy 与可变运行候选分离：A 晋升后部署 B
 *    不会污染 stablePolicy；回滚目标是 A（最近一次独立验证的稳定策略），
 *    绝不是 A（被覆盖候选）之前的基准，也不是失败的 B
 * 3. 回滚回调（onDeploy）失败 → 显式 rollback-failed 状态：不更新 current、
 *    不伪造 rolled-back 决策、不回退 stable policy；新部署继续被阻止
 * 4. rollback-failed 可重试：重启后从持久化恢复失败状态与回滚目标，重试
 *    onDeploy 成功才转为 rolled-back，current 与 stable 都等于 A
 * 5. onCanaryDecision 回调抛错不能把真实回滚/真实失败改写为相反结论：
 *    成功路径状态已落定 rolled-back；失败路径保持 rollback-failed
 *
 * 运行：npm run build && node scripts/verify-policy-canary.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PolicyEvolver, createBaselinePolicy } from '../dist/index.mjs';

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
function stable(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => stable(v)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
}
function makePolicy(baseline, id, costWeight) {
  return {
    ...baseline,
    id,
    version: baseline.version + 1,
    generation: baseline.generation + 1,
    parentId: baseline.id,
    origin: 'mutation',
    params: { ...baseline.params, costWeight },
    fitness: undefined,
    deployedAt: undefined,
    createdAt: Date.now(),
  };
}
function fakeReport(policy, base, successRate = 0.5, avgQuality = 0.8) {
  const metrics = { successRate, avgQuality, avgLatencyMs: 100, totalTokens: 10, decompositionRate: 0, ensembleRate: 0 };
  return {
    policyId: policy.id,
    baselinePolicyId: base.id,
    metrics,
    baselineMetrics: { ...metrics },
    reward: 0.6,
    baselineReward: 0.5,
    gain: 0.1,
    gainLCB: 0.1,
    seeds: 1,
    risks: [],
    regressions: [],
    deployable: true,
    taskStats: { replayed: 1, adversarial: 0 },
    evaluatedAt: Date.now(),
  };
}
const fakeSandbox = {
  async evaluate(policy, base) {
    return fakeReport(policy, base);
  },
};

const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-wp03-canary-'));
const persistPath = path.join(workRoot, 'policy-canary.json');
const baseline = createBaselinePolicy('policy-canary-baseline', 1);
const policyA = makePolicy(baseline, 'policy-canary-A', 0.25);
const policyB = makePolicy(baseline, 'policy-canary-B', 0.35);
const policyC = makePolicy(baseline, 'policy-canary-C', 0.45);

const deployments = [];
const decisions = [];
let failRollbackDeploy = false;
let mainEvolver;

try {
  mainEvolver = new PolicyEvolver(
    {
      persistPath,
      canaryMinSamples: 3,
      canaryPromoteSamples: 5,
      canarySuccessTolerance: 0.1,
      canaryQualityTolerance: 0.05,
      onDeploy: (policy) => {
        deployments.push(policy.id);
        if (failRollbackDeploy) throw new Error('injected-rollback-deploy-failure');
      },
      onCanaryDecision: (decision) => decisions.push({ ...decision }),
    },
    baseline,
  );

  // ═══════════ ① 独立 stable policy：A 晋升后覆盖 ≠ 基准回滚目标 ═══════════
  section('① 串行化与独立 stable policy');

  const initialStatus = mainEvolver.getStatus();
  ok(initialStatus.currentPolicy.id === baseline.id && initialStatus.stablePolicy.id === baseline.id, '初始 current/stable 均为基准');

  await mainEvolver.evaluateCandidate(policyA, fakeSandbox);
  await mainEvolver.deployPolicy(policyA);
  const afterDeployA = mainEvolver.getStatus();
  ok(afterDeployA.canary?.status === 'active' && afterDeployA.currentPolicy.id === policyA.id, 'A 部署后进入活跃观察窗');
  ok(afterDeployA.stablePolicy.id === baseline.id, '观察窗内 stable 仍是上一次独立验证的基准（A 尚未验证）');

  const deployDuringCanary = await mainEvolver.deployPolicy(policyB).then(
    () => ({ ok: true }),
    (error) => ({ ok: false, message: error.message }),
  );
  ok(deployDuringCanary.ok === false, '活跃金丝雀期间部署 B 被拒绝（进化/观察/部署串行化）');
  ok(mainEvolver.getCurrentPolicy().id === policyA.id && mainEvolver.getStatus().canary?.status === 'active', '拒绝后 current 与 canary 状态零漂移');

  for (let i = 0; i < 3; i += 1) mainEvolver.reportOperationalOutcome({ success: true, quality: 1 });
  const beforePromote = mainEvolver.getStatus();
  ok(beforePromote.canary?.status === 'active' && beforePromote.stablePolicy.id === baseline.id, '达最小样本但未达晋升样本：继续观察，stable 不变');

  for (let i = 0; i < 2; i += 1) mainEvolver.reportOperationalOutcome({ success: true, quality: 1 });
  const afterPromote = mainEvolver.getStatus();
  ok(afterPromote.canary?.status === 'promoted', '样本充足且无劣化 → A 晋升正式');
  ok(afterPromote.stablePolicy.id === policyA.id && afterPromote.currentPolicy.id === policyA.id, 'A 晋升后成为独立验证的 stable policy');
  ok(decisions.some((d) => d.action === 'promoted' && d.policyId === policyA.id), '晋升决策回调触发');
  const stableAcrossOverwrite = stable(afterPromote.stablePolicy.params);

  // ═══════════ ② 覆盖后回滚回调失败：不得伪成功 ═══════════
  section('② B 覆盖 A：回滚回调失败 → 显式 rollback-failed');

  await mainEvolver.deployPolicy(policyB);
  const afterDeployB = mainEvolver.getStatus();
  ok(afterDeployB.canary?.status === 'active' && afterDeployB.currentPolicy.id === policyB.id, 'B 覆盖运行候选（active）');
  ok(afterDeployB.stablePolicy.id === policyA.id && stable(afterDeployB.stablePolicy.params) === stableAcrossOverwrite, 'B 部署不污染独立 stable policy（仍为 A）');

  const historyLenBeforeReject = mainEvolver.getStatus().deployedHistory.length;
  const deployCWhileActive = await mainEvolver.deployPolicy(policyC).then(
    () => ({ ok: true }),
    (error) => ({ ok: false, message: error.message }),
  );
  ok(deployCWhileActive.ok === false && mainEvolver.getStatus().deployedHistory.length === historyLenBeforeReject, 'B 活跃期间 C 部署被拒绝且部署链不变');

  failRollbackDeploy = true;
  for (let i = 0; i < 3; i += 1) mainEvolver.reportOperationalOutcome({ success: false, quality: 0.1 });
  const failedRollback = mainEvolver.getStatus();
  ok(failedRollback.canary?.status === 'rollback-failed', '回滚回调抛错 → 显式 rollback-failed');
  ok(failedRollback.currentPolicy.id === policyB.id, '操作环未确认恢复：current 仍为 B（不伪造 rolled-back）');
  ok(failedRollback.stablePolicy.id === policyA.id, 'stable policy 保持 A（不被失败候选或旧基准替换）');
  ok(failedRollback.canary?.rollbackTargetId === policyA.id, '失败状态记录回滚目标 = A');
  ok(decisions.some((d) => d.action === 'rollback-failed' && d.policyId === policyB.id), '发出 rollback-failed 决策');
  ok(!decisions.some((d) => d.action === 'rolled-back' && d.policyId === policyB.id), '绝无 B 的 rolled-back 假决策');
  const historyB = failedRollback.deployedHistory.find((entry) => entry.id === policyB.id);
  ok(historyB !== undefined && historyB.rolledBackAt === undefined, 'B 的部署历史未被标记 rolledBackAt');

  const deployDuringFailed = await mainEvolver.deployPolicy(policyC).then(
    () => ({ ok: true }),
    (error) => ({ ok: false, message: error.message }),
  );
  ok(deployDuringFailed.ok === false, 'rollback-failed 未终结前新部署继续被拒绝（重试优先）');

  // ═══════════ ③ 跨重启恢复失败态 → 重试成功才 rolled-back ═══════════
  section('③ 持久化失败态 + 重试：只有 onDeploy 确认才转 rolled-back');

  const restoredDeployments = [];
  const restoredDecisions = [];
  const restoredEvolver = new PolicyEvolver(
    {
      persistPath,
      onDeploy: (policy) => restoredDeployments.push(policy.id),
      onCanaryDecision: (decision) => restoredDecisions.push({ ...decision }),
    },
    baseline,
  );
  const restoredStatus = restoredEvolver.getStatus();
  ok(restoredStatus.canary?.status === 'rollback-failed', '重启后恢复 rollback-failed（可重试操作持久化）');
  ok(restoredStatus.currentPolicy.id === policyB.id && restoredStatus.stablePolicy.id === policyA.id, '重启后 current=B、stable=A 完整还原');
  ok(restoredStatus.canary?.rollbackTargetId === policyA.id, '重启后回滚目标仍为 A');

  const retried = restoredEvolver.reportOperationalOutcome({ success: true });
  const afterRetry = restoredEvolver.getStatus();
  ok(retried?.status === 'rolled-back' && afterRetry.canary?.status === 'rolled-back', '重试 onDeploy 成功后才终结为 rolled-back');
  ok(afterRetry.currentPolicy.id === policyA.id && afterRetry.stablePolicy.id === policyA.id, '回滚恢复最近独立验证的稳定策略 A（不是基准、不是 B）');
  ok(restoredDeployments[restoredDeployments.length - 1] === policyA.id, '操作环收到 A 的回滚部署回调');
  ok(restoredDecisions.some((d) => d.action === 'rolled-back' && d.policyId === policyB.id), '恢复后发出真实的 rolled-back 决策');
  const historyBAfter = afterRetry.deployedHistory.find((entry) => entry.id === policyB.id);
  ok(historyBAfter?.rolledBackAt !== undefined, 'B 的部署历史此刻才标记 rolledBackAt');
  ok(stable(afterRetry.currentPolicy.params) === stable(policyA.params), '回滚后的运行参数逐字段等于 A');

  const deployAfterRollback = await restoredEvolver.deployPolicy(policyC).then(
    () => ({ ok: true }),
    () => ({ ok: false }),
  );
  ok(deployAfterRollback.ok === true && restoredEvolver.getStatus().canary?.status === 'active', '回滚终结后允许新部署（重试解锁）');

  // ═══════════ ④ 决策回调抛错：真实状态不被回调改写 ═══════════
  section('④ onCanaryDecision 抛错：真实回滚成功仍是 rolled-back');

  const throwOnRolledBackDecisions = [];
  const decisionThrowEvolver = new PolicyEvolver(
    {
      canaryMinSamples: 3,
      canaryPromoteSamples: 15,
      onDeploy: () => {},
      onCanaryDecision: (decision) => {
        throwOnRolledBackDecisions.push({ ...decision });
        if (decision.action === 'rolled-back') throw new Error('injected-decision-callback-failure');
      },
    },
    baseline,
  );
  await decisionThrowEvolver.deployPolicy(policyA);
  let decisionThrew = false;
  try {
    for (let i = 0; i < 3; i += 1) decisionThrowEvolver.reportOperationalOutcome({ success: false, quality: 0.1 });
  } catch (error) {
    decisionThrew = /injected-decision-callback-failure/.test(error.message);
  }
  const decisionThrowStatus = decisionThrowEvolver.getStatus();
  ok(decisionThrew, '决策回调抛错向调用方传播（不静默吞掉）');
  ok(decisionThrowStatus.canary?.status === 'rolled-back' && decisionThrowStatus.currentPolicy.id === baseline.id, '真实回滚已完成：状态 rolled-back 且 current=基准（不是假失败）');
  ok(throwOnRolledBackDecisions.some((d) => d.action === 'rolled-back'), 'rolled-back 决策已生成后才抛错（事实先落定）');

  // ═══════════ ⑤ 回滚失败 + 决策回调抛错：保持 rollback-failed ═══════════
  section('⑤ 回滚失败叠加决策回调抛错：仍保持显式失败态');

  let failSecondRollback = false;
  const failureDecisions = [];
  const failureThrowEvolver = new PolicyEvolver(
    {
      canaryMinSamples: 3,
      canaryPromoteSamples: 15,
      onDeploy: () => {
        if (failSecondRollback) throw new Error('injected-second-rollback-failure');
      },
      onCanaryDecision: (decision) => {
        failureDecisions.push({ ...decision });
        if (decision.action === 'rollback-failed') throw new Error('injected-failure-decision-throw');
      },
    },
    baseline,
  );
  await failureThrowEvolver.deployPolicy(policyB);
  failSecondRollback = true;
  let failureThrew = false;
  try {
    for (let i = 0; i < 3; i += 1) failureThrowEvolver.reportOperationalOutcome({ success: false, quality: 0.1 });
  } catch (error) {
    failureThrew = /injected-failure-decision-throw/.test(error.message);
  }
  const failureThrowStatus = failureThrowEvolver.getStatus();
  ok(failureThrew, '失败决策回调抛错向调用方传播');
  ok(failureThrowStatus.canary?.status === 'rollback-failed', '状态保持 rollback-failed（未被回调异常改写为成功）');
  ok(failureThrowStatus.currentPolicy.id === policyB.id && failureThrowStatus.stablePolicy.id === baseline.id, 'current 仍为失败候选 B、stable 仍为基准（无伪回滚）');
  ok(failureDecisions.some((d) => d.action === 'rollback-failed' && d.policyId === policyB.id), 'rollback-failed 决策事实已生成');

  // 清理主进化器（无资源句柄，仅显式说明）
  mainEvolver = undefined;
} finally {
  try {
    fs.rmSync(workRoot, { recursive: true, force: true });
  } catch {
    /* 清理尽力而为 */
  }
}

console.log('\n' + '═'.repeat(60));
if (failed === 0) {
  console.log(`WP03-POLICY-CANARY RESULT PASS — assertions ${passed}, passed ${passed}, failed 0`);
} else {
  console.error(`WP03-POLICY-CANARY RESULT FAIL — assertions ${passed + failed}, passed ${passed}, failed ${failed}`);
  process.exit(1);
}