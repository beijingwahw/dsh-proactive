/**
 * verify-raft-quorum.mjs — WP03-03 Raft 认证与配置法定人数负矩阵
 *
 * 覆盖真实 HTTP 认证信封、宿主管理权限、重放/篡改/伪造拒绝、五节点
 * 2/5 不可提交、隔离仅检测而非法人数收缩，以及真实成员恢复后提交。
 * 运行：npm run build && node --import tsx scripts/verify-raft-quorum.mjs
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import plugin, { RaftEngine } from '../dist/index.mjs';
import {
  RAFT_ADMIN_CAPABILITY,
  RAFT_RPC_CAPABILITY,
  canonicalRaftRpcBody,
  createRaftRpcMessage,
  raftRpcResponseMethod,
  verifyRaftRpcMessage,
} from '../src/consensus/raft-auth.ts';

let passed = 0;
let failed = 0;
function assertStateUnchanged(engine, before, label) {
  const beforeState = JSON.parse(before);
  const afterState = {
    status: engine.getClusterStatus(),
    application: engine.applicationInfo(),
    log: engine.inspectLog(),
  };
  const changed = Object.keys(beforeState).filter((key) => JSON.stringify(beforeState[key]) !== JSON.stringify(afterState[key]));
  ok(changed.length === 0, label, changed.length > 0 ? `changed=${changed.join(',')}` : '');
}
function ok(condition, label, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`  ✓ ${label}`);
  } else {
    failed += 1;
    console.error(`  ✗ ${label}${detail ? ` (${detail})` : ''}`);
  }
}
function section(title) {
  console.log(`\n■ ${title}`);
}
function denial(fn, code, label) {
  try {
    fn();
    ok(false, label);
  } catch (error) {
    ok(error?.code === code, label);
  }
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
function rawRpc(port, payload) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return new Promise((resolve, reject) => {
    const request = http.request({
      hostname: '127.0.0.1',
      port,
      path: '/raft',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      timeout: 2000,
    }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed = null;
        try { parsed = JSON.parse(text); } catch { /* 拒绝响应可能不是 JSON */ }
        resolve({ status: response.statusCode, body: parsed, text });
      });
    });
    request.on('error', reject);
    request.on('timeout', () => request.destroy(new Error('timeout')));
    request.end(body);
  });
}
function command(signalId, proposedBy = 'n0') {
  return {
    type: 'execute-plan',
    signalId,
    signalDescription: `quorum-${signalId}`,
    decision: null,
    proposedBy,
  };
}
function securityConfig(nodeIds, peerSecrets, hostSecrets, overrides = {}) {
  return {
    peerSecrets: Object.fromEntries(nodeIds.map((nodeId) => [nodeId, peerSecrets[nodeId]])),
    hostSecrets: Object.fromEntries(nodeIds.map((nodeId) => [nodeId, hostSecrets[nodeId]])),
    bindAddress: '127.0.0.1',
    allowRemoteExposure: false,
    requestTimeoutMs: 1000,
    clockSkewMs: 30_000,
    ...overrides,
  };
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'raft-quorum-'));
const nodeIds = ['n0', 'n1', 'n2', 'n3', 'n4'];
const peerSecrets = Object.fromEntries(nodeIds.map((nodeId) => [nodeId, crypto.randomBytes(32)]));
const hostSecrets = Object.fromEntries(nodeIds.map((nodeId) => [nodeId, crypto.randomBytes(32)]));
const ports = await allocatePorts(nodeIds.length);
const cluster = nodeIds.map((nodeId, index) => ({
  nodeId,
  address: '127.0.0.1',
  port: ports[index],
  priority: nodeIds.length - index,
}));
const engines = [];
let fakeServer = null;
let compositionContext = null;
try {
  section('认证信封与配置边界');
  const now = 1_800_000_000_000;
  const message = createRaftRpcMessage({
    secret: peerSecrets.n0,
    method: 'append-entries',
    senderId: 'n0',
    term: 7,
    timestamp: now,
    nonce: 'quorum-fixed-nonce',
    body: { rpc: 'AppendEntries', args: { term: 7, leaderId: 'n0', prevLogIndex: 0, prevLogTerm: 0, entries: [], leaderCommit: 0 } },
  });
  const verified = verifyRaftRpcMessage(message, {
    peerSecrets,
    hostSecrets,
    allowedNodeIds: nodeIds,
    now: () => now,
    clockSkewMs: 1,
  });
  ok(verified.senderId === 'n0' && verified.kind === 'peer'
    && verified.capabilities.includes(RAFT_RPC_CAPABILITY), '合法 peer 信封恢复可信身份与 raft:rpc 能力');
  const recomputeRequestHash = (value) => {
    value.requestHash = crypto.createHash('sha256').update(canonicalRaftRpcBody({
      protocolVersion: value.protocolVersion,
      method: value.method,
      senderId: value.senderId,
      term: value.term,
      body: value.body,
    })).digest('hex');
  };
  const forgedBody = structuredClone(message);
  forgedBody.body.args.leaderCommit = 2;
  recomputeRequestHash(forgedBody);
  denial(() => verifyRaftRpcMessage(forgedBody, { peerSecrets, hostSecrets, allowedNodeIds: nodeIds, now: () => now, clockSkewMs: 1 }),
    'INVALID_SIGNATURE', '重算无密钥摘要不能伪造已捕获凭据的正文绑定');
  const freshNonceForgery = structuredClone(forgedBody);
  freshNonceForgery.nonce = 'forged-fresh-nonce';
  denial(() => verifyRaftRpcMessage(freshNonceForgery, { peerSecrets, hostSecrets, allowedNodeIds: nodeIds, now: () => now, clockSkewMs: 1 }),
    'INVALID_SIGNATURE', '更换 envelope nonce 不能复用旧签名凭据');
  const nonceOnlyReplay = structuredClone(message);
  nonceOnlyReplay.nonce = 'nonce-only-replay';
  denial(() => verifyRaftRpcMessage(nonceOnlyReplay, { peerSecrets, hostSecrets, allowedNodeIds: nodeIds, now: () => now, clockSkewMs: 1 }),
    'INVALID_SIGNATURE', '凭据 jti 必须与 envelope nonce 逐字一致');
  const tampered = structuredClone(message);
  tampered.body.args.leaderCommit = 1;
  denial(() => verifyRaftRpcMessage(tampered, { peerSecrets, hostSecrets, allowedNodeIds: nodeIds, now: () => now, clockSkewMs: 1 }),
    'INVALID_SIGNATURE', '已签名正文篡改被拒绝');
  denial(() => verifyRaftRpcMessage(message, { peerSecrets, hostSecrets, allowedNodeIds: nodeIds, now: () => now + 30_001, clockSkewMs: 30_000 }),
    'TIMESTAMP_STALE', '超时窗信封被拒绝');
  denial(() => verifyRaftRpcMessage(message, { peerSecrets, hostSecrets, allowedNodeIds: ['n1'], now: () => now, clockSkewMs: 1 }),
    'CAPABILITY_MISSING', '非配置成员 peer 被拒绝');
  const admin = createRaftRpcMessage({
    secret: hostSecrets.n0,
    method: 'status',
    senderId: 'n0',
    term: 7,
    timestamp: now,
    nonce: 'admin-fixed-nonce',
    body: { rpc: 'Status', args: {} },
  });
  const verifiedAdmin = verifyRaftRpcMessage(admin, { peerSecrets, hostSecrets, allowedNodeIds: nodeIds, now: () => now, clockSkewMs: 1 });
  ok(verifiedAdmin.kind === 'host' && verifiedAdmin.capabilities.includes(RAFT_ADMIN_CAPABILITY),
    '宿主管理信封使用独立 host 身份与 raft:admin 能力');
  denial(() => verifyRaftRpcMessage(admin, { peerSecrets, hostSecrets: {}, allowedNodeIds: nodeIds, now: () => now, clockSkewMs: 1 }),
    'CREDENTIAL_UNAVAILABLE', '缺失宿主管理凭据拒绝');
  denial(() => verifyRaftRpcMessage(message, { peerSecrets, hostSecrets, allowedNodeIds: nodeIds, now: () => now, clockSkewMs: 1, expectedMethod: 'append-entries-response' }),
    'MALFORMED_CREDENTIAL', '请求/响应方法错配拒绝');

  const baseConfig = {
    cluster: [cluster[0]],
    electionTimeoutMin: 100,
    electionTimeoutMax: 200,
    heartbeatInterval: 40,
    consensusPort: ports[0],
    logPath: path.join(tempDir, 'invalid.json'),
  };
  denial(() => new RaftEngine({ ...baseConfig, localNodeId: 'n0', security: { peerSecrets: { n0: peerSecrets.n0, n1: peerSecrets.n0 } } }),
    'NETWORK_ERROR', '重复 peer 凭据在构造期拒绝');
  denial(() => new RaftEngine({ ...baseConfig, localNodeId: 'missing' }),
    'NETWORK_ERROR', '本地节点不在配置成员时拒绝');
  denial(() => new RaftEngine({ ...baseConfig, localNodeId: 'n0', cluster: [cluster[0], cluster[0]] }),
    'NETWORK_ERROR', '重复配置成员拒绝');
  denial(() => new RaftEngine({ ...baseConfig, localNodeId: 'n0', security: { peerSecrets: { n0: peerSecrets.n0 }, bindAddress: '0.0.0.0' } }),
    'NETWORK_ERROR', '非 loopback 监听必须显式开放');
  denial(() => new RaftEngine({ ...baseConfig, localNodeId: 'n0', transport: { sendRpc: async () => ({}) }, security: { peerSecrets: { n0: peerSecrets.n0 } } }),
    'NETWORK_ERROR', '认证配置拒绝未认证注入传输');

  section('真实认证 HTTP：管理成功、重放、伪造与状态保持');
  for (let index = 0; index < 3; index += 1) {
    const engine = new RaftEngine({
      localNodeId: nodeIds[index],
      cluster,
      electionTimeoutMin: 4000,
      electionTimeoutMax: 7000,
      heartbeatInterval: 250,
      consensusPort: ports[index],
      logPath: path.join(tempDir, `raft-${nodeIds[index]}.json`),
      rng: () => 0,
      byzantineGuard: { probeEveryNHeartbeats: 1000, suspicionThreshold: 2, quarantineThreshold: 3 },
      security: securityConfig(nodeIds, peerSecrets, hostSecrets),
    });
    engines.push(engine);
    engine.start();
  }
  const leader = engines[0];
  ok(await waitFor(() => leader.getRole() === 'leader', 15000), '认证三节点集群选出 leader');

  const unsigned = await rawRpc(ports[0], { rpc: 'Status', args: {} });
  ok(unsigned.status !== 200 && unsigned.body?.code === 'MALFORMED_CREDENTIAL', '未签名 RPC 在 HTTP 边界拒绝');
  const beforeAuth = JSON.stringify({ status: leader.getClusterStatus(), application: leader.applicationInfo(), log: leader.inspectLog() });
  const wrongLeader = createRaftRpcMessage({
    secret: peerSecrets.n1,
    method: 'append-entries',
    senderId: 'n1',
    term: leader.getTerm(),
    body: { rpc: 'AppendEntries', args: { term: leader.getTerm(), leaderId: 'n0', prevLogIndex: 0, prevLogTerm: 0, entries: [], leaderCommit: 0 } },
  });
  const wrongLeaderReply = await rawRpc(ports[0], wrongLeader);
  const wrongLeaderVerified = verifyRaftRpcMessage(wrongLeaderReply.body, {
    peerSecrets,
    hostSecrets,
    allowedNodeIds: nodeIds,
    expectedMethod: 'append-entries-response',
    clockSkewMs: 30_000,
  });
  ok(wrongLeaderReply.status === 403 && wrongLeaderVerified.body.response.code === 'SCHEMA_INVALID',
    '已认证 peer 伪造 leaderId 在分发前拒绝');
  assertStateUnchanged(leader, beforeAuth, '非法 AppendEntries 不改变任期、日志、应用或成员状态');

  const badBody = createRaftRpcMessage({
    secret: peerSecrets.n1,
    method: 'append-entries',
    senderId: 'n1',
    term: leader.getTerm(),
    body: { rpc: 'AppendEntries', args: { term: leader.getTerm(), leaderId: 'n1', prevLogIndex: 0, prevLogTerm: 0, entries: [], leaderCommit: 0 } },
  });
  badBody.body.args.leaderCommit = 99;
  const badBodyReply = await rawRpc(ports[0], badBody);
  ok(badBodyReply.status !== 200 && badBodyReply.body?.code === 'INVALID_SIGNATURE', 'HTTP 正文摘要篡改拒绝且不回显正文');

  const statusRequest = createRaftRpcMessage({
    secret: hostSecrets.n0,
    method: 'status',
    senderId: 'n0',
    term: leader.getTerm(),
    body: { rpc: 'Status', args: {} },
  });
  const statusReply = await rawRpc(ports[0], statusRequest);
  const statusVerified = verifyRaftRpcMessage(statusReply.body, {
    peerSecrets,
    hostSecrets,
    allowedNodeIds: nodeIds,
    expectedMethod: 'status-response',
    clockSkewMs: 30_000,
  });
  ok(statusReply.status === 200 && statusVerified.senderId === 'n0'
    && statusVerified.body.response.localNodeId === 'n0', '合法宿主管理 Status 返回签名响应');
  const originalDispatch = leader.dispatchRpc;
  const originalRequestTimeout = leader.security.requestTimeoutMs;
  leader.dispatchRpc = async (...args) => {
    if (args[0] === 'Status') await new Promise((resolve) => setTimeout(resolve, 200));
    return originalDispatch.apply(leader, args);
  };
  leader.security.requestTimeoutMs = 50;
  try {
    const timeoutStarted = Date.now();
    const timedOut = await rawRpc(ports[0], createRaftRpcMessage({
      secret: hostSecrets.n0,
      method: 'status',
      senderId: 'n0',
      term: leader.getTerm(),
      body: { rpc: 'Status', args: {} },
    }));
    ok(timedOut.status === 408 && timedOut.body?.code === 'REQUEST_TIMEOUT'
      && Date.now() - timeoutStarted < 180, '正文接收后的 RPC 处理仍受 requestTimeoutMs 限制');
  } finally {
    leader.dispatchRpc = originalDispatch;
    leader.security.requestTimeoutMs = originalRequestTimeout;
  }
  const replay = await rawRpc(ports[0], statusRequest);
  ok(replay.status !== 200 && replay.body?.code === 'REPLAY_DETECTED', '同一管理请求 nonce 重放拒绝');
  const wrongHost = createRaftRpcMessage({
    secret: hostSecrets.n1,
    method: 'status',
    senderId: 'n1',
    term: leader.getTerm(),
    body: { rpc: 'Status', args: {} },
  });
  const wrongHostReply = await rawRpc(ports[0], wrongHost);
  ok(wrongHostReply.status === 403 && wrongHostReply.body?.code === 'CAPABILITY_MISSING', '宿主管理身份与目标节点错配拒绝');
  const forgedResponse = structuredClone(statusReply.body);
  forgedResponse.body.response.localNodeId = 'forged';
  denial(() => verifyRaftRpcMessage(forgedResponse, { peerSecrets, hostSecrets, allowedNodeIds: nodeIds, expectedMethod: 'status-response', clockSkewMs: 30_000 }),
    'INVALID_SIGNATURE', '已签名响应内容篡改拒绝');

  const peerStatusContext = await leader.dispatchRpc('Status', {}, {
    senderId: 'n1', kind: 'peer', capabilities: [RAFT_RPC_CAPABILITY], term: leader.getTerm(),
  });
  ok(peerStatusContext.ok === false && peerStatusContext.code === 'CAPABILITY_MISSING', 'peer 能力不能调用宿主 Status');
  const hostProposeContext = await leader.dispatchRpc('Propose', { command: command('must-not-append') }, {
    senderId: 'n0', kind: 'host', capabilities: [RAFT_ADMIN_CAPABILITY], term: leader.getTerm(),
  });
  ok(hostProposeContext.ok === true && hostProposeContext.committed === true, '显式 raft:admin 可执行管理提案');
  ok(await leader.waitForApplication(leader.commandIdFor(command('must-not-append')), 2000), '管理提案等待本地持久应用',
    `role=${leader.getRole()} term=${leader.getTerm()} status=${JSON.stringify(leader.getClusterStatus())}`);

  section('五节点 2/5 不可提交；隔离仅检测，真实第三票恢复提交');
  await stopEngine(engines[1]);
  await stopEngine(engines[2]);
  await new Promise((resolve) => setTimeout(resolve, 40));
  const fakeAcks = { append: 0 };
  fakeServer = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      try {
        const envelope = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const rpc = envelope.body?.rpc;
        const reply = rpc === 'AppendEntries'
          ? { ok: true, term: envelope.term, success: true }
          : rpc === 'RequestVote'
            ? { ok: true, term: envelope.term, voteGranted: false }
            : { ok: true, term: envelope.term, fingerprint: null };
        if (rpc === 'AppendEntries') fakeAcks.append += 1;
        const signed = createRaftRpcMessage({
          secret: peerSecrets.n2,
          method: raftRpcResponseMethod(envelope.method),
          senderId: 'n2',
          term: envelope.term,
          body: { replyToNonce: envelope.nonce, response: reply },
        });
        response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        response.end(JSON.stringify(signed));
      } catch {
        response.writeHead(400);
        response.end();
      }
    });
  });
  await new Promise((resolve, reject) => {
    fakeServer.once('error', reject);
    fakeServer.listen(ports[2], '127.0.0.1', resolve);
  });
  ok(await waitFor(() => fakeAcks.append > 0, 5000), '伪造 ACK 端点收到认证复制心跳');
  for (const nodeId of ['n3', 'n4']) {
    leader.guard.nodes.set(nodeId, {
      nodeId,
      status: 'quarantined',
      evidence: 3,
      evidenceKinds: ['ack-missing'],
      probationCredits: 0,
      lastProbeIndex: 0,
      lastFingerprint: null,
      quarantinedAt: 1,
    });
  }
  const audit = leader.quorumAudit();
  const voteSetLength = leader.voteSets()[0].length;
  ok(audit.nodes === 5 && audit.quorumSize === 3 && voteSetLength === 5,
    '两个 false quarantine 后法定人数仍为五节点三票');
  const minority = await leader.propose(command('two-of-five'), 3000);
  const minorityStatus = leader.getClusterStatus();
  ok(minority.committed === false && minorityStatus.commitIndex === 1,
    'leader + 单个伪造 ACK 只有 2/5，不能提交',
    `role=${leader.getRole()} term=${leader.getTerm()} status=${JSON.stringify(minorityStatus)}`);
  ok(fakeAcks.append > 0, '伪造 ACK 确实到达认证复制路径且未伪造落盘',
    `acks=${fakeAcks.append} role=${leader.getRole()} term=${leader.getTerm()}`);

  const recovered = new RaftEngine({
    localNodeId: 'n1',
    cluster,
    electionTimeoutMin: 4000,
    electionTimeoutMax: 7000,
    heartbeatInterval: 250,
    consensusPort: ports[1],
    logPath: path.join(tempDir, 'raft-n1.json'),
    security: securityConfig(nodeIds, peerSecrets, hostSecrets),
  });
  engines.push(recovered);
  recovered.start();
  ok(await waitFor(() => {
    const status = leader.getClusterStatus();
    const peer = status.peers.find((entry) => entry.nodeId === 'n1');
    return peer !== undefined && peer.matchIndex >= status.lastLogIndex;
  }, 5000), '恢复节点在多数派提案前追上领导者日志');
  const majority = await leader.propose(command('three-of-five'), 8000);
  ok(majority.committed === true, '真实第三票恢复后 3/5 提交，合法成员继续工作',
    `role=${leader.getRole()} term=${leader.getTerm()} status=${JSON.stringify(leader.getClusterStatus())}`);
  ok(await waitFor(() => recovered.applicationInfo().lastApplied >= leader.getClusterStatus().commitIndex, 5000),
    '真实 follower 持久应用已提交前缀');
  ok(leader.applicationInfo().appliedCommandIds.includes(leader.commandIdFor(command('two-of-five'))),
    '先前未提交条目在后续多数派提交时按日志顺序应用');

  section('真实 Cordis 组合：管理工具与服务旁路负矩阵');
  const [compositionPort] = await allocatePorts(1);
  const compositionData = path.join(tempDir, 'composition');
  const compositionPeer = crypto.randomBytes(32);
  const compositionHost = crypto.randomBytes(32);
  const hostBindings = new Map();
  const { Context } = await import('@deepseek-ai/cordis');
  compositionContext = new Context();
  compositionContext.provide('tools', {
    register(definition) {
      hostBindings.set(definition.name, definition);
      return () => hostBindings.delete(definition.name);
    },
  });
  plugin(compositionContext, {
    enableProgress: false,
    experienceStorePath: path.join(compositionData, 'memory.json'),
    dataDir: compositionData,
    models: [{ id: 'fixture-model', endpoint: 'http://127.0.0.1:1' }],
    llm: { fetchImpl: async () => { throw new Error('composition network disabled'); } },
    nodeRunner: async () => ({ success: true, output: 'fixture' }),
    sentinel: { watchCodeChanges: false, watchErrors: false, watchPerformance: false, aggregationWindow: 60, signalSources: [] },
    autonomy: { enabled: false },
    hostFusion: { enabled: false },
    encryption: { enabled: false },
    sync: { localNodeId: 'composition-sync', peers: [] },
    consensus: {
      enabled: true,
      localNodeId: 'composition',
      consensusPort: compositionPort,
      electionTimeoutMin: 100,
      electionTimeoutMax: 200,
      heartbeatInterval: 40,
      cluster: [{ nodeId: 'composition', address: '127.0.0.1', port: compositionPort, priority: 1 }],
      security: {
        peerSecrets: { composition: compositionPeer },
        hostSecrets: { composition: compositionHost },
        bindAddress: '127.0.0.1',
      },
    },
    hotReload: { enabled: false },
    tenants: [],
  });
  const composedTools = compositionContext.get('schedulerTools');
  const composedScheduler = compositionContext.get('scheduler');
  const manager = composedTools.gateway.contexts;
  const issue = (scope, capabilities, tenantId) => manager.issue({
    scope,
    tenantId,
    principal: { kind: 'host-operator', id: `composition-${scope}` },
    capabilities: ['tool:invoke:manage_consensus', ...capabilities],
    budget: { tokens: 10_000, cost: 100, wallClockMs: 30_000 },
    audience: 'raft-composition',
    purpose: 'raft-authorization-verify',
  });
  const composedAdmin = issue('system', ['consensus:status', 'consensus:propose']);
  const composedTenant = issue('tenant', ['consensus:status', 'consensus:propose'], 'tenant-a');
  const composedNoCapability = issue('system', []);
  const raftPath = path.join(compositionData, 'raft-log.json');
  const beforeComposedDenials = fs.existsSync(raftPath) ? fs.readFileSync(raftPath) : null;
  const composedCommand = (signalId) => command(signalId, 'composition');

  const missingContext = await attempt(() => composedTools.invoke('manage_consensus', { action: 'status' }));
  ok(deniedWith(missingContext, ['MISSING_CONTEXT']), '组合工具无可信上下文 → MISSING_CONTEXT');
  const tenantStatus = await attempt(() => manager.run(composedTenant, () => composedTools.invoke('manage_consensus', { action: 'status' })));
  ok(deniedWith(tenantStatus, ['SCOPE_MISMATCH']), '租户作用域不能读取系统共识状态');
  const noCapabilityStatus = await attempt(() => manager.run(composedNoCapability, () => composedTools.invoke('manage_consensus', { action: 'status' })));
  ok(deniedWith(noCapabilityStatus, ['CAPABILITY_MISSING']), '系统作用域仍显式需要 consensus:status');
  const malformedPropose = await attempt(() => manager.run(composedAdmin, () => composedTools.invoke('manage_consensus', { action: 'propose', command: null })));
  ok(deniedWith(malformedPropose, ['SCHEMA_INVALID']), '畸形提案在原始 handler 前拒绝');
  const bridge = hostBindings.get('manage_consensus');
  const implicitBridge = await attempt(() => bridge.execute({ action: 'status' }));
  ok(deniedWith(implicitBridge, ['CAPABILITY_MISSING']), '默认宿主桥接不隐式授予共识能力');
  for (const property of ['config', 'log', 'security', 'commitIndex', 'currentTerm', 'votedFor']) {
    const rawRead = await attempt(() => composedScheduler.raft[property]);
    ok(rawRead.ok && rawRead.value === undefined, `scheduler.raft.${property} 不暴露原始属性`);
  }
  const serviceDescriptor = await attempt(() => Object.getOwnPropertyDescriptor(composedScheduler, 'raft'));
  ok(serviceDescriptor.ok && serviceDescriptor.value?.value?.security === undefined
    && serviceDescriptor.value?.value?.log === undefined,
    '服务属性描述符只返回门面且不泄漏引擎状态');
  const engineDescriptor = await attempt(() => Object.getOwnPropertyDescriptor(composedScheduler.raft, 'security'));
  ok(engineDescriptor.ok && engineDescriptor.value?.value === undefined,
    '引擎属性描述符不泄漏 secret-bearing 字段');
  const rawWrite = await attempt(() => { composedScheduler.raft.commitIndex = 999; });
  ok(!rawWrite.ok, '门面拒绝直接修改 Raft 运行时字段');
  const serviceWrite = await attempt(() => { composedScheduler.raft = null; });
  ok(!serviceWrite.ok, '服务门面拒绝替换受保护引擎属性');
  const rawBypass = await attempt(() => manager.run(composedNoCapability, () => composedScheduler.raft.propose(composedCommand('raw-bypass'))));
  ok(deniedWith(rawBypass, ['CAPABILITY_MISSING']), 'scheduler.raft 原始变更调用不能绕过服务能力门');
  const afterComposedDenials = fs.existsSync(raftPath) ? fs.readFileSync(raftPath) : null;
  ok(afterComposedDenials === null
    ? beforeComposedDenials === null
    : beforeComposedDenials !== null && afterComposedDenials.equals(beforeComposedDenials),
    '全部组合拒绝保持 Raft 持久状态逐位不变');

  const legalStatus = await attempt(() => manager.run(composedAdmin, () => bridge.execute({ action: 'status' })));
  ok(legalStatus.ok && legalStatus.value?.localNodeId === 'composition', '显式系统能力经官方宿主桥接可读取状态');
  const first = await attempt(() => manager.run(composedAdmin, () => bridge.execute({ action: 'propose', command: composedCommand('composed-A') })));
  const duplicate = await attempt(() => manager.run(composedAdmin, () => bridge.execute({ action: 'propose', command: composedCommand('composed-A') })));
  ok(first.ok && first.value?.committed === true && duplicate.ok && duplicate.value?.committed === true,
    '合法组合提案等待本地持久应用后返回 committed');
  const composedState = JSON.parse(fs.readFileSync(raftPath, 'utf8'));
  ok(composedState.commitIndex === 2 && composedState.lastApplied === 2
    && composedState.appliedCommands.length === 1
    && composedState.appliedCommands[0]?.command?.signalId === 'composed-A',
    '组合根重复 commandId 提交两条日志但只持久应用一次');
} finally {
  if (compositionContext) {
    try { await compositionContext.fiber.dispose(); } catch { /* 清理仅作用于本验收器自有组合 */ }
  }
  if (fakeServer?.listening) await new Promise((resolve) => fakeServer.close(resolve));
  for (const engine of engines.reverse()) {
    try { await stopEngine(engine); } catch { /* 清理仅作用于本验收器自有引擎 */ }
  }
  fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

console.log(`\nRaft 认证与法定人数验证：${passed} 通过 / ${failed} 失败`);
process.exit(failed > 0 ? 1 : 0);
