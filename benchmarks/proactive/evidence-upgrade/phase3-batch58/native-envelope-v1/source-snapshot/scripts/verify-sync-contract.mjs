// 运行：node --import tsx scripts/verify-sync-contract.mjs
import {
  buildFederationBatch,
} from '../src/sync/distributed-sync.ts';
import {
  canonicalSyncJson,
  computeSyncBatchHash,
  computeSyncPayloadHash,
  assertValidChangeEntry,
  assertValidSyncBatch,
  verifySyncBatchHash,
  SYNC_MAX_BATCH_BYTES,
  SYNC_PROTOCOL_VERSION,
  SyncContractError,
} from '../src/sync/sync-contract.ts';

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
function rejects(fn, label) {
  try {
    fn();
    ok(false, label);
  } catch (error) {
    ok(error instanceof SyncContractError, label);
  }
}
function section(title) {
  console.log(`\n■ ${title}`);
}
function clone(value) {
  return structuredClone(value);
}
function makeChange(overrides = {}) {
  const fingerprint = overrides.fingerprint ?? 'code::task, with spaces';
  const payload = overrides.payload ?? {
    fingerprint,
    taskSummary: 'canonical pattern',
    frequency: 1,
    firstSeenAt: 1000,
    lastSeenAt: 1000,
    successfulPlans: [],
    failureRecords: [],
    confidence: 0.8,
    avgExecutionTime: 10,
    avgQualityScore: 0.9,
  };
  return {
    id: overrides.id ?? 'node-a:1:abcd',
    type: overrides.type ?? 'pattern-created',
    fingerprint,
    timestamp: overrides.timestamp ?? 1000,
    sourceNodeId: overrides.sourceNodeId ?? 'node-a',
    tenantId: overrides.tenantId ?? 'tenant-a',
    payload,
    logicalClock: overrides.logicalClock ?? 1,
    dataHash: computeSyncPayloadHash(payload),
  };
}
function makeBatch(changes = [makeChange()], overrides = {}) {
  const batch = {
    batchId: overrides.batchId ?? 'batch-a',
    sourceNodeId: overrides.sourceNodeId ?? 'node-a',
    tenantId: overrides.tenantId ?? 'tenant-a',
    protocolVersion: overrides.protocolVersion ?? SYNC_PROTOCOL_VERSION,
    changes,
    timestamp: overrides.timestamp ?? 1000,
    logicalClock: overrides.logicalClock ?? Math.max(...changes.map((change) => change.logicalClock)),
    batchHash: '',
  };
  batch.batchHash = computeSyncBatchHash(batch);
  return batch;
}

section('canonical JSON 与内容寻址');
{
  const left = { z: { b: 2, a: 1 }, a: [{ d: 4, c: 3 }] };
  const right = { a: [{ c: 3, d: 4 }], z: { a: 1, b: 2 } };
  ok(canonicalSyncJson(left) === canonicalSyncJson(right), '递归键排序后不同插入顺序逐位一致');
  ok(canonicalSyncJson(left) === '{"a":[{"c":3,"d":4}],"z":{"a":1,"b":2}}', '数组顺序保留且 canonical JSON 口径精确');
  ok(computeSyncPayloadHash(left) === computeSyncPayloadHash(right), '载荷哈希与对象键插入顺序无关');
  ok(computeSyncPayloadHash({ a: 1 }) !== computeSyncPayloadHash({ a: 2 }), '载荷内容变化改变 SHA-256');
  const cyclic = {};
  cyclic.self = cyclic;
  rejects(() => canonicalSyncJson(cyclic), '循环引用被拒绝');
  rejects(() => canonicalSyncJson({ value: undefined }), 'undefined 不被静默丢失');
  rejects(() => canonicalSyncJson({ value: Number.NaN }), '非有限数字被拒绝');
  rejects(() => canonicalSyncJson(new Date(0)), '非 plain object 被拒绝');
}

section('批次哈希覆盖与严格结构校验');
{
  const batch = makeBatch([
    makeChange(),
    makeChange({ id: 'node-a:2:abce', logicalClock: 2 }),
  ]);
  ok(verifySyncBatchHash(batch), '合法批次通过哈希校验');
  assertValidSyncBatch(batch);
  ok(true, '合法协议 v1 批次通过完整结构校验');

  const fields = ['batchId', 'sourceNodeId', 'tenantId', 'protocolVersion', 'timestamp', 'logicalClock'];
  for (const field of fields) {
    const changed = clone(batch);
    changed[field] = field === 'protocolVersion' ? 2 : field === 'logicalClock' ? 3 : `${changed[field]}-changed`;
    changed.batchHash = computeSyncBatchHash(changed);
    ok(changed.batchHash !== batch.batchHash, `批次哈希覆盖 ${field}`);
  }
  const changedPayload = clone(batch);
  changedPayload.changes[0].payload.taskSummary = 'tampered';
  changedPayload.changes[0].dataHash = computeSyncPayloadHash(changedPayload.changes[0].payload);
  changedPayload.batchHash = computeSyncBatchHash(changedPayload);
  ok(changedPayload.batchHash !== batch.batchHash, '批次哈希覆盖 changes 载荷');

  const badHash = clone(batch);
  badHash.batchHash = '0'.repeat(64);
  rejects(() => assertValidSyncBatch(badHash), '篡改 batchHash 被拒绝');
  rejects(() => assertValidSyncBatch(makeBatch([makeChange(), makeChange()])), '重复 change.id 被拒绝');
  rejects(() => assertValidSyncBatch(makeBatch([makeChange()], { protocolVersion: 2 })), '协议版本不匹配被拒绝');
  rejects(() => assertValidSyncBatch(makeBatch([makeChange()], { tenantId: 'tenant-b' })), '批次与变更租户不一致被拒绝');
  rejects(() => assertValidSyncBatch(makeBatch([makeChange({ logicalClock: 2 })], { logicalClock: 1 })), '变更时钟越过批次时钟被拒绝');
  rejects(() => assertValidSyncBatch(makeBatch([makeChange({ fingerprint: 'bad\u0000fingerprint' })])), '指纹控制字符被拒绝');
  rejects(() => assertValidSyncBatch(makeBatch([])), '空批次被拒绝');
  rejects(() => assertValidSyncBatch(makeBatch([makeChange({ sourceNodeId: 'other' })])), '变更来源与批次来源不一致被拒绝');
}

section('成功计划中的数值质量分与模型映射');
{
  const payload = {
    fingerprint: 'code::task, with spaces',
    taskSummary: 'numeric quality scores',
    frequency: 1,
    firstSeenAt: 1000,
    lastSeenAt: 1000,
    successfulPlans: [{
      timestamp: 1000,
      plan: { objective: 'solve', nodes: [{ id: 'node-1', description: 'solve', type: 'code', dependsOn: [] }], parallelismStrategy: 'sequential' },
      modelAssignments: { 'node-1': 'model-a' },
      qualityScores: { 'node-1': 0.875 },
      totalLatency: 10,
      tokenCost: 20,
    }],
    failureRecords: [],
    confidence: 0.8,
    avgExecutionTime: 10,
    avgQualityScore: 0.875,
    bestModelCombination: { 'node-1': 'model-a' },
  };
  const change = makeChange({ payload });
  assertValidChangeEntry(change, 'node-a', 'tenant-a');
  ok(true, '持久化成功计划的数字质量分通过契约');

  for (const [label, score] of [['字符串', '0.875'], ['负数', -0.1], ['非有限值', Number.NaN]]) {
    const invalid = clone(change);
    invalid.payload.successfulPlans[0].qualityScores['node-1'] = score;
    rejects(() => {
      invalid.dataHash = computeSyncPayloadHash(invalid.payload);
      assertValidChangeEntry(invalid, 'node-a', 'tenant-a');
    }, `质量分${label}被拒绝`);
  }
  const invalidKey = clone(change);
  invalidKey.payload.successfulPlans[0].qualityScores['bad\u0000key'] = 0.875;
  invalidKey.dataHash = computeSyncPayloadHash(invalidKey.payload);
  rejects(() => assertValidChangeEntry(invalidKey, 'node-a', 'tenant-a'), '质量分键中的控制字符被拒绝');
  const wide = clone(change);
  wide.payload.successfulPlans[0].qualityScores = Object.fromEntries(
    Array.from({ length: 4097 }, (_, index) => [`node-${index}`, 0.5]),
  );
  wide.dataHash = computeSyncPayloadHash(wide.payload);
  rejects(() => assertValidChangeEntry(wide, 'node-a', 'tenant-a'), '质量分映射条目数仍有上界');
}

section('单条与整批 UTF-8 字节上界');
{
  const oversizedPayload = {
    fingerprint: 'oversize',
    taskSummary: 'oversize',
    frequency: 1,
    firstSeenAt: 1,
    lastSeenAt: 1,
    successfulPlans: [],
    failureRecords: [],
    confidence: 1,
    avgExecutionTime: 1,
    avgQualityScore: 1,
    bestModelCombination: Object.fromEntries(
      Array.from({ length: 260 }, (_, index) => [`model-${index}`, 'x'.repeat(4096)]),
    ),
  };
  const oversizedChange = makeChange({ fingerprint: 'oversize', payload: oversizedPayload });
  ok(Buffer.byteLength(canonicalSyncJson(oversizedChange), 'utf8') > SYNC_MAX_BATCH_BYTES, '测试载荷确实超过单条字节上限');
  rejects(() => assertValidChangeEntry(oversizedChange, 'node-a', 'tenant-a'), '单条变更超过 1 MiB 被拒绝');

  const wideChanges = Array.from({ length: 4 }, (_, index) => {
    const fingerprint = `wide-${index}`;
    return makeChange({
      id: `node-a:${index + 1}:wide`,
      fingerprint,
      logicalClock: index + 1,
      payload: {
        fingerprint,
        taskSummary: 'wide utf8',
        frequency: 1,
        firstSeenAt: 1,
        lastSeenAt: 1,
        successfulPlans: [],
        failureRecords: [],
        confidence: 1,
        avgExecutionTime: 1,
        avgQualityScore: 1,
        bestModelCombination: Object.fromEntries(
          Array.from({ length: 24 }, (_, model) => [`model-${model}`, '密'.repeat(4096)]),
        ),
      },
    });
  });
  const wideBatch = makeBatch(wideChanges);
  for (const change of wideChanges) assertValidChangeEntry(change, 'node-a', 'tenant-a');
  ok(Buffer.byteLength(canonicalSyncJson(wideBatch), 'utf8') > SYNC_MAX_BATCH_BYTES, '多字节批次超过 1 MiB 而字符数未超');
  rejects(() => assertValidSyncBatch(wideBatch), '整批按 UTF-8 字节而非 JS 字符数执行上限');
}

section('联邦批次协议、租户与确定性');
{
  const changes = [
    makeChange(),
    makeChange({ id: 'node-a:2:abce', logicalClock: 2 }),
  ];
  const options = { logicalClock: 2, timestamp: 1234, batchId: 'fed-fixed', tenantId: 'tenant-a' };
  const first = buildFederationBatch('node-a', changes, options);
  const second = buildFederationBatch('node-a', changes, options);
  ok(first.batchHash === second.batchHash, '固定选项下联邦批次哈希确定');
  ok(first.protocolVersion === SYNC_PROTOCOL_VERSION && first.tenantId === 'tenant-a', '联邦批次携带协议与租户身份');
  assertValidSyncBatch(first);
  ok(true, '联邦产物可直接通过同步契约校验');
  const legacy = changes.map(({ tenantId: _tenantId, ...change }) => change);
  const normalized = buildFederationBatch('node-a', legacy, { ...options, tenantId: 'tenant-a' });
  assertValidSyncBatch(normalized);
  ok(normalized.changes.every((change) => change.tenantId === 'tenant-a'), '旧变更缺省租户被显式选项补齐');
  rejects(
    () => buildFederationBatch('node-a', [makeChange({ tenantId: 'tenant-a' }), makeChange({ tenantId: 'tenant-b', id: 'node-a:2:other' })], options),
    '混合租户联邦变更被拒绝',
  );
}

console.log('\n──────────────────────────────────────────────────────────');
if (failed === 0) {
  console.log(`✓ 同步契约验收通过（${passed} 项断言）`);
} else {
  console.error(`✗ ${failed} 项失败（${passed} 项通过）`);
  process.exit(1);
}
