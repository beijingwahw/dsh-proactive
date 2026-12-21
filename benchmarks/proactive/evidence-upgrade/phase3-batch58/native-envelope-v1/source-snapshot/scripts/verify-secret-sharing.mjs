// 运行：node --import tsx scripts/verify-secret-sharing.mjs
import assert from 'node:assert/strict';
import {
  FELDMAN_G,
  FELDMAN_P,
  FELDMAN_Q,
  modPowBig,
  shamirCombine,
  shamirSplit,
  verifiableShamirSplit,
  verifyFeldmanShare,
} from '../src/core/secret-sharing.ts';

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
function throws(fn) {
  assert.throws(fn);
}
function mulberry32(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clone = (value) => JSON.parse(JSON.stringify(value));
const PRIME = 2n ** 127n - 1n;

console.log('■ WP03-06 Shamir：可逆编码、CSPRNG、严格校验与 Feldman 负矩阵');
ok('空秘密、前导零、跨块零与高比特 UTF-8 均精确往返', () => {
  const secrets = ['', '\0\0abc', `${'a'.repeat(14)}\0\0😀`, '😀𐀀'.repeat(80)];
  for (const secret of secrets) {
    const shares = shamirSplit(secret, 5, 3);
    assert.equal(shamirCombine([shares[0], shares[2], shares[4]]), secret);
  }
});
ok('5 选 3 的全部阈值子集精确重建', () => {
  const shares = shamirSplit('threshold-subset-key', 5, 3);
  for (const indexes of [[0, 1, 2], [0, 1, 3], [0, 1, 4], [0, 2, 3], [0, 2, 4], [0, 3, 4], [1, 2, 3], [1, 2, 4], [1, 3, 4], [2, 3, 4]]) {
    assert.equal(shamirCombine(indexes.map((i) => shares[i])), 'threshold-subset-key');
  }
});
ok('超过阈值的完整份额集可重建，但不足阈值被拒', () => {
  const shares = shamirSplit('all-shares-key', 5, 3);
  assert.equal(shamirCombine(shares), 'all-shares-key');
  throws(() => shamirCombine(shares.slice(0, 2)));
});
ok('生产缺省为 CSPRNG：相同秘密两次拆分产生不同份额', () => {
  const a = shamirSplit('randomized-production-key', 3, 3);
  const b = shamirSplit('randomized-production-key', 3, 3);
  assert.notDeepEqual(a.map((s) => s.y), b.map((s) => s.y));
});
ok('显式测试随机源可复现且元数据完整', () => {
  const a = shamirSplit('deterministic-fixture', 4, 3, mulberry32(77));
  const b = shamirSplit('deterministic-fixture', 4, 3, mulberry32(77));
  assert.deepEqual(a, b);
  assert.equal(a[0].version, 1);
  assert.equal(a[0].threshold, 3);
  assert.equal(a[0].total, 4);
  assert.equal(a[0].byteLength, Buffer.byteLength('deterministic-fixture'));
  assert.equal(a[0].y.length % 32, 0);
});
ok('非恒定系数按完整素域拒绝采样，不退回 120 位', () => {
  const rejected = Array(16).fill(255);
  const accepted = Array.from(Buffer.from((PRIME - 1n).toString(16).padStart(32, '0'), 'hex'));
  const queue = [...rejected, ...accepted];
  const rng = () => {
    const byte = queue.shift();
    if (byte === undefined) throw new Error('rng exhausted');
    return byte / 256;
  };
  const secret = '\0'.repeat(14) + 'A';
  const shares = shamirSplit(secret, 2, 2, rng);
  assert.equal(BigInt(`0x${shares[0].y}`), 64n);
  assert.equal(BigInt(`0x${shares[1].y}`), 63n);
  assert.equal(queue.length, 0);
  assert.throws(() => shamirCombine([shares[0]]), /至少 2 份/);
  assert.equal(shamirCombine(shares), secret);
});
ok('随机源越界或非有限值显式拒绝', () => {
  for (const value of [-0.1, 1, Number.NaN, Number.POSITIVE_INFINITY]) {
    throws(() => shamirSplit('bad-rng', 3, 2, () => value));
  }
});
ok('n/t 严格校验，不静默夹取', () => {
  for (const [n, t] of [[1, 2], [2, 1], [3, 4], [256, 2], [2.5, 2], [3, 2.5], [Number.NaN, 2]]) {
    throws(() => shamirSplit('bad-threshold', n, t));
  }
});
ok('重复 x、混组、元数据不一致与字段越界全部拒绝', () => {
  const shares = shamirSplit('malformed-share-key', 4, 3);
  throws(() => shamirCombine([shares[0], shares[0], shares[2]]));
  throws(() => shamirCombine([shares[0], { ...shares[1], threshold: 2 }, shares[2]]));
  throws(() => shamirCombine([shares[0], { ...shares[1], total: 5 }, shares[2]]));
  throws(() => shamirCombine([shares[0], { ...shares[1], byteLength: shares[1].byteLength + 1 }, shares[2]]));
  throws(() => shamirCombine([shares[0], { ...shares[1], y: PRIME.toString(16) }, shares[2]]));
  throws(() => shamirCombine([shares[0], { ...shares[1], y: shares[1].y.slice(1) }, shares[2]]));
  throws(() => shamirCombine([shares[0], { ...shares[1], x: 0 }, shares[2]]));
});
ok('阈值之外的额外份额也必须通过完整校验', () => {
  const shares = shamirSplit('validate-extra-share', 5, 3);
  const extra = { ...shares[4], y: 'not-hex' };
  throws(() => shamirCombine([...shares.slice(0, 3), extra]));
});
ok('合法字段篡改不会静默还原原秘密', () => {
  const shares = shamirSplit('tampered-share-key', 4, 3);
  const changed = clone(shares);
  const value = BigInt(`0x${changed[0].y.slice(0, 32)}`);
  changed[0].y = ((value + 1n) % PRIME).toString(16).padStart(32, '0') + changed[0].y.slice(32);
  assert.notEqual(shamirCombine(changed.slice(0, 3)), 'tampered-share-key');
});
ok('末块填充篡改被拒绝', () => {
  const shares = clone(shamirSplit('x'.repeat(31), 4, 3));
  for (const share of shares) share.byteLength = 16;
  throws(() => shamirCombine(shares.slice(0, 3)));
});
ok('重建非 UTF-8 字节时失败关闭', () => {
  const field = 0xffn.toString(16).padStart(32, '0');
  const shares = [1, 2].map((x) => ({ x, y: field, version: 1, threshold: 2, total: 2, byteLength: 1 }));
  throws(() => shamirCombine(shares));
});
ok('秘密大小上限显式拒绝', () => {
  throws(() => shamirSplit('x'.repeat(1024 * 1024 + 1), 2, 2));
});
ok('历史 32-hex 无元数据份额保持兼容，新旧混组拒绝', () => {
  const secret = 'legacy-key';
  const bytes = Buffer.from(secret);
  const secretValue = BigInt(`0x${bytes.toString('hex')}`);
  const coefficients = [secretValue, 123n % PRIME, 456n % PRIME];
  const legacy = [1, 2, 3].map((x) => {
    let y = 0n;
    for (let k = coefficients.length - 1; k >= 0; k -= 1) y = (y * BigInt(x) + coefficients[k]) % PRIME;
    return { x, y: y.toString(16).padStart(32, '0') };
  });
  assert.equal(shamirCombine(legacy), secret);
  const current = shamirSplit(secret, 3, 3);
  throws(() => shamirCombine([legacy[0], current[1], current[2]]));
  throws(() => shamirCombine([legacy[0], legacy[0], legacy[2]]));
});

ok('Feldman 使用 2048 位安全素数关系与阶 q 生成元', () => {
  assert.equal(FELDMAN_P.toString(2).length, 2048);
  assert.equal(FELDMAN_Q.toString(2).length, 2047);
  assert.equal(2n * FELDMAN_Q + 1n, FELDMAN_P);
  assert.equal(modPowBig(FELDMAN_G, FELDMAN_Q, FELDMAN_P), 1n);
  assert.notEqual(modPowBig(FELDMAN_G, 2n, FELDMAN_P), 1n);
});
ok('Feldman 诚实份额验证、y/承诺/参数篡改拒绝', () => {
  const split = verifiableShamirSplit(987654321n, 5, 3, mulberry32(99));
  for (const share of split.shares) {
    assert.equal(verifyFeldmanShare(share.x, share.y, split.commitments), true);
    assert.equal(verifyFeldmanShare(share.x, (share.y + 1n) % FELDMAN_Q, split.commitments), false);
  }
  const changed = [...split.commitments];
  changed[0] = (changed[0] + 1n) % FELDMAN_P;
  assert.equal(verifyFeldmanShare(split.shares[0].x, split.shares[0].y, changed), false);
  assert.equal(verifyFeldmanShare(0, split.shares[0].y, split.commitments), false);
  assert.equal(verifyFeldmanShare(1.5, split.shares[0].y, split.commitments), false);
  assert.equal(verifyFeldmanShare(1, FELDMAN_Q, split.commitments), false);
  assert.equal(verifyFeldmanShare(1, 1n, [1n, 1n]), false);
  assert.equal(verifyFeldmanShare(1, 1n, [FELDMAN_P, 1n]), false);
});
ok('Feldman 缺省 CSPRNG 不重复，非法阈值与秘密显式拒绝', () => {
  const a = verifiableShamirSplit(42n, 3, 3);
  const b = verifiableShamirSplit(42n, 3, 3);
  assert.notDeepEqual(a.shares, b.shares);
  throws(() => verifiableShamirSplit(FELDMAN_Q, 3, 2));
  throws(() => verifiableShamirSplit(-1n, 3, 2));
  for (const [n, t] of [[1, 2], [3, 4], [2.5, 2], [3, 1]]) throws(() => verifiableShamirSplit(1n, n, t));
});

console.log(`\n${failed === 0 ? 'PASS' : 'FAIL'} ${passed} / ${failed} —— Shamir 与 Feldman 验证`);
if (failed > 0) process.exitCode = 1;
