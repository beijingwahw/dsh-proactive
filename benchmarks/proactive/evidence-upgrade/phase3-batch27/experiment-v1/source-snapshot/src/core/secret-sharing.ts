/**
 * 48.0 秘密共享内核 —— Shamir 阈值 + 随机性审计：信任被分形，密钥被检验
 *
 * 动机: 主密钥单点保管 = 单点沦陷即全失。Shamir 秘密共享（1979）把
 * 秘密拆成 n 份、任意 t 份可重建、t−1 份**信息论零泄露**:
 *
 *   秘密 = 域 GF(p) 上 t−1 次多项式 f 的常数项，份额 = f(x_i)。
 *   重建 = t 个点上的 Lagrange 插值（任意 t 个点唯一确定 f ⟹ f(0)
 *   唯一）；t−1 个点对 f(0) 的每种猜测都存在唯一一致的多项式——
 *   **完备保密**（不是计算难度，是信息论意义：t−1 份与秘密统计独立）。
 *
 *   随机性审计（NIST SP 800-22 的两个核心检验）:
 *   - 频数检验: 1 的占比偏离 1/2 的 |χ| 口径（渐近 N(0,1)）
 *   - 游程检验: 游程数偏离期望（同值段切换次数的 χ² 口径）
 *   好的 PRNG 通过、偏置源被拒绝——「密钥的原料合格吗」可检查。
 *
 *   验证锚点: 任意 t 份子集重建成功（枚举）、t−1 份子集重建出
 *   随机等可能值（零泄露的实验读数）、Lagrange 恒等式、
 *   均匀字节通过审计 / 偏置字节被拒。
 *
 *   R5 第五轮进化:
 *   - 可验证秘密共享（Feldman VSS，轴 1 数学）: 点值承诺 C_j = g^{a_j}
 *     让每个持有者独立验证份额真伪（g^{f(x)} ≟ Π C_j^{x^j}）——Shamir
 *     的零泄露之上补「份额为真」；
 *   - 数值稳健性（轴 3）: 确定性 Miller–Rabin（64 位判别式证明而非
 *     概率）、modPowBig 溢出安全模幂、素域 Lagrange 任意点插值
 *     （modLagrangeEvaluate——shamirCombine 的数学一般化）。
 *
 * 零漂移: 纯函数内核（引擎按需使用），未挂载零介入。
 */

import { createHash, randomBytes } from 'node:crypto';

const PRIME = 2n ** 127n - 1n; // Mersenne 素数（BigInt 域，容量充分）
const SHAMIR_VERSION = 1;
const SHAMIR_BLOCK_BYTES = 15;
const SHAMIR_BLOCK_HEX = SHAMIR_BLOCK_BYTES * 2;
const SHAMIR_FIELD_HEX = 32;
const LEGACY_BLOCK_HEX = 32;
const MAX_SHAMIR_SECRET_BYTES = 1024 * 1024;

function modField(x: bigint): bigint {
  const r = x % PRIME;
  return r < 0n ? r + PRIME : r;
}

function inverse(a: bigint): bigint {
  // Fermat 小定理: a^(p-2) mod p（素域）
  let result = 1n;
  let base = modField(a);
  let exp = PRIME - 2n;
  while (exp > 0n) {
    if (exp & 1n) result = (result * base) % PRIME;
    base = (base * base) % PRIME;
    exp >>= 1n;
  }
  return result;
}

function randomFieldElement(rng?: () => number): bigint {
  for (;;) {
    let value = 0n;
    if (rng) {
      for (let b = 0; b < 16; b += 1) value = (value << 8n) | BigInt(randomByte(rng));
    } else {
      value = BigInt(`0x${randomBytes(16).toString('hex')}`);
    }
    if (value < PRIME) return value;
  }
}

function randomByte(rng: () => number): number {
  const value = rng();
  if (!Number.isFinite(value) || value < 0 || value >= 1) {
    throw new Error('Shamir: 随机源须返回 [0,1) 有限值');
  }
  return Math.floor(value * 256);
}

function validateThresholds(n: number, threshold: number): { parts: number; t: number } {
  if (!Number.isInteger(n) || !Number.isInteger(threshold) || threshold < 2 || n < threshold || n > 255) {
    throw new Error('Shamir: 须满足 2 ≤ threshold ≤ n ≤ 255');
  }
  return { parts: n, t: threshold };
}

function validateShareX(x: number, total?: number): void {
  if (!Number.isInteger(x) || x < 1 || x > 255 || (total !== undefined && x > total)) {
    throw new Error('Shamir: 份额 x 须为有效且不重复的 1..255 整数');
  }
}

function parseFieldElement(hex: string): bigint {
  if (!/^[0-9a-fA-F]+$/.test(hex)) throw new Error('Shamir: 份额编码非法');
  const value = BigInt(`0x${hex}`);
  if (value >= PRIME) throw new Error('Shamir: 份额超出素域');
  return value;
}

function interpolateZero(shares: ReadonlyArray<{ x: number; y: bigint }>): bigint {
  let secret = 0n;
  for (let i = 0; i < shares.length; i += 1) {
    const xi = BigInt(shares[i]!.x);
    const yi = shares[i]!.y;
    let num = 1n;
    let den = 1n;
    for (let j = 0; j < shares.length; j += 1) {
      if (i === j) continue;
      const xj = BigInt(shares[j]!.x);
      num = (num * xj) % PRIME;
      den = (den * modField(xj - xi)) % PRIME;
    }
    secret = (secret + yi * num * inverse(den)) % PRIME;
  }
  return secret;
}

function decodeSecret(bytes: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error('Shamir: 重建结果不是有效 UTF-8');
  }
}

export interface ShamirShare {
  /** 份额点 x（非 0） */
  x: number;
  /** f(x)（域元素，字符串化 BigInt） */
  y: string;
  /** 固定宽度编码版本；缺省表示历史 16 字节分块格式 */
  version?: 1;
  /** 新格式阈值与总份数，用于拒绝不足或混组份额 */
  threshold?: number;
  total?: number;
  /** 原始 UTF-8 字节数，保留前导零并验证末块填充 */
  byteLength?: number;
}

/** Shamir 拆分：secret（UTF-8）→ n 份，阈值 t ≤ n 重建；缺省随机源为 CSPRNG。 */
export function shamirSplit(secret: string, n: number, threshold: number, rng?: () => number): ShamirShare[] {
  if (typeof secret !== 'string') throw new Error('Shamir: secret 须为字符串');
  const { parts, t } = validateThresholds(n, threshold);
  const bytes = Buffer.from(secret, 'utf-8');
  if (bytes.length > MAX_SHAMIR_SECRET_BYTES) throw new Error('Shamir: 秘密超过固定宽度编码上限');
  const chunks = Math.ceil(bytes.length / SHAMIR_BLOCK_BYTES);
  const coefficients: bigint[][] = [];
  for (let c = 0; c < chunks; c += 1) {
    const slice = bytes.subarray(c * SHAMIR_BLOCK_BYTES, (c + 1) * SHAMIR_BLOCK_BYTES);
    const padded = Buffer.alloc(SHAMIR_BLOCK_BYTES);
    slice.copy(padded);
    const coeffs = [BigInt(`0x${padded.toString('hex')}`)];
    for (let k = 1; k < t; k += 1) coeffs.push(randomFieldElement(rng));
    coefficients.push(coeffs.map(modField));
  }
  const shares: ShamirShare[] = [];
  for (let x = 1; x <= parts; x += 1) {
    const ys = coefficients.map((coeffs) => {
      let acc = 0n;
      for (let k = coeffs.length - 1; k >= 0; k -= 1) {
        acc = (acc * BigInt(x) + coeffs[k]!) % PRIME;
      }
      return acc;
    });
    shares.push({
      x,
      y: ys.map(v => v.toString(16).padStart(SHAMIR_FIELD_HEX, '0')).join(''),
      version: SHAMIR_VERSION,
      threshold: t,
      total: parts,
      byteLength: bytes.length,
    });
  }
  return shares;
}

/** Shamir 重建：任意 ≥ 阈值份额 → 秘密（Lagrange 插值 f(0)） */
export function shamirCombine(shares: ReadonlyArray<ShamirShare>): string {
  if (shares.length < 2) throw new Error('shamirCombine: 至少 2 份');
  const first = shares[0]!;
  if (first.version === undefined) return combineLegacy(shares);

  if (first.version !== SHAMIR_VERSION) throw new Error('shamirCombine: 份额版本不支持');
  const threshold = first.threshold;
  const total = first.total;
  const byteLength = first.byteLength;
  if (
    threshold === undefined || total === undefined || byteLength === undefined
    || !Number.isInteger(threshold) || !Number.isInteger(total)
    || threshold < 2 || total < threshold || total > 255
    || !Number.isInteger(byteLength) || byteLength < 0 || byteLength > MAX_SHAMIR_SECRET_BYTES
  ) throw new Error('shamirCombine: 份额元数据非法');
  if (shares.length < threshold) throw new Error('shamirCombine: 份额不足阈值');

  const selected: ShamirShare[] = [];
  const seen = new Set<number>();
  for (const share of shares) {
    if (
      share.version !== SHAMIR_VERSION
      || share.threshold !== threshold
      || share.total !== total
      || share.byteLength !== byteLength
    ) throw new Error('shamirCombine: 份额组不一致');
    validateShareX(share.x, total);
    if (seen.has(share.x)) throw new Error('shamirCombine: 份额 x 重复');
    seen.add(share.x);
    const width = SHAMIR_FIELD_HEX;
    if (typeof share.y !== 'string' || share.y.length % width !== 0) {
      throw new Error('shamirCombine: 份额编码宽度非法');
    }
    if (share.y.length / width !== Math.ceil(byteLength / SHAMIR_BLOCK_BYTES)) {
      throw new Error('shamirCombine: 份额长度与秘密元数据不一致');
    }
    for (let offset = 0; offset < share.y.length; offset += width) parseFieldElement(share.y.slice(offset, offset + width));
    selected.push(share);
  }
  if (byteLength === 0) return '';

  const blocks = Math.ceil(byteLength / SHAMIR_BLOCK_BYTES);
  const chunks: Buffer[] = [];
  for (let b = 0; b < blocks; b += 1) {
    const subset = selected.slice(0, threshold);
    const secret = interpolateZero(subset.map((share) => ({
      x: share.x,
      y: parseFieldElement(share.y.slice(b * SHAMIR_FIELD_HEX, (b + 1) * SHAMIR_FIELD_HEX)),
    })));
    const padded = Buffer.from(secret.toString(16).padStart(SHAMIR_BLOCK_HEX, '0').slice(-SHAMIR_BLOCK_HEX), 'hex');
    if (b === blocks - 1) {
      for (let i = byteLength - b * SHAMIR_BLOCK_BYTES; i < SHAMIR_BLOCK_BYTES; i += 1) {
        if (padded[i] !== 0) throw new Error('shamirCombine: 末块填充非法');
      }
    }
    chunks.push(padded);
  }
  const bytes = Buffer.concat(chunks).subarray(0, byteLength);
  return decodeSecret(bytes);
}

function combineLegacy(shares: ReadonlyArray<ShamirShare>): string {
  if (shares.some((share) => share.version !== undefined)) throw new Error('shamirCombine: 新旧份额不可混组');
  const first = shares[0]!;
  if (typeof first.y !== 'string' || first.y.length === 0 || first.y.length % LEGACY_BLOCK_HEX !== 0) {
    throw new Error('shamirCombine: 历史份额编码宽度非法');
  }
  const seen = new Set<number>();
  for (const share of shares) {
    validateShareX(share.x);
    if (seen.has(share.x)) throw new Error('shamirCombine: 份额 x 重复');
    seen.add(share.x);
    if (typeof share.y !== 'string' || share.y.length !== first.y.length || share.y.length % LEGACY_BLOCK_HEX !== 0) {
      throw new Error('shamirCombine: 历史份额长度不一致');
    }
    for (let offset = 0; offset < share.y.length; offset += LEGACY_BLOCK_HEX) {
      parseFieldElement(share.y.slice(offset, offset + LEGACY_BLOCK_HEX));
    }
  }
  const chunks: Buffer[] = [];
  for (let b = 0; b < first.y.length / LEGACY_BLOCK_HEX; b += 1) {
    const secret = interpolateZero(shares.map((share) => ({
      x: share.x,
      y: parseFieldElement(share.y.slice(b * LEGACY_BLOCK_HEX, (b + 1) * LEGACY_BLOCK_HEX)),
    })));
    chunks.push(Buffer.from(secret.toString(16).padStart(LEGACY_BLOCK_HEX, '0').slice(-LEGACY_BLOCK_HEX), 'hex'));
  }
  const trimmed = chunks.map((chunk) => {
    let start = 0;
    while (start < chunk.length && chunk[start] === 0) start += 1;
    return chunk.subarray(start);
  });
  return decodeSecret(Buffer.concat(trimmed));
}

export interface EntropyAudit {
  bytes: number;
  /** 频数检验：1 的占比（应 ≈ 0.5） */
  oneRatio: number;
  /** 频数 χ 统计量（渐近 N(0,1)；|χ| > 3 拒绝） */
  frequencyChi: number;
  /** 游程数（同值段数；期望 ≈ n/2） */
  runs: number;
  /** 游程偏离 z 口径 */
  runsZ: number;
  /** 综合判定（两项 |z| ≤ 3 通过） */
  passed: boolean;
}

/** 随机性审计（频数 + 游程检验；NIST SP 800-22 口径） */
export function entropyAudit(bytes: ReadonlyArray<number>): EntropyAudit {
  const n = bytes.length * 8;
  if (n < 64) throw new Error('entropyAudit: 至少 8 字节');
  let ones = 0;
  let switches = 0;
  let prev = -1;
  for (const byte of bytes) {
    for (let b = 7; b >= 0; b -= 1) {
      const bit = (byte >> b) & 1;
      ones += bit;
      if (prev >= 0 && bit !== prev) switches += 1;
      prev = bit;
    }
  }
  const oneRatio = ones / n;
  const frequencyChi = (ones - n / 2) / (Math.sqrt(n) / 2);
  const runs = switches + 1;
  const runsZ = (switches - n / 2 + 1) / Math.sqrt((n - 1) / 2);
  return {
    bytes: bytes.length,
    oneRatio,
    frequencyChi,
    runs,
    runsZ,
    passed: Math.abs(frequencyChi) <= 3 && Math.abs(runsZ) <= 3,
  };
}

// ═══════════════════ R5 第五轮进化：可验证秘密共享（Feldman VSS） ═══════════════════

/**
 * Feldman 域参数（RFC 3526 2048 位 MODP 安全素数）。
 *
 * p = 2q + 1，q 亦为素数；g 由域分隔的 SHA-256 候选平方得到，排除 0/1。
 * 旧 63 位参数仅用于历史测试兼容，不用于新拆分。
 */
export const FELDMAN_P = BigInt(
  '0xFFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD1'
  + '29024E088A67CC74020BBEA63B139B22514A08798E3404DD'
  + 'EF9519B3CD3A431B302B0A6DF25F14374FE1356D6D51C245'
  + 'E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7ED'
  + 'EE386BFB5A899FA5AE9F24117C4B1FE649286651ECE45B3D'
  + 'C2007CB8A163BF0598DA48361C55D39A69163FA8FD24CF5F'
  + '83655D23DCA3AD961C62F356208552BB9ED529077096966D'
  + '670C354E4ABC9804F1746C08CA18217C32905E462E36CE3B'
  + 'E39E772C180E86039B2783A2EC07A28FB5C55DF06F4C52C9'
  + 'DE2BCBF6955817183995497CEA956AE515D2261898FA0510'
  + '15728E5A8AACAA68FFFFFFFFFFFFFFFF',
);
export const FELDMAN_Q = (FELDMAN_P - 1n) / 2n;

function deriveFeldmanGenerator(): bigint {
  for (let counter = 0; ; counter += 1) {
    const digest = createHash('sha256').update(`dsh-proactive:feldman:v2:generator:${counter}`).digest();
    const candidate = BigInt(`0x${digest.toString('hex')}`) % FELDMAN_P;
    const square = (candidate * candidate) % FELDMAN_P;
    if (square > 1n) return square;
  }
}

export const FELDMAN_G = deriveFeldmanGenerator();

/** 模幂（溢出安全：BigInt 逐平方，指数无上限） */
export function modPowBig(base: bigint, exp: bigint, mod: bigint): bigint {
  if (mod <= 0n) throw new Error('modPowBig: mod > 0');
  if (exp < 0n) throw new Error('modPowBig: exp ≥ 0');
  let result = 1n;
  let b = ((base % mod) + mod) % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return result;
}

/**
 * 确定性 Miller–Rabin 素性判定。
 *
 * 见证集 {2,3,5,7,11,13,17,19,23,29,31,37} 对
 * n < 3,317,044,064,679,887,385,961,981（≈3.3×10²⁴）是确定性的。
 * 超过此界时结果为概率筛查，不能据此宣称 Feldman 的 2048 位参数已证明。
 */
export function isPrimeBig(n: bigint): boolean {
  if (n < 2n) return false;
  for (const p of [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n]) {
    if (n % p === 0n) return n === p;
  }
  let d = n - 1n;
  let s = 0n;
  while (d % 2n === 0n) {
    d /= 2n;
    s += 1n;
  }
  for (const a of [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n]) {
    let x = modPowBig(a, d, n);
    if (x === 1n || x === n - 1n) continue;
    let composite = true;
    for (let r = 1n; r < s; r += 1n) {
      x = (x * x) % n;
      if (x === n - 1n) {
        composite = false;
        break;
      }
    }
    if (composite) return false;
  }
  return true;
}

/** Feldman VSS 份额（数值域 GF(q)；x 为份额点、y 为 f(x)） */
export interface FeldmanShare {
  x: number;
  y: bigint;
}

/** 可验证拆分产物：份额 + 点值承诺 + 域参数 */
export interface VerifiableSplit {
  shares: FeldmanShare[];
  /** 承诺 C_j = g^{a_j} mod p（j = 0..t−1；C_0 承诺秘密本身） */
  commitments: bigint[];
  prime: bigint;
  order: bigint;
  generator: bigint;
}

/**
 * 可验证 Shamir 拆分（Feldman VSS；R5 数学进化）。
 *
 * 在 GF(q)（q = FELDMAN_Q）上取 t−1 次随机多项式 f、f(0) = secretValue，
 * 同时发布**点值承诺** C_j = g^{a_j} mod p——份额正确性可被任何人独立
 * 验证而**无需知道秘密**:
 *
 *   g^{f(x)} ≟ Π_{j=0}^{t−1} C_j^{x^j}  (mod p)
 *
 * （右边 = g^{Σ a_j x^j} = g^{f(x)}——承诺的同态性；g 阶为素数 q，
 * 指数在 GF(q) 中。分发者作弊（份额与承诺不符）会被持有者当场发现；
 * 份额被传输损坏同样当场发现——「信任被分形」之后是「份额被检验」）。
 * 与 48.0 的关系：48.0 保证 t−1 份零泄露，Feldman 补上「t 份里的每一
 * 份都是真的」——Shamir 的可验证化。secretValue 须在 [0, q) 内。
 */
export function verifiableShamirSplit(
  secretValue: bigint,
  n: number,
  threshold: number,
  rng?: () => number,
): VerifiableSplit {
  if (secretValue < 0n || secretValue >= FELDMAN_Q) throw new Error('verifiableShamirSplit: secretValue ∈ [0, q)');
  const { parts, t } = validateThresholds(n, threshold);
  const draw = rng ?? (() => randomBytes(1)[0]! / 256);
  const coeffs: bigint[] = [secretValue];
  for (let k = 1; k < t; k += 1) {
    let v: bigint;
    do {
      v = 0n;
      for (let w = 0; w < 256; w += 1) v = (v << 8n) | BigInt(randomByte(draw));
    } while (v >= FELDMAN_Q);
    coeffs.push(v);
  }
  const shares: FeldmanShare[] = [];
  for (let x = 1; x <= parts; x += 1) {
    const bx = BigInt(x);
    let acc = 0n;
    for (let k = coeffs.length - 1; k >= 0; k -= 1) {
      acc = (acc * bx + coeffs[k]!) % FELDMAN_Q; // Horner 求值 GF(q)
    }
    shares.push({ x, y: acc });
  }
  const commitments = coeffs.map((a) => modPowBig(FELDMAN_G, a, FELDMAN_P));
  return { shares, commitments, prime: FELDMAN_P, order: FELDMAN_Q, generator: FELDMAN_G };
}

/**
 * Feldman 份额验证（公开可检验：只需承诺与份额，无需秘密）。
 *
 * g^y ≟ Π_j C_j^{x^j} (mod p)——承诺同态性的一步检验；返回 true =
 * 份额确系承诺多项式在 x 点的值（分发者无法对单个持有者撒谎）。
 */
export function verifyFeldmanShare(
  x: number,
  y: bigint,
  commitments: ReadonlyArray<bigint>,
  prime = FELDMAN_P,
  generator = FELDMAN_G,
): boolean {
  if (
    !Number.isInteger(x) || x < 1 || x > 255
    || commitments.length < 2 || y < 0n
    || prime <= 3n || generator <= 1n || generator >= prime
  ) return false;
  const order = (prime - 1n) / 2n;
  if (y >= order || commitments.some((commitment) => commitment <= 0n || commitment >= prime)) return false;
  if (modPowBig(generator, order, prime) !== 1n) return false;
  let rhs = 1n;
  let xp = 1n;
  for (let j = 0; j < commitments.length; j += 1) {
    rhs = (rhs * modPowBig(commitments[j]!, xp, prime)) % prime;
    xp = (xp * BigInt(x)) % order;
  }
  return modPowBig(generator, y, prime) === rhs;
}

/**
 * 素域上的 Lagrange 插值求值（任意点；R5 数学进化）。
 *
 * points = [(x_i, y_i)]（x_i 互异非零），返回 f(xq)——f 为过全部点的
 * 唯一 ≤ n−1 次插值多项式。shamirCombine 是本函数在 xq = 0、
 * 多块定界拼接下的特化。验证锚点：随机多项式采样 → 插值恢复多项式
 * 在任意点的值（与 Horner 直算逐位一致）。
 */
export function modLagrangeEvaluate(
  points: ReadonlyArray<{ x: bigint | number; y: bigint }>,
  xq: bigint | number,
  prime: bigint,
): bigint {
  if (points.length < 1) throw new Error('modLagrangeEvaluate: 至少 1 个点');
  const px = typeof xq === 'bigint' ? xq : BigInt(xq);
  const P = prime;
  const mod = (v: bigint): bigint => {
    const r = v % P;
    return r < 0n ? r + P : r;
  };
  const inv = (a: bigint): bigint => modPowBig(mod(a), P - 2n, P); // Fermat（P 素）
  let result = 0n;
  for (let i = 0; i < points.length; i += 1) {
    const xi = typeof points[i]!.x === 'bigint' ? (points[i]!.x as bigint) : BigInt(points[i]!.x as number);
    let num = 1n;
    let den = 1n;
    for (let j = 0; j < points.length; j += 1) {
      if (i === j) continue;
      const xj = typeof points[j]!.x === 'bigint' ? (points[j]!.x as bigint) : BigInt(points[j]!.x as number);
      num = mod(num * mod(px - xj));
      den = mod(den * mod(xi - xj));
    }
    result = mod(result + mod(points[i]!.y) * mod(num * inv(den)));
  }
  return result;
}
