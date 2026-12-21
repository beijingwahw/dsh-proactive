import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {
  DistributedSync,
  LongTermMemory,
} from '../dist/index.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-verify-sync-delivery-'));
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
function makePattern(fingerprint, summary = 'pattern') {
  return {
    fingerprint,
    taskSummary: summary,
    frequency: 1,
    firstSeenAt: 1000,
    lastSeenAt: 1000,
    successfulPlans: [],
    failureRecords: [],
    confidence: 0.8,
    avgExecutionTime: 10,
    avgQualityScore: 0.9,
  };
}
function makeNode(name, tenantId = 'tenant-a') {
  const memory = new LongTermMemory(path.join(root, `${name}-memory.json`));
  const stateDirectory = path.join(root, `${name}-state`);
  fs.mkdirSync(stateDirectory, { recursive: true });
  const statePath = path.join(stateDirectory, 'sync.json');
  const sync = new DistributedSync(name, memory, statePath, null, tenantId);
  return { memory, statePath, sync };
}
function seed(sync, fingerprint = 'fp-a', summary = 'pattern') {
  sync.recordChange('pattern-created', fingerprint, makePattern(fingerprint, summary));
  return sync.createBatch('peer');
}
function readState(statePath) {
  return JSON.parse(fs.readFileSync(statePath, 'utf8'));
}

try {
  section('① 接收与回执以持久化为成功前提');
  const sender = makeNode('node-a');
  const receiver = makeNode('node-b');
  const batch = seed(sender.sync);
  let flushCalls = 0;
  let stateExistedAtFlush = false;
  const originalFlush = receiver.memory.flushSync.bind(receiver.memory);
  receiver.memory.flushSync = () => {
    flushCalls += 1;
    stateExistedAtFlush = fs.existsSync(receiver.statePath);
    originalFlush();
  };
  const received = await receiver.sync.receiveBatch(batch);
  ok(received.applied === 1 && received.errors.length === 0, '合法批次应用成功');
  ok(flushCalls === 1 && !stateExistedAtFlush, '内存在同步状态落盘之前执行 flushSync');
  ok(fs.existsSync(receiver.statePath) && readState(receiver.statePath).localClock === batch.logicalClock + 1, '接收返回前同步状态已持久化');
  const restarted = new DistributedSync('node-b', receiver.memory, receiver.statePath, null, 'tenant-a');
  const duplicate = await restarted.receiveBatch(batch);
  ok(duplicate.applied === 0 && restarted.getStatus().localClock === batch.logicalClock + 1, '重启后已应用 ID 与逻辑时钟恢复，重复批次幂等');
  restarted.stop();
  receiver.memory.flushSync = originalFlush;

  sender.sync.acknowledgePeer('node-b', batch.logicalClock);
  const senderState = readState(sender.statePath);
  ok(senderState.peerClocks['node-b'] === batch.logicalClock, '回执返回前对端时钟已持久化');
  ok(senderState.pendingChanges.length === 0, '已确认变更在持久化状态下被裁剪');
  sender.sync.stop();
  sender.memory.dispose();
  receiver.memory.dispose();

  section('② flush 与状态写入失败均不产生正确认');
  const flushSender = makeNode('flush-a');
  const flushReceiver = makeNode('flush-b');
  const flushBatch = seed(flushSender.sync, 'flush-fp');
  const flushOriginal = flushReceiver.memory.flushSync.bind(flushReceiver.memory);
  flushReceiver.memory.flushSync = () => { throw new Error('injected flush failure'); };
  let flushRejected = false;
  try {
    await flushReceiver.sync.receiveBatch(flushBatch);
  } catch {
    flushRejected = true;
  }
  ok(flushRejected, '记忆 flush 失败向调用方传播');
  ok(!fs.existsSync(flushReceiver.statePath) && flushReceiver.sync.getStatus().localClock === 0, 'flush 失败时逻辑时钟未推进且同步状态未落盘');
  flushReceiver.memory.flushSync = flushOriginal;
  flushReceiver.memory.dispose();
  flushSender.sync.stop();
  flushSender.memory.dispose();

  const persistSender = makeNode('persist-a');
  const persistReceiver = makeNode('persist-b');
  const persistBatch = seed(persistSender.sync, 'persist-fp');
  const blockedDirectory = path.dirname(persistReceiver.statePath);
  fs.rmSync(blockedDirectory, { recursive: true, force: true });
  fs.writeFileSync(blockedDirectory, 'block state directory');
  let persistRejected = false;
  try {
    await persistReceiver.sync.receiveBatch(persistBatch);
  } catch {
    persistRejected = true;
  }
  ok(persistRejected, '同步状态写入失败向接收方传播');
  ok(persistReceiver.sync.getStatus().persistenceError === 'STATE_PERSISTENCE_FAILED', '持久化失败进入可观测 fail-closed 状态');
  fs.rmSync(blockedDirectory, { force: true });
  fs.mkdirSync(blockedDirectory, { recursive: true });
  let stillClosed = false;
  try {
    await persistReceiver.sync.receiveBatch(persistBatch);
  } catch {
    stillClosed = true;
  }
  ok(stillClosed, '底层路径恢复后仍拒绝继续应用，禁止静默恢复');
  persistReceiver.memory.dispose();
  persistSender.sync.stop();
  persistSender.memory.dispose();

  const ackFailure = makeNode('ack-failure');
  const ackDirectory = path.dirname(ackFailure.statePath);
  fs.rmSync(ackDirectory, { recursive: true, force: true });
  fs.writeFileSync(ackDirectory, 'block state directory');
  let ackRejected = false;
  try {
    ackFailure.sync.acknowledgePeer('peer', 0);
  } catch {
    ackRejected = true;
  }
  ok(ackRejected && ackFailure.sync.getStatus().persistenceError === 'STATE_PERSISTENCE_FAILED', '回执持久化失败被拒绝且引擎封账');
  let invalidClockRejected = false;
  try {
    ackFailure.sync.acknowledgePeer('peer', 1);
  } catch {
    invalidClockRejected = true;
  }
  ok(invalidClockRejected, '超出本地时钟的回执被拒绝');
  fs.rmSync(ackDirectory, { force: true });
  fs.mkdirSync(ackDirectory, { recursive: true });
  ackFailure.memory.dispose();

  section('③ 损坏、不完整与跨租户状态拒绝静默归零');
  const corruptPath = path.join(root, 'corrupt-sync.json');
  const corruptMemory = new LongTermMemory(path.join(root, 'corrupt-memory.json'));
  fs.writeFileSync(corruptPath, '{not-json');
  let corruptRejected = false;
  try {
    new DistributedSync('corrupt-node', corruptMemory, corruptPath);
  } catch {
    corruptRejected = true;
  }
  ok(corruptRejected, '损坏状态文件重启被拒绝');
  corruptMemory.dispose();
  fs.writeFileSync(corruptPath, JSON.stringify({ schemaVersion: 2 }));
  const incompleteMemory = new LongTermMemory(path.join(root, 'corrupt-memory-2.json'));
  let incompleteRejected = false;
  try {
    new DistributedSync('corrupt-node', incompleteMemory, corruptPath);
  } catch {
    incompleteRejected = true;
  }
  ok(incompleteRejected, '不完整状态不被当作空状态恢复');
  incompleteMemory.dispose();

  const tenantSource = makeNode('tenant-source');
  seed(tenantSource.sync, 'tenant-fp');
  tenantSource.sync.acknowledgePeer('peer', 1);
  tenantSource.sync.stop();
  const tenantState = readState(tenantSource.statePath);
  tenantState.tenantId = 'tenant-b';
  fs.writeFileSync(corruptPath, JSON.stringify(tenantState));
  const crossTenantMemory = new LongTermMemory(path.join(root, 'tenant-memory.json'));
  let crossTenantRejected = false;
  try {
    new DistributedSync('tenant-source', crossTenantMemory, corruptPath, null, 'tenant-a');
  } catch {
    crossTenantRejected = true;
  }
  ok(crossTenantRejected, '跨租户持久状态重启被拒绝');
  crossTenantMemory.dispose();
  tenantSource.memory.dispose();

  section('④ file-share 仅在远端持久应用后写回执');
  const share = path.join(root, 'share');
  const shareA = makeNode('share-a');
  const shareB = makeNode('share-b');
  shareA.sync.registerNode({ nodeId: 'share-b', name: 'share-b', protocol: 'file-share', sharePath: share });
  shareB.sync.registerNode({ nodeId: 'share-a', name: 'share-a', protocol: 'file-share', sharePath: share });
  seed(shareA.sync, 'share-fp', 'shared pattern');
  const sent = await shareA.sync.syncNow('share-b');
  const inbox = path.join(share, 'share-b', 'inbox');
  const batchFiles = fs.readdirSync(inbox).filter((file) => file.endsWith('.json') && !file.endsWith('.ack.json'));
  const ackFiles = fs.readdirSync(inbox).filter((file) => file.endsWith('.ack.json'));
  ok(sent.status === 'success' && sent.changesSent === 1 && batchFiles.length === 1, '发送方写入共享 inbox 批次');
  ok(ackFiles.length === 0 && shareA.sync.getStatus().peerClocks['share-b'] === undefined, '仅写批次时发送方不提前确认');
  const receivedShare = await shareB.sync.syncNow('share-a');
  const durableAck = path.join(share, 'share-a', 'inbox', `${batchFiles[0].slice(0, -'.json'.length)}.ack.json`);
  ok(receivedShare.changesReceived === 1 && fs.existsSync(durableAck), '接收方持久应用后才生成回执文件');
  ok(shareB.memory.getAllTaskPatterns().some((pattern) => pattern.fingerprint === 'share-fp'), '共享批次完整落入接收方记忆');
  await shareA.sync.syncNow('share-b');
  ok(shareA.sync.getStatus().peerClocks['share-b'] === 1, '发送方消费有效回执后持久记录时钟');
  shareA.sync.stop();
  shareB.sync.stop();
  shareA.memory.dispose();
  shareB.memory.dispose();

  section('⑤ 禁用、未知、版本与租户不兼容对等体');
  const availability = makeNode('availability');
  availability.sync.registerNode({ nodeId: 'disabled', name: 'disabled', protocol: 'http-poll', endpoint: 'http://127.0.0.1:1', enabled: false, pollInterval: 0.001 });
  availability.sync.registerNode({ nodeId: 'old-version', name: 'old-version', protocol: 'http-poll', endpoint: 'http://127.0.0.1:1', protocolVersion: 2 });
  availability.sync.registerNode({ nodeId: 'other-tenant', name: 'other-tenant', protocol: 'http-poll', endpoint: 'http://127.0.0.1:1', tenantId: 'tenant-b' });
  ok(availability.sync.getPeerAvailability('disabled').reason === 'PEER_DISABLED', '禁用对等体原因明确');
  ok(availability.sync.getPeerAvailability('old-version').reason === 'PROTOCOL_MISMATCH', '协议不兼容原因明确');
  ok(availability.sync.getPeerAvailability('other-tenant').reason === 'TENANT_MISMATCH', '租户不兼容原因明确');
  ok(availability.sync.getPeerAvailability('missing').reason === 'UNKNOWN_PEER', '未知对等体原因明确');
  const originalRequest = http.request;
  let requestCalls = 0;
  http.request = (...args) => {
    requestCalls += 1;
    return originalRequest.apply(http, args);
  };
  const disabledLog = await availability.sync.syncNow('disabled');
  const versionLog = await availability.sync.syncNow('old-version');
  const tenantLog = await availability.sync.syncNow('other-tenant');
  const unknownLog = await availability.sync.syncNow('missing');
  http.request = originalRequest;
  ok(disabledLog.status === 'failed' && versionLog.status === 'failed' && tenantLog.status === 'failed' && unknownLog.status === 'failed', '不可用对等体手动同步全部失败');
  ok(requestCalls === 0, '不可用对等体未发起任何网络请求');

  availability.sync.registerNode({ nodeId: 'timer-peer', name: 'timer-peer', protocol: 'http-poll', endpoint: 'http://127.0.0.1:1', pollInterval: 0.001 });
  availability.sync.registerNode({ nodeId: 'timer-peer', name: 'timer-peer', protocol: 'http-poll', endpoint: 'http://127.0.0.1:1', enabled: false });
  await new Promise((resolve) => setTimeout(resolve, 30));
  ok(availability.sync.pollTimers.has('timer-peer') === false, '重新注册为禁用状态清除旧轮询定时器');
  availability.sync.stop();
  availability.memory.dispose();

  section('⑥ 反熵因果缺口不虚进时钟，后续连续重传收敛');
  const antiA = makeNode('anti-a');
  const antiB = makeNode('anti-b');
  antiA.sync.attachCrdtChannel(['counter']);
  antiB.sync.attachCrdtChannel(['counter']);
  antiA.sync.incrementCrdtCounter('counter', 1);
  antiA.sync.incrementCrdtCounter('counter', 1);
  const full = antiA.sync.antiEntropyBatch({});
  const second = full.ops.find((operation) => operation.seq === 2);
  const gap = { from: 'anti-a', clock: { 'anti-a': 2 }, ops: [second], fullState: false };
  const gapResult = antiB.sync.applyAntiEntropy(gap);
  ok(gapResult.applied === 0 && gapResult.skipped === 1, '缺失 seq=1 时 seq=2 被跳过');
  ok((antiB.sync.antiEntropyClock()['anti-a'] ?? 0) === 0 && antiB.sync.crdtRead('counter') === 0, '因果缺口不推进向量时钟也不虚增计数');
  const recovered = antiB.sync.applyAntiEntropy(full);
  ok(recovered.applied === 2 && antiB.sync.antiEntropyClock()['anti-a'] === 2, '连续重传后时钟推进到 2');
  ok(antiB.sync.crdtRead('counter') === 2, '连续重传后计数收敛到全局真值 2');
  const duplicateAnti = antiB.sync.applyAntiEntropy(full);
  ok(duplicateAnti.applied === 0 && antiB.sync.crdtRead('counter') === 2, '重复反熵投递不双计');

  const fallback = makeNode('fallback');
  fallback.sync.attachCrdtChannel(['counter']);
  const fallbackBatch = { from: 'anti-a', clock: { 'anti-a': 2 }, ops: [], fullState: true, state: antiA.sync.crdtFullState() };
  const fallbackResult = fallback.sync.applyAntiEntropy(fallbackBatch);
  ok(fallbackResult.stateMerged && fallback.sync.antiEntropyClock()['anti-a'] === 2 && fallback.sync.crdtRead('counter') === 2, '保留窗缺口降级全量状态仍可收敛');
  antiA.sync.stop();
  antiB.sync.stop();
  fallback.sync.stop();
  antiA.memory.dispose();
  antiB.memory.dispose();
  fallback.memory.dispose();
} catch (error) {
  failed += 1;
  console.error(`  ✗ 交付验收异常：${error instanceof Error ? error.message : String(error)}`);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log('\n──────────────────────────────────────────────────────────');
if (failed === 0) {
  console.log(`✓ 同步交付验收通过（${passed} 项断言）`);
} else {
  console.error(`✗ ${failed} 项失败（${passed} 项通过）`);
  process.exit(1);
}
