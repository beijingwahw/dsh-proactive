/**
 * verify-raft-application.mjs — WP03-04 Raft 确定性应用与去重验证
 *
 * 覆盖命令规范化、每 commandId 仅应用一次、回调重放、压缩/重启后去重、
 * 回调异常隔离，以及重复 commandId 的成员变更仍必须归约成员配置。
 * 运行：npm run build && node scripts/verify-raft-application.mjs
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  RaftEngine,
  RaftSimNetwork,
  RaftVirtualClock,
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
async function allocatePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
async function stopEngine(engine) {
  const server = engine.server;
  engine.stop();
  if (server?.listening) await new Promise((resolve) => server.close(resolve));
}
function controlledScheduler() {
  const timeouts = new Map();
  const intervals = new Map();
  let sequence = 0;
  return {
    activeTimeouts: () => timeouts.size,
    activeIntervals: () => intervals.size,
    timeoutHandles: () => [...timeouts.keys()],
    fireLastTimeout: () => {
      const handles = [...timeouts.keys()];
      const callback = timeouts.get(handles.at(-1));
      if (callback) callback();
    },
    scheduler: {
      setTimeout(fn) {
        const handle = { kind: 'timeout', id: ++sequence };
        timeouts.set(handle, fn);
        return handle;
      },
      clearTimeout(handle) { timeouts.delete(handle); },
      setInterval(fn) {
        const handle = { kind: 'interval', id: ++sequence };
        intervals.set(handle, fn);
        return handle;
      },
      clearInterval(handle) { intervals.delete(handle); },
    },
  };
}
function command(signalId, proposedBy = 'solo') {
  return {
    type: 'execute-plan',
    signalId,
    signalDescription: `application-${signalId}`,
    decision: null,
    proposedBy,
  };
}
function applicationSnapshot(engine) {
  return engine.applicationInfo();
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'raft-application-'));
const port = await allocatePort();
const peerSecret = crypto.randomBytes(32);
const hostSecret = crypto.randomBytes(32);
const logPath = path.join(tempDir, 'raft.json');
let engine = null;
try {
  section('单节点持久应用：规范化、去重、回调与压缩重启');
  const config = {
    localNodeId: 'solo',
    cluster: [{ nodeId: 'solo', address: '127.0.0.1', port, priority: 1 }],
    electionTimeoutMin: 100,
    electionTimeoutMax: 200,
    heartbeatInterval: 40,
    consensusPort: port,
    logPath,
    security: {
      peerSecrets: { solo: peerSecret },
      hostSecrets: { solo: hostSecret },
      bindAddress: '127.0.0.1',
    },
  };
  engine = new RaftEngine(config);
  const callbacks = [];
  engine.onCommit((entry) => callbacks.push(entry.command.signalId));
  engine.start();

  const a = command('A');
  const reorderedA = {
    proposedBy: 'solo',
    decision: null,
    signalDescription: 'application-A',
    signalId: 'A',
    type: 'execute-plan',
    ignored: 'not-part-of-command',
  };
  ok(engine.commandIdFor(a) === engine.commandIdFor(reorderedA), 'commandId 由规范命令字段与内容稳定推导');
  const beforeMalformed = JSON.stringify(engine.inspectLog());
  for (const malformed of [
    { ...a, decision: { action: 'execute', source: 'rule', urgency: Number.NaN, confidence: 1, reason: 'bad', decidedAt: 1 } },
    { ...a, decision: { action: 'unknown', source: 'rule', urgency: 0.5, confidence: 1, reason: 'bad', decidedAt: 1 } },
    { ...a, signalId: '' },
  ]) {
    let rejected = false;
    try { await engine.propose(malformed, 500); } catch { rejected = true; }
    ok(rejected, '畸形命令在追加日志前拒绝');
  }
  ok(JSON.stringify(engine.inspectLog()) === beforeMalformed, '畸形命令不改变日志或应用状态');

  ok((await engine.propose(a, 1000)).committed, '命令 A 提交');
  ok((await engine.propose(command('A'), 1000)).committed, '重复命令 A 仍按日志条目提交');
  ok((await engine.propose(command('B'), 1000)).committed, '命令 B 提交');
  let info = engine.applicationInfo();
  ok(info.commitIndex === 3 && info.lastApplied === 3, '提交位置与持久应用位置均推进到 3');
  ok(info.appliedCommandIds.length === 2 && info.appliedCommands.length === 2,
    '重复 commandId 只进入一次应用 journal');
  ok(info.appliedCommands.map((entry) => entry.command.signalId).join(',') === 'A,B',
    '应用 journal 保持首次出现的确定性顺序');
  ok(callbacks.join(',') === 'A,B', '状态机回调每个 commandId 恰好触发一次');

  const late = [];
  engine.onCommit((entry) => late.push(entry.command.signalId));
  ok(late.join(',') === 'A,B', '后注册回调重放既有持久应用 journal');
  const snapshot = engine.compactLog(3);
  ok(snapshot?.lastIncludedIndex === 3 && snapshot.appliedCommandIds.length === 2
    && snapshot.appliedCommands.length === 2 && snapshot.membership?.[0]?.nodeId === 'solo',
    '快照固化完整应用 journal、commandId 与成员配置');
  const beforeRestart = applicationSnapshot(engine);
  await stopEngine(engine);
  engine = new RaftEngine(config);
  ok(isDeepStrictEqual(applicationSnapshot(engine), beforeRestart), '压缩后重启逐位恢复提交/应用/journal/快照状态');
  const replayAfterRestart = [];
  engine.onCommit((entry) => replayAfterRestart.push(entry.command.signalId));
  ok(replayAfterRestart.join(',') === 'A,B', '重启后新回调可重放压缩前的完整应用 journal');
  engine.start();

  ok((await engine.propose(command('D'), 1000)).committed, '压缩边界之后继续提交命令 D');
  ok((await engine.propose(command('A'), 1000)).committed, '压缩后重复旧 commandId 仍可提交日志');
  info = engine.applicationInfo();
  ok(info.lastApplied === 5 && info.snapshot?.lastIncludedIndex === 3
    && info.appliedCommands.map((entry) => entry.command.signalId).join(',') === 'A,B,D',
    '跨压缩去重保持旧 commandId 不重复应用且新命令顺序应用');
  ok(replayAfterRestart.join(',') === 'A,B,D', '回调跨压缩仅接收新 commandId');

  let throwingCalls = 0;
  engine.onCommit(() => {
    throwingCalls += 1;
    throw new Error('callback failure fixture');
  });
  const healthy = [];
  engine.onCommit((entry) => healthy.push(entry.command.signalId));
  ok((await engine.propose(command('E'), 1000)).committed, '抛出异常的回调不阻止已持久化应用');
  ok(throwingCalls > 0 && healthy.at(-1) === 'E', '异常回调被隔离且健康回调继续接收新应用');
  const beforeFinalRestart = applicationSnapshot(engine);
  await stopEngine(engine);
  engine = new RaftEngine(config);
  ok(isDeepStrictEqual(applicationSnapshot(engine), beforeFinalRestart), '第二次重启完整恢复最终应用状态');
  engine.start();
  ok(engine.getClusterStatus().commitIndex === 6 && engine.applicationInfo().lastApplied === 6,
    '恢复后提交与应用位置保持连续');
  await stopEngine(engine);
  engine = null;

  section('应用等待生命周期：持久应用兑现、停机结算与超时清理');
  const control = controlledScheduler();
  const lifecycle = new RaftEngine({
    localNodeId: 'waiter',
    cluster: [{ nodeId: 'waiter', address: 'sim', port: 0 }],
    electionTimeoutMin: 100,
    electionTimeoutMax: 200,
    heartbeatInterval: 40,
    consensusPort: 0,
    logPath: 'sim://application/waiter',
    persist: false,
    scheduler: control.scheduler,
    transport: { sendRpc: async () => ({}) },
  });
  lifecycle.start();
  const baseTimeouts = control.activeTimeouts();
  const waitCommand = command('WAIT', 'waiter');
  const appliedWait = lifecycle.waitForApplication(lifecycle.commandIdFor(waitCommand), 1000);
  ok(control.activeTimeouts() === baseTimeouts + 1, '应用等待只登记一个超时，不启动轮询');
  ok((await lifecycle.propose(waitCommand, 1000)).committed && await appliedWait,
    '命令持久应用后等待者收到 true');
  ok(control.activeTimeouts() === baseTimeouts, '成功兑现清除等待超时');
  const stoppedWait = lifecycle.waitForApplication('f'.repeat(64), 1000);
  lifecycle.stop();
  ok(await stoppedWait === false, '停机显式结算未决应用等待为 false');
  ok(control.activeTimeouts() === 0 && control.activeIntervals() === 0,
    '停机清除应用等待与引擎全部定时器');
  lifecycle.start();
  const timedOutWait = lifecycle.waitForApplication('e'.repeat(64), 5);
  control.fireLastTimeout();
  ok(await timedOutWait === false, '超时只结算对应应用等待');
  lifecycle.stop();
  ok(control.activeTimeouts() === 0 && control.activeIntervals() === 0, '超时路径无定时器残留');

  section('联合共识：相同 commandId 的成员元数据仍必须归约');
  const clock = new RaftVirtualClock();
  const network = new RaftSimNetwork(clock, { seed: 7301, baseLatencyMs: 1, jitterMs: 0 });
  const ids = ['m0', 'm1'];
  const cluster = ids.map((nodeId, index) => ({ nodeId, address: 'sim', port: 0, priority: index === 0 ? 10 : 1 }));
  const simEngines = ids.map((nodeId) => new RaftEngine({
    localNodeId: nodeId,
    cluster,
    electionTimeoutMin: 80,
    electionTimeoutMax: 160,
    heartbeatInterval: 20,
    consensusPort: 0,
    logPath: `sim://application/${nodeId}`,
    persist: false,
    rng: () => 0,
    scheduler: clock,
    now: () => clock.time(),
    transport: network.transport(nodeId),
  }));
  try {
    for (const sim of simEngines) {
      network.register(sim.getClusterStatus().localNodeId, (rpc, args) => sim.dispatchRpc(rpc, args));
      sim.start();
    }
    const step = async (count = 1) => {
      for (let index = 0; index < count; index += 1) {
        clock.advance(5);
        await network.flush();
      }
    };
    await step(8);
    const leader = simEngines.find((sim) => sim.getRole() === 'leader');
    ok(leader?.getClusterStatus().localNodeId === 'm0', '虚拟两节点集群选出确定性 leader');
    const membershipSignalId = 'membership:add-node:m2';
    const sameIdCommand = {
      type: 'execute-plan',
      signalId: membershipSignalId,
      signalDescription: '成员变更 add-node m2',
      decision: null,
      proposedBy: 'm0',
    };
    let firstCommitted = false;
    const firstProposal = leader.propose(sameIdCommand, 60_000).then((result) => { firstCommitted = result.committed; });
    for (let index = 0; index < 30 && !firstCommitted; index += 1) await step();
    await firstProposal;
    ok(firstCommitted, '先提交与未来成员变更同 commandId 的普通命令');

    let changeCommitted = false;
    const change = leader.addMember({ nodeId: 'm2', address: 'sim', port: 0 }, 60_000)
      .then((result) => { changeCommitted = result.committed; });
    for (let index = 0; index < 40 && !changeCommitted; index += 1) await step();
    await change;
    const simInfo = leader.applicationInfo();
    ok(changeCommitted && simInfo.commitIndex === 2 && simInfo.lastApplied === 2,
      '成员变更在旧/新配置双多数派下提交并应用');
    ok(simInfo.membership.some((node) => node.nodeId === 'm2'), '重复 commandId 不跳过成员配置归约');
    ok(simInfo.appliedCommands.length === 1 && simInfo.appliedCommandIds.length === 1,
      '成员元数据归约不重复命令 journal');
    for (let index = 0; index < 20 && !simEngines[1].applicationInfo().membership.some((node) => node.nodeId === 'm2'); index += 1) await step();
    ok(simEngines[1].applicationInfo().membership.some((node) => node.nodeId === 'm2'),
      'follower 同样确定性归约成员配置');

    const m2 = new RaftEngine({
      localNodeId: 'm2',
      cluster: [{ nodeId: 'm0', address: 'sim', port: 0 }, { nodeId: 'm1', address: 'sim', port: 0 }, { nodeId: 'm2', address: 'sim', port: 0 }],
      electionTimeoutMin: 9000,
      electionTimeoutMax: 9500,
      heartbeatInterval: 20,
      consensusPort: 0,
      logPath: 'sim://application/m2',
      persist: false,
      rng: () => 0,
      scheduler: clock,
      now: () => clock.time(),
      transport: network.transport('m2'),
    });
    simEngines.push(m2);
    network.register('m2', (rpc, args) => m2.dispatchRpc(rpc, args));
    m2.start();
    for (let index = 0; index < 40 && m2.applicationInfo().commitIndex < leader.getClusterStatus().commitIndex; index += 1) await step();
    ok(m2.applicationInfo().commitIndex === 2 && m2.applicationInfo().membership.some((node) => node.nodeId === 'm2'),
      '以目标配置启动的新成员追平首个已提交成员条目');

    const m3 = new RaftEngine({
      localNodeId: 'm3',
      cluster: ['m0', 'm1', 'm2', 'm3'].map((nodeId) => ({ nodeId, address: 'sim', port: 0 })),
      electionTimeoutMin: 9000,
      electionTimeoutMax: 9500,
      heartbeatInterval: 20,
      consensusPort: 0,
      logPath: 'sim://application/m3',
      persist: false,
      rng: () => 0,
      scheduler: clock,
      now: () => clock.time(),
      transport: network.transport('m3'),
    });
    simEngines.push(m3);
    network.register('m3', (rpc, args) => m3.dispatchRpc(rpc, args));
    m3.start();
    let secondChangeCommitted = false;
    const secondChange = leader.addMember({ nodeId: 'm3', address: 'sim', port: 0 }, 60_000)
      .then((result) => { secondChangeCommitted = result.committed; });
    for (let index = 0; index < 60 && !secondChangeCommitted; index += 1) await step();
    await secondChange;
    for (let index = 0; index < 60 && m3.applicationInfo().commitIndex < leader.getClusterStatus().commitIndex; index += 1) await step();
    ok(secondChangeCommitted && m3.applicationInfo().commitIndex === 3,
      '后续成员变更在旧/新双多数派下提交');
    ok(m3.applicationInfo().membership.map((node) => node.nodeId).join(',') === 'm0,m1,m2,m3'
      && m3.inspectLog().filter((entry) => entry.membership).length === 2,
      '单批多个已提交成员条目可被最终配置新节点确定性应用');
  } finally {
    for (const sim of simEngines) sim.stop();
  }
} finally {
  if (engine) {
    try { await stopEngine(engine); } catch { /* 清理仅作用于本验收器自有引擎 */ }
  }
  fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

console.log(`\nRaft 确定性应用验证：${passed} 通过 / ${failed} 失败`);
process.exit(failed > 0 ? 1 : 0);
