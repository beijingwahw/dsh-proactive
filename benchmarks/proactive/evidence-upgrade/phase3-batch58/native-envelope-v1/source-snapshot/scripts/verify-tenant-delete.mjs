/**
 * verify-tenant-delete.mjs — WP-03 P0-PATH-DELETE：租户删除原子性与路径围栏
 *
 * 证明：
 * 1. 注册与删除路径共用 canonical realpath 围栏：遍历 / 绝对越根 / UNC /
 *    设备路径 / ADS / 保留名 / symlink-junction 逃逸全部拒绝且零改动
 * 2. deleteData 成功路径：记忆工件（JSON/SQLite/WAL/SHM）全部消失，注册表
 *    持久化，审计留痕，重复注册得到全新空库
 * 3. 无 deleteData 的移除保留数据，重新注册可恢复既有模式
 * 4. 注册表持久化失败 → 注册表/数据文件/运行时全部回滚（租户仍在）
 * 5. 永久删除失败 → 同样完整回滚，错误显式且审计记 failed
 * 6. 恶意历史配置（enabled=false）在删除时仍被围栏拒绝，外部文件字节不动
 *
 * 运行：npm run build && node scripts/verify-tenant-delete.mjs
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TenantManager } from '../dist/index.mjs';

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
function mustThrow(operation, label, expected) {
  try {
    operation();
    ok(false, label);
    return undefined;
  } catch (error) {
    const code = error?.code;
    const name = error?.name;
    const good = expected ? (expected.code ? code === expected.code : true) && (expected.name ? name === expected.name : true) : true;
    ok(good, `${label}${expected ? `（${name}${code ? `/${code}` : ''}）` : ''}`);
    return error;
  }
}
function pattern(fingerprint) {
  return {
    fingerprint,
    taskSummary: `任务 ${fingerprint}`,
    frequency: 1,
    firstSeenAt: 1,
    lastSeenAt: 2,
    successfulPlans: [],
    failureRecords: [],
    confidence: 0.5,
    avgExecutionTime: 0,
    avgQualityScore: 0,
  };
}
function tenant(id, root, extra = {}) {
  return { id, name: `租户 ${id}`, workDir: path.join(root, 'work', id), ...extra };
}
function registryTenantIds(dataDir) {
  const file = path.join(dataDir, 'registry.json');
  if (!fs.existsSync(file)) return [];
  return JSON.parse(fs.readFileSync(file, 'utf-8')).tenants.map((t) => t.id);
}
function artifactPaths(dataDir, id) {
  const base = path.join(dataDir, id, 'memory');
  return [path.join(dataDir, id, 'memory.json'), `${base}.db`, `${base}.db-wal`, `${base}.db-shm`];
}
function anyArtifact(dataDir, id) {
  return artifactPaths(dataDir, id).filter((file) => fs.existsSync(file));
}
function quarantineFiles(dataDir) {
  const dir = path.join(dataDir, '.quarantine');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir);
}
function auditOf(manager, action, tenantId) {
  return manager.getTenantAuditLog().filter((entry) => entry.action === action && entry.tenantId === tenantId);
}
function writeMap(dir) {
  const out = new Map();
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isFile()) out.set(entry.name, crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex'));
  }
  return out;
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-wp03-delete-'));
const dataDir = path.join(root, 'tenants');
const manager = new TenantManager(dataDir);

try {
  // ═══════════════ ① 注册路径围栏：恶意 memoryPath / workDir / id ═══════════════
  section('① 注册路径围栏（canonical realpath containment）');

  const alpha = manager.registerTenant(tenant('alpha', root));
  ok(alpha.config.id === 'alpha' && manager.getTenant('alpha') === alpha, '合法租户注册成功并建立运行时');
  ok(alpha.config.workDir === path.resolve(path.join(root, 'work', 'alpha')), 'workDir 被规范化为绝对路径');

  const traversal = mustThrow(
    () => manager.registerTenant(tenant('t-traversal', root, { memoryPath: '../../escape.json' })),
    '相对遍历 memoryPath 被拒绝',
    { name: 'PathContainmentError', code: 'PATH_TRAVERSAL' },
  );
  ok(traversal !== undefined, '遍历拒绝错误携带结构化 code');

  mustThrow(
    () => manager.registerTenant(tenant('t-absolute', root, { memoryPath: path.join(root, 'outside-memory.json') })),
    '绝对路径越出数据根被拒绝',
    { name: 'PathContainmentError', code: 'PATH_OUTSIDE_ROOT' },
  );
  mustThrow(
    () => manager.registerTenant(tenant('t-unc', root, { memoryPath: '\\\\server\\share\\memory.json' })),
    'UNC memoryPath 被拒绝',
    { name: 'PathContainmentError', code: 'PATH_UNC_FORBIDDEN' },
  );
  mustThrow(
    () => manager.registerTenant(tenant('t-device', root, { memoryPath: '\\\\?\\C:\\temp\\memory.json' })),
    'Windows 设备路径 memoryPath 被拒绝',
    { name: 'PathContainmentError', code: 'PATH_DEVICE_FORBIDDEN' },
  );
  mustThrow(
    () => manager.registerTenant(tenant('t-ads', root, { memoryPath: 'memory.json:secret' })),
    'NTFS ADS memoryPath 被拒绝',
    { name: 'PathContainmentError', code: 'PATH_ADS_FORBIDDEN' },
  );
  mustThrow(
    () => manager.registerTenant(tenant('t-reserved', root, { memoryPath: 'NUL.json' })),
    '保留设备名 memoryPath 被拒绝',
    { name: 'PathContainmentError', code: 'PATH_RESERVED_NAME' },
  );
  mustThrow(
    () => manager.registerTenant(tenant('../evil-id', root)),
    '带遍历段的租户 id 被拒绝',
    { name: 'ConfigError' },
  );
  mustThrow(
    () => manager.registerTenant(tenant('slash/id', root)),
    '含路径分隔符的租户 id 被拒绝',
    { name: 'ConfigError' },
  );
  mustThrow(
    () => manager.registerTenant(tenant('CON', root)),
    'Windows 保留设备名租户 id 被拒绝',
    { name: 'ConfigError' },
  );
  const uncWork = mustThrow(
    () => manager.registerTenant({ id: 't-unc-work', name: 'x', workDir: '\\\\server\\share\\project' }),
    'UNC workDir 被拒绝',
    { name: 'ConfigError' },
  );
  ok(uncWork !== undefined, 'workDir 拒绝包为 ConfigError（路径细节在 cause）');

  const outsideDir = path.join(root, 'outside-dir');
  fs.mkdirSync(outsideDir, { recursive: true });
  const linkPath = path.join(dataDir, 'escape-link');
  let linked = false;
  try {
    fs.symlinkSync(outsideDir, linkPath, 'junction');
    linked = true;
  } catch {
    linked = false;
  }
  if (linked) {
    mustThrow(
      () => manager.registerTenant(tenant('t-symlink', root, { memoryPath: path.join(linkPath, 'memory.json') })),
      'junction 逃逸 memoryPath 被拒绝',
      { name: 'PathContainmentError', code: 'PATH_SYMLINK_FORBIDDEN' },
    );
  } else {
    console.log('  - (跳过) 当前环境无法创建 junction；symlink 矩阵由 verify-windows-path-matrix 覆盖');
  }

  ok(registryTenantIds(dataDir).join(',') === 'alpha', '全部非法注册未写入注册表（仅 alpha 在案）');
  ok(fs.readdirSync(dataDir).filter((name) => name.startsWith('t-')).length === 0, '非法注册未创建租户目录');

  // ═══════════════ ② 正常删除：数据工件全部消失 + 审计 + 持久化 ═══════════════
  section('② deleteData 成功路径（工件清空 / 注册表持久化 / 审计）');

  alpha.memory.upsertPattern(pattern('alpha::0.5::seed'));
  alpha.memory.flushSync();
  ok(anyArtifact(dataDir, 'alpha').length >= 1, `alpha 记忆工件已落盘（${anyArtifact(dataDir, 'alpha').map((f) => path.basename(f)).join(', ')}）`);

  const receipt = manager.removeTenant('alpha', true);
  ok(receipt.removed === true && receipt.dataDeleted === true, '删除回执：removed + dataDeleted');
  ok(receipt.deletedArtifacts >= 1, `删除回执确认工件数 deletedArtifacts=${receipt.deletedArtifacts}`);
  ok(manager.getTenant('alpha') === undefined, '运行时已移除');
  ok(registryTenantIds(dataDir).length === 0, '注册表持久化后不再包含 alpha');
  ok(anyArtifact(dataDir, 'alpha').length === 0, 'JSON/SQLite/WAL/SHM 全部不存在');
  ok(quarantineFiles(dataDir).length === 0, '隔离区无残留文件');
  const removeAudit = auditOf(manager, 'remove', 'alpha').at(-1);
  ok(removeAudit?.outcome === 'ok' && /^[0-9a-f]{16}$/.test(removeAudit?.pathFingerprint ?? ''), '成功审计含 ok 与不可逆路径指纹（不泄露绝对路径）');
  ok(!JSON.stringify(manager.getTenantAuditLog()).includes(dataDir), '审计全文不含数据根绝对路径');

  const reloaded = new TenantManager(dataDir);
  ok(reloaded.getTenant('alpha') === undefined, '重启等价（新管理器）后 alpha 不存在');
  ok(reloaded.getTenantAuditLog().some((e) => e.action === 'remove' && e.tenantId === 'alpha' && e.outcome === 'ok'), '审计 JSONL 在管理器重建后仍可读');

  const alphaFresh = reloaded.registerTenant(tenant('alpha', root));
  ok(alphaFresh.memory.getAllTaskPatterns().length === 0, '重新注册得到全新空库（级联删除不是口号）');
  reloaded.removeTenant('alpha', true);

  // ═══════════════ ③ 不删数据的移除保留记忆 ═══════════════
  section('③ 无 deleteData：移除租户但保留记忆');

  const beta = manager.registerTenant(tenant('beta', root));
  beta.memory.upsertPattern(pattern('beta::0.5::keep'));
  beta.memory.flushSync();
  const betaArtifactsBefore = anyArtifact(dataDir, 'beta');
  ok(betaArtifactsBefore.length >= 1, 'beta 工件存在');
  manager.removeTenant('beta');
  ok(manager.getTenant('beta') === undefined, 'beta 运行时移除');
  // dispose 会 checkpoint WAL/SHM 合并进主库，工件集合可能收敛——断言的是数据仍在
  ok(anyArtifact(dataDir, 'beta').length >= 1 && fs.existsSync(path.join(dataDir, 'beta', 'memory.db')), '数据工件保留（dispose 合并 WAL 属正常收敛）');
  ok(quarantineFiles(dataDir).length === 0, '无 deleteData 时未进入隔离区');
  const betaAgain = manager.registerTenant(tenant('beta', root));
  ok(betaAgain.memory.getAllTaskPatterns().some((p) => p.fingerprint === 'beta::0.5::keep'), '重新注册恢复既有模式（数据未被误删）');
  manager.removeTenant('beta', true);

  // ═══════════════ ④ 恶意历史配置：删除被围栏拒绝且外部文件不动 ═══════════════
  section('④ 历史恶意配置（enabled=false）删除围栏');

  const dataDir2 = path.join(root, 'tenants-2');
  fs.mkdirSync(dataDir2, { recursive: true });
  const outsideTarget = path.join(root, 'outside-target.json');
  const outsideBytes = 'outside-secret-payload';
  fs.writeFileSync(outsideTarget, outsideBytes, 'utf-8');
  fs.writeFileSync(
    path.join(dataDir2, 'registry.json'),
    JSON.stringify({
      version: 1,
      tenants: [
        {
          id: 'evil',
          name: 'evil',
          workDir: path.join(root, 'work', 'evil'),
          memoryPath: outsideTarget,
          enabled: false,
          createdAt: 1,
          lastActiveAt: 1,
        },
      ],
      globalDefaults: { qualityThreshold: 0.7, maxRetries: 2, globalTimeout: 300000, aggregationWindow: 5 },
    }),
    'utf-8',
  );
  const manager2 = new TenantManager(dataDir2);
  ok(manager2.getTenant('evil') === undefined, '禁用租户不建立运行时（构造不触碰越界路径）');
  mustThrow(
    () => manager2.removeTenant('evil', true),
    '删除越界 memoryPath 被拒绝',
    { name: 'PathContainmentError', code: 'PATH_OUTSIDE_ROOT' },
  );
  ok(fs.readFileSync(outsideTarget, 'utf-8') === outsideBytes, '外部目标文件字节完全未变');
  ok(registryTenantIds(dataDir2).includes('evil'), '拒绝后租户仍在注册表（未半移除）');
  const deniedAudit = auditOf(manager2, 'delete-data', 'evil').at(-1);
  ok(deniedAudit?.outcome === 'denied' && deniedAudit?.code === 'PATH_OUTSIDE_ROOT', '拒绝入审计（outcome=denied + code）');
  manager2.removeTenant('evil', false);
  ok(!registryTenantIds(dataDir2).includes('evil'), '不使用 deleteData 时仍可安全移除（不触碰外部文件）');
  ok(fs.readFileSync(outsideTarget, 'utf-8') === outsideBytes, '安全移除后外部文件依旧未变');

  // ═══════════════ ⑤ 注册表持久化失败 → 完整回滚 ═══════════════
  section('⑤ 注入注册表持久化失败：数据/注册表/运行时全部回滚');

  const dataDir3 = path.join(root, 'tenants-3');
  const manager3 = new TenantManager(dataDir3);
  const gamma = manager3.registerTenant(tenant('gamma', root));
  gamma.memory.upsertPattern(pattern('gamma::0.5::survive'));
  gamma.memory.flushSync();
  const gammaFiles = writeMap(path.join(dataDir3, 'gamma'));

  const originalRename = fs.renameSync;
  fs.renameSync = function injectedRename(from, to, ...rest) {
    if (typeof to === 'string' && to.endsWith('registry.json')) {
      const error = new Error('injected-registry-rename-failure');
      error.code = 'EIO';
      throw error;
    }
    return originalRename.call(fs, from, to, ...rest);
  };
  try {
    mustThrow(
      () => manager3.removeTenant('gamma', true),
      '注册表持久化失败时移除抛错',
      { name: 'ConfigError' },
    );
  } finally {
    fs.renameSync = originalRename;
  }
  ok(manager3.getTenant('gamma') !== undefined, '运行时回滚（租户仍可访问）');
  ok(registryTenantIds(dataDir3).includes('gamma'), '注册表回滚（gamma 仍在案）');
  ok(JSON.stringify(writeMap(path.join(dataDir3, 'gamma'))) === JSON.stringify(gammaFiles), '记忆工件逐字节恢复');
  ok(manager3.getTenant('gamma').memory.getAllTaskPatterns().some((p) => p.fingerprint === 'gamma::0.5::survive'), '回滚后可读回种子模式（数据未丢）');
  ok(quarantineFiles(dataDir3).length === 0, '回滚后隔离区为空');
  const persistFailAudit = auditOf(manager3, 'remove', 'gamma').at(-1);
  ok(persistFailAudit?.outcome === 'failed' && persistFailAudit?.code === 'REGISTRY_PERSIST_FAILED', '失败审计：REGISTRY_PERSIST_FAILED');
  manager3.removeTenant('gamma', true);
  ok(manager3.getTenant('gamma') === undefined && anyArtifact(dataDir3, 'gamma').length === 0, '恢复注入后正常删除成功');

  // ═══════════════ ⑥ 永久删除失败 → 完整回滚 ═══════════════
  section('⑥ 注入永久删除失败：显式错误 + 完整恢复');

  const dataDir4 = path.join(root, 'tenants-4');
  const manager4 = new TenantManager(dataDir4);
  const delta = manager4.registerTenant(tenant('delta', root));
  delta.memory.upsertPattern(pattern('delta::0.5::recover'));
  delta.memory.flushSync();
  const deltaFiles = writeMap(path.join(dataDir4, 'delta'));

  const originalRm = fs.rmSync;
  fs.rmSync = function injectedRm() {
    const error = new Error('injected-rm-failure');
    error.code = 'EBUSY';
    throw error;
  };
  try {
    mustThrow(
      () => manager4.removeTenant('delta', true),
      '永久删除失败时移除抛错（不报告部分成功）',
      { name: 'ConfigError' },
    );
  } finally {
    fs.rmSync = originalRm;
  }
  ok(manager4.getTenant('delta') !== undefined, 'delta 运行时恢复');
  ok(registryTenantIds(dataDir4).includes('delta'), 'delta 注册表恢复');
  ok(JSON.stringify(writeMap(path.join(dataDir4, 'delta'))) === JSON.stringify(deltaFiles), 'delta 记忆工件逐字节恢复');
  ok(manager4.getTenant('delta').memory.getAllTaskPatterns().some((p) => p.fingerprint === 'delta::0.5::recover'), '恢复后可读回 delta 模式');
  ok(quarantineFiles(dataDir4).length === 0, '失败回滚后无隔离残留');
  const deleteFailAudit = auditOf(manager4, 'delete-data', 'delta').at(-1);
  ok(deleteFailAudit?.outcome === 'failed' && deleteFailAudit?.code === 'DELETE_PERMANENT_FAILED', '失败审计：DELETE_PERMANENT_FAILED');
  const deltaReceipt = manager4.removeTenant('delta', true);
  ok(deltaReceipt.dataDeleted === true && anyArtifact(dataDir4, 'delta').length === 0, '恢复注入后正常删除成功');

  // ═══════════════ ⑦ 审计完整性与错误路径 ═══════════════
  section('⑦ 审计与错误路径');

  mustThrow(
    () => manager.removeTenant('missing-tenant', true),
    '移除不存在的租户被拒绝',
    { name: 'ConfigError' },
  );
  const missingAudit = auditOf(manager, 'remove', 'missing-tenant').at(-1);
  ok(missingAudit?.outcome === 'denied' && missingAudit?.code === 'TENANT_NOT_FOUND', '不存在租户的拒绝也入审计');
  const reloaded2 = new TenantManager(dataDir);
  ok(reloaded2.getTenantAuditLog().some((e) => e.tenantId === 'missing-tenant' && e.outcome === 'denied'), '拒绝审计持久化到 JSONL');
} finally {
  try {
    manager.dispose();
  } catch {
    /* 忽略清理异常 */
  }
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    /* Windows 句柄延迟释放不阻塞结论 */
  }
}

console.log('\n' + '═'.repeat(60));
if (failed === 0) {
  console.log(`WP03-TENANT-DELETE RESULT PASS — assertions ${passed}, passed ${passed}, failed 0`);
} else {
  console.error(`WP03-TENANT-DELETE RESULT FAIL — assertions ${passed + failed}, passed ${passed}, failed ${failed}`);
  process.exit(1);
}