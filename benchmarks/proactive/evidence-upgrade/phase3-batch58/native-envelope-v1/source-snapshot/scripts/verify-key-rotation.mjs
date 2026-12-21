// 运行：node --import tsx scripts/verify-key-rotation.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CryptoEngine } from '../src/security/crypto-engine.ts';

let passed = 0;
let failed = 0;
function ok(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  ✗ ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
function rejects(fn) {
  assert.throws(fn);
}
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-key-rotation-'));
const file = (name) => path.join(root, name);
const base = { enabled: true, sensitiveFields: [], fullFileEncryption: true };
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

try {
  console.log('■ WP03-06 密钥轮换：事务提交、旧钥宽限、版本信封与回滚日志');
  ok('GCM 轮换成功后文件/内存/指纹一致，旧钥宽限与跨实例恢复成立', () => {
    const target = file('gcm.json');
    let now = 1_000;
    const engine = new CryptoEngine({
      ...base,
      masterKey: 'rotation-old-key',
      algorithm: 'aes-256-gcm',
      keyRotationGraceMs: 1_000,
      keyRotationClock: () => now,
    });
    engine.writeEncrypted(target, { value: 1 });
    const oldPayload = engine.encryptFile('old-version-data');
    const oldFingerprint = engine.getKeyFingerprint();
    const result = engine.rotateKey(target, 'rotation-new-key');
    assert.equal(result.success, true);
    assert.equal(result.keyRotated, true);
    assert.deepEqual(engine.readEncrypted(target).data, { value: 1 });
    assert.equal(engine.getKeyFingerprint() === oldFingerprint, false);
    assert.equal(JSON.parse(fs.readFileSync(target, 'utf-8')).keyVersion, 2);
    assert.equal(engine.decryptFile(oldPayload), 'old-version-data');
    rejects(() => engine.decryptFile({ ...oldPayload, keyVersion: 2 }));
    const revived = new CryptoEngine({
      ...base,
      masterKey: 'rotation-new-key',
      rotatedKeys: ['rotation-old-key'],
      algorithm: 'aes-256-gcm',
    });
    assert.deepEqual(revived.readEncrypted(target).data, { value: 1 });
    now += 1_001;
    rejects(() => engine.decryptFile(oldPayload));
    assert.equal(fs.existsSync(`${target}.rotate-journal.json`), false);
  });

  ok('字段级加密轮换保留非敏感字段并迁移敏感字段', () => {
    const target = file('fields.json');
    const engine = new CryptoEngine({
      ...base,
      masterKey: 'field-old-key',
      algorithm: 'aes-256-cbc',
      sensitiveFields: ['secret'],
      fullFileEncryption: false,
    });
    engine.writeEncrypted(target, { secret: 'field-secret', public: 9 });
    assert.equal(engine.rotateKey(target, 'field-new-key').success, true);
    const raw = JSON.parse(fs.readFileSync(target, 'utf-8'));
    assert.equal(raw.public, 9);
    assert.equal(raw.secret.__encrypted, true);
    assert.equal(raw.secret.keyVersion, 2);
    assert.equal(typeof raw.secret.mac, 'string');
    assert.deepEqual(engine.readEncrypted(target).data, { secret: 'field-secret', public: 9 });
  });

  ok('CBC 轮换后仍由 MAC 认证，旧版本篡改拒绝', () => {
    const target = file('cbc.json');
    const engine = new CryptoEngine({ ...base, masterKey: 'cbc-old', algorithm: 'aes-256-cbc', keyRotationClock: () => 1 });
    engine.writeEncrypted(target, { value: 2 });
    const oldPayload = engine.encryptFile('cbc-old-data');
    assert.equal(engine.rotateKey(target, 'cbc-new').success, true);
    const current = JSON.parse(fs.readFileSync(target, 'utf-8'));
    assert.equal(engine.decryptFile(current), JSON.stringify({ value: 2 }));
    rejects(() => engine.decryptFile({ ...current, mac: '00'.repeat(32) }));
    assert.equal(engine.decryptFile(oldPayload), 'cbc-old-data');
  });

  ok('rename 前失败：文件与内存不变，回滚日志只含哈希与路径', () => {
    const target = file('pre-rename-failure.json');
    const engine = new CryptoEngine({ ...base, masterKey: 'pre-old', algorithm: 'aes-256-gcm' });
    engine.writeEncrypted(target, { value: 3 });
    const before = fs.readFileSync(target);
    const fingerprint = engine.getKeyFingerprint();
    const originalRename = fs.renameSync;
    fs.renameSync = (src, dst) => {
      if (dst === target && String(src).includes('.tmp.')) throw new Error('injected-pre-rename-failure');
      return originalRename(src, dst);
    };
    let result;
    try {
      result = engine.rotateKey(target, 'pre-new');
    } finally {
      fs.renameSync = originalRename;
    }
    assert.equal(result.success, false);
    assert.deepEqual(fs.readFileSync(target), before);
    assert.equal(engine.getKeyFingerprint(), fingerprint);
    assert.deepEqual(engine.readEncrypted(target).data, { value: 3 });
    const journalPath = `${target}.rotate-journal.json`;
    const journalText = fs.readFileSync(journalPath, 'utf-8');
    const journal = JSON.parse(journalText);
    assert.equal(journal.previousSha256, sha256(before));
    assert.match(journal.nextSha256, /^[0-9a-f]{64}$/);
    assert.equal(journalText.includes('pre-old'), false);
    assert.equal(journalText.includes('pre-new'), false);
    assert.equal(fs.existsSync(journal.backupPath), true);
  });

  ok('rename 后失败：自动恢复旧文件且不提交新密钥', () => {
    const target = file('post-rename-failure.json');
    const engine = new CryptoEngine({ ...base, masterKey: 'post-old', algorithm: 'aes-256-gcm' });
    engine.writeEncrypted(target, { value: 4 });
    const before = fs.readFileSync(target);
    const fingerprint = engine.getKeyFingerprint();
    const originalRename = fs.renameSync;
    let injected = false;
    fs.renameSync = (src, dst) => {
      originalRename(src, dst);
      if (!injected && dst === target && String(src).includes('.tmp.')) {
        injected = true;
        throw new Error('injected-post-rename-failure');
      }
    };
    let result;
    try {
      result = engine.rotateKey(target, 'post-new');
    } finally {
      fs.renameSync = originalRename;
    }
    assert.equal(injected, true);
    assert.equal(result.success, false);
    assert.deepEqual(fs.readFileSync(target), before);
    assert.equal(engine.getKeyFingerprint(), fingerprint);
    assert.deepEqual(engine.readEncrypted(target).data, { value: 4 });
    assert.equal(fs.existsSync(`${target}.rotate-journal.json`), true);
  });

  ok('空新密钥与缺省零宽限均失败关闭', () => {
    const target = file('invalid-key.json');
    let now = 10;
    const engine = new CryptoEngine({
      ...base,
      masterKey: 'zero-grace-old',
      algorithm: 'aes-256-gcm',
      keyRotationClock: () => now,
    });
    engine.writeEncrypted(target, { value: 5 });
    const before = fs.readFileSync(target);
    const oldPayload = engine.encryptFile('zero-grace-data');
    assert.equal(engine.rotateKey(target, '').success, false);
    assert.deepEqual(fs.readFileSync(target), before);
    assert.equal(engine.rotateKey(target, 'zero-grace-new', false).success, true);
    now += 1;
    rejects(() => engine.decryptFile(oldPayload));
  });

  ok('主密钥轮换后信封按 masterKeyVersion 寻址，旧钥随宽限退役', () => {
    const target = file('envelope-rotation.json');
    let now = 2_000;
    const engine = new CryptoEngine({
      ...base,
      masterKey: 'envelope-old-master',
      algorithm: 'aes-256-gcm',
      keyRotationGraceMs: 1_000,
      keyRotationClock: () => now,
      envelope: { rotateEveryNOperations: 1, graceMs: 5_000, clock: () => now },
    });
    engine.writeEncrypted(target, { value: 6 });
    const oldEnvelope = engine.encryptEnvelope('old-envelope-data');
    assert.equal(engine.rotateKey(target, 'envelope-new-master').success, true);
    const newEnvelope = engine.encryptEnvelope('new-envelope-data');
    assert.equal(oldEnvelope.masterKeyVersion, 1);
    assert.equal(newEnvelope.masterKeyVersion, 2);
    assert.equal(engine.decryptEnvelope(newEnvelope), 'new-envelope-data');
    assert.equal(engine.decryptEnvelope(oldEnvelope), 'old-envelope-data');
    now += 1_001;
    rejects(() => engine.decryptEnvelope(oldEnvelope));
    assert.equal(engine.decryptEnvelope(newEnvelope), 'new-envelope-data');
  });

  ok('非法宽限配置在构造时拒绝', () => {
    for (const grace of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      rejects(() => new CryptoEngine({ ...base, masterKey: 'x', algorithm: 'aes-256-gcm', keyRotationGraceMs: grace }));
    }
  });
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(`\n${failed === 0 ? 'PASS' : 'FAIL'} ${passed} / ${failed} —— 密钥轮换事务验证`);
if (failed > 0) process.exitCode = 1;
