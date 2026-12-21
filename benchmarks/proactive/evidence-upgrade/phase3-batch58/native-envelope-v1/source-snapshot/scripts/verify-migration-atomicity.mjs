/**
 * verify-migration-atomicity.mjs — WP-04/WP-11 迁移原子性与租户授权
 *
 * 证明：
 * 1. 版本 999 / 来源元数据缺失 / 来源实例未授权 / 校验和篡改全部在第一次
 *    写入之前拒绝（写方法调用计数为 0，目标库零污染）
 * 2. 中段失败（模型画像写入抛错）→ 整批回滚，rolledBack=true、计数归零、
 *    内存状态深度相等、磁盘工件逐字节不变（防抖落盘不会复活中间态）
 * 3. 租户授权：包声明租户必须显式目标；跨租户默认拒绝；显式 allowCrossTenant
 *    且两端均在授权集合内才放行
 * 4. tenantFilter 在导出与导入两侧都是可执行的围栏：子集导出不含越权记录，
 *    导入排除计数可证明（被排除租户不要求导入方持有权限）
 * 5. 文件路径围栏（pathRoot）拒绝越根/遍历；原子写出失败主文件不切换、无 tmp 残留
 * 6. migrateBetweenTenants 自动授权口径正确
 *
 * 运行：npm run build && node scripts/verify-migration-atomicity.mjs
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LongTermMemory, MigrationTool } from '../dist/index.mjs';

process.setMaxListeners(0);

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
async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}
function stable(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => stable(v)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
}
function canonicalStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalStringify(v)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(value[k])}`).join(',')}}`;
}
function checksumOf(data) {
  return crypto.createHash('sha256').update(canonicalStringify(data)).digest('hex');
}
function stateOf(m) {
  return stable({
    patterns: m.getAllTaskPatterns(),
    profiles: m.getAllModelProfiles(),
    feedback: m.getAllDecisionFeedback(),
    semantic: m.getAllSemanticMemories(),
    procedural: m.getAllProceduralMemories(),
    stats: m.getGlobalStats(),
  });
}
function pattern(fingerprint, extra = {}) {
  return {
    fingerprint,
    taskSummary: `任务 ${fingerprint}`,
    frequency: 2,
    firstSeenAt: 1,
    lastSeenAt: 2,
    successfulPlans: [],
    failureRecords: [],
    confidence: 0.6,
    avgExecutionTime: 10,
    avgQualityScore: 0.8,
    ...extra,
  };
}
function profile(id, extra = {}) {
  return {
    id,
    name: `模型 ${id}`,
    taskHistory: {
      code: { totalCalls: 6, successCount: 5, totalLatency: 600, totalQualityScore: 5.1, avgQualityScore: 0.85, lastCalledAt: 9 },
    },
    costEfficiency: { code: 1.2 },
    bestTaskType: 'code',
    worstTaskType: 'doc',
    stability: 0.8,
    ...extra,
  };
}
function feedback(id, extra = {}) {
  return {
    id,
    timestamp: 5,
    signalType: 'threshold',
    signalDescription: '信号',
    decision: 'execute',
    outcome: 'good',
    outcomeReason: '结果',
    ...extra,
  };
}
function semantic(id, extra = {}) {
  return {
    id,
    domain: 'feature-correlation',
    statement: `规律 ${id}`,
    taskTypes: [],
    conditions: [],
    conclusion: { type: 'parameter-tuning', value: 1, rationale: '测试' },
    confidence: 0.8,
    supportCount: 2,
    sourceFingerprints: [],
    distilledAt: 1,
    appliedTotal: 0,
    appliedSuccesses: 0,
    ...extra,
  };
}
function procedural(id, extra = {}) {
  return {
    id,
    kind: 'scheduling',
    name: `规则 ${id}`,
    taskTypes: [],
    conditions: [],
    action: { type: 'enable-cot', params: {}, rationale: '测试' },
    confidence: 0.8,
    supportCount: 2,
    sourceFingerprints: [],
    distilledAt: 1,
    appliedTotal: 0,
    appliedSuccesses: 0,
    ...extra,
  };
}
function spyWrites(m) {
  const methods = ['upsertPattern', 'upsertModelProfile', 'appendFeedback', 'upsertSemanticMemory', 'upsertProceduralMemory', 'mergeGlobalStats', 'removePattern'];
  const calls = [];
  const originals = new Map();
  for (const name of methods) {
    originals.set(name, m[name]);
    m[name] = (...args) => {
      calls.push(name);
      return originals.get(name).apply(m, args);
    };
  }
  return {
    calls,
    restore() {
      for (const [name, original] of originals) m[name] = original;
    },
  };
}
function fileHashes(dir) {
  const out = new Map();
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    out.set(entry.name, crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, entry.name))).digest('hex'));
  }
  return out;
}
function hashesEqual(a, b) {
  if (a.size !== b.size) return false;
  for (const [key, value] of a) if (b.get(key) !== value) return false;
  return true;
}
function mustThrow(operation, label, pattern) {
  try {
    operation();
    ok(false, label);
    return undefined;
  } catch (error) {
    const text = `${error?.name}: ${error?.message ?? ''}${error?.code ? ` [${error.code}]` : ''}`;
    ok(pattern ? pattern.test(text) : true, `${label}（${text.slice(0, 80)}）`);
    return error;
  }
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-wp04-migration-'));
const tool = new MigrationTool('verify-migration-atomicity');
const memories = [];
function openMemory(name, subdir = name) {
  const dir = path.join(root, subdir);
  fs.mkdirSync(dir, { recursive: true });
  const memory = new LongTermMemory(path.join(dir, 'memory.json'));
  memories.push(memory);
  return memory;
}

try {
  // ═══════════ ① 建源：五类记录齐全的迁移包 ═══════════
  section('① 迁移包与源数据准备');

  const source = openMemory('source');
  source.upsertPattern(pattern('src::0.5::a'));
  source.upsertPattern(pattern('src::0.5::b'));
  source.upsertModelProfile(profile('model-src'));
  source.appendFeedback(feedback('fb-src'));
  source.upsertSemanticMemory(semantic('sem-src'), { bypassConflictGate: true });
  source.upsertProceduralMemory(procedural('proc-src'), { bypassConflictGate: true });
  source.flushSync();

  const pkgAll = tool.exportFromMemory(source, { instanceName: 'verify-source' });
  ok(pkgAll.version === 1 && typeof pkgAll.checksum === 'string' && pkgAll.checksum.length === 64, '包版本/校验和字段形状正确');
  ok(pkgAll.data.taskPatterns?.length === 2 && pkgAll.data.modelProfiles?.length === 1 && pkgAll.data.decisionFeedback?.length === 1 && pkgAll.data.semanticMemories?.length === 1 && pkgAll.data.proceduralMemories?.length === 1, '五类记录全部进入导出包（含语义/程序记忆）');

  // ═══════════ ② 写入前闸门矩阵：零写入拒绝 ═══════════
  section('② 写入前闸门：版本/来源/校验和 → 目标零写入');

  const gateTarget = openMemory('gate-target');
  gateTarget.upsertPattern(pattern('gate::0.5::local'));
  const gateSpy = spyWrites(gateTarget);

  const version999 = JSON.parse(JSON.stringify(pkgAll));
  version999.version = 999;
  const versionReport = tool.importToMemory(gateTarget, version999, 'merge');
  ok(versionReport.success === false && versionReport.errors.some((e) => /不支持的迁移包版本/.test(e)), '版本 999 在写入前被拒绝');

  const badSource = JSON.parse(JSON.stringify(pkgAll));
  badSource.source.instanceId = '   ';
  const sourceReport = tool.importToMemory(gateTarget, badSource, 'merge');
  ok(sourceReport.success === false && sourceReport.errors.some((e) => /来源元数据/.test(e)), '来源 instanceId 空白被拒绝');

  const notAllowedReport = tool.importToMemory(gateTarget, pkgAll, { strategy: 'merge', allowedSourceInstances: ['other-instance'] });
  ok(notAllowedReport.success === false && notAllowedReport.errors.some((e) => /来源实例未获授权/.test(e)), '来源实例不在白名单被拒绝');

  const tampered = JSON.parse(JSON.stringify(pkgAll));
  tampered.data.taskPatterns[0].frequency = 999;
  const tamperReport = tool.importToMemory(gateTarget, tampered, 'merge');
  ok(tamperReport.success === false && tamperReport.errors.some((e) => /校验和/.test(e)), '校验和篡改被拒绝');

  ok(gateSpy.calls.length === 0, `全部闸门拒绝发生在第一次写入之前（写调用 ${gateSpy.calls.length} 次，期望 0）`);
  gateSpy.restore();
  ok(gateTarget.getAllTaskPatterns().length === 1 && gateTarget.getAllTaskPatterns()[0].fingerprint === 'gate::0.5::local', '目标库保持导入前原样');

  // ═══════════ ③ 中段失败 → 整批回滚（内存 + 磁盘字节） ═══════════
  section('③ 中段失败：rolledBack + 计数归零 + 磁盘逐字节不变');

  const atomicTarget = openMemory('atomic-target', 'atomic-target');
  atomicTarget.upsertPattern(pattern('atomic::0.5::local'));
  atomicTarget.flushSync();
  const beforeState = stateOf(atomicTarget);
  const atomicDir = path.join(root, 'atomic-target');
  const beforeHashes = fileHashes(atomicDir);
  ok(beforeHashes.size >= 1, `目标库已有落盘工件（${[...beforeHashes.keys()].join(', ')}）`);

  const originalUpsertProfile = atomicTarget.upsertModelProfile;
  atomicTarget.upsertModelProfile = function injectedMidImportFailure() {
    throw new Error('injected-mid-import-failure');
  };
  let atomicReport;
  try {
    atomicReport = tool.importToMemory(atomicTarget, pkgAll, 'overwrite');
  } finally {
    atomicTarget.upsertModelProfile = originalUpsertProfile;
  }
  ok(atomicReport.success === false, '中段失败报告 success=false');
  ok(atomicReport.rolledBack === true, '报告明确 rolledBack=true（不是静默部分导入）');
  ok(atomicReport.imported.patterns === 0 && atomicReport.imported.modelProfiles === 0 && atomicReport.imported.feedback === 0 && atomicReport.imported.semantic === 0 && atomicReport.imported.procedural === 0, '回滚后五类写入计数全部归零');
  ok(atomicReport.errors.some((e) => /injected-mid-import-failure/.test(e)), '注入错误进入 errors 聚合');
  ok(stateOf(atomicTarget) === beforeState, '内存状态恢复为导入前快照（深度相等）');

  await sleep(800);
  const afterHashes = fileHashes(atomicDir);
  ok(hashesEqual(beforeHashes, afterHashes), '磁盘工件逐字节不变（防抖落盘未复活中间态）');
  ok(!fs.readdirSync(atomicDir).some((name) => name.includes('.tmp.')), '无临时文件残留');

  const controlReport = tool.importToMemory(atomicTarget, pkgAll, 'merge');
  ok(controlReport.success === true, '对照组：移除注入后同一包导入成功');
  ok(controlReport.imported.patterns === 2 && controlReport.imported.modelProfiles === 1 && controlReport.imported.semantic === 1 && controlReport.imported.procedural === 1 && controlReport.imported.feedback === 1, `对照组五类计数正确（${JSON.stringify(controlReport.imported)}）`);
  ok(controlReport.rolledBack === false, '成功路径 rolledBack=false');

  // ═══════════ ④ 租户授权矩阵 ═══════════
  section('④ 租户授权：显式目标 / 跨租户默认拒绝 / 显式放行');

  const tenantSource = openMemory('tenant-source');
  tenantSource.upsertPattern(pattern('ta::0.5::one', { tenantId: 'tenant-a' }));
  tenantSource.upsertPattern(pattern('ta::0.5::two', { tenantId: 'tenant-a' }));
  tenantSource.appendFeedback(feedback('fb-ta', { tenantId: 'tenant-a' }));
  const pkgTenant = tool.exportFromMemory(tenantSource, { tenantId: 'tenant-a', includeGlobalStats: false });
  ok(pkgTenant.scope.tenantId === 'tenant-a' && pkgTenant.data.taskPatterns?.length === 2, '租户包携带 scope.tenantId 与带标记记录');

  const authTarget = openMemory('auth-target');
  const authSpy = spyWrites(authTarget);
  const noAuth = tool.importToMemory(authTarget, pkgTenant, 'merge');
  ok(noAuth.success === false && noAuth.errors.some((e) => /必须显式提供 targetTenantId 授权/.test(e)), '无授权导入租户包被拒绝');
  const crossDenied = tool.importToMemory(authTarget, pkgTenant, {
    strategy: 'merge',
    authorization: { targetTenantId: 'tenant-b', allowedTenantIds: ['tenant-b'] },
  });
  ok(crossDenied.success === false && crossDenied.errors.some((e) => /跨租户迁移未授权/.test(e)), '跨租户未授权被拒绝');
  ok(authSpy.calls.length === 0, '两次拒绝均零写入');
  authSpy.restore();

  const crossAllowed = tool.importToMemory(authTarget, pkgTenant, {
    strategy: 'merge',
    authorization: { targetTenantId: 'tenant-b', allowedTenantIds: ['tenant-a', 'tenant-b'], allowCrossTenant: true },
  });
  ok(crossAllowed.success === true && crossAllowed.imported.patterns === 2, '显式 allowCrossTenant 且两端授权 → 跨租户导入成功');
  ok(crossAllowed.tenant?.crossTenant === true && crossAllowed.tenant?.packageTenantId === 'tenant-a' && crossAllowed.tenant?.targetTenantId === 'tenant-b', '报告记录跨租户口径（tenant-a → tenant-b）');

  const sameTenantTarget = openMemory('same-tenant-target');
  const sameTenant = tool.importToMemory(sameTenantTarget, pkgTenant, {
    strategy: 'merge',
    authorization: { targetTenantId: 'tenant-a', allowedTenantIds: ['tenant-a'] },
  });
  ok(sameTenant.success === true && sameTenantTarget.getAllTaskPatterns().length === 2, '同租户显式授权导入成功');
  ok(sameTenantTarget.getAllTaskPatterns().every((p) => p.tenantId === 'tenant-a'), '租户标记随记录保留');

  // ═══════════ ⑤ tenantFilter 双侧围栏与排除计数 ═══════════
  section('⑤ tenantFilter：导出子集 + 导入排除计数');

  const mixed = openMemory('mixed-source');
  mixed.upsertPattern(pattern('mix::0.5::a', { tenantId: 'tenant-a' }));
  mixed.upsertPattern(pattern('mix::0.5::b', { tenantId: 'tenant-b' }));
  mixed.upsertPattern(pattern('mix::0.5::untagged'));
  const unfiltered = tool.exportFromMemory(mixed, { includeGlobalStats: false });
  const filtered = tool.exportFromMemory(mixed, { tenantId: 'tenant-a', tenantFilter: ['tenant-a'], includeGlobalStats: false });
  ok(unfiltered.data.taskPatterns?.length === 3, `无过滤导出含全部 3 条记录`);
  ok(filtered.data.taskPatterns?.length === 2, 'tenantFilter=[tenant-a] 导出仅含 tenant-a 标记 + 继承实例租户的未标记记录');
  ok(!filtered.data.taskPatterns.some((p) => p.tenantId === 'tenant-b'), 'tenantFilter 导出不含 tenant-b 记录（导出围栏可执行）');

  // 手工构造“越权包”：scope 声明过滤，但 data 里仍有 tenant-b 记录与租户配置
  const mixedPkg = JSON.parse(JSON.stringify(unfiltered));
  mixedPkg.scope.tenantFilter = ['tenant-a'];
  mixedPkg.data.tenants = [
    { id: 'tenant-a', name: 'A', workDir: path.join(root, 'wa'), memoryPath: 'a/memory.json', enabled: true, createdAt: 1, lastActiveAt: 1 },
    { id: 'tenant-b', name: 'B', workDir: path.join(root, 'wb'), memoryPath: 'b/memory.json', enabled: true, createdAt: 1, lastActiveAt: 1 },
  ];
  mixedPkg.checksum = checksumOf(mixedPkg.data);

  const filterTarget = openMemory('filter-target');
  const filterSpy = spyWrites(filterTarget);
  const filterReport = tool.importToMemory(filterTarget, mixedPkg, {
    strategy: 'merge',
    authorization: { targetTenantId: 'tenant-a', allowedTenantIds: ['tenant-a'] },
  });
  ok(filterReport.success === true, 'tenantFilter 导入成功（被排除租户不要求导入方持有权限）');
  ok(filterReport.excluded === 3, `排除计数可证明 excluded=${filterReport.excluded}（tenant-b 记录 + 未标记记录 + tenant-b 配置）`);
  ok(filterTarget.getAllTaskPatterns().length === 1 && filterTarget.getAllTaskPatterns()[0].fingerprint === 'mix::0.5::a', '仅 tenant-a 记录落库（tenant-b 与未标记记录均被排除）');
  ok(filterSpy.calls.filter((name) => name === 'upsertPattern').length === 1, '写入调用恰好 1 次（越权记录从未进入写入路径）');
  filterSpy.restore();

  // ═══════════ ⑥ 文件路径围栏 + 原子写出 ═══════════
  section('⑥ pathRoot 围栏、原子写出、importFromFile 授权');

  const ioRoot = path.join(root, 'io-root');
  fs.mkdirSync(ioRoot, { recursive: true });
  const insidePkg = path.join(ioRoot, 'pkg.json');
  tool.exportToFile(source, insidePkg, { pathRoot: ioRoot, includeGlobalStats: false });
  ok(fs.existsSync(insidePkg), 'pathRoot 内的原子导出成功');
  ok(!fs.readdirSync(ioRoot).some((name) => name.includes('.tmp.')), '导出成功无 tmp 残留');

  mustThrow(
    () => tool.exportToFile(source, path.join(root, 'outside-pkg.json'), { pathRoot: ioRoot }),
    '导出目标越出 pathRoot 被拒绝',
    /越出允许的迁移根目录/,
  );
  mustThrow(
    () => tool.exportFromFile(path.join(root, 'outside-pkg.json'), { pathRoot: ioRoot }),
    '读取越出 pathRoot 被拒绝',
    /越出允许的迁移根目录/,
  );
  mustThrow(
    () => tool.importFromFile(openMemory('io-target-1'), '../escape.json', { pathRoot: ioRoot }),
    'importFromFile 相对遍历被拒绝',
    /越出允许的迁移根目录/,
  );
  mustThrow(
    () => tool.exportFromFile(insidePkg, { pathRoot: ioRoot, allowedSourceInstances: ['nobody'] }),
    '文件读取同样执行来源白名单闸门',
    /来源实例未获授权/,
  );

  // 原子写出失败：主文件不切换 + tmp 清理
  const atomicOut = path.join(ioRoot, 'atomic-out.json');
  fs.writeFileSync(atomicOut, 'old-content', 'utf-8');
  const originalRename = fs.renameSync;
  fs.renameSync = function injectedRenameFailure(from, to, ...rest) {
    if (typeof to === 'string' && to.endsWith('atomic-out.json')) {
      const error = new Error('injected-rename-failure');
      error.code = 'EIO';
      throw error;
    }
    return originalRename.call(fs, from, to, ...rest);
  };
  try {
    mustThrow(
      () => tool.exportToFile(source, atomicOut, { pathRoot: ioRoot }),
      '原子导出 rename 失败时抛错',
      /迁移包写出失败/,
    );
  } finally {
    fs.renameSync = originalRename;
  }
  ok(fs.readFileSync(atomicOut, 'utf-8') === 'old-content', '写出失败后主文件保持旧内容（未切换）');
  ok(!fs.readdirSync(ioRoot).some((name) => name.includes('.tmp.')), '写出失败后 tmp 清理完毕');

  const fileTarget = openMemory('file-target');
  const fileReport = tool.importFromFile(fileTarget, 'pkg.json', { pathRoot: ioRoot, strategy: 'merge' });
  ok(fileReport.success === true && fileReport.imported.patterns === 2, 'importFromFile 在围栏内成功导入');

  // ═══════════ ⑦ migrateBetweenTenants 授权口径 ═══════════
  section('⑦ migrateBetweenTenants 显式与旧式口径');

  const mtSource = openMemory('mt-source');
  mtSource.upsertPattern(pattern('mt::0.5::a', { tenantId: 'tenant-a' }));
  const mtTarget = openMemory('mt-target');
  const mtReport = tool.migrateBetweenTenants(mtSource, mtTarget, { sourceTenantId: 'tenant-a', targetTenantId: 'tenant-b' });
  ok(mtReport.success === true && mtTarget.getAllTaskPatterns().length === 1, '跨租户迁移（显式两端）自动授权成功');
  ok(mtReport.tenant?.crossTenant === true, '迁移报告标注跨租户');
  const mtLegacyTarget = openMemory('mt-legacy-target');
  const legacySource = openMemory('legacy-source');
  legacySource.upsertPattern(pattern('legacy::0.5::a'));
  const legacyReport = tool.migrateBetweenTenants(legacySource, mtLegacyTarget, {});
  ok(legacyReport.success === true && mtLegacyTarget.getAllTaskPatterns().length === 1, '无租户语义的旧式迁移保持可用（向后兼容）');

  // ═══════════ ⑧ LongTermMemory.transaction 原语 ═══════════
  section('⑧ transaction 原语：抛错恢复快照与索引');

  const txn = openMemory('txn-target');
  txn.upsertPattern(pattern('txn::0.5::base'));
  const txnBefore = stateOf(txn);
  let thrown = false;
  try {
    txn.transaction(() => {
      txn.upsertPattern(pattern('txn::0.5::ghost'));
      txn.upsertModelProfile(profile('ghost-model'));
      throw new Error('transaction-boom');
    });
  } catch (error) {
    thrown = /transaction-boom/.test(error.message);
  }
  ok(thrown, 'transaction 将操作异常原样重抛');
  ok(stateOf(txn) === txnBefore, 'transaction 回滚后状态深度相等（无 ghost 记录）');
  ok(txn.getModelProfile('ghost-model') === undefined, '索引同步回滚（按 id 查询不到 ghost）');
  const txnCommit = txn.transaction(() => {
    txn.upsertPattern(pattern('txn::0.5::committed'));
    return 'ok';
  });
  ok(txnCommit === 'ok' && txn.getAllTaskPatterns().some((p) => p.fingerprint === 'txn::0.5::committed'), '成功事务正常提交');
} finally {
  for (const memory of memories) {
    try {
      memory.dispose();
    } catch {
      /* 清理尽力而为 */
    }
  }
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    /* Windows 句柄延迟释放不阻塞结论 */
  }
}

console.log('\n' + '═'.repeat(60));
if (failed === 0) {
  console.log(`WP11-MIGRATION-ATOMICITY RESULT PASS — assertions ${passed}, passed ${passed}, failed 0`);
} else {
  console.error(`WP11-MIGRATION-ATOMICITY RESULT FAIL — assertions ${passed + failed}, passed ${passed}, failed ${failed}`);
  process.exit(1);
}