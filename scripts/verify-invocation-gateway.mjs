/**
 * verify-invocation-gateway.mjs — WP-01 可信执行上下文与唯一调用网关验收
 *
 * 真实 Cordis apply（非隔离代理对象）：宿主侧提供最小 ctx.tools 注册表，
 * 由官方 Tool 桥接链路取得可信上下文；逐项验证：
 *   ① 公开 ABI：1221 个根导出名、默认插件元数据、schedulerTools 方法形状。
 *   ② 缺失上下文：registry.invoke / get().handler / scheduler.submitTask /
 *      register / unregister 全部 fail-closed，且 submitTask 不触碰 Sentinel。
 *   ③ 官方桥接合法路径：真实输出、并发隔离、await 前后重新校验、
 *      调用方事后改参不影响已冻结请求。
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
  ok(exportNames.length === 1221, `根运行时导出名保持 1221（实测 ${exportNames.length}）`);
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
  ok(toolNames.length === 18, `默认剖面注册 18 个 Tool（实测 ${toolNames.length}）`);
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
  ok(tools.list().length === 18, '被拒注册/注销未改变注册表规模');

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

  const concurrency = 12;
  const concurrent = await Promise.all(
    Array.from({ length: concurrency }, () => capture(bridgeOverview.execute({ query_type: 'overview' }))),
  );
  ok(concurrent.every((entry) => entry.ok), `${concurrency} 路并发桥接调用全部成功（ALS 隔离）`);
  ok(concurrent.every((entry) => entry.ok && entry.value?.globalStats !== undefined), '并发调用各自返回独立合法输出');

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