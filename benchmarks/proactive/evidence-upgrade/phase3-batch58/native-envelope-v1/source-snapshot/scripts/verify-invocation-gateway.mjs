/**
 * verify-invocation-gateway.mjs — WP-01 可信执行上下文与唯一调用网关验收
 *
 * 真实 Cordis apply（非隔离代理对象）：宿主侧提供最小 ctx.tools 注册表，
 * 由官方 Tool 桥接链路取得可信上下文；逐项验证：
 *   ① 公开 ABI：1263 个根导出名（相对工作区基线新增 13 个入口）、默认插件元数据、schedulerTools 方法形状。
 *   ② 缺失上下文：registry.invoke / get().handler / scheduler.submitTask /
 *      register / unregister 全部 fail-closed，且 submitTask 不触碰 Sentinel。
 *   ③ 官方桥接合法路径：真实输出、并发隔离、await 前后重新校验、
 *      调用方事后改参不影响已冻结请求。
 *   ③b 直接加载网关源码：同步 Promise handler 立即拒绝但幂等预留保持 pending，
 *       pending 重试不执行 handler，兑现后重放、拒绝后释放且无未处理拒绝。
 *   ④ 非法入参在原始 handler 之前被 SCHEMA_INVALID 拒绝。
 *   ⑤ 持久化审计：intent 先于 outcome、decisionId 配对、绝不含原始参数/密文。
 *   ⑥ 生命周期：卸载后桥接解除、网关与上下文管理器拒绝迟到调用，
 *      不再产生审计写入。
 *
 * 运行：npm run build && node scripts/verify-invocation-gateway.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const distFile = path.join(repoRoot, 'dist/index.mjs');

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
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
}
function captureSync(fn) {
  try {
    return { ok: true, value: fn() };
  } catch (error) {
    return { ok: false, error };
  }
}
async function capture(promise) {
  try {
    return { ok: true, value: await promise };
  } catch (error) {
    return { ok: false, error };
  }
}
function deniedWith(outcome, codes) {
  return !outcome.ok && codes.includes(outcome.error?.code);
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-wp01-verify-'));
const dataDir = path.join(root, 'data');
const bindings = new Map();
let activeBindings = 0;
let disposedBindings = 0;
const hostTools = {
  register(tool) {
    bindings.set(tool.name, tool);
    activeBindings += 1;
    return () => {
      if (bindings.delete(tool.name)) {
        activeBindings -= 1;
        disposedBindings += 1;
      }
    };
  },
};

const SECRET_MARKER = 'WP01_RAW_ARGUMENT_SENTINEL_7f3a';
const auditFile = path.join(dataDir, 'invocation-audit.jsonl');
let ctx;
let plugin;

try {
  const { Context } = await import('@deepseek-ai/cordis');
  plugin = await import(pathToFileURL(distFile).href);

  section('① 公开 ABI 与插件元数据');
  const exportNames = Object.keys(plugin);
  ok(exportNames.length === 1263 && ['finiteHorizonQmdp', 'validateBelief', 'OperationLedger', 'OperationBlockedError', 'OperationPersistenceError', 'operationId', 'FileChangeDomain', 'FileGoalEvidenceProvider', 'FILE_POLICY_SUITE_METRIC', 'bindFilePolicyDeployment', 'goalPolicyFingerprint', 'compileFileChangeSkill', 'executeFileChangeSkill'].every(name => exportNames.includes(name)),
    `根运行时导出名 1263，新增规划、执行账本与核验文件域入口在位（实测 ${exportNames.length}）`);
  ok(['ContinuousMultimodalLifecycle', 'validateMultimodalContent', 'validateObservation', 'validateBatch', 'observationDigest', 'evaluateInterventionValue', 'isInterventionValue', 'isDecisionEvidence'].every((name) => typeof plugin[name] === 'function'), '连续多模态与干预价值根入口可用');
  ok(typeof plugin.ProspectiveMemoryRuntime === 'function', '前瞻意向运行时公开入口可用');
  ok(plugin.default === plugin.apply, '默认导出即 apply（函数插件形态）');
  ok(plugin.default?.name === 'dsh-proactive', '插件 name 保持 dsh-proactive');
  ok(stable(plugin.default?.provide) === stable(['scheduler', 'schedulerTools']), 'provide 声明保持 [scheduler, schedulerTools]');
  ok(typeof plugin.default?.Config === 'function', 'Config schema 仍在默认导出上');

  section('② 真实 Cordis apply 与缺失上下文拒绝');
  ctx = new Context();
  ctx.provide('tools', hostTools);
  plugin.apply(ctx, {
    enableProgress: false,
    experienceStorePath: path.join(root, 'memory.json'),
    dataDir,
    models: [{ id: 'fixture-model', endpoint: 'http://127.0.0.1:1' }],
    llm: { fetchImpl: async () => { throw new Error('Runtime fixture network access is disabled'); } },
    nodeRunner: async () => ({ success: true, output: 'fixture' }),
    sentinel: { watchCodeChanges: false, watchErrors: false, watchPerformance: false, aggregationWindow: 60, signalSources: [] },
    autonomy: { enabled: false },
    encryption: { enabled: false },
    sync: { localNodeId: 'fixture-node', peers: [] },
    consensus: { enabled: false },
    hotReload: { enabled: false },
    tenants: [],
  });
  const tools = ctx.get('schedulerTools');
  const scheduler = ctx.get('scheduler');
  const toolNames = tools.list().map((tool) => tool.name).sort();
  ok(toolNames.length === 19, `默认剖面注册 19 个 Tool（实测 ${toolNames.length}）`);
  ok(activeBindings === toolNames.length, `官方宿主注册表收到全部桥接（${activeBindings}/${toolNames.length}）`);
  for (const method of ['list', 'schemas', 'stats', 'get', 'invoke', 'register', 'unregister', 'resetStats']) {
    ok(typeof tools[method] === 'function', `schedulerTools.${method} 方法形状保留`);
  }
  ok(typeof scheduler.submitTask === 'function', 'scheduler.submitTask 方法形状保留');

  const noContextInvoke = await capture(tools.invoke('query_memory', { query_type: 'overview' }));
  ok(deniedWith(noContextInvoke, ['MISSING_CONTEXT']), 'registry.invoke 无上下文 → MISSING_CONTEXT');
  ok(noContextInvoke.error?.name === 'InvocationDeniedError', '拒绝以 InvocationDeniedError 形态抛出');

  const facade = tools.get('query_memory');
  ok(facade !== undefined && typeof facade.handler === 'function', 'get() 返回带 handler 的 facade');
  const facadeKeys = Object.keys(facade).sort();
  ok(stable(facadeKeys) === stable(['description', 'handler', 'name', 'parameters']), `facade 只暴露公开 Tool 形状（${facadeKeys.join(',')}）`);
  const capturedHandler = facade.handler;
  const noContextFacade = await capture(capturedHandler({ query_type: 'overview' }));
  ok(deniedWith(noContextFacade, ['MISSING_CONTEXT']), '捕获的 facade.handler 无上下文 → MISSING_CONTEXT');
  ok(tools.get('nonexistent-tool') === undefined, '未知 Tool 的 get() 仍返回 undefined');

  const ingestedBefore = scheduler.sentinel.getStatus().totalIngested;
  const submitOutcome = captureSync(() => scheduler.submitTask('WP01 submit probe'));
  ok(!submitOutcome.ok && submitOutcome.error?.code === 'MISSING_CONTEXT', 'submitTask 无同步票据 → 同步拒绝 MISSING_CONTEXT');
  ok(submitOutcome.value === undefined, 'submitTask 拒绝时不返回合成 Signal');
  ok(scheduler.sentinel.getStatus().totalIngested === ingestedBefore, 'submitTask 拒绝发生在 Sentinel 摄入之前');

  const registerOutcome = captureSync(() => tools.register({ name: 'wp01-evil', description: 'x', parameters: {}, handler: () => 1 }));
  ok(!registerOutcome.ok && registerOutcome.error?.code === 'MISSING_CONTEXT', '封印后注册无上下文 → MISSING_CONTEXT');
  const unregisterOutcome = captureSync(() => tools.unregister('query_memory'));
  ok(!unregisterOutcome.ok && unregisterOutcome.error?.code === 'MISSING_CONTEXT', '注销无上下文 → MISSING_CONTEXT');
  ok(tools.list().length === 19, '被拒注册/注销未改变注册表规模');

  section('②b 组合服务面：只读观察开放，原始变更调用拒绝');
  const statusBeforeRaw = scheduler.sentinel.getStatus();
  ok(typeof statusBeforeRaw.totalIngested === 'number', '服务面只读观察 getStatus 无上下文仍可用（观测 fail-open）');
  const rawIngest = captureSync(() => scheduler.sentinel.ingest({
    type: 'manual-task', description: 'WP01 raw service probe', payload: {}, source: 'manual', urgency: 0.5,
  }));
  ok(!rawIngest.ok && rawIngest.error?.code === 'MISSING_CONTEXT', '绕过网关的 raw sentinel.ingest → 同步 MISSING_CONTEXT');
  ok(scheduler.sentinel.getStatus().totalIngested === statusBeforeRaw.totalIngested, '被拒的 raw ingest 未改变 Sentinel 状态');
  const rawDispose = captureSync(() => scheduler.memory.dispose());
  ok(!rawDispose.ok && rawDispose.error?.code === 'MISSING_CONTEXT', 'raw memory.dispose（跨引擎）同样被服务面拒绝');
  ok(typeof scheduler.tools.invoke === 'function' && scheduler.tools === tools, 'scheduler.tools 仍指向唯一网关注册表（不重复包装）');

  section('③ 官方桥接合法路径与请求冻结');
  const bridgeOverview = bindings.get('query_memory');
  ok(bridgeOverview !== undefined && typeof bridgeOverview.execute === 'function', '官方桥接暴露 execute 面');
  const legal = await capture(bridgeOverview.execute({ query_type: 'overview' }));
  ok(legal.ok, '桥接合法调用在可信 host-session 上下文下成功');
  const legalAgain = await capture(bridgeOverview.execute({ query_type: 'overview' }));
  ok(legalAgain.ok && legal.value && legalAgain.value && stable(Object.keys(legal.value.globalStats ?? {})) === stable(Object.keys(legalAgain.value.globalStats ?? {})), '重复合法调用的输出结构稳定');
  const dashboard = await capture(bindings.get('model_dashboard').execute({}));
  ok(dashboard.ok && dashboard.value?.models !== undefined && dashboard.value?.sentinel !== undefined, 'model_dashboard 合法输出保持既有字段');

  const mutatedArgs = { query_type: 'overview', [SECRET_MARKER]: SECRET_MARKER };
  const pending = bridgeOverview.execute(mutatedArgs);
  mutatedArgs.query_type = 'invalid-after-dispatch';
  delete mutatedArgs[SECRET_MARKER];
  const frozenOutcome = await capture(pending);
  ok(frozenOutcome.ok, '等待策略期间调用方改参不能改变已授权请求');

  const invalid = await capture(bridgeOverview.execute({ query_type: 'not-an-enum' }));
  ok(deniedWith(invalid, ['SCHEMA_INVALID']), '非法枚举在原始 handler 之前 SCHEMA_INVALID 拒绝');
  const secretArg = await capture(bridgeOverview.execute({ query_type: 'overview', [SECRET_MARKER]: SECRET_MARKER }));
  ok(secretArg.ok, '附带额外键的合法调用通过 schema（额外键不扩大权限）');
  const prototypeBridgeArg = await capture(bridgeOverview.execute(JSON.parse('{"query_type":"overview","__proto__":{"bridgePolluted":true}}')));
  ok(deniedWith(prototypeBridgeArg, ['SCHEMA_INVALID']), '真实 Cordis 桥接在 handler 前拒绝 __proto__ 参数');

  const concurrency = 12;
  const concurrent = await Promise.all(
    Array.from({ length: concurrency }, () => capture(bridgeOverview.execute({ query_type: 'overview' }))),
  );
  ok(concurrent.every((entry) => entry.ok), `${concurrency} 路并发桥接调用全部成功（ALS 隔离）`);
  ok(concurrent.every((entry) => entry.ok && entry.value?.globalStats !== undefined), '并发调用各自返回独立合法输出');

  section('③b 同步 Promise handler 的幂等结算（直接加载源码）');
  const { tsImport } = await import('tsx/esm/api');
  const gatewaySourceUrl = pathToFileURL(path.join(repoRoot, 'src', 'runtime', 'invocation-gateway.ts')).href;
  const contextSourceUrl = pathToFileURL(path.join(repoRoot, 'src', 'runtime', 'execution-context.ts')).href;
  const {
    InvocationGateway,
    InMemoryIdempotencyStore,
    ManifestPolicyEngine,
    createEffectManifest,
  } = await tsImport(gatewaySourceUrl, import.meta.url);
  const { ExecutionContextManager } = await tsImport(contextSourceUrl, import.meta.url);
  const { InMemoryRedactedAuditSink } = await tsImport(
    pathToFileURL(path.join(repoRoot, 'src', 'runtime', 'audit-store.ts')).href,
    import.meta.url,
  );

  function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((resolvePromise, rejectPromise) => {
      resolve = resolvePromise;
      reject = rejectPromise;
    });
    return { promise, resolve, reject };
  }

  function syncPromiseFixture(mode, suffix) {
    const contexts = new ExecutionContextManager();
    const context = contexts.issue({
      scope: 'system',
      principal: { kind: 'host-session', id: 'sync-promise-verifier' },
      capabilities: ['tool:invoke:sync-promise'],
      budget: { tokens: 10, cost: 1, wallClockMs: 0 },
      audience: 'sync-promise-test',
      purpose: 'verify-exactly-once',
    });
    const settlements = [];
    const audit = new InMemoryRedactedAuditSink();
    const gateway = new InvocationGateway({
      contexts,
      policy: new ManifestPolicyEngine(),
      budget: {
        reserve(request) {
          return {
            id: request.decisionId,
            settle(outcome) {
              settlements.push(outcome);
            },
          };
        },
      },
      idempotency: new InMemoryIdempotencyStore(),
      audit,
    });
    const manifest = createEffectManifest('sync-promise', { effect: 'write', idempotency: mode });
    const request = {
      tool: manifest.tool,
      args: { suffix },
      manifest,
      generation: 1,
      context,
      ...(mode === 'required' ? { idempotencyKey: `sync-promise-${suffix}` } : {}),
    };
    return { gateway, request, audit, settlements };
  }

  const requiredFixture = syncPromiseFixture('required', 'required');
  const requiredDeferred = deferred();
  let requiredCalls = 0;
  let requiredEffects = 0;
  const requiredStart = captureSync(() => requiredFixture.gateway.invokeSync(requiredFixture.request, () => {
    requiredCalls += 1;
    requiredEffects += 1;
    return requiredDeferred.promise;
  }));
  ok(!requiredStart.ok && requiredStart.error?.code === 'ACTION_NOT_ALLOWED' && requiredStart.error?.effectCommitted === false,
    'required：同步 handler 返回 Promise 时拒绝，结果尚未知');
  ok(requiredStart.value === undefined, 'required：同步入口未返回 Promise 或合成 pending 值');
  ok(requiredCalls === 1 && requiredEffects === 1, 'required：首个 handler 只执行一次');
  const requiredPendingRecords = requiredFixture.audit.records();
  const requiredIntent = requiredPendingRecords.find((record) => record.phase === 'intent');
  ok(requiredIntent !== undefined && !requiredPendingRecords.some((record) => record.phase === 'outcome' && record.decisionId === requiredIntent.decisionId),
    'required：Promise 未结算时保留 intent，且不提前写 outcome');
  ok(requiredFixture.settlements.length === 0, 'required：Promise 未结算时不提前结算预算');
  const requiredRetry = captureSync(() => requiredFixture.gateway.invokeSync(requiredFixture.request, () => {
    requiredCalls += 1;
    requiredEffects += 1;
    return 'duplicate-while-pending';
  }));
  ok(deniedWith(requiredRetry, ['IDEMPOTENCY_CONFLICT']), 'required：pending 期间重试 → IDEMPOTENCY_CONFLICT');
  ok(requiredCalls === 1 && requiredEffects === 1, 'required：pending 重试未调用 handler 或产生重复效果');
  requiredDeferred.resolve({ status: 'settled' });
  await new Promise((resolve) => setImmediate(resolve));
  const requiredReplay = captureSync(() => requiredFixture.gateway.invokeSync(requiredFixture.request, () => {
    requiredCalls += 1;
    return { status: 'duplicate-after-settlement' };
  }));
  ok(requiredReplay.ok && stable(requiredReplay.value) === stable({ status: 'settled' }), 'required：兑现后重放首次结果');
  ok(requiredCalls === 1 && requiredEffects === 1, 'required：兑现与重放均未再次执行 handler');
  ok(stable(requiredFixture.settlements) === stable(['committed']), 'required：预算只结算一次 committed');
  const requiredRecords = requiredFixture.audit.records();
  const requiredOutcome = requiredRecords.find((record) => record.phase === 'outcome' && record.decisionId === requiredIntent?.decisionId);
  ok(requiredOutcome?.outcome === 'committed'
    && requiredRecords.indexOf(requiredIntent) < requiredRecords.indexOf(requiredOutcome),
  'required：兑现 outcome 与唯一 intent 按 decisionId 配对且 intent 在先');

  const hashFixture = syncPromiseFixture('request-hash', 'request-hash');
  const hashDeferred = deferred();
  let hashCalls = 0;
  const hashStart = captureSync(() => hashFixture.gateway.invokeSync(hashFixture.request, () => {
    hashCalls += 1;
    return hashDeferred.promise;
  }));
  ok(!hashStart.ok && hashStart.error?.code === 'ACTION_NOT_ALLOWED', 'request-hash：同步 Promise 入口保持同步拒绝');
  const hashRetry = captureSync(() => hashFixture.gateway.invokeSync(hashFixture.request, () => {
    hashCalls += 1;
    return 'duplicate-while-pending';
  }));
  ok(deniedWith(hashRetry, ['IDEMPOTENCY_CONFLICT']) && hashCalls === 1, 'request-hash：pending 重试冲突且不执行 handler');
  hashDeferred.resolve('request-hash-result');
  await new Promise((resolve) => setImmediate(resolve));
  const hashReplay = captureSync(() => hashFixture.gateway.invokeSync(hashFixture.request, () => {
    hashCalls += 1;
    return 'duplicate-after-settlement';
  }));
  ok(hashReplay.ok && hashReplay.value === 'request-hash-result' && hashCalls === 1,
    'request-hash：兑现后重放结果且不再次执行 handler');
  ok(stable(hashFixture.settlements) === stable(['committed']), 'request-hash：预算只结算一次 committed');
  const hashRecords = hashFixture.audit.records();
  const hashIntent = hashRecords.find((record) => record.phase === 'intent');
  const hashOutcome = hashRecords.find((record) => record.phase === 'outcome' && record.decisionId === hashIntent?.decisionId);
  ok(hashOutcome?.outcome === 'committed'
    && hashRecords.indexOf(hashIntent) < hashRecords.indexOf(hashOutcome),
  'request-hash：兑现 outcome 与 intent 精确配对');

  const rejectionFixture = syncPromiseFixture('required', 'rejection');
  const rejectionDeferred = deferred();
  const unhandledRejections = [];
  const onUnhandledRejection = (reason) => unhandledRejections.push(reason);
  process.on('unhandledRejection', onUnhandledRejection);
  let rejectionCalls = 0;
  try {
    const rejectionStart = captureSync(() => rejectionFixture.gateway.invokeSync(rejectionFixture.request, () => {
      rejectionCalls += 1;
      return rejectionDeferred.promise;
    }));
    ok(!rejectionStart.ok && rejectionStart.error?.code === 'ACTION_NOT_ALLOWED' && rejectionStart.error?.effectCommitted === false,
      'rejection：同步拒绝不能证明效果已提交');
    const rejectionMarker = 'SYNC_PROMISE_REJECTION_SENTINEL_7f3a';
    rejectionDeferred.reject(new Error(rejectionMarker));
    await new Promise((resolve) => setImmediate(resolve));
    ok(unhandledRejections.length === 0, 'rejection：结算回调完整处理 handler 拒绝，无 unhandledRejection');
    ok(stable(rejectionFixture.settlements) === stable(['failed']), 'rejection：预算只结算一次 failed');
    const rejectionRecovery = captureSync(() => rejectionFixture.gateway.invokeSync(rejectionFixture.request, () => {
      rejectionCalls += 1;
      return 'recovered-synchronously';
    }));
    ok(!rejectionRecovery.ok && rejectionRecovery.error?.code === 'IDEMPOTENCY_CONFLICT' && rejectionCalls === 1,
      'rejection：未知结果保留幂等预留，拒绝盲目重试');
    ok(stable(rejectionFixture.settlements) === stable(['failed']), 'rejection：被拒绝的重试没有再次结算执行预算');
    const rejectionRecords = rejectionFixture.audit.records();
    const rejectionIntents = rejectionRecords.filter((record) => record.phase === 'intent');
    const failedOutcome = rejectionRecords.find((record) => record.phase === 'outcome' && record.decisionId === rejectionIntents[0]?.decisionId);
    ok(failedOutcome?.outcome === 'indeterminate' && failedOutcome.errorName === 'Error'
      && rejectionRecords.indexOf(rejectionIntents[0]) < rejectionRecords.indexOf(failedOutcome),
    'rejection：未知 outcome 与首次 intent 配对，异常消息不落审计');
    ok(!JSON.stringify(rejectionRecords).includes(rejectionMarker), 'rejection：审计不含 handler 异常消息');
  } finally {
    process.off('unhandledRejection', onUnhandledRejection);
  }

  section('④ 持久化脱敏审计');
  ok(fs.existsSync(auditFile), 'invocation-audit.jsonl 已持久化');
  const auditText = fs.existsSync(auditFile) ? fs.readFileSync(auditFile, 'utf8') : '';
  const auditRecords = auditText
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    });
  ok(auditRecords.every((record) => record !== null), '审计每行均为合法 JSON');
  ok(auditRecords.every((record) => record?.schemaVersion === 'wp01.audit.v1'), '审计 schemaVersion 稳定为 wp01.audit.v1');
  ok(auditRecords.every((record) => record?.principalKind === 'host-session'), '审计主体仅来自受信 host-session');
  ok(!auditText.includes(SECRET_MARKER), '审计绝不含原始参数/密文字面量');
  ok(auditRecords.every((record) => !Object.hasOwn(record, 'args') && !Object.hasOwn(record, 'rawArgs')), '审计记录无 args/rawArgs 字段');
  const intents = auditRecords.filter((record) => record?.phase === 'intent');
  const outcomes = auditRecords.filter((record) => record?.phase === 'outcome');
  ok(intents.length > 0 && outcomes.length > 0, `审计同时包含 intent（${intents.length}）与 outcome（${outcomes.length}）`);
  const intentIds = new Set(intents.map((record) => record.decisionId));
  ok(outcomes.every((record) => intentIds.has(record.decisionId)), '每个 outcome 都有先写的 intent（decisionId 配对）');
  const successfulCalls = 3 + concurrency + 1;
  ok(outcomes.length >= successfulCalls, `成功调用均有 outcome（${outcomes.length} ≥ ${successfulCalls}）`);
  ok(new Set(intents.map((record) => record.contextId)).size === intents.length, '每次调用使用独立可信上下文（contextId 唯一）');
  const auditTools = new Set(intents.map((record) => record.tool));
  ok([...auditTools].every((tool) => tool === 'query_memory' || tool === 'model_dashboard'), `审计只记录实际调用的 Tool（${[...auditTools].sort().join(',')}）`);
  ok(intents.filter((record) => record.tool === 'query_memory').length === 16, 'query_memory 的每次合法调用恰有一条 intent（16）');
  ok(intents.every((record) => record.action === record.tool), '默认 effect manifest 的 action 与 Tool 名精确绑定');

  section('⑤ 生命周期：卸载即撤销与迟到拒绝');
  const auditBeforeDispose = auditText;
  const bridgeRef = bindings.get('query_memory');
  await ctx.fiber.dispose();
  ok(bindings.size === 0 && activeBindings === 0, '卸载时全部桥接注册被释放');
  ok(disposedBindings === toolNames.length, `桥接释放计数与注册数一致（${disposedBindings}/${toolNames.length}）`);

  const lateInvoke = await capture(tools.invoke('query_memory', { query_type: 'overview' }));
  ok(deniedWith(lateInvoke, ['TOOL_DISPOSED']), '卸载后 registry.invoke → TOOL_DISPOSED');
  const lateHandler = await capture(capturedHandler({ query_type: 'overview' }));
  ok(deniedWith(lateHandler, ['TOOL_DISPOSED']), '卸载后旧 facade.handler → TOOL_DISPOSED');
  const lateSubmit = captureSync(() => scheduler.submitTask('WP01 late submit'));
  ok(!lateSubmit.ok && lateSubmit.error?.code === 'TOOL_DISPOSED', '卸载后 submitTask → 同步 TOOL_DISPOSED');
  const lateRawIngest = captureSync(() => scheduler.sentinel.ingest({
    type: 'manual-task', description: 'WP01 post-dispose probe', payload: {}, source: 'manual', urgency: 0.5,
  }));
  ok(!lateRawIngest.ok && lateRawIngest.error?.code === 'TOOL_DISPOSED', '卸载后 raw 服务变更 → 同步 TOOL_DISPOSED');
  const lateBridge = await capture(bridgeRef.execute({ query_type: 'overview' }));
  ok(!lateBridge.ok && ['DISPOSED', 'TOOL_DISPOSED'].includes(lateBridge.error?.code), '卸载后迟到桥接 → 上下文管理器 DISPOSED');
  const auditAfterDispose = fs.existsSync(auditFile) ? fs.readFileSync(auditFile, 'utf8') : '';
  ok(auditAfterDispose === auditBeforeDispose, '卸载后的迟到尝试不再写入审计（无副作用）');

  // BEGIN EXECUTION-CONTEXT-CARDINALITY-LIFECYCLE (independent appended section)
  section('⑧ [execution-context-cardinality] 登记表清理、过期语义与派生回归');
  {
    const { ExecutionContextManager, getExecutionContext } = await import(
      pathToFileURL(path.join(repoRoot, 'src/runtime/execution-context.ts')).href
    );
    const issue = (manager, options = {}) => manager.issue({
      scope: 'system',
      principal: { kind: 'host-session', id: 'cardinality-session' },
      audience: 'cardinality-test',
      purpose: 'registry-lifecycle',
      ...options,
    });
    const strongCount = (manager) => manager.recordsById.size;

    const revokedManager = new ExecutionContextManager({ now: () => 100 });
    const revokedHandles = Array.from({ length: 1000 }, () => issue(revokedManager));
    ok(strongCount(revokedManager) === 1000, '1000 个活跃句柄全部登记在强引用索引');
    ok(revokedHandles.every((handle, index) => index % 2 === 0
      ? revokedManager.revoke(handle, `revoke-${index}`)
      : revokedManager.revokeById(handle.context.contextId, `revoke-${index}`)), 'revoke/revokeById 均成功撤销 1000 个句柄');
    ok(strongCount(revokedManager) === 0, '撤销后强引用索引立即清空，不保留 1000 个记录');
    ok(revokedHandles.every((handle, index) => !revokedManager.revoke(handle)
      && !revokedManager.revokeById(handle.context.contextId)), '已撤销句柄按 id/句柄重复撤销均返回 false');
    ok(revokedHandles.every((handle) => deniedWith(captureSync(() => revokedManager.resolve(handle)), ['CONTEXT_REVOKED'])), '删除强引用记录后，在途句柄仍精确拒绝为 CONTEXT_REVOKED');
    const survivor = issue(revokedManager);
    ok(strongCount(revokedManager) === 1 && revokedManager.isActive(survivor), '永久上下文不受过期清扫影响');
    ok(revokedManager.revokeAll('bulk-revoke') === 1 && strongCount(revokedManager) === 0, 'revokeAll 只统计索引内未撤销记录并清空索引');
    ok(revokedManager.revokeAll('bulk-revoke') === 0, 'revokeAll 重复调用幂等');
    ok(revokedHandles.every((handle) => deniedWith(captureSync(() => revokedManager.resolve(handle)), ['CONTEXT_REVOKED'])), '批量撤销后旧句柄仍保持 CONTEXT_REVOKED');
    ok(revokedManager.dispose() === 0 && strongCount(revokedManager) === 0, '1000 个已撤销句柄在 dispose 后仍不重新进入强引用索引');

    const disposalManager = new ExecutionContextManager({ now: () => 200 });
    const disposedRevoked = issue(disposalManager);
    const disposedActive = Array.from({ length: 3 }, () => issue(disposalManager));
    ok(disposalManager.revoke(disposedRevoked) && strongCount(disposalManager) === 3, '销毁前单独撤销不增加批量销毁计数');
    ok(disposalManager.dispose() === 3 && strongCount(disposalManager) === 0, 'dispose 撤销剩余记录并清空强引用索引');
    ok(disposalManager.dispose() === 0 && strongCount(disposalManager) === 0, '重复 dispose 返回 0 且索引保持为空');
    ok(disposedActive.every((handle) => deniedWith(captureSync(() => disposalManager.resolve(handle)), ['DISPOSED'])), '销毁后所有在途句柄精确拒绝为 DISPOSED');
    ok(deniedWith(captureSync(() => disposalManager.resolve(disposedRevoked)), ['DISPOSED']), '销毁状态优先于既有撤销状态');

    let now = 1_000;
    const expiryManager = new ExecutionContextManager({ now: () => now });
    const expiresOnIssue = issue(expiryManager, { expiresAt: 1_100 });
    const permanent = issue(expiryManager);
    now = 1_100;
    const issuedAfterExpiry = issue(expiryManager, { expiresAt: 1_101 });
    ok(strongCount(expiryManager) === 2 && !expiryManager.recordsById.has(expiresOnIssue.context.contextId), 'issue 时清扫全部已过期记录但保留永久/新记录');
    ok(deniedWith(captureSync(() => expiryManager.resolve(expiresOnIssue)), ['CONTEXT_EXPIRED']), 'issue 清扫后旧句柄仍精确拒绝为 CONTEXT_EXPIRED');
    ok(!expiryManager.revokeById(expiresOnIssue.context.contextId), '已过期记录不能经 id 再次撤销');

    const expiresOnResolve = issue(expiryManager, { expiresAt: 1_200 });
    now = 1_200;
    ok(expiryManager.isActive(permanent) && !expiryManager.recordsById.has(expiresOnResolve.context.contextId), 'resolve 时清扫其他已过期记录');
    ok(deniedWith(captureSync(() => expiryManager.resolve(expiresOnResolve)), ['CONTEXT_EXPIRED']), 'resolve 清扫后旧句柄仍精确拒绝为 CONTEXT_EXPIRED');
    ok(!expiryManager.isActive(expiresOnResolve) && !expiryManager.isActive(issuedAfterExpiry), 'isActive 复用 resolve 的过期拒绝语义');
    ok(expiryManager.isActive(permanent), '无 expiresAt 的永久上下文保持活跃');

    const revokedExpired = issue(expiryManager, { expiresAt: 1_300 });
    now = 1_299;
    ok(expiryManager.revoke(revokedExpired, 'revoked-before-expiry'), '过期前撤销成功');
    now = 1_300;
    const revokedExpiryOutcome = captureSync(() => expiryManager.resolve(revokedExpired));
    ok(deniedWith(revokedExpiryOutcome, ['CONTEXT_REVOKED']) && revokedExpiryOutcome.error?.details?.reason === 'revoked-before-expiry', '已撤销上下文即使随后过期仍保持 CONTEXT_REVOKED 与原拒因');

    const skewManager = new ExecutionContextManager({ now: () => now, clockSkewMs: 50 });
    const skewHandle = issue(skewManager, { expiresAt: now + 50 });
    ok(skewManager.isActive(skewHandle) === false && strongCount(skewManager) === 0, '过期清扫与 resolve 一致使用 clockSkewMs 边界');

    now = 2_000;
    const asyncManager = new ExecutionContextManager({ now: () => now });
    const shortLived = issue(asyncManager, { expiresAt: 2_010 });
    const longLived = issue(asyncManager);
    const inFlightOutcome = await capture(asyncManager.run(shortLived, async () => {
      await Promise.resolve();
      now = 2_010;
      ok(getExecutionContext() === shortLived, '跨 await 的 ALS 仍保留原句柄身份');
      ok(deniedWith(captureSync(() => asyncManager.resolve(shortLived)), ['CONTEXT_EXPIRED']), '跨 await 后重新 resolve 拒绝已过期句柄，不沿用调用前授权');
      ok(!asyncManager.isActive(shortLived), '在途过期上下文不会经 isActive 被重新接受');
      ok(asyncManager.isActive(longLived), '同一在途任务中的独立永久上下文仍可正常解析');
      issue(asyncManager);
      ok(strongCount(asyncManager) === 2 && !asyncManager.recordsById.has(shortLived.context.contextId), '在途任务签发新上下文同样清扫过期强引用');
    }));
    ok(inFlightOutcome.ok, '异步上下文回归操作本身完成且 fail-closed');

    now = 3_000;
    const deriveManager = new ExecutionContextManager({ now: () => now });
    const parent = deriveManager.issue({
      scope: 'tenant',
      principal: { kind: 'agent', id: 'parent-agent' },
      tenantId: 'tenant-a',
      capabilities: ['read', 'write'],
      budget: { tokens: 10, cost: 2, wallClockMs: 100 },
      expiresAt: 4_000,
      audience: 'derive-audience',
      purpose: 'derive-purpose',
      traceId: 'derive-trace',
      metadata: { nested: { retained: true }, owner: 'parent' },
    });
    const inherited = deriveManager.deriveChild(parent);
    ok(inherited.context.metadata === undefined && stable(inherited.context.principal) === stable(parent.context.principal), '派生默认行为不改变主体且不隐式继承 metadata');
    ok(stable(inherited.context.capabilities) === stable(['read', 'write'])
      && stable(inherited.context.budget) === stable(parent.context.budget)
      && inherited.context.expiresAt === parent.context.expiresAt, '默认派生保持能力、预算与过期时间');
    ok(inherited.context.causationId === parent.context.contextId
      && inherited.context.parentContextId === parent.context.contextId
      && inherited.context.traceId === parent.context.traceId, '派生溯源链与 trace 行为保持不变');
    const metadata = { z: { value: 1 }, a: 'first' };
    const narrowed = deriveManager.deriveChild(parent, {
      principal: { kind: 'model', id: 'child-model' },
      capabilities: ['write', 'extra', 'read', 'read'],
      budget: { tokens: 5, cost: 3, wallClockMs: 50 },
      expiresAt: 3_500,
      attemptId: 'attempt-1',
      metadata,
    });
    metadata.z.value = 99;
    metadata.a = 'mutated';
    ok(narrowed.context.tenantId === 'tenant-a' && narrowed.context.principal.kind === 'model', '派生保持租户并允许收窄主体');
    ok(stable(narrowed.context.capabilities) === stable(['read', 'write']), '派生能力仍为去重排序后的父能力交集');
    ok(stable(narrowed.context.budget) === stable({ tokens: 5, cost: 2, wallClockMs: 50 }), '派生预算仍逐项取小');
    ok(narrowed.context.expiresAt === 3_500 && narrowed.context.attemptId === 'attempt-1', '派生过期时间仍取更早值并保留 attemptId');
    ok(stable(narrowed.context.metadata) === stable({ a: 'first', z: { value: 1 } })
      && Object.isFrozen(narrowed.context.metadata?.z), '显式派生 metadata 仍复制、排序、冻结且不受调用方修改影响');
    ok(stable(parent.context.metadata) === stable({ nested: { retained: true }, owner: 'parent' }), '派生未修改父上下文 metadata');
  }
  // END EXECUTION-CONTEXT-CARDINALITY-LIFECYCLE

  section('⑨ [gateway-json-boundary] 不可信 JSON 边界拒绝原型污染与访问器');
  {
    const boundaryContexts = new ExecutionContextManager({ now: () => 1_000 });
    const boundaryHandle = boundaryContexts.issue({
      scope: 'system',
      principal: { kind: 'host-session', id: 'json-boundary-verifier' },
      capabilities: ['tool:invoke:json-boundary'],
      budget: { tokens: 10, cost: 1, wallClockMs: 1_000 },
      audience: 'json-boundary-test',
      purpose: 'verify-json-boundary',
    });
    const boundaryAudit = new InMemoryRedactedAuditSink();
    const boundaryGateway = new InvocationGateway({
      contexts: boundaryContexts,
      policy: new ManifestPolicyEngine(),
      budget: { reserve: () => ({ id: 'boundary-budget', settle: () => undefined }) },
      audit: boundaryAudit,
      now: () => 1_000,
    });
    const boundaryManifest = createEffectManifest('json-boundary', { effect: 'write' });
    let boundaryCalls = 0;
    const invokeBoundary = (args) => capture(boundaryGateway.invoke({
      tool: 'json-boundary',
      args,
      manifest: boundaryManifest,
      generation: 1,
      context: boundaryHandle,
    }, () => {
      boundaryCalls += 1;
      return { ok: true };
    }));

    const prototypeArgs = JSON.parse('{"__proto__":{"boundaryPolluted":true}}');
    const prototypeOutcome = await invokeBoundary(prototypeArgs);
    ok(deniedWith(prototypeOutcome, ['SCHEMA_INVALID']) && boundaryCalls === 0,
      '顶层 __proto__ 在 handler 前拒绝且不污染参数原型');

    const nestedPrototypeArgs = JSON.parse('{"nested":{"constructor":{"prototype":{"boundaryPolluted":true}}}}');
    const nestedPrototypeOutcome = await invokeBoundary(nestedPrototypeArgs);
    ok(deniedWith(nestedPrototypeOutcome, ['SCHEMA_INVALID']) && boundaryCalls === 0,
      '嵌套 constructor/prototype 链在 handler 前拒绝');

    let getterCalls = 0;
    const accessorArgs = {};
    Object.defineProperty(accessorArgs, 'value', { enumerable: true, get: () => { getterCalls += 1; return 'getter-value'; } });
    const accessorOutcome = await invokeBoundary(accessorArgs);
    ok(deniedWith(accessorOutcome, ['SCHEMA_INVALID']) && getterCalls === 0 && boundaryCalls === 0,
      '对象访问器不被调用并在 handler 前拒绝');

    const sparseArgs = { items: ['first', 'second'] };
    delete sparseArgs.items[0];
    const sparseOutcome = await invokeBoundary(sparseArgs);
    ok(deniedWith(sparseOutcome, ['SCHEMA_INVALID']) && boundaryCalls === 0,
      '稀疏数组在 handler 前拒绝');

    const symbolArgs = { valid: true };
    symbolArgs[Symbol('hidden')] = 'symbol-value';
    const symbolOutcome = await invokeBoundary(symbolArgs);
    ok(deniedWith(symbolOutcome, ['SCHEMA_INVALID']) && boundaryCalls === 0,
      '符号键在 handler 前拒绝');

    const hiddenArgs = {};
    Object.defineProperty(hiddenArgs, 'hidden', { enumerable: false, value: true });
    const hiddenOutcome = await invokeBoundary(hiddenArgs);
    ok(deniedWith(hiddenOutcome, ['SCHEMA_INVALID']) && boundaryCalls === 0,
      '不可枚举属性在 handler 前拒绝');
  }
} catch (error) {
  failed += 1;
  console.error(`  ✗ 未捕获异常：${error?.name ?? 'Error'}: ${error?.message ?? String(error)}`);
} finally {
  try {
    if (ctx) await ctx.fiber.dispose();
  } catch {
    /* 已卸载 */
  }
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(`\n结果：PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exitCode = 1;
