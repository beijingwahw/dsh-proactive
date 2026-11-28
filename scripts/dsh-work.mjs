import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const DEFAULT_PORT = 9878;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost', '[::1]']);

function excerpt(file, from, to) {
  try {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    return lines.slice(from - 1, to).join('\n');
  } catch {
    return null;
  }
}

function economyBrief() {
  try {
    const state = JSON.parse(fs.readFileSync('.scheduler/plasticity.json', 'utf8'));
    const arms = {};
    for (const event of state.events) {
      for (const contributor of event.contributors) {
        arms[contributor.agentId] ??= { n: 0, ok: 0, tok: 0 };
        arms[contributor.agentId].n += 1;
        if (contributor.success ?? event.success) arms[contributor.agentId].ok += 1;
        arms[contributor.agentId].tok += contributor.tokens ?? 0;
      }
    }
    const lines = Object.entries(arms)
      .filter(([, value]) => value.n >= 2)
      .map(([agent, value]) => `${agent}: 参与 ${value.n} 成功 ${value.ok} 累计token ${value.tok}`);
    return `事件总数 ${state.events.length}；臂画像：\n${lines.join('\n')}`;
  } catch {
    return null;
  }
}

export function* taskFactory() {
  const reviewTargets = [
    { file: 'src/plasticity/loop.ts', from: 380, to: 460, focus: 'observeTask/autoGate 的边界条件与回滚正确性' },
    { file: 'src/plasticity/consolidation.ts', from: 200, to: 280, focus: '固化门槛与准备金判定的边界情况' },
    { file: 'src/plasticity/probes-ops.ts', from: 60, to: 140, focus: '流动性检测与偿付能力过滤的漏洞' },
    { file: 'src/symbiosis/bridge.ts', from: 700, to: 760, focus: '结算学习信号装配的完整性' },
    { file: 'src/task-executor.ts', from: 1712, to: 1760, focus: '选型路径与推荐反垄断的交互' },
  ];
  const summaryTargets = [
    { file: 'scripts/verify-plasticity.mjs', from: 1, to: 45 },
    { file: 'scripts/verify-genesis-bank.mjs', from: 1, to: 40 },
    { file: 'scripts/soak-plasticity.mjs', from: 1, to: 35 },
  ];
  let reviewIndex = 0;
  let summaryIndex = 0;
  let i = 0;
  while (true) {
    const kind = i % 3;
    i += 1;
    if (kind === 0) {
      const target = reviewTargets[reviewIndex++ % reviewTargets.length];
      const code = excerpt(target.file, target.from, target.to);
      if (code) {
        yield {
          type: 'code-review',
          description: `审查以下 TypeScript 代码段（来自 ${target.file} 第 ${target.from}-${target.to} 行），聚焦 ${target.focus}。列出最多 3 个真实问题，每个一行，没有问题就明确说没有。\n\n\`\`\`typescript\n${code}\n\`\`\``,
        };
      }
    } else if (kind === 1) {
      const brief = economyBrief();
      if (brief) {
        yield {
          type: 'analysis',
          description: `以下是一个多模型调度系统的学习经济实况。给出 3 条以内的运营判读（哪个模型强、哪里可疑、下一步该看什么），每条一行。\n\n${brief}`,
        };
      }
    } else {
      const target = summaryTargets[summaryIndex++ % summaryTargets.length];
      const head = excerpt(target.file, target.from, target.to);
      if (head) {
        yield {
          type: 'summarization',
          description: `总结以下验证脚本的覆盖范围与它自己声称验证的性质，指出一个它没覆盖的缺口，两行以内。\n\n${head}`,
        };
      }
    }
  }
}

export function createWorkloadRequest({ task, secret, token, tenantId, now = Date.now, randomBytes = crypto.randomBytes }) {
  if (!task || typeof task.type !== 'string' || typeof task.description !== 'string') throw new Error('CONFIG_ERROR');
  if (typeof secret !== 'string' || Buffer.byteLength(secret) < 32) throw new Error('CONFIG_ERROR');
  if (typeof token !== 'string' || token.length === 0 || token.length > 8192) throw new Error('CONFIG_ERROR');
  if (typeof tenantId !== 'string' || !tenantId || tenantId.length > 256) throw new Error('CONFIG_ERROR');
  const timestampValue = now();
  if (!Number.isFinite(timestampValue) || !Number.isSafeInteger(Math.floor(timestampValue / 1000))) throw new Error('CONFIG_ERROR');
  const timestamp = String(Math.floor(timestampValue / 1000));
  const nonce = randomBytes(18).toString('base64url');
  const body = JSON.stringify({ ...task, tenantId });
  const digest = crypto.createHash('sha256').update(body).digest('hex');
  return { body, timestamp, nonce, digest };
}

export function signWorkloadRequest({ url, method = 'POST', body, timestamp, nonce, secret }) {
  const parsed = new URL(url);
  const signed = `${method.toUpperCase()}\n${parsed.pathname}\n${timestamp}\n${nonce}\n${crypto.createHash('sha256').update(body).digest('hex')}`;
  return crypto.createHmac('sha256', secret).update(signed).digest('hex');
}

export async function readWorkloadResponse(response) {
  const reader = response.body?.getReader?.();
  if (!reader) return '';
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > 65_536) {
      await reader.cancel();
      throw new Error('RESPONSE_TOO_LARGE');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function sendWorkloadTask({
  url,
  task,
  secret,
  token,
  tenantId,
  timeoutMs = 10_000,
  fetchImpl = fetch,
  now = Date.now,
  randomBytes = crypto.randomBytes,
}) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { ok: false, status: 0, code: 'CONFIG_ERROR' };
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return { ok: false, status: 0, code: 'CONFIG_ERROR' };
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 120_000) return { ok: false, status: 0, code: 'CONFIG_ERROR' };
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase()) && process.env.DSH_WORK_ALLOW_REMOTE !== '1') {
    return { ok: false, status: 0, code: 'REMOTE_DENIED' };
  }
  let request;
  try {
    request = createWorkloadRequest({ task, secret, token, tenantId, now, randomBytes });
  } catch {
    return { ok: false, status: 0, code: 'CONFIG_ERROR' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(parsed.href, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'X-DSH-Timestamp': request.timestamp,
        'X-DSH-Nonce': request.nonce,
        'X-DSH-Signature': signWorkloadRequest({ url: parsed.href, body: request.body, timestamp: request.timestamp, nonce: request.nonce, secret }),
      },
      body: request.body,
      signal: controller.signal,
      redirect: 'error',
    });
    const raw = await readWorkloadResponse(response);
    let payload = {};
    try { payload = JSON.parse(raw); } catch { /* stable diagnostics only */ }
    const code = payload && typeof payload === 'object' && typeof payload.error === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(payload.error) ? payload.error : undefined;
    const signalId = response.ok && payload && typeof payload === 'object' && typeof payload.signalId === 'string' && /^sig-[A-Za-z0-9._:-]{1,125}$/.test(payload.signalId) ? payload.signalId : undefined;
    return { ok: response.ok, status: response.status, code: response.ok ? undefined : code ?? 'REQUEST_DENIED', signalId };
  } catch (error) {
    return { ok: false, status: 0, code: controller.signal.aborted ? 'REQUEST_TIMEOUT' : 'NETWORK_ERROR' };
  } finally {
    clearTimeout(timer);
  }
}

export function formatWorkloadResult(result) {
  if (result.ok) return `ok signalId=${result.signalId ?? 'unknown'}`;
  return `denied status=${result.status} code=${result.code ?? 'REQUEST_DENIED'}`;
}

async function main() {
  const port = process.env.DSH_WORK_PORT ?? DEFAULT_PORT;
  const count = Number(process.argv[2] ?? 3);
  const intervalSeconds = Number(process.argv[3] ?? 30);
  if (!Number.isSafeInteger(count) || count < 1 || count > 1000
      || !Number.isFinite(intervalSeconds) || intervalSeconds < 0 || intervalSeconds > 3600) {
    console.error('workload config error: CONFIG_ERROR');
    process.exitCode = 1;
    return;
  }
  const intervalMs = Math.max(5, intervalSeconds) * 1000;
  const secret = process.env.DSH_WORK_SECRET;
  const token = process.env.DSH_WORK_TOKEN;
  const tenantId = process.env.DSH_WORK_TENANT;
  if (!secret || !token || !tenantId) {
    console.error('workload config error: CONFIG_ERROR');
    process.exitCode = 1;
    return;
  }
  const url = `http://127.0.0.1:${port}/`;
  console.log(`真实工作负载驱动：${count} 个任务，间隔 ${intervalMs / 1000}s`);
  const tasks = taskFactory();
  let sent = 0;
  for (let k = 0; k < count * 2 && sent < count; k += 1) {
    const task = tasks.next().value;
    if (!task) continue;
    const result = await sendWorkloadTask({ url, task, secret, token, tenantId, timeoutMs: Number(process.env.DSH_WORK_TIMEOUT_MS ?? 10_000) });
    console.log(`  ${result.ok ? 'ok' : 'denied'} [${task.type}] ${formatWorkloadResult(result)}`);
    if (result.ok) sent += 1;
    else if (result.code === 'CONFIG_ERROR' || result.code === 'REMOTE_DENIED') break;
    if (sent < count) await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  console.log(`完成：${sent}/${count} 已入站`);
  if (sent !== count) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(() => {
    console.error('workload internal error: INTERNAL_ERROR');
    process.exitCode = 1;
  });
}
