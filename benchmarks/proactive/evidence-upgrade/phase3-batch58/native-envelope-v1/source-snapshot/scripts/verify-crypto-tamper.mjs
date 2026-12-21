// 运行：node --import tsx scripts/verify-crypto-tamper.mjs
import assert from 'node:assert/strict';
import { CryptoEngine } from '../src/security/crypto-engine.ts';
import {
  authenticatedDecrypt,
  authenticatedEncrypt,
} from '../src/security/authenticated-crypto.ts';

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
function flipHex(value) {
  const bytes = Buffer.from(value, 'hex');
  bytes[0] ^= 1;
  return bytes.toString('hex');
}
const base = { enabled: true, masterKey: 'tamper-test-key', algorithm: 'aes-256-gcm', sensitiveFields: ['secret'], fullFileEncryption: true };
const key = Buffer.alloc(32, 7);

console.log('■ WP03-06 认证密文：IV/密文/标签/算法/版本/分级元数据负矩阵');
ok('GCM 与 CBC 整文件往返；CBC 使用独立 MAC 且不伪装成 GCM tag', () => {
  for (const algorithm of ['aes-256-gcm', 'aes-256-cbc']) {
    const engine = new CryptoEngine({ ...base, algorithm });
    const payload = engine.encryptFile('authenticated-file-plaintext');
    assert.equal(engine.decryptFile(payload), 'authenticated-file-plaintext');
    if (algorithm === 'aes-256-gcm') assert.match(payload.tag, /^[0-9a-f]{32}$/);
    else {
      assert.equal(payload.tag, undefined);
      assert.match(payload.mac, /^[0-9a-f]{64}$/);
    }
  }
});
ok('整文件 IV、密文和认证标签篡改全部失败关闭', () => {
  for (const algorithm of ['aes-256-gcm', 'aes-256-cbc']) {
    const engine = new CryptoEngine({ ...base, algorithm });
    const payload = engine.encryptFile('do-not-return-on-tamper');
    rejects(() => engine.decryptFile({ ...payload, iv: flipHex(payload.iv) }));
    rejects(() => engine.decryptFile({ ...payload, ciphertext: flipHex(payload.ciphertext) }));
    rejects(() => engine.decryptFile({ ...payload, [algorithm === 'aes-256-gcm' ? 'tag' : 'mac']: flipHex(payload[algorithm === 'aes-256-gcm' ? 'tag' : 'mac']) }));
    rejects(() => engine.decryptFile({ ...payload, tag: undefined, mac: undefined }));
  }
});
ok('整文件算法与密钥版本元数据不可篡改', () => {
  for (const algorithm of ['aes-256-gcm', 'aes-256-cbc']) {
    const engine = new CryptoEngine({ ...base, algorithm });
    const payload = engine.encryptFile('metadata-binding');
    rejects(() => engine.decryptFile({ ...payload, algorithm: algorithm === 'aes-256-gcm' ? 'aes-256-cbc' : 'aes-256-gcm' }));
    rejects(() => engine.decryptFile({ ...payload, keyVersion: payload.keyVersion + 1 }));
  }
});
ok('字段级密文认证且敏感字段往返', () => {
  for (const algorithm of ['aes-256-gcm', 'aes-256-cbc']) {
    const engine = new CryptoEngine({ ...base, algorithm, fullFileEncryption: false });
    const encrypted = engine.encryptSensitiveFields({ nested: { secret: 'field-value' }, public: 3 });
    assert.equal(encrypted.encryptedCount, 1);
    assert.equal(engine.decryptSensitiveFields(encrypted.result).result.nested.secret, 'field-value');
    const field = encrypted.result.nested.secret;
    rejects(() => engine.decryptSensitiveFields({ nested: { secret: { ...field, ciphertext: flipHex(field.ciphertext) } } }));
    rejects(() => engine.decryptSensitiveFields({ nested: { secret: { ...field, keyVersion: field.keyVersion + 1 } } }));
  }
});
ok('低 tier CBC 的 IV/密文/MAC/tier/classification/algorithm 篡改均被拒', () => {
  const engine = new CryptoEngine({
    ...base,
    fullFileEncryption: false,
    tiered: {
      tiers: {
        low: { rotateAfterMs: 60_000, algorithm: 'aes-256-cbc' },
        medium: { rotateAfterMs: 60_000 },
        high: { rotateAfterMs: 60_000 },
      },
    },
  });
  const payload = engine.encryptTiered('tiered-plaintext', 'low', 'low');
  assert.equal(engine.decryptTiered(payload), 'tiered-plaintext');
  rejects(() => engine.decryptTiered({ ...payload, iv: flipHex(payload.iv) }));
  rejects(() => engine.decryptTiered({ ...payload, ciphertext: flipHex(payload.ciphertext) }));
  rejects(() => engine.decryptTiered({ ...payload, mac: flipHex(payload.mac) }));
  rejects(() => engine.decryptTiered({ ...payload, tier: 'medium' }));
  rejects(() => engine.decryptTiered({ ...payload, classification: 'high' }));
  rejects(() => engine.decryptTiered({ ...payload, algorithm: 'aes-256-gcm' }));
  rejects(() => engine.decryptTiered({ ...payload, keyVersion: payload.keyVersion + 1 }));
});
ok('信封 DK 包裹与业务密文分别认证，版本/算法篡改被拒', () => {
  for (const algorithm of ['aes-256-gcm', 'aes-256-cbc']) {
    const engine = new CryptoEngine({ ...base, algorithm, fullFileEncryption: false, envelope: {} });
    const payload = engine.encryptEnvelope('envelope-plaintext');
    assert.equal(engine.decryptEnvelope(payload), 'envelope-plaintext');
    rejects(() => engine.decryptEnvelope({ ...payload, wrappedDk: { ...payload.wrappedDk, ciphertext: flipHex(payload.wrappedDk.ciphertext) } }));
    rejects(() => engine.decryptEnvelope({ ...payload, content: { ...payload.content, ciphertext: flipHex(payload.content.ciphertext) } }));
    rejects(() => engine.decryptEnvelope({ ...payload, keyVersion: payload.keyVersion + 1 }));
    rejects(() => engine.decryptEnvelope({ ...payload, masterKeyVersion: payload.masterKeyVersion + 1 }));
    rejects(() => engine.decryptEnvelope({ ...payload, algorithm: algorithm === 'aes-256-gcm' ? 'aes-256-cbc' : 'aes-256-gcm' }));
  }
});
ok('认证上下文绑定 purpose/keyVersion/tier/classification/algorithm', () => {
  for (const algorithm of ['aes-256-gcm', 'aes-256-cbc']) {
    const context = { purpose: 'direct', keyVersion: 1, tier: 'low', classification: 'low' };
    const payload = authenticatedEncrypt('context-bound', key, algorithm, context);
    assert.equal(authenticatedDecrypt(payload, key, algorithm, context), 'context-bound');
    rejects(() => authenticatedDecrypt(payload, key, algorithm, { ...context, purpose: 'other' }));
    rejects(() => authenticatedDecrypt(payload, key, algorithm, { ...context, keyVersion: 2 }));
    rejects(() => authenticatedDecrypt(payload, key, algorithm, { ...context, tier: 'high' }));
    rejects(() => authenticatedDecrypt(payload, key, algorithm, { ...context, classification: 'high' }));
    rejects(() => authenticatedDecrypt(payload, key, algorithm === 'aes-256-gcm' ? 'aes-256-cbc' : 'aes-256-gcm', context));
    rejects(() => authenticatedDecrypt(payload, Buffer.alloc(32, 8), algorithm, context));
  }
});
ok('CBC 缺少 MAC 与 GCM 缺少 tag 均拒绝，不进入解密', () => {
  const cbc = authenticatedEncrypt('cbc', key, 'aes-256-cbc', { purpose: 'missing-tag', keyVersion: 1 });
  rejects(() => authenticatedDecrypt({ ...cbc, mac: undefined }, key, 'aes-256-cbc', { purpose: 'missing-tag', keyVersion: 1 }));
  const gcm = authenticatedEncrypt('gcm', key, 'aes-256-gcm', { purpose: 'missing-tag', keyVersion: 1 });
  rejects(() => authenticatedDecrypt({ ...gcm, tag: undefined }, key, 'aes-256-gcm', { purpose: 'missing-tag', keyVersion: 1 }));
});
ok('非法 hex、IV 长度、密文长度、密钥与上下文显式拒绝', () => {
  const context = { purpose: 'malformed', keyVersion: 1 };
  const payload = authenticatedEncrypt('malformed', key, 'aes-256-gcm', context);
  rejects(() => authenticatedDecrypt({ ...payload, iv: 'zz' }, key, 'aes-256-gcm', context));
  rejects(() => authenticatedDecrypt({ ...payload, iv: '00' }, key, 'aes-256-gcm', context));
  rejects(() => authenticatedDecrypt({ ...payload, ciphertext: '0' }, key, 'aes-256-gcm', context));
  rejects(() => authenticatedDecrypt({ ...payload, ciphertext: '' }, key, 'aes-256-gcm', context));
  rejects(() => authenticatedDecrypt(payload, Buffer.alloc(31), 'aes-256-gcm', context));
  rejects(() => authenticatedDecrypt(payload, key, 'aes-256-gcm', { purpose: '', keyVersion: 1 }));
  rejects(() => authenticatedEncrypt('x', key, 'aes-256-gcm', { purpose: 'x', keyVersion: 0 }));
});
ok('跨用途密文互换失败，错误信息不包含明文', () => {
  const engine = new CryptoEngine({ ...base, algorithm: 'aes-256-gcm' });
  const file = engine.encryptFile('cross-purpose-secret-value');
  let message = '';
  try {
    engine.decryptSensitiveFields({ secret: { __encrypted: true, ...file, algorithm: 'aes-256-gcm' } });
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  assert.notEqual(message, '');
  assert.equal(message.includes('cross-purpose-secret-value'), false);
});
ok('原生版本化份额与自描述托管份额均无损互通，元数据篡改拒绝', () => {
  const engine = new CryptoEngine({ ...base, algorithm: 'aes-256-gcm' });
  const keyHex = CryptoEngine.generateKey();
  const native = engine.shardKey(keyHex, 5, 3);
  assert.equal(engine.combineKeyShares(native.slice(0, 3)), keyHex);
  rejects(() => engine.combineKeyShares(native.slice(0, 3).map((share, index) => index === 0 ? { ...share, threshold: 4 } : share)));
  const master = 'escrow-bridge-secret';
  const plan = CryptoEngine.escrowMasterKey(master, { n: 5, k: 3 });
  const recovered = engine.combineKeyShares(plan.shares.slice(0, 3).map(({ x, y }) => ({ x, y })));
  assert.equal(Buffer.from(recovered, 'hex').toString('utf-8'), master);
});

console.log(`\n${failed === 0 ? 'PASS' : 'FAIL'} ${passed} / ${failed} —— 认证密文负矩阵`);
if (failed > 0) process.exitCode = 1;
