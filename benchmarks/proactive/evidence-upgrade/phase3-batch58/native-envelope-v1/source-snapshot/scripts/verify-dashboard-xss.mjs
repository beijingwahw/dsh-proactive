/**
 * verify-dashboard-xss.mjs — WP03-02 Dashboard CSP/XSS 与租户投影验收
 * 运行：npm run build && node scripts/verify-dashboard-xss.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { pathToFileURL } from 'node:url';
import { attachDashboard, ProgressBroadcaster } from '../dist/index.mjs';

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
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(condition, timeoutMs = 3000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (condition()) return true;
    await delay(10);
  }
  return condition();
}

function containsString(value, target) {
  if (typeof value === 'string') return value.includes(target);
  if (Array.isArray(value)) return value.some((entry) => containsString(entry, target));
  if (value && typeof value === 'object') return Object.values(value).some((entry) => containsString(entry, target));
  return false;
}

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const SECRET = '0123456789abcdef0123456789abcdef';
const XSS_A = '<img src=x onerror="window.__dshXss=1">tenant-A-\'&';
const XSS_B = '<svg onload="window.__dshXss=2">tenant-B-\'&';
const TENANT_B_MARKER = 'DASHBOARD_TENANT_B_PRIVATE_77e1';
const now = 1_800_000_000_000;
const broadcaster = new ProgressBroadcaster(0, { security: { secret: SECRET }, now: () => now });
const legacy = new ProgressBroadcaster(0, { now: () => now });
let unmount = () => {};
let unmountLegacy = () => {};

const models = [
  { id: XSS_A, tenantId: 'tenant-a', activeRequests: NaN, queuedRequests: Infinity, successRate: 0.5, avgLatencyMs: 12, totalTokensUsed: 30 },
  { id: XSS_B, tenantId: 'tenant-b', privateMarker: TENANT_B_MARKER, activeRequests: 1, queuedRequests: 0, successRate: 0.9, avgLatencyMs: 8, totalTokensUsed: 90 },
];

try {
  section('① 前端内联脚本：转义、CSS 令牌、有限数值与危险 sink 静态检查');
  const htmlPath = path.join(repoRoot, 'src/dashboard/index.html');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';
  ok(script.length > 1000, 'Dashboard 内联脚本可提取');
  try {
    new Function(script);
    ok(true, '内联脚本语法有效');
  } catch {
    ok(false, '内联脚本语法有效');
  }
  const escSource = script.slice(script.indexOf('function esc'), script.indexOf('function cssToken'));
  const tokenSource = script.slice(script.indexOf('function cssToken'), script.indexOf('function finite'));
  const finiteSource = script.slice(script.indexOf('function finite'), script.indexOf('function addEvent'));
  const esc = vm.runInNewContext(`${escSource}; esc;`);
  const cssToken = vm.runInNewContext(`${tokenSource}; cssToken;`);
  const finite = vm.runInNewContext(`${finiteSource}; finite;`);
  const escaped = esc(XSS_A);
  ok(!escaped.includes('<') && !escaped.includes('>') && !escaped.includes('"') && !escaped.includes("'") && escaped.includes('&lt;'), '存储/反射 XSS 语料在 HTML 插值前转义');
  ok(cssToken(XSS_A, 'unknown') === 'unknown' && cssToken('plan-a_1', 'unknown') === 'plan-a_1', '事件类型仅接受受限 CSS 令牌');
  ok(finite(NaN, 7) === 7 && finite(Infinity, 7) === 7 && finite('12.5', 7) === 12.5, '非有限数值不会进入样式或展示计算');
  const eventHandlerTargets = [...script.matchAll(/([A-Za-z_$][\w$]*)\.on(?:click|error|load)\s*=/g)].map((match) => match[1]);
  ok(eventHandlerTargets.every((target) => target === 'ws'), '动态节点不使用内联事件属性（WebSocket 对象事件除外）');
  ok(!/insertAdjacentHTML|document\.write|\beval\s*\(|new\s+Function/.test(script), 'Dashboard 不使用额外危险 HTML/代码执行 sink');
  const assignments = [...script.matchAll(/\.innerHTML\s*=\s*([\s\S]*?);/g)].map((match) => match[1].trim());
  ok(assignments.length > 0 && assignments.every((expression) => expression === "''" || expression.includes('esc(') || !/\+|\$\{/.test(expression)), '所有动态 innerHTML 插值均经过 esc，其余仅为常量或清空');

  section('② 真实 HTTP：认证、每次响应 nonce 与 CSP');
  unmount = attachDashboard(broadcaster, () => models, {
    getGwtBus: () => ({
      tenantId: 'tenant-a',
      steps: 2,
      ignitionRatio: 0.5,
      entropy: 1,
      winCounts: [
        { id: XSS_A, wins: 1, tenantId: 'tenant-a' },
        { id: XSS_B, wins: 1, tenantId: 'tenant-b' },
      ],
      recentBroadcasts: [
        { step: 2, winner: XSS_A, effectiveBid: 0.8, tags: [XSS_A], ignited: true, tenantId: 'tenant-a' },
        { step: 1, winner: XSS_B, effectiveBid: 0.7, tags: [XSS_B], ignited: true, tenantId: 'tenant-b' },
      ],
    }),
    getAttentionMarket: () => ({
      tenantId: 'tenant-a',
      slots: 2,
      awards: [
        { sourceId: XSS_A, slotNumber: 1, marginal: 0.8, tenantId: 'tenant-a' },
        { sourceId: XSS_B, slotNumber: 2, marginal: 0.7, tenantId: 'tenant-b' },
      ],
      payments: [
        { sourceId: XSS_A, payment: 0.6, tenantId: 'tenant-a' },
        { sourceId: XSS_B, payment: 0.3, tenantId: 'tenant-b' },
      ],
      marginalPrice: 0.5,
      idleSlots: 0,
      revenue: 0.9,
      insight: XSS_A,
    }),
    getAlarms: () => [
      { id: 'a', source: XSS_A, severity: 'critical', title: XSS_A, detail: XSS_A, timestamp: now, tenantId: 'tenant-a' },
      { id: 'b', source: XSS_B, severity: 'warning', title: XSS_B, detail: XSS_B, timestamp: now - 1, tenantId: 'tenant-b' },
    ],
  });
  broadcaster.start();
  ok(await waitFor(() => broadcaster.getPort() !== null), '安全 Dashboard 监听启动');
  const port = broadcaster.getPort();
  const base = `http://127.0.0.1:${port}`;
  const token = broadcaster.mintToken({ principalId: 'dashboard-a', kind: 'host', tenantIds: ['tenant-a'], capabilities: ['progress:read'], ttlMs: 60_000 });
  const headers = { Authorization: `Bearer ${token}` };
  const unauthorized = await fetch(`${base}/`);
  ok(unauthorized.status === 401 && (await unauthorized.json()).error === 'MISSING_CREDENTIAL', 'Dashboard 页面未认证拒绝');
  const crossOrigin = await fetch(`${base}/`, { headers: { ...headers, Origin: 'https://evil.example' } });
  ok(crossOrigin.status === 403 && (await crossOrigin.json()).error === 'ORIGIN_DENIED', 'Dashboard 页面跨源拒绝');
  const pageResponse = await fetch(`${base}/`, { headers });
  const page = await pageResponse.text();
  const csp = pageResponse.headers.get('content-security-policy') ?? '';
  const nonce = /script-src 'nonce-([^']+)'/.exec(csp)?.[1];
  ok(pageResponse.status === 200 && nonce && page.includes(`<script nonce="${nonce}">`), '页面脚本使用本次响应 nonce');
  ok(csp.includes("default-src 'none'") && csp.includes("frame-ancestors 'none'") && csp.includes("base-uri 'none'") && !csp.includes("script-src 'unsafe-inline'"), 'CSP 禁止默认源、嵌套框架、base URI 与不安全脚本');
  ok(pageResponse.headers.get('cache-control') === 'no-store' && pageResponse.headers.get('x-content-type-options') === 'nosniff' && pageResponse.headers.get('referrer-policy') === 'no-referrer', '页面响应 no-store/nosniff/no-referrer');
  const scriptTags = [...page.matchAll(/<script\b([^>]*)>/g)].map((match) => match[1]);
  ok(scriptTags.length > 0 && scriptTags.every((attributes) => attributes.includes(`nonce="${nonce}"`)), '所有脚本标签均携带匹配 nonce');
  const secondPage = await (await fetch(`${base}/`, { headers })).text();
  const secondNonce = /<script nonce="([^"]+)">/.exec(secondPage)?.[1];
  ok(secondNonce && secondNonce !== nonce, '每次页面响应生成新 nonce');

  section('③ Dashboard API：租户投影先于聚合，XSS 语料不跨租户');
  const modelResponse = await fetch(`${base}/api/model-status`, { headers });
  const modelPayload = await modelResponse.json();
  ok(modelResponse.status === 200 && modelPayload.length === 1 && modelPayload[0].tenantId === 'tenant-a', '模型状态仅返回授权租户');
  ok(containsString(modelPayload, XSS_A) && !containsString(modelPayload, TENANT_B_MARKER) && !containsString(modelPayload, XSS_B), '模型 XSS/私密标记不跨租户，JSON 内容类型安全');
  ok(modelResponse.headers.get('content-type').startsWith('application/json') && modelResponse.headers.get('x-content-type-options') === 'nosniff', 'API 为 JSON 且禁止嗅探');
  const gwt = await (await fetch(`${base}/api/gwt-bus`, { headers })).json();
  ok(containsString(gwt, XSS_A) && !containsString(gwt, XSS_B), 'GWT 广播与胜场行剔除跨租户 XSS 语料');
  const attention = await (await fetch(`${base}/api/attention-market`, { headers })).json();
  ok(attention.awarded === 1 && attention.rows.length === 1 && attention.rows[0].tenantId === 'tenant-a' && attention.revenue === 0.6, '注意力聚合按授权租户重算行数与收入');
  ok(containsString(attention, XSS_A) && !containsString(attention, XSS_B), '注意力 XSS 语料不跨租户');
  const alarms = await (await fetch(`${base}/api/alarm-feed`, { headers })).json();
  ok(alarms.total === 1 && alarms.shown === 1 && alarms.alarms[0].tenantId === 'tenant-a', '告警统计与列表在租户投影后聚合');
  ok(containsString(alarms, XSS_A) && !containsString(alarms, XSS_B), '告警 XSS 语料不跨租户');
  const reflectedPayload = await (await fetch(`${base}/api/alarm-feed?source=${encodeURIComponent(XSS_A)}`, { headers })).json();
  ok(containsString(reflectedPayload, XSS_A) && !containsString(reflectedPayload, XSS_B) && !containsString(reflectedPayload, TENANT_B_MARKER) && esc(XSS_A).includes('&lt;'), '反射查询语料保持 JSON 原文且前端转义函数可消除标签');

  section('④ 兼容剖面：未启用 security 的独立 Dashboard 行为保留');
  unmountLegacy = attachDashboard(legacy, () => models);
  legacy.start();
  ok(await waitFor(() => legacy.getPort() !== null), '兼容 Dashboard 监听启动');
  const legacyBase = `http://127.0.0.1:${legacy.getPort()}`;
  const legacyPage = await fetch(`${legacyBase}/`);
  const legacyModels = await (await fetch(`${legacyBase}/api/model-status`)).json();
  ok(legacyPage.status === 200 && legacyModels.length === 2, '直接嵌入且未配置 security 时保持既有开放行为');
} catch (error) {
  failed += 1;
  console.error(`  ✗ 未捕获异常：${error?.name ?? 'Error'}: ${String(error?.message ?? error).replaceAll(SECRET, '[redacted]').replace(/dsh1\.[A-Za-z0-9._~+/=-]+/g, '[redacted-token]')}`);
} finally {
  unmount();
  unmountLegacy();
  broadcaster.stop();
  legacy.stop();
}

console.log(`\nWP03-DASHBOARD-XSS RESULT ${failed === 0 ? 'PASS' : 'FAIL'} — assertions ${passed + failed}, passed ${passed}, failed ${failed}`);
process.exitCode = failed === 0 ? 0 : 1;
