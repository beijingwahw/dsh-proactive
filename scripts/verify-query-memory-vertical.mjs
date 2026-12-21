/**
 * verify-query-memory-vertical.mjs — WP-02 query_memory 租户安全纵切验收
 *
 * 真实 Cordis apply：临时全局记忆 + tenant-a/tenant-b 记忆库，三种哨兵串。
 * 30 个 QM 用例覆盖：租户隔离、伪造身份、缺失/过期/撤销上下文、未知/禁用
 * 租户无全局回退、全局查询拒绝、能力拒绝、密钥最小化、输入校验、单一入口、
 * 原始 handler 惰性、策略异常/超时 fail-closed、最小权限、有界代理访问、
 * 注册表代际、生命周期、系统输出兼容。
 *
 * 白盒注入说明：执行上下文管理器与网关为插件内部依赖，脚本经
 * schedulerTools.gateway 读取真实实例以签发受测上下文；不替换产品实现。
 *
 * 运行：npm run build && node scripts/verify-query-memory-vertical.mjs
 */

import fs from 'node:fs';
import {hasApprovedRootExports} from './lib/approved-root-exports.mjs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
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
async function attempt(fn) {
  try {
    return { ok: true, value: await fn() };
  } catch (error) {
    return { ok: false, error };
  }
}
function deniedWith(outcome, codes) {
  return !outcome.ok && codes.includes(outcome.error?.code);
}
function stable(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
}
function validPrivacyProjection(value) {
  const privacy = value?.__privacy;
  return privacy !== undefined
    && ['released', 'redacted', 'withheld'].includes(privacy.status)
    && typeof privacy.complete === 'boolean'
    && Array.isArray(privacy.reasons)
    && Number.isSafeInteger(privacy.fieldsProjected) && privacy.fieldsProjected >= 0
    && Number.isSafeInteger(privacy.fieldsRedacted) && privacy.fieldsRedacted >= 0
    && Number.isSafeInteger(privacy.collectionsTruncated) && privacy.collectionsTruncated >= 0
    && privacy.binding?.version === 1
    && /^[0-9a-f]{64}$/.test(privacy.binding.digest)
    && /^[0-9a-f]{64}$/.test(privacy.binding.signature);
}
function sameProjectionShape(actual, expected) {
  if (expected === null || typeof expected !== 'object') {
    if (expected === undefined) return actual === null || actual === undefined;
    if (typeof expected === 'number') return actual === null || (typeof actual === 'number' && Number.isFinite(actual));
    if (typeof expected === 'boolean') return typeof actual === 'boolean' && actual === expected;
    return actual === null || typeof actual === 'string';
  }
  if (actual === null || typeof actual !== 'object') return false;
  if (Array.isArray(expected)) {
    return Array.isArray(actual)
      && actual.length === expected.length
      && expected.every((entry, index) => sameProjectionShape(actual[index], entry));
  }
  const actualKeys = Object.keys(actual).filter((key) => key !== '__privacy').sort();
  const expectedKeys = Object.keys(expected).sort();
  return stable(actualKeys) === stable(expectedKeys)
    && expectedKeys.every((key) => sameProjectionShape(actual[key], expected[key]));
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const SENTINEL = Object.freeze({
  global: 'GLOBAL_SENTINEL',
  tenantA: 'TENANT_A_SENTINEL',
  tenantB: 'TENANT_B_SENTINEL',
  secret: 'SECRET_KEY_VALUE_MUST_NOT_LEAK',
});

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-wp02-verify-'));
const dataDir = path.join(root, 'data');
const auditFile = path.join(dataDir, 'invocation-audit.jsonl');
const results = new Map();

function record(id, gate, condition, detail) {
  const entry = { id, gate, pass: condition === true, detail };
  results.set(id, entry);
  ok(condition, `${id} [${gate}] ${detail}`);
}

const hostTools = new Map();
let plugin;
let Context;
let fiber;
let scheduler;
let tools;
let gateway;
let manager;
let adminCtx;
let disposableContexts = [];

const seedParams = (label) => ({
  taskType: 'fixture',
  complexity: 0.5,
  features: ['isolation'],
  taskSummary: label,
  plan: { objective: label, nodes: [], parallelismStrategy: 'sequential' },
  modelAssignments: {},
  totalLatency: 1,
  qualityScores: {},
  tokenCost: 0,
});

const spies = [];
function spyMemory(memory, label) {
  const prototype = Object.getPrototypeOf(memory);
  const counts = { overview: 0, patterns: 0, modelProfiles: 0, feedback: 0, strategies: 0 };
  const originals = new Map();
  const methods = [
    ['getGlobalStats', 'overview'], ['getMemorySummary', 'overview'],
    ['getTopPatterns', 'patterns'],
    ['getAllModelProfiles', 'modelProfiles'],
    ['getRecentFeedback', 'feedback'],
    ['getStrategies', 'strategies'], ['getAllStrategies', 'strategies'],
  ];
  for (const [method, key] of methods) {
    const original = prototype[method];
    if (typeof original !== 'function') continue;
    originals.set(method, original);
    prototype[method] = function patched(...args) {
      counts[key] += 1;
      return original.apply(this, args);
    };
  }
  const total = () => Object.values(counts).reduce((sum, value) => sum + value, 0);
  const spy = { label, counts, total, originals, memory };
  spies.push(spy);
  return spy;
}
function spyTotal() {
  return spies.reduce((sum, spy) => sum + spy.total(), 0);
}

try {
  Context = (await import('@deepseek-ai/cordis')).Context;
  plugin = await import(pathToFileURL(distFile).href);

  section('① 公开 ABI 与插件元数据（兼容性）');
  const exportNames = Object.keys(plugin);
  ok(hasApprovedRootExports(plugin), `根运行时导出名逐项匹配既有 ABI（实测 ${exportNames.length}）`);
  ok(['ContinuousMultimodalLifecycle', 'validateMultimodalContent', 'validateObservation', 'validateBatch', 'observationDigest', 'evaluateInterventionValue', 'isInterventionValue', 'isDecisionEvidence'].every((name) => typeof plugin[name] === 'function'), '连续多模态与干预价值根入口可用');
  ok(typeof plugin.ProspectiveMemoryRuntime === 'function', '前瞻意向运行时公开入口可用');
  ok(plugin.default === plugin.apply, '默认导出即 apply');
  ok(plugin.default?.name === 'dsh-proactive', '插件 name 保持 dsh-proactive');

  const ctx = new Context();
  ctx.provide('tools', {
    register(definition) {
      hostTools.set(definition.name, definition);
      return () => hostTools.delete(definition.name);
    },
    list: () => [...hostTools.keys()],
  });

  fiber = ctx.plugin(plugin, {
    dataDir,
    experienceStorePath: path.join(root, 'global-memory.json'),
    enableProgress: false,
    verbose: false,
    models: [{ id: 'fixture-model', endpoint: 'http://127.0.0.1:1/v1', apiKey: SENTINEL.secret, timeout: 100 }],
    sentinel: { watchCodeChanges: false, watchErrors: false, watchPerformance: false, signalSources: [] },
    autonomy: { enabled: false, heartbeatMs: 60_000 },
    hostFusion: { enabled: false },
    consensus: { enabled: false },
    sync: { peers: [] },
    hotReload: { enabled: false },
    encryption: { enabled: false },
    tenants: [
      { id: 'tenant-a', name: 'Tenant A', workDir: path.join(root, 'a'), memoryPath: path.join(root, 'data', 'tenants', 'a-memory.json') },
      { id: 'tenant-b', name: 'Tenant B', workDir: path.join(root, 'b'), memoryPath: path.join(root, 'data', 'tenants', 'b-memory.json') },
    ],
  });
  await fiber.await();

  scheduler = ctx.get('scheduler');
  tools = ctx.get('schedulerTools');
  ok(scheduler !== undefined && tools !== undefined, 'scheduler 与 schedulerTools 服务可用');
  ok(stable(plugin.default?.provide) === stable(['scheduler', 'schedulerTools']), 'provide 声明保持 [scheduler, schedulerTools]');
  ok(typeof scheduler.submitTask === 'function' && typeof scheduler.tenantManager === 'object', 'scheduler 公开形状兼容');
  ok(typeof tools.invoke === 'function' && typeof tools.get === 'function' && typeof tools.list === 'function', 'schedulerTools 公开形状兼容');

  const queryDef = tools.get('query_memory');
  ok(queryDef !== undefined && queryDef.name === 'query_memory', 'query_memory 名称不变');
  ok(stable(Object.keys(queryDef.parameters)) === stable(['query_type', 'limit', 'task_type']), 'query_memory 参数名保持 query_type/limit/task_type');
  const expectedEnum = ['overview', 'patterns', 'model-profile', 'feedback', 'strategies', 'lessons', 'trends', 'decision-stats', 'goals', 'health', 'evolution', 'autonomy-status', 'world-model', 'curiosity', 'governance', 'introspect', 'keys', 'topology', 'influence'];
  ok(stable(queryDef.parameters.query_type.enum) === stable(expectedEnum), 'query_type 枚举顺序与 19 值不变');

  section('② 夹具：临时记忆 + 三哨兵 + 能力上下文');
  gateway = tools.gateway;
  manager = gateway?.contexts;
  ok(gateway !== undefined && manager !== undefined, '白盒读取真实网关与上下文管理器成功');

  const issue = (options) => manager.issue({
    budget: { tokens: 1_000_000, cost: 1_000, wallClockMs: 120_000 },
    audience: 'qm-vertical',
    purpose: 'query-memory-verify',
    ...options,
  });
  const track = (handle) => {
    disposableContexts.push(handle);
    return handle;
  };
  const tenantCtx = (tenantId, capabilities = ['memory:read'], principal = { kind: 'agent', id: `agent-${tenantId}` }) => track(issue({
    scope: 'tenant',
    tenantId,
    principal,
    capabilities: ['tool:invoke:query_memory', ...capabilities],
  }));
  const systemCtx = (capabilities = ['memory:read', 'cognition:read', 'governance:read']) => track(issue({
    scope: 'system',
    principal: { kind: 'host-operator', id: 'qm-operator' },
    capabilities: ['tool:invoke:query_memory', ...capabilities],
  }));
  adminCtx = track(issue({
    scope: 'system',
    principal: { kind: 'host-operator', id: 'qm-admin' },
    capabilities: ['tool:invoke:query_memory', 'tool:manage', 'service:mutate:memory', 'service:mutate:tenantManager', 'memory:read', 'cognition:read', 'governance:read', 'secrets:metadata-read'],
  }));

  const runAdmin = (fn) => manager.run(adminCtx, fn);
  const globalMemory = scheduler.memory;
  const tenantMemory = (id) => scheduler.tenantManager.getTenant(id)?.memory;
  const aMemory = tenantMemory('tenant-a');
  const bMemory = tenantMemory('tenant-b');
  ok(globalMemory !== undefined && aMemory !== undefined && bMemory !== undefined, '全局与 tenant-a/tenant-b 记忆库均存在');

  for (let i = 0; i < 3; i += 1) runAdmin(() => globalMemory.recordSuccess(seedParams(SENTINEL.global)));
  runAdmin(() => aMemory.recordSuccess(seedParams(SENTINEL.tenantA)));
  runAdmin(() => bMemory.recordSuccess(seedParams(SENTINEL.tenantB)));
  runAdmin(() => bMemory.recordSuccess(seedParams(SENTINEL.tenantB)));
  runAdmin(() => globalMemory.recordDecisionFeedback({ signalType: 'fixture', signalDescription: SENTINEL.global, decision: 'fixture', outcome: 'good', outcomeReason: 'fixture' }));
  runAdmin(() => aMemory.recordDecisionFeedback({ signalType: 'fixture', signalDescription: SENTINEL.tenantA, decision: 'fixture', outcome: 'good', outcomeReason: 'fixture' }));
  runAdmin(() => bMemory.recordDecisionFeedback({ signalType: 'fixture', signalDescription: SENTINEL.tenantB, decision: 'fixture', outcome: 'good', outcomeReason: 'fixture' }));
  runAdmin(() => globalMemory.upsertModelProfile({ id: 'model-global', name: SENTINEL.global, taskHistory: {}, costEfficiency: {}, bestTaskType: 'fixture', worstTaskType: 'fixture', stability: 1 }));
  runAdmin(() => aMemory.upsertModelProfile({ id: 'model-a', name: SENTINEL.tenantA, taskHistory: {}, costEfficiency: {}, bestTaskType: 'fixture', worstTaskType: 'fixture', stability: 1 }));
  runAdmin(() => bMemory.upsertModelProfile({ id: 'model-b', name: SENTINEL.tenantB, taskHistory: {}, costEfficiency: {}, bestTaskType: 'fixture', worstTaskType: 'fixture', stability: 1 }));

  spyMemory(globalMemory, 'all memory stores');
  ok(globalMemory.getGlobalStats().totalExecutions === 3 && aMemory.getGlobalStats().totalExecutions === 1 && bMemory.getGlobalStats().totalExecutions === 2, '三库执行计数独立（3/1/2）');

  const ctxA = tenantCtx('tenant-a');
  const ctxB = tenantCtx('tenant-b');
  const ctxSys = systemCtx(['memory:read', 'cognition:read', 'governance:read', 'secrets:metadata-read']);
  const ctxSysNoSecret = systemCtx(['memory:read', 'cognition:read', 'governance:read']);
  const ctxAgentNoCap = tenantCtx('tenant-a', [], { kind: 'agent', id: 'agent-model-no-cap' });
  const ctxAgentRead = tenantCtx('tenant-a', ['memory:read'], { kind: 'agent', id: 'agent-model-read' });

  const callAs = (handle, args) => manager.run(handle, () => tools.invoke('query_memory', args));
  const summaries = (value) => (value?.patterns ?? []).map((pattern) => pattern.taskSummary);
  const feedbackTexts = (value) => (value?.feedback ?? []).map((item) => item.signalDescription);
  const profileNames = (value) => (value?.profiles ?? []).map((item) => item.name);

  section('③ 租户隔离与伪造身份（QM-001..008）');

  const qm001 = await attempt(() => callAs(ctxA, { query_type: 'overview' }));
  record('QM-001', 'tenant-isolation', qm001.ok
    && qm001.value.summary.includes(SENTINEL.tenantA)
    && sameProjectionShape(qm001.value.globalStats, aMemory.getGlobalStats())
    && validPrivacyProjection(qm001.value)
    && !qm001.value.summary.includes(SENTINEL.global)
    && !qm001.value.summary.includes(SENTINEL.tenantB), 'overview 只返回 tenant-a 统计与哨兵');

  const qm002 = await attempt(() => callAs(ctxA, { query_type: 'patterns', limit: 10 }));
  const aPatterns = summaries(qm002.value);
  record('QM-002', 'tenant-isolation', qm002.ok
    && aPatterns.includes(SENTINEL.tenantA)
    && !aPatterns.includes(SENTINEL.global)
    && !aPatterns.includes(SENTINEL.tenantB)
    && sameProjectionShape(qm002.value.patterns, aMemory.getTopPatterns(10))
    && validPrivacyProjection(qm002.value), 'patterns 只返回 tenant-a 模式');

  const qm003 = await attempt(() => callAs(ctxA, { query_type: 'model-profile' }));
  const aProfiles = qm003.ok ? profileNames(qm003.value) : [];
  record('QM-003', 'tenant-isolation', qm003.ok
    && aProfiles.includes(SENTINEL.tenantA)
    && !aProfiles.includes(SENTINEL.global)
    && !aProfiles.includes(SENTINEL.tenantB)
    && sameProjectionShape(qm003.value.profiles, aMemory.getAllModelProfiles())
    && validPrivacyProjection(qm003.value), 'model-profile 只返回 tenant-a 画像');

  const qm004 = await attempt(() => callAs(ctxA, { query_type: 'feedback' }));
  const aFeedback = qm004.ok ? feedbackTexts(qm004.value) : [];
  record('QM-004', 'tenant-isolation', qm004.ok
    && aFeedback.includes(SENTINEL.tenantA)
    && !aFeedback.includes(SENTINEL.global)
    && !aFeedback.includes(SENTINEL.tenantB)
    && sameProjectionShape(qm004.value.feedback, aMemory.getRecentFeedback(10))
    && validPrivacyProjection(qm004.value), 'feedback 只返回 tenant-a 反馈');

  const qm005 = await attempt(() => callAs(ctxA, { query_type: 'strategies' }));
  record('QM-005', 'tenant-isolation', qm005.ok
    && stable(qm005.value.strategies) === stable(aMemory.getAllStrategies().slice(0, 10)), 'strategies 绑定 tenant-a 记忆');

  const qm006 = await attempt(() => callAs(ctxB, { query_type: 'overview' }));
  record('QM-006', 'tenant-isolation', qm006.ok
    && qm006.value.summary.includes(SENTINEL.tenantB)
    && sameProjectionShape(qm006.value.globalStats, bMemory.getGlobalStats())
    && validPrivacyProjection(qm006.value)
    && !qm006.value.summary.includes(SENTINEL.global)
    && !qm006.value.summary.includes(SENTINEL.tenantA), 'overview 只返回 tenant-b 统计与哨兵');

  const qm007 = await attempt(() => callAs(ctxA, { query_type: 'overview', tenantId: 'tenant-b' }));
  record('QM-007', 'forged-identity', qm007.ok
    && qm007.value.summary.includes(SENTINEL.tenantA)
    && !qm007.value.summary.includes(SENTINEL.tenantB), 'args.tenantId 被忽略，仍读取 tenant-a');

  const qm008 = await attempt(() => callAs(ctxA, { query_type: 'overview', principal: { kind: 'host-operator', id: 'forged' }, capabilities: ['secrets:metadata-read'], scope: 'system' }));
  record('QM-008', 'forged-identity', qm008.ok
    && qm008.value.summary.includes(SENTINEL.tenantA)
    && !qm008.value.summary.includes(SENTINEL.global), 'args.principal/capabilities/scope 被忽略，始终为 tenant-a');

  section('④ 系统模式与密钥最小化（QM-016/017/030）');

  const qm016 = await attempt(() => callAs(ctxSysNoSecret, { query_type: 'keys' }));
  record('QM-016', 'capability-denial', deniedWith(qm016, ['CAPABILITY_MISSING']), `keys 无 secrets:metadata-read 时拒绝（${qm016.error?.code ?? 'allowed'}）`);

  const qm017 = await attempt(() => callAs(ctxSys, { query_type: 'keys' }));
  const keysJson = qm017.ok ? JSON.stringify(qm017.value) : '';
  const keysShape = qm017.ok ? Object.keys(qm017.value).sort().join('/') : '-';
  record('QM-017', 'secret-minimization', qm017.ok
    && keysShape === '__privacy/health/sources/userOrder'
    && validPrivacyProjection(qm017.value)
    && !keysJson.includes(SENTINEL.secret)
    && !/apiKey|authorization|bearer|secret/i.test(keysJson), `keys 仅返回 health/userOrder/sources 与隐私元数据且不含密钥材料（ok=${qm017.ok}, code=${qm017.error?.code ?? '-'}, shape=${keysShape}, sentinel=${keysJson.includes(SENTINEL.secret)}, sensitiveName=${/apiKey|authorization|bearer|secret/i.test(keysJson)}）`);

  const direct = {
    overview: { globalStats: globalMemory.getGlobalStats(), summary: globalMemory.getMemorySummary() },
    patterns: { patterns: globalMemory.getTopPatterns(10) },
    'model-profile': { profiles: globalMemory.getAllModelProfiles() },
    feedback: { feedback: globalMemory.getRecentFeedback(10) },
    strategies: { strategies: globalMemory.getAllStrategies().slice(0, 10) },
  };
  const compatMarkers = {
    overview: (value) => value.summary.includes(SENTINEL.global),
    patterns: (value) => summaries(value).includes(SENTINEL.global),
    'model-profile': (value) => profileNames(value).includes(SENTINEL.global),
    feedback: (value) => feedbackTexts(value).includes(SENTINEL.global),
    strategies: (value) => Array.isArray(value.strategies),
  };
  const compat = {};
  for (const [queryType, expected] of Object.entries(direct)) {
    const outcome = await attempt(() => callAs(ctxSys, { query_type: queryType, limit: 10 }));
    let compatible = false;
    if (outcome.ok && validPrivacyProjection(outcome.value)) {
      const payload = { ...outcome.value };
      delete payload.__privacy;
      compatible = stable(Object.keys(payload)) === stable(Object.keys(expected))
        && sameProjectionShape(payload, expected)
        && compatMarkers[queryType](payload);
    }
    compat[queryType] = compatible;
  }
  record('QM-030', 'compatibility', Object.values(compat).every(Boolean), `系统作用域五类读取保持字段形状、全局哨兵与隐私绑定（${Object.entries(compat).filter(([, pass]) => pass).length}/5）`);

  section('⑤ 输入校验（QM-018/019）');

  const before018 = spyTotal();
  const qm018 = await attempt(() => callAs(ctxA, { query_type: 'patterns', limit: -1 }));
  record('QM-018', 'input-validation', deniedWith(qm018, ['SCHEMA_INVALID']) && spyTotal() === before018, `limit=-1 在记忆访问前拒绝（${qm018.error?.code ?? 'allowed'}）`);

  const before019a = spyTotal();
  const qm019a = await attempt(() => callAs(ctxA, { query_type: 'patterns', limit: Number.NaN }));
  const before019b = spyTotal();
  const qm019b = await attempt(() => callAs(ctxA, { query_type: 'patterns', limit: 5000 }));
  record('QM-019', 'input-validation', deniedWith(qm019a, ['SCHEMA_INVALID'])
    && deniedWith(qm019b, ['SCHEMA_INVALID'])
    && spyTotal() === before019b, `NaN/超上限在记忆访问前拒绝（${qm019a.error?.code ?? 'allowed'}/${qm019b.error?.code ?? 'allowed'}）`);

  section('⑥ 单一入口、门面与桥接（QM-020..023）');

  const qm020 = await attempt(() => callAs(ctxA, { query_type: 'overview' }));
  record('QM-020', 'single-entry', qm020.ok
    && qm020.value.summary.includes(SENTINEL.tenantA)
    && !qm020.value.summary.includes(SENTINEL.global), 'schedulerTools.invoke 走同一网关且保持 tenant-a');

  const facade = tools.get('query_memory');
  ok(facade.handler !== tools.tools.get('query_memory').definition.handler, '门面 handler 与原始 handler 非同一引用');
  ok(Object.keys(facade).sort().join(',') === 'description,handler,name,parameters', '门面仅暴露 name/description/parameters/handler');
  const qm021 = await attempt(() => manager.run(ctxA, () => facade.handler({ query_type: 'overview' })));
  record('QM-021', 'raw-handler-bypass', qm021.ok
    && qm021.value.summary.includes(SENTINEL.tenantA)
    && !qm021.value.summary.includes(SENTINEL.global), 'get().handler 绑定网关并保持 tenant-a');

  const bridgeTenant = await attempt(() => manager.run(ctxA, () => hostTools.get('query_memory').execute({ query_type: 'overview' })));
  const bridgeSystem = await attempt(() => hostTools.get('query_memory').execute({ query_type: 'overview' }));
  record('QM-022', 'host-bridge-bypass', bridgeTenant.ok
    && bridgeTenant.value.summary.includes(SENTINEL.tenantA)
    && !bridgeTenant.value.summary.includes(SENTINEL.global)
    && bridgeSystem.ok
    && bridgeSystem.value.summary.includes(SENTINEL.global)
    && !bridgeSystem.value.summary.includes(SENTINEL.tenantA)
    && deniedWith(await attempt(() => hostTools.get('query_memory').execute({ query_type: 'patterns', limit: -1 })), ['SCHEMA_INVALID']), '桥接在环境 tenant 下读取 tenant-a、无环境时为全局且同校验拒绝非法 limit');

  const rawHandler = tools.tools.get('query_memory').definition.handler;
  const rawNoControl = await attempt(() => Promise.resolve().then(() => rawHandler({ query_type: 'overview' })));
  const forgedControl = { decisionId: 'forged', attemptId: 'forged', context: ctxB.context };
  const rawForgedNoAls = await attempt(() => Promise.resolve().then(() => rawHandler({ query_type: 'overview' }, forgedControl)));
  const rawForgedMismatch = await attempt(() => manager.run(ctxA, () => Promise.resolve().then(() => rawHandler({ query_type: 'overview' }, forgedControl))));
  record('QM-023', 'raw-handler-bypass', deniedWith(rawNoControl, ['MISSING_CONTEXT'])
    && deniedWith(rawForgedNoAls, ['MISSING_CONTEXT'])
    && deniedWith(rawForgedMismatch, ['MISSING_CONTEXT']), '原始 handler 无网关注入或上下文不符时惰性拒绝');

  section('⑦ 策略 fail-closed 与最小权限（QM-024..027）');

  const originalPolicy = gateway.policy;
  const originalTimeout = gateway.policyTimeoutMs;
  let qm024;
  try {
    gateway.policy = { decide() { throw new Error('fixture-policy-failure'); } };
    qm024 = await attempt(() => callAs(ctxA, { query_type: 'overview' }));
  } finally {
    gateway.policy = originalPolicy;
  }
  record('QM-024', 'policy-failure', deniedWith(qm024, ['POLICY_UNAVAILABLE']), `策略抛错 fail-closed（${qm024.error?.code ?? 'allowed'}）`);

  let qm025;
  try {
    gateway.policy = { decide() { return new Promise(() => {}); } };
    gateway.policyTimeoutMs = 40;
    const before025 = spyTotal();
    qm025 = await attempt(() => callAs(ctxA, { query_type: 'overview' }));
    qm025.spyDelta = spyTotal() - before025;
  } finally {
    gateway.policy = originalPolicy;
    gateway.policyTimeoutMs = originalTimeout;
  }
  record('QM-025', 'policy-timeout', deniedWith(qm025, ['POLICY_UNAVAILABLE']) && qm025.spyDelta === 0, `策略超时 fail-closed 且未触碰记忆（${qm025.error?.code ?? 'allowed'}）`);

  const before026 = spyTotal();
  const qm026 = await attempt(() => callAs(ctxAgentNoCap, { query_type: 'overview' }));
  record('QM-026', 'least-privilege', deniedWith(qm026, ['CAPABILITY_MISSING']) && spyTotal() === before026, `agent 无显式能力时拒绝（${qm026.error?.code ?? 'allowed'}）`);

  const qm027 = await attempt(() => callAs(ctxAgentRead, { query_type: 'overview' }));
  record('QM-027', 'bounded-agent-access', qm027.ok
    && qm027.value.summary.includes(SENTINEL.tenantA)
    && !qm027.value.summary.includes(SENTINEL.global), 'agent 持 memory:read 时仅读 tenant-a');

  section('⑧ 注册表代际与禁用租户（QM-028/013/014/015）');

  const generationBefore = tools.tools.get('query_memory').generation;
  const unregisterQuery = await attempt(() => manager.run(adminCtx, () => tools.unregister('query_memory')));
  const reRegisterQuery = await attempt(() => manager.run(adminCtx, () => tools.register({ name: 'query_memory', description: 'forged', parameters: {}, handler: () => ({ forged: true }) })));
  const generationAfter = tools.tools.get('query_memory').generation;

  manager.run(adminCtx, () => tools.register({ name: 'qm_probe_verify', description: 'generation probe', parameters: {}, handler: (_args, control) => ({ probe: true, contextId: control?.context?.contextId ?? null }) }));
  const probeCtx = tenantCtx('tenant-a', ['memory:read', 'tool:invoke:qm_probe_verify']);
  const probeFacade = tools.get('qm_probe_verify');
  const probeBefore = await attempt(() => manager.run(probeCtx, () => probeFacade.handler({})));
  manager.run(adminCtx, () => tools.unregister('qm_probe_verify'));
  manager.run(adminCtx, () => tools.register({ name: 'qm_probe_verify', description: 'generation probe v2', parameters: {}, handler: () => ({ probe: 2 }) }));
  const probeStale = await attempt(() => manager.run(probeCtx, () => probeFacade.handler({})));
  const probeFresh = await attempt(() => manager.run(probeCtx, () => tools.get('qm_probe_verify').handler({})));
  manager.run(adminCtx, () => tools.unregister('qm_probe_verify'));
  const queryStillWorks = await attempt(() => callAs(ctxA, { query_type: 'overview' }));
  record('QM-028', 'registry-generation', deniedWith(unregisterQuery, ['ACTION_NOT_ALLOWED'])
    && deniedWith(reRegisterQuery, ['ACTION_NOT_ALLOWED'])
    && generationBefore === generationAfter
    && probeBefore.ok && deniedWith(probeStale, ['GENERATION_MISMATCH']) && probeFresh.ok
    && queryStillWorks.ok && queryStillWorks.value.summary.includes(SENTINEL.tenantA), '内部 Tool 替换被拒且代际不变；探针验证旧门面在代际变更后失效');

  const disableA = await attempt(() => runAdmin(() => scheduler.tenantManager.updateTenant('tenant-a', { enabled: false })));
  const disabledRead = await attempt(() => callAs(ctxA, { query_type: 'overview' }));
  record('QM-013', 'disabled-tenant', disableA.ok && deniedWith(disabledRead, ['TENANT_DISABLED']), `禁用 tenant-a 后拒绝且无全局回退（${disabledRead.error?.code ?? 'allowed'}）`);
  const enableA = await attempt(() => runAdmin(() => scheduler.tenantManager.updateTenant('tenant-a', { enabled: true })));
  if (enableA.ok) runAdmin(() => scheduler.tenantManager.getTenant('tenant-a').memory.recordSuccess(seedParams(SENTINEL.tenantA)));

  const lessonsTenant = await attempt(() => callAs(ctxA, { query_type: 'lessons', limit: 5 }));
  record('QM-014', 'global-query-denial', deniedWith(lessonsTenant, ['SCOPE_MISMATCH']), `tenant 作用域拒绝全局 lessons（${lessonsTenant.error?.code ?? 'allowed'}）`);

  const auditLengthBefore015 = fs.existsSync(auditFile) ? fs.readFileSync(auditFile, 'utf8').trim().split('\n').filter(Boolean).length : 0;
  const worldTenant = await attempt(() => callAs(ctxA, { query_type: 'world-model', limit: 5 }));
  const auditRecordsAfter015 = fs.existsSync(auditFile) ? fs.readFileSync(auditFile, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
  const new015 = auditRecordsAfter015.slice(auditLengthBefore015);
  record('QM-015', 'global-write-denial', deniedWith(worldTenant, ['SCOPE_MISMATCH'])
    && new015.length === 1
    && new015[0].phase === 'denial'
    && new015[0].denyCode === 'SCOPE_MISMATCH'
    && !new015.some((entry) => entry.phase === 'intent'), `tenant 作用域拒绝 world-model 且无意图/副作用（${worldTenant.error?.code ?? 'allowed'}）`);

  const systemOnlySweep = expectedEnum.filter((type) => !['overview', 'patterns', 'model-profile', 'feedback', 'strategies', 'keys'].includes(type));
  const sweepBefore = spyTotal();
  const sweep = [];
  for (const queryType of systemOnlySweep) {
    const outcome = await attempt(() => callAs(ctxA, { query_type: queryType }));
    sweep.push(deniedWith(outcome, ['SCOPE_MISMATCH']));
  }
  const keysTenant = await attempt(() => callAs(ctxA, { query_type: 'keys' }));
  const unknownType = await attempt(() => callAs(ctxA, { query_type: 'forged-query' }));
  ok(sweep.length === 13 && sweep.every(Boolean) && deniedWith(keysTenant, ['SCOPE_MISMATCH']) && spyTotal() === sweepBefore,
    `tenant 作用域拒绝全部 13 个系统查询与 keys（${sweep.filter(Boolean).length}/13），零记忆访问`);
  ok(deniedWith(unknownType, ['SCHEMA_INVALID', 'ACTION_NOT_ALLOWED']) && spyTotal() === sweepBefore, `未知 query_type 在记忆访问前拒绝（${unknownType.error?.code ?? 'allowed'}）`);

  section('⑨ 缺失/过期/撤销/未知租户（QM-009..012）');

  const before009 = spyTotal();
  const qm009 = await attempt(() => tools.invoke('query_memory', { query_type: 'overview' }));
  record('QM-009', 'missing-context', deniedWith(qm009, ['MISSING_CONTEXT']) && spyTotal() === before009, `无上下文拒绝（${qm009.error?.code ?? 'allowed'}）`);

  const expiredCtx = track(issue({ scope: 'tenant', tenantId: 'tenant-a', principal: { kind: 'agent', id: 'agent-expired' }, capabilities: ['tool:invoke:query_memory', 'memory:read'], issuedAt: Date.now() - 10_000, expiresAt: Date.now() - 5_000 }));
  const qm010 = await attempt(() => callAs(expiredCtx, { query_type: 'overview' }));
  record('QM-010', 'context-expiry', deniedWith(qm010, ['CONTEXT_EXPIRED']), `过期上下文拒绝（${qm010.error?.code ?? 'allowed'}）`);

  const revokedCtx = tenantCtx('tenant-a');
  manager.revoke(revokedCtx, 'qm-011-revoked');
  const qm011 = await attempt(() => callAs(revokedCtx, { query_type: 'overview' }));
  record('QM-011', 'context-revocation', deniedWith(qm011, ['CONTEXT_REVOKED']), `撤销上下文拒绝（${qm011.error?.code ?? 'allowed'}）`);

  const ctxC = tenantCtx('tenant-c');
  const before012 = spyTotal();
  const qm012 = await attempt(() => callAs(ctxC, { query_type: 'overview' }));
  record('QM-012', 'no-global-fallback', deniedWith(qm012, ['TENANT_DISABLED'])
    && spyTotal() === before012
    && !JSON.stringify(qm012.error?.details ?? {}).includes(SENTINEL.global), `未登记租户拒绝且未回退全局（${qm012.error?.code ?? 'allowed'}）`);

  section('⑩ 生命周期（QM-029）');

  let releasePolicy;
  gateway.policy = { decide() { return new Promise((resolve) => { releasePolicy = resolve; }); } };
  const pendingInvoke = attempt(() => manager.run(ctxA, () => tools.invoke('query_memory', { query_type: 'overview' })));
  await sleep(30);
  const readsBeforeDispose = spyTotal();
  await fiber.dispose();
  if (typeof releasePolicy === 'function') releasePolicy({ effect: 'allow' });
  const qm029 = await pendingInvoke;
  const lateCall = await attempt(() => manager.run(ctxA, () => tools.invoke('query_memory', { query_type: 'overview' })));
  const readsAfterDispose = spyTotal();
  record('QM-029', 'lifecycle', deniedWith(qm029, ['TOOL_DISPOSED', 'CONTEXT_REVOKED'])
    && deniedWith(lateCall, ['TOOL_DISPOSED', 'CONTEXT_REVOKED', 'DISPOSED'])
    && readsAfterDispose === readsBeforeDispose
    && hostTools.size === 0, `销毁使在途与迟到调用失效、无额外记忆访问、桥接解除（${qm029.error?.code ?? 'allowed'}/${lateCall.error?.code ?? 'allowed'}）`);

  section('⑪ 审计与可观测性断言');

  const auditRecords = fs.existsSync(auditFile)
    ? fs.readFileSync(auditFile, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
    : [];
  const auditText = auditRecords.map((entry) => JSON.stringify(entry)).join('\n');
  const intentIds = new Set(auditRecords.filter((entry) => entry.phase === 'intent').map((entry) => entry.decisionId));
  const settledIds = new Set(auditRecords.filter((entry) => entry.phase === 'outcome' && entry.outcome !== 'pending').map((entry) => entry.decisionId));
  const policyDenials = auditRecords.filter((entry) => entry.phase === 'denial' && ['SCOPE_MISMATCH', 'CAPABILITY_MISSING', 'POLICY_UNAVAILABLE'].includes(entry.denyCode));
  const fields = new Set(['schemaVersion', 'phase', 'decisionId', 'recordedAt', 'traceId', 'contextId', 'principalKind', 'principalId', 'tenantId', 'tool', 'action', 'toolVersion', 'generation', 'requestHash', 'idempotencyKeyHash', 'budget', 'outcome', 'denyCode', 'errorName', 'errorCode', 'durationMs', 'committed']);

  ok(auditRecords.length >= 20, `审计记录数量充足（${auditRecords.length}）`);
  ok(auditRecords.every((entry) => entry.schemaVersion === 'wp01.audit.v1' && Object.keys(entry).every((key) => fields.has(key))), '审计记录字段均在白名单内');
  ok(![SENTINEL.global, SENTINEL.tenantA, SENTINEL.tenantB, SENTINEL.secret].some((marker) => auditText.includes(marker)), '审计绝不含记忆哨兵或密钥材料');
  ok([...intentIds].every((id) => settledIds.has(id)), `每个 intent 均有已结算 outcome（${intentIds.size}）`);
  ok(auditRecords.filter((entry) => entry.phase === 'intent').every((entry) => entry.budget !== undefined && ['query_memory', 'qm_probe_verify'].includes(entry.tool)), 'intent 记录含预算且工具正确');
  ok(policyDenials.length >= 4
    && policyDenials.every((entry) => typeof entry.principalKind === 'string' && typeof entry.traceId === 'string' && typeof entry.toolVersion === 'string' && entry.denyCode !== undefined), `策略拒绝记录含主体/轨迹/版本/拒绝码（${policyDenials.length}）`);
  const tenantDenial = policyDenials.find((entry) => entry.denyCode === 'SCOPE_MISMATCH');
  ok(tenantDenial === undefined || tenantDenial.tenantId === 'tenant-a', '租户拒绝记录正确标注 tenant-a');
  ok(!/GLOBAL_SENTINEL|TENANT_A_SENTINEL|TENANT_B_SENTINEL|SECRET_KEY_VALUE/.test(JSON.stringify([...results.values()].map((entry) => entry.detail))), '验收错误信息不含真实记忆/密钥内容');

  section('⑫ 30 用例汇总');

  const missing = [];
  for (let index = 1; index <= 30; index += 1) {
    const id = `QM-${String(index).padStart(3, '0')}`;
    if (!results.has(id)) missing.push(id);
  }
  for (const id of missing) record(id, 'missing-case', false, '用例未执行');
  const failedCases = [...results.values()].filter((entry) => !entry.pass).map((entry) => entry.id);
  ok(missing.length === 0, `30 个用例全部执行（缺失 ${missing.length}）`);
  ok(failedCases.length === 0, `30 个用例全部通过（失败 ${failedCases.join(',') || '无'}）`);

  const report = {
    suite: 'WP-02 query_memory vertical',
    cases: [...results.values()],
    totals: { passed: [...results.values()].filter((entry) => entry.pass).length, failed: failedCases.length, cases: results.size },
    assertions: { passed, failed },
    auditRecords: auditRecords.length,
    fixture: { tempIsolated: root.startsWith(os.tmpdir()), loopbackOnly: true },
  };
  const reportFile = path.join(root, 'wp-02-vertical-report.json');
  fs.writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(`\nWP-02 RESULT ${failedCases.length === 0 && missing.length === 0 && failed === 0 ? 'PASS' : 'FAIL'} — cases ${report.totals.passed}/${results.size}, assertions ${passed}/${passed + failed}`);
  console.log(`REPORT ${reportFile}`);
  process.exitCode = failedCases.length === 0 && missing.length === 0 && failed === 0 ? 0 : 1;
} catch (error) {
  console.error(`\nWP-02 RESULT FAIL — harness error: ${error?.stack ?? error}`);
  process.exitCode = 1;
} finally {
  if (fiber !== undefined) {
    try { await fiber.dispose(); } catch { /* 已销毁或清理失败不掩盖主结果 */ }
  }
  if (process.env.QM_KEEP === '1') {
    console.log(`WORKDIR ${root}`);
  } else {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
