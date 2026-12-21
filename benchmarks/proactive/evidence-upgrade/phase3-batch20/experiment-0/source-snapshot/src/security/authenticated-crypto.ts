import crypto from 'node:crypto';
import { CryptoError } from '../errors.js';

export type AuthenticatedAlgorithm = 'aes-256-gcm' | 'aes-256-cbc';

export interface AuthenticatedContext {
  purpose: string;
  keyVersion: number;
  tier?: string;
  classification?: string;
}

export interface AuthenticatedCiphertext {
  ciphertext: string;
  iv: string;
  tag?: string;
  mac?: string;
}

const GCM_IV_BYTES = 12;
const CBC_IV_BYTES = 16;
const GCM_TAG_BYTES = 16;
const HMAC_BYTES = 32;
const KEY_BYTES = 32;

function validateAlgorithm(algorithm: string): asserts algorithm is AuthenticatedAlgorithm {
  if (algorithm !== 'aes-256-gcm' && algorithm !== 'aes-256-cbc') {
    throw new CryptoError(`不支持的认证加密算法: ${algorithm}`);
  }
}

function validateContext(context: AuthenticatedContext): void {
  if (
    typeof context.purpose !== 'string'
    || context.purpose.length === 0
    || context.purpose.length > 64
    || !Number.isSafeInteger(context.keyVersion)
    || context.keyVersion < 1
    || (context.tier !== undefined && (typeof context.tier !== 'string' || context.tier.length > 32))
    || (context.classification !== undefined && (typeof context.classification !== 'string' || context.classification.length > 32))
  ) {
    throw new CryptoError('认证加密上下文非法');
  }
}

function aad(context: AuthenticatedContext, algorithm: AuthenticatedAlgorithm): Buffer {
  return Buffer.from(JSON.stringify({
    v: 1,
    purpose: context.purpose,
    keyVersion: context.keyVersion,
    tier: context.tier ?? null,
    classification: context.classification ?? null,
    algorithm,
  }), 'utf-8');
}

function decodeHex(value: string, label: string): Buffer {
  if (typeof value !== 'string' || value.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(value)) {
    throw new CryptoError(`${label} 编码非法`);
  }
  return Buffer.from(value, 'hex');
}

function macKey(key: Buffer): Buffer {
  return crypto.createHmac('sha256', key).update('dsh-proactive:authenticated-crypto:v1:mac-key').digest();
}

function cbcMac(key: Buffer, context: AuthenticatedContext, algorithm: AuthenticatedAlgorithm, iv: string, ciphertext: string): string {
  return crypto.createHmac('sha256', macKey(key))
    .update(JSON.stringify({ aad: aad(context, algorithm).toString('base64url'), iv, ciphertext }))
    .digest('hex');
}

export function authenticatedEncrypt(
  plaintext: string,
  key: Buffer,
  algorithm: AuthenticatedAlgorithm,
  context: AuthenticatedContext,
): AuthenticatedCiphertext {
  validateAlgorithm(algorithm);
  validateContext(context);
  if (typeof plaintext !== 'string') throw new CryptoError('认证加密明文须为字符串');
  if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) throw new CryptoError('认证加密密钥须为 32 字节');

  const isGcm = algorithm === 'aes-256-gcm';
  const iv = crypto.randomBytes(isGcm ? GCM_IV_BYTES : CBC_IV_BYTES);
  const cipher = crypto.createCipheriv(algorithm, key, iv);
  if (isGcm) (cipher as crypto.CipherGCM).setAAD(aad(context, algorithm));
  let ciphertext = cipher.update(plaintext, 'utf-8', 'hex');
  ciphertext += cipher.final('hex');
  const ivHex = iv.toString('hex');
  if (isGcm) {
    return { ciphertext, iv: ivHex, tag: (cipher as crypto.CipherGCM).getAuthTag().toString('hex') };
  }
  return { ciphertext, iv: ivHex, mac: cbcMac(key, context, algorithm, ivHex, ciphertext) };
}

export function authenticatedDecrypt(
  data: AuthenticatedCiphertext,
  key: Buffer,
  algorithm: AuthenticatedAlgorithm,
  context: AuthenticatedContext,
): string {
  validateAlgorithm(algorithm);
  validateContext(context);
  if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) throw new CryptoError('认证解密密钥须为 32 字节');
  if (!data || typeof data !== 'object') throw new CryptoError('认证密文结构非法');

  const isGcm = algorithm === 'aes-256-gcm';
  const iv = decodeHex(data.iv, 'IV');
  if (iv.length !== (isGcm ? GCM_IV_BYTES : CBC_IV_BYTES)) throw new CryptoError('IV 长度非法');
  const ciphertext = decodeHex(data.ciphertext, '密文');
  if (ciphertext.length === 0 || (!isGcm && ciphertext.length % 16 !== 0)) throw new CryptoError('密文长度非法');

  try {
    if (isGcm) {
      const tag = decodeHex(data.tag ?? '', 'GCM 认证标签');
      if (tag.length !== GCM_TAG_BYTES) throw new CryptoError('GCM 认证标签长度非法');
      const decipher = crypto.createDecipheriv(algorithm, key, iv);
      (decipher as crypto.DecipherGCM).setAAD(aad(context, algorithm));
      (decipher as crypto.DecipherGCM).setAuthTag(tag);
      let plaintext = decipher.update(ciphertext, undefined, 'utf-8');
      plaintext += decipher.final('utf-8');
      return plaintext;
    }

    const suppliedMac = decodeHex(data.mac ?? '', 'CBC 认证标签');
    if (suppliedMac.length !== HMAC_BYTES) throw new CryptoError('CBC 认证标签长度非法');
    const expectedMac = decodeHex(cbcMac(key, context, algorithm, data.iv, data.ciphertext), 'CBC 认证标签');
    if (!crypto.timingSafeEqual(suppliedMac, expectedMac)) throw new CryptoError('CBC 认证失败');
    const decipher = crypto.createDecipheriv(algorithm, key, iv);
    let plaintext = decipher.update(ciphertext, undefined, 'utf-8');
    plaintext += decipher.final('utf-8');
    return plaintext;
  } catch (error) {
    if (error instanceof CryptoError) throw error;
    throw new CryptoError('解密失败：密钥不匹配或数据已被篡改');
  }
}
