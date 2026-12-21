/**
 * verify-raft-recovery.mjs — WP03-04 Raft 快照、重启与原子恢复验证
 *
 * 覆盖完整应用状态恢复、快照安装、回调重放、损坏/不完整状态拒绝、
 * 持久化失败不激活候选快照，以及待定联合成员变更跨重启恢复与提交。
 * 运行：npm run build && node scripts/verify-raft-recovery.mjs
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { RaftEngine } from '../dist/index.mjs';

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
function rejection(fn, label) {
  try {
    fn();
    ok(false, label);
  } catch (error) {
    ok(error?.code === 'NETWORK_ERROR', label);
  }
}
async function attempt(fn) {
  try {
    return { ok: true, value: await fn() };
  } catch (error) {
    return { ok: false, error };
  }
}
async function failRenameOnce(fn) {
  const originalRename = fs.renameSync;
  let pendingFailure = true;
  fs.renameSync = (...args) => {
    if (pendingFailure) {
      pendingFailure = false;
      throw new Error('fixture rename failure');
    }
    return originalRename(...args);
  };
  try {
    return await fn();
  } finally {
    fs.renameSync = originalRename;
  }
}
const waitFor = async (predicate, timeoutMs, stepMs = 20) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
  return predicate();
};
async function allocatePorts(count) {
  const servers = [];
  const ports = [];
  try {
    for (let index = 0; index < count; index += 1) {
      const server = net.createServer();
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      servers.push(server);
      ports.push(server.address().port);
    }
  } finally {
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  }
  return ports;
}
async function stopEngine(engine) {
  const server = engine.server;
  engine.stop();
  if (server?.listening) await new Promise((resolve) => server.close(resolve));
}
function command(signalId, proposedBy = 'solo') {
  return {
    type: 'execute-plan',
    signalId,
    signalDescription: `recovery-${signalId}`,
    decision: null,
    proposedBy,
  };
}
function stateOf(engine) {
  const status = engine.getClusterStatus();
  return {
    status: {
      localNodeId: status.localNodeId,
      term: status.term,
      commitIndex: status.commitIndex,
      lastLogIndex: status.lastLogIndex,
      logLength: status.logLength,
    },
    application: engine.applicationInfo(),
    log: engine.inspectLog(),
  };
}
function singleConfig(nodeId, port, logPath, peerSecrets, hostSecrets, cluster = null) {
  return {
    localNodeId: nodeId,
    cluster: cluster ?? [{ nodeId, address: '127.0.0.1', port, priority: 1 }],
    electionTimeoutMin: 100,
    electionTimeoutMax: 200,
    heartbeatInterval: 40,
    consensusPort: port,
    logPath,
    security: {
      peerSecrets,
      hostSecrets,
      bindAddress: '127.0.0.1',
      requestTimeoutMs: 1000,
    },
  };
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'raft-recovery-'));
const [sourcePort, targetPort, failedPort, rollbackPort, ...clusterPorts] = await allocatePorts(14);
const soloPeer = crypto.randomBytes(32);
const soloHost = crypto.randomBytes(32);
const engines = [];
try {
  section('完整应用状态：压缩、重启、快照安装与回调重放');
  const sourcePath = path.join(tempDir, 'source.json');
  const sourceConfig = singleConfig('solo', sourcePort, sourcePath, { solo: soloPeer }, { solo: soloHost });
  let source = new RaftEngine(sourceConfig);
  engines.push(source);
  source.start();
  for (const signalId of ['A', 'B', 'C']) {
    ok((await source.propose(command(signalId), 1000)).committed, `源节点提交命令 ${signalId}`);
  }
  const snapshot = source.compactLog(2);
  ok(snapshot?.lastIncludedIndex === 2 && snapshot.appliedCommands.map((entry) => entry.command.signalId).join(',') === 'A,B',
    '压缩快照包含完整已应用 journal 与成员配置');
  const sourceState = stateOf(source);
  await stopEngine(source);
  source = new RaftEngine(sourceConfig);
  engines.push(source);
  ok(isDeepStrictEqual(stateOf(source), sourceState), '源节点重启后完整状态逐位一致');
  const sourceReplay = [];
  source.onCommit((entry) => sourceReplay.push(entry.command.signalId));
  ok(sourceReplay.join(',') === 'A,B,C', '重启回调重放压缩前与压缩后应用 journal');

  const targetPath = path.join(tempDir, 'target.json');
  const targetConfig = singleConfig('solo', targetPort, targetPath, { solo: soloPeer }, { solo: soloHost });
  let target = new RaftEngine(targetConfig);
  engines.push(target);
  ok(target.installSnapshot(snapshot) === true, '新节点原子安装完整快照');
  let targetInfo = target.applicationInfo();
  ok(targetInfo.commitIndex === 2 && targetInfo.lastApplied === 2
    && targetInfo.appliedCommands.map((entry) => entry.command.signalId).join(',') === 'A,B',
    '快照安装同时恢复 commit/apply/journal，不制造应用空洞');
  const targetReplay = [];
  target.onCommit((entry) => targetReplay.push(entry.command.signalId));
  ok(targetReplay.join(',') === 'A,B', '快照安装后注册回调重放已应用命令');
  target.start();
  ok((await target.propose(command('D'), 1000)).committed, '快照节点从边界之后继续提交');
  const targetState = stateOf(target);
  await stopEngine(target);
  target = new RaftEngine(targetConfig);
  engines.push(target);
  ok(isDeepStrictEqual(stateOf(target), targetState), '快照节点重启后完整状态逐位一致');
  await stopEngine(target);

  section('损坏与不完整恢复：拒绝且不修改失败证据');
  const validBytes = fs.readFileSync(sourcePath);
  const validState = JSON.parse(validBytes.toString('utf8'));
  const variants = [
    ['摘要篡改', { ...validState, stateDigest: '0'.repeat(64) }],
    ['缺失应用 journal', (() => { const value = structuredClone(validState); delete value.appliedCommands; return value; })()],
    ['不完整快照成员', (() => { const value = structuredClone(validState); delete value.snapshot.membership; return value; })()],
    ['缺失应用位置', (() => { const value = structuredClone(validState); delete value.lastApplied; return value; })()],
  ];
  for (const [label, value] of variants) {
    const corruptPath = path.join(tempDir, `corrupt-${label}.json`);
    const bytes = Buffer.from(JSON.stringify(value));
    fs.writeFileSync(corruptPath, bytes, { mode: 0o600 });
    rejection(() => new RaftEngine({ ...sourceConfig, logPath: corruptPath }), `${label} 的恢复被拒绝`);
    ok(fs.readFileSync(corruptPath).equals(bytes), `${label} 的失败文件保持逐位不变`);
  }
  const truncatedPath = path.join(tempDir, 'truncated.json');
  const truncated = validBytes.subarray(0, Math.floor(validBytes.length / 2));
  fs.writeFileSync(truncatedPath, truncated, { mode: 0o600 });
  rejection(() => new RaftEngine({ ...sourceConfig, logPath: truncatedPath }), '截断 JSON 恢复被拒绝');
  ok(fs.readFileSync(truncatedPath).equals(truncated), '截断失败文件保持逐位不变');

  section('候选快照持久化失败：返回失败且旧内存状态不激活');
  const failedPath = path.join(tempDir, 'failed-install.json');
  const failedTarget = new RaftEngine(singleConfig('solo', failedPort, failedPath, { solo: soloPeer }, { solo: soloHost }));
  engines.push(failedTarget);
  const beforeFailedInstall = stateOf(failedTarget);
  fs.mkdirSync(failedPath);
  ok(failedTarget.installSnapshot(snapshot) === false, 'rename 失败时快照安装显式返回 false');
  ok(isDeepStrictEqual(stateOf(failedTarget), beforeFailedInstall), '持久化失败不改变内存提交/应用/journal/成员状态');
  fs.rmdirSync(failedPath);

  section('持久化失败：回滚内存、停止激活并保持旧文件逐位不变');
  const rollbackPath = path.join(tempDir, 'rollback.json');
  const rollbackConfig = singleConfig('solo', rollbackPort, rollbackPath, { solo: soloPeer }, { solo: soloHost });
  const rollback = new RaftEngine(rollbackConfig);
  engines.push(rollback);
  rollback.start();
  ok((await rollback.propose(command('STABLE'), 1000)).committed, '回滚场景先建立已持久化基线');
  const beforeRollback = stateOf(rollback);
  const rollbackBytes = fs.readFileSync(rollbackPath);
  const originalRename = fs.renameSync;
  let failNextRename = true;
  fs.renameSync = (...args) => {
    if (failNextRename) {
      failNextRename = false;
      throw new Error('fixture rename failure');
    }
    return originalRename(...args);
  };
  try {
    const failedProposal = await attempt(() => rollback.propose(command('MUST-NOT-PERSIST'), 1000));
    ok(!failedProposal.ok && failedProposal.error?.code === 'NETWORK_ERROR', '日志持久化失败显式拒绝提案确认');
  } finally {
    fs.renameSync = originalRename;
  }
  ok(isDeepStrictEqual(stateOf(rollback), beforeRollback), '持久化失败后任期、日志、应用与成员状态逐位回滚');
  ok(fs.readFileSync(rollbackPath).equals(rollbackBytes), '持久化失败不改写上一份可信状态文件');
  ok(rollback.getRole() === 'follower' && !(await rollback.propose(command('INACTIVE'), 1000)).committed,
    '持久化失败后引擎 fail-closed，不再接受新提案');
  await stopEngine(rollback);
  const rollbackRestart = new RaftEngine(rollbackConfig);
  engines.push(rollbackRestart);
  ok(isDeepStrictEqual(stateOf(rollbackRestart), beforeRollback), '失败后重启只恢复上一份持久化基线');

  section('关键共识变更的持久化失败均不得留在激活内存');
  const faultCluster = [
    { nodeId: 'f0', address: '127.0.0.1', port: clusterPorts[6], priority: 10 },
    { nodeId: 'f1', address: '127.0.0.1', port: clusterPorts[7], priority: 1 },
  ];
  const faultConfig = (nodeId, port, logPath, cluster = faultCluster, electionTimeoutMin = 10_000) => ({
    localNodeId: nodeId,
    cluster,
    electionTimeoutMin,
    electionTimeoutMax: electionTimeoutMin + 100,
    heartbeatInterval: 50,
    consensusPort: port,
    logPath,
    rng: () => 0,
  });
  const voteEngine = new RaftEngine(faultConfig('f0', clusterPorts[6], path.join(tempDir, 'fault-vote.json')));
  engines.push(voteEngine);
  voteEngine.start();
  const failedVote = await failRenameOnce(() => voteEngine.dispatchRpc('RequestVote', {
    term: 0, candidateId: 'f1', lastLogIndex: 0, lastLogTerm: 0,
  }, { senderId: 'f1', kind: 'peer', capabilities: [], term: 0 }));
  ok(failedVote.ok === false && voteEngine.getTerm() === 0 && voteEngine.votedFor === null
    && voteEngine.inspectLog().length === 0 && voteEngine.server === null,
    '投票授予持久化失败不回滚为已投票状态，引擎停止激活');

  const appendEngine = new RaftEngine(faultConfig('f0', clusterPorts[7], path.join(tempDir, 'fault-append.json')));
  engines.push(appendEngine);
  appendEngine.start();
  const appendEntry = {
    index: 1,
    term: 0,
    command: command('FOLLOWER-REPLACEMENT', 'f1'),
    commandId: appendEngine.commandIdFor(command('FOLLOWER-REPLACEMENT', 'f1')),
    timestamp: appendEngine.now(),
  };
  const failedAppend = await failRenameOnce(() => appendEngine.dispatchRpc('AppendEntries', {
    term: 0, leaderId: 'f1', prevLogIndex: 0, prevLogTerm: 0, entries: [appendEntry], leaderCommit: 0,
  }, { senderId: 'f1', kind: 'peer', capabilities: [], term: 0 }));
  ok(failedAppend.ok === false && appendEngine.inspectLog().length === 0 && appendEngine.server === null,
    'follower 日志追加持久化失败不保留未落盘条目');

  const electionEngine = new RaftEngine(faultConfig('f0', clusterPorts[8], path.join(tempDir, 'fault-election.json'), faultCluster, 80));
  engines.push(electionEngine);
  await failRenameOnce(async () => {
    electionEngine.start();
    ok(await waitFor(() => electionEngine.server === null, 1500), '选举持久化失败由定时器路径 fail-closed 且不抛出未捕获异常');
  });
  ok(electionEngine.getTerm() === 0 && electionEngine.votedFor === null && electionEngine.inspectLog().length === 0,
    '选举持久化失败回滚任期与投票，不激活候选状态');

  const membershipFault = new RaftEngine(singleConfig('solo', failedPort, path.join(tempDir, 'fault-membership.json'), {
    solo: soloPeer, late: crypto.randomBytes(32),
  }, { solo: soloHost, late: crypto.randomBytes(32) }));
  engines.push(membershipFault);
  membershipFault.start();
  const failedMembership = await attempt(() => failRenameOnce(() => membershipFault.addMember({
    nodeId: 'late', address: '127.0.0.1', port: 0,
  }, 1000)));
  ok(!failedMembership.ok && failedMembership.error?.code === 'NETWORK_ERROR'
    && membershipFault.membershipStatus().pending === null
    && membershipFault.membershipStatus().nodes.join(',') === 'solo'
    && membershipFault.inspectLog().length === 0,
    '成员变更持久化失败回滚联合视图与日志并拒绝确认');

  section('三节点恰好一次：跨重启去重、回调重放与继续提交');
  const exactIds = ['e0', 'e1', 'e2'];
  const exactPeerSecrets = Object.fromEntries(exactIds.map((nodeId) => [nodeId, crypto.randomBytes(32)]));
  const exactHostSecrets = Object.fromEntries(exactIds.map((nodeId) => [nodeId, crypto.randomBytes(32)]));
  const exactCluster = exactIds.map((nodeId, index) => ({
    nodeId, address: '127.0.0.1', port: clusterPorts[index], priority: exactIds.length - index,
  }));
  const exactConfigs = exactIds.map((nodeId, index) => ({
    localNodeId: nodeId,
    cluster: exactCluster,
    electionTimeoutMin: 300,
    electionTimeoutMax: 600,
    heartbeatInterval: 50,
    consensusPort: clusterPorts[index],
    logPath: path.join(tempDir, `exact-${nodeId}.json`),
    rng: () => 0,
    security: {
      peerSecrets: exactPeerSecrets,
      hostSecrets: exactHostSecrets,
      bindAddress: '127.0.0.1',
      requestTimeoutMs: 1000,
    },
  }));
  const exactEngines = exactIds.map((nodeId, index) => {
    const engine = new RaftEngine(exactConfigs[index]);
    engines.push(engine);
    engine.start();
    return engine;
  });
  ok(await waitFor(() => exactEngines.some((engine) => engine.getRole() === 'leader'), 6000), '三节点认证集群选出 leader');
  const exactLeader = exactEngines.find((engine) => engine.getRole() === 'leader');
  const exactCallbacks = exactEngines.map(() => []);
  exactEngines.forEach((engine, index) => engine.onCommit((entry) => exactCallbacks[index].push(entry.command.signalId)));
  ok((await exactLeader.propose(command('EXACT-A', 'e0'), 2000)).committed
    && (await exactLeader.propose(command('EXACT-A', 'e0'), 2000)).committed,
    '三节点重复命令按两条日志提交');
  ok(await waitFor(() => exactEngines.every((engine) => engine.applicationInfo().lastApplied === 2), 4000)
    && exactCallbacks.every((entries) => entries.join(',') === 'EXACT-A'),
    '全部节点只应用并回调一次重复 commandId');
  const exactStates = exactEngines.map(stateOf);
  for (const engine of exactEngines) await stopEngine(engine);
  const exactRestarts = exactIds.map((nodeId, index) => {
    const engine = new RaftEngine(exactConfigs[index]);
    engines.push(engine);
    return engine;
  });
  ok(exactRestarts.every((engine, index) => isDeepStrictEqual(stateOf(engine), exactStates[index])),
    '三节点完整应用状态跨重启逐位恢复');
  const restartCallbacks = exactRestarts.map(() => []);
  exactRestarts.forEach((engine, index) => engine.onCommit((entry) => restartCallbacks[index].push(entry.command.signalId)));
  ok(restartCallbacks.every((entries) => entries.join(',') === 'EXACT-A'), '重启回调只重放已持久化应用 journal');
  for (const engine of exactRestarts) engine.start();
  ok(await waitFor(() => exactRestarts.some((engine) => engine.getRole() === 'leader'), 6000), '重启后的三节点集群重新选出 leader');
  const exactRestartedLeader = exactRestarts.find((engine) => engine.getRole() === 'leader');
  ok((await exactRestartedLeader.propose(command('EXACT-B', 'e0'), 2000)).committed
    && (await exactRestartedLeader.propose(command('EXACT-B', 'e0'), 2000)).committed,
    '重启后重复新命令继续按日志提交');
  ok(await waitFor(() => exactRestarts.every((engine) => engine.applicationInfo().lastApplied === 4), 4000)
    && exactRestarts.every((engine) => engine.applicationInfo().appliedCommands.length === 2)
    && restartCallbacks.every((entries) => entries.join(',') === 'EXACT-A,EXACT-B'),
    '重启后跨节点恰好一次扩展到新 commandId，无重复回调');
  for (const engine of exactRestarts) await stopEngine(engine);

  section('重复 commandId 成员元数据：压缩、重启与新节点快照');
  const duplicateIds = ['d0', 'd1'];
  const duplicateCluster = duplicateIds.map((nodeId, index) => ({
    nodeId,
    address: '127.0.0.1',
    port: clusterPorts[index + 4],
    priority: index === 0 ? 10 : 1,
  }));
  const duplicateConfigs = duplicateIds.map((nodeId, index) => ({
    localNodeId: nodeId,
    cluster: duplicateCluster,
    electionTimeoutMin: 200,
    electionTimeoutMax: 400,
    heartbeatInterval: 50,
    consensusPort: clusterPorts[index + 4],
    logPath: path.join(tempDir, `duplicate-${nodeId}.json`),
    rng: () => 0,
  }));
  const duplicateEngines = duplicateIds.map((nodeId, index) => {
    const engine = new RaftEngine(duplicateConfigs[index]);
    engines.push(engine);
    engine.start();
    return engine;
  });
  ok(await waitFor(() => duplicateEngines[0].getRole() === 'leader', 5000), '双节点持久化集群选出 leader');
  const duplicateCommand = {
    type: 'execute-plan',
    signalId: 'membership:add-node:d2',
    signalDescription: '成员变更 add-node d2',
    decision: null,
    proposedBy: 'd0',
  };
  ok((await duplicateEngines[0].propose(duplicateCommand, 2000)).committed, '先提交与成员变更同 commandId 的普通命令');
  ok((await duplicateEngines[0].addMember({ nodeId: 'd2', address: '127.0.0.1', port: 0 }, 2000)).committed,
    '同 commandId 的成员元数据在双多数派下提交');
  const duplicateSnapshot = duplicateEngines[0].compactLog(2);
  ok(duplicateSnapshot?.appliedCommands.length === 1
    && duplicateSnapshot.membership?.some((node) => node.nodeId === 'd2'),
    '压缩快照保留首次命令 journal 与已归约成员配置');
  const duplicateStates = duplicateEngines.map(stateOf);
  for (const engine of duplicateEngines) await stopEngine(engine);
  const duplicateRestarts = duplicateIds.map((nodeId, index) => {
    const engine = new RaftEngine(duplicateConfigs[index]);
    engines.push(engine);
    return engine;
  });
  ok(duplicateRestarts.every((engine, index) => isDeepStrictEqual(stateOf(engine), duplicateStates[index])),
    '重复 commandId 的不同成员元数据可跨压缩重启逐位恢复');
  const d2Config = {
    localNodeId: 'd2',
    cluster: [...duplicateCluster, { nodeId: 'd2', address: '127.0.0.1', port: clusterPorts[3] }],
    electionTimeoutMin: 200,
    electionTimeoutMax: 400,
    heartbeatInterval: 50,
    consensusPort: clusterPorts[3],
    logPath: path.join(tempDir, 'duplicate-d2.json'),
  };
  const d2 = new RaftEngine(d2Config);
  engines.push(d2);
  ok(d2.installSnapshot(duplicateSnapshot) === true
    && d2.applicationInfo().appliedCommands.length === 1
    && d2.applicationInfo().membership.some((node) => node.nodeId === 'd2'),
    '新节点从成员变更压缩快照恢复完整 journal 与本地成员身份');

  section('待定成员变更：重启恢复联合视图并继续双多数派提交');
  const nodeIds = ['n0', 'n1', 'n2', 'n3'];
  const peerSecrets = Object.fromEntries(nodeIds.map((nodeId) => [nodeId, crypto.randomBytes(32)]));
  const hostSecrets = Object.fromEntries(nodeIds.map((nodeId) => [nodeId, crypto.randomBytes(32)]));
  const oldCluster = nodeIds.slice(0, 3).map((nodeId, index) => ({
    nodeId,
    address: '127.0.0.1',
    port: clusterPorts[index],
    priority: nodeId === 'n0' ? 10 : 3 - index,
  }));
  const newNode = { nodeId: 'n3', address: '127.0.0.1', port: clusterPorts[3], priority: 1 };
  const makeConfig = (nodeId, port, cluster) => ({
    localNodeId: nodeId,
    cluster,
    electionTimeoutMin: 300,
    electionTimeoutMax: 600,
    heartbeatInterval: 50,
    consensusPort: port,
    logPath: path.join(tempDir, `raft-${nodeId}.json`),
    rng: () => 0,
    security: {
      peerSecrets,
      hostSecrets,
      bindAddress: '127.0.0.1',
      requestTimeoutMs: 1000,
    },
  });
  const initial = oldCluster.map((node) => {
    const engine = new RaftEngine(makeConfig(node.nodeId, node.port, oldCluster));
    engines.push(engine);
    engine.start();
    return engine;
  });
  ok(await waitFor(() => initial[0].getRole() === 'leader', 5000), '三节点认证集群选出 leader');
  await stopEngine(initial[1]);
  await stopEngine(initial[2]);
  await new Promise((resolve) => setTimeout(resolve, 40));
  const pendingResult = await initial[0].addMember(newNode, 500);
  ok(pendingResult.committed === false && initial[0].membershipStatus().pending?.entryIndex === 1,
    '缺少新成员时变更保持未提交并持久化联合视图');
  ok(!initial[0].applicationInfo().membership.some((node) => node.nodeId === 'n3'),
    '未提交成员变更不提前改变已应用配置');
  const leaderPath = path.join(tempDir, 'raft-n0.json');
  const pendingBytes = fs.readFileSync(leaderPath);
  await stopEngine(initial[0]);

  const restartedLeader = new RaftEngine({
    ...makeConfig('n0', clusterPorts[0], oldCluster),
    // n0 priority 10 yields a 100ms election period: long enough for RPC round trips,
    // while still preceding the followers' 250ms/500ms periods.
    electionTimeoutMin: 1000,
    electionTimeoutMax: 1000,
  });
  engines.push(restartedLeader);
  ok(restartedLeader.membershipStatus().pending?.entryIndex === 1
    && restartedLeader.votingNodeIds().includes('n3')
    && !restartedLeader.applicationInfo().membership.some((node) => node.nodeId === 'n3'),
    '重启从日志恢复 old/new 联合身份而不提前应用成员配置');
  ok(fs.readFileSync(leaderPath).equals(pendingBytes), '成功恢复待定状态不重写持久化文件');
  const recoveredReplay = [];
  restartedLeader.onCommit((entry) => recoveredReplay.push(entry.command.signalId));
  ok(recoveredReplay.length === 0, '恢复未提交日志时不提前重放业务回调');
  restartedLeader.start();

  const followers = [
    new RaftEngine({ ...makeConfig('n1', clusterPorts[1], oldCluster), electionTimeoutMin: 30000, electionTimeoutMax: 30000 }),
    new RaftEngine({ ...makeConfig('n2', clusterPorts[2], oldCluster), electionTimeoutMin: 30000, electionTimeoutMax: 30000 }),
    new RaftEngine({ ...makeConfig('n3', clusterPorts[3], [...oldCluster, newNode]), electionTimeoutMin: 30000, electionTimeoutMax: 30000 }),
  ];
  for (const follower of followers) {
    engines.push(follower);
    follower.start();
  }
  const recoveredLeaderReady = await waitFor(() => restartedLeader.getRole() === 'leader'
    && restartedLeader.getLeaderId() === 'n0'
    && restartedLeader.applicationInfo().membership.some((node) => node.nodeId === 'n3'), 6000);
  if (!recoveredLeaderReady) {
    console.error('DEBUG recovered leader', JSON.stringify({
      status: restartedLeader.getClusterStatus(),
      membership: restartedLeader.membershipStatus(),
      application: restartedLeader.applicationInfo(),
      log: restartedLeader.inspectLog(),
      followers: followers.map((follower) => ({
        status: follower.getClusterStatus(),
        membership: follower.membershipStatus(),
        application: follower.applicationInfo(),
        log: follower.inspectLog(),
      })),
    }, null, 2));
  }
  ok(recoveredLeaderReady, 'restartedLeader 确定性当选并在 old/new 双多数派下完成成员变更');
  const recoveredFollowersReady = await waitFor(() => followers.every((follower) => follower.applicationInfo().membership.some((node) => node.nodeId === 'n3')), 30000);
  if (!recoveredFollowersReady) {
    console.error('DEBUG recovered followers', JSON.stringify(followers.map((follower) => ({
      status: follower.getClusterStatus(),
      membership: follower.membershipStatus(),
      application: follower.applicationInfo(),
      log: follower.inspectLog(),
    })), null, 2));
  }
  ok(recoveredFollowersReady, '全部 follower 确定性应用同一成员配置');
  ok(restartedLeader.membershipStatus().pending === null
    && restartedLeader.applicationInfo().commitIndex === restartedLeader.applicationInfo().lastApplied,
    '成员变更提交后清除待定视图并保持 commit/apply 连续');
  ok(recoveredReplay.length === 1 && recoveredReplay[0] === 'membership:add-node:n3',
    '当前任期提交屏障不触发业务回调，仅成员命令进入应用回调');
  const recoveredState = stateOf(restartedLeader);
  for (const follower of followers) await stopEngine(follower);
  await stopEngine(restartedLeader);
  const finalRestart = new RaftEngine(makeConfig('n0', clusterPorts[0], oldCluster));
  engines.push(finalRestart);
  ok(isDeepStrictEqual(stateOf(finalRestart), recoveredState), '成员变更最终状态跨再次重启逐位恢复');
} finally {
  for (const engine of engines.reverse()) {
    try { await stopEngine(engine); } catch { /* 清理仅作用于本验收器自有引擎 */ }
  }
  fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

console.log(`\nRaft 原子恢复验证：${passed} 通过 / ${failed} 失败`);
process.exit(failed > 0 ? 1 : 0);
