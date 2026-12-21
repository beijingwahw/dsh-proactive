import { createHmac, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import type { PrivacyAccountant } from '../core/differential-privacy.js';

export type PrivacyEgressReason =
  | 'BUDGET_EXHAUSTED'
  | 'NOISE_FAILED'
  | 'INVALID_INPUT'
  | 'FIELD_CAP'
  | 'STRING_CAP'
  | 'SENSITIVE_STRING'
  | 'SENSITIVE_BIGINT'
  | 'PROJECTION_TAMPERED'
  | 'COLLECTION_CAP'
  | 'DEPTH_CAP'
  | 'NON_FINITE_VALUE'
  | 'SENSITIVE_FIELD'
  | 'NON_PLAIN_OBJECT'
  | 'CYCLIC_VIEW'
  | 'INVALID_VIEW';

export interface PrivacyProjectionBinding {
  version: 1;
  digest: string;
  signature: string;
}

export interface PrivacyEgressMetadata {
  status: 'released' | 'redacted' | 'withheld';
  complete: boolean;
  reasons: PrivacyEgressReason[];
  fieldsProjected: number;
  fieldsRedacted: number;
  collectionsTruncated: number;
  binding?: PrivacyProjectionBinding;
}

export interface PrivacyEgressProjection<T> {
  data: T;
  metadata: PrivacyEgressMetadata;
}

export interface PrivacyEgressOptions {
  maxFields?: number;
  maxDepth?: number;
  maxStringLength?: number;
  maxCollectionEntries?: number;
  sensitiveKeys?: ReadonlyArray<string>;
}

interface ProjectionMarker {
  metadata: PrivacyEgressMetadata;
}

const PROJECTED = Symbol('dsh.privacy.projected');
const SAFE_NUMERIC_KEY = /(^|[^a-z])(id|at|ts|timestamp|version|seq|sequence|index|generation|tick)s?$/i;
const SAFE_NUMERIC_KEYS = new Set([
  'id', 'at', 'ts', 'timestamp', 'version', 'keyversion', 'masterkeyversion',
  'seq', 'sequence', 'index', 'reportindex', 'generation', 'tick', 'lastseq', 'snapshotseq', 'oldestseq',
]);
const DEFAULT_SENSITIVE_KEYS = [
  'apikey',
  'accesstoken',
  'refreshtoken',
  'authtoken',
  'sessiontoken',
  'token',
  'authorization',
  'cookie',
  'setcookie',
  'credential',
  'credentials',
  'password',
  'passwd',
  'secret',
  'clientsecret',
  'apisecret',
  'masterkey',
  'privatekey',
  'signingkey',
  'encryptionkey',
] as const;

const SENSITIVE_STRING_PATTERNS = [
  /\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|password|passwd|client[_-]?secret)\s*[:=]\s*\S+/i,
  /\b(?:token|authorization)\s*[:=]\s*(?!\d+(?:\.\d+)?(?:\s|$))\S+/i,
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9+/=._~-]{8,}/i,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
  /-----BEGIN\s+[A-Z0-9 ]*(?:PRIVATE KEY|CERTIFICATE)-----/i,
  /\b(?:https?|wss?|ftp):\/\/|\/\/(?=[A-Za-z0-9])/i,
  /!?\[[^\]]*\]\([^)]+\)/,
  /<\s*\/?\s*(?:script|iframe|object|embed|style|link|meta|img|svg|a|div|span|form|input|button|video|audio)\b/i,
  /\bjavascript\s*:/i,
  /\b(?:Error|Exception|TypeError|ReferenceError|SyntaxError|RangeError)\s*:/,
  /\n\s+at\s+\S+/,
  /\b(?:Server|Data Source|Host|Database)\s*=\s*[^;\r\n]+;\s*(?:Database|Data Source|Host|Server|Port|User Id|Password)\s*=/i,
  /(?:^|[\s"'=])(?:[A-Za-z]:[\\/]|\\\\[^\\]|~[\\/]|\/[A-Za-z0-9._~-]+(?:\/|$))/,
  /\b\d{12,}\b/,
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
  /\b(?:\d{1,3}\.){3}\d{1,3}\b/,
];
const PROJECTION_DOMAIN = 'dsh.privacy.projection.v1';
const PROJECTION_KEY = randomBytes(32);

function normalizedKey(key: string): string {
  return key.replace(/[^a-z0-9]/gi, '').toLowerCase();
}

function isSafeNumericKey(key: string): boolean {
  return SAFE_NUMERIC_KEY.test(key) || SAFE_NUMERIC_KEYS.has(normalizedKey(key));
}

function isOpaqueStringKey(key: string): boolean {
  const normalized = normalizedKey(key);
  return normalized === 'hash' || normalized === 'fingerprint' || normalized === 'checksum' || normalized === 'digest';
}

function isSensitiveString(value: string): boolean {
  return SENSITIVE_STRING_PATTERNS.some((pattern) => pattern.test(value));
}

function boundedInteger(value: number | undefined, fallback: number, minimum = 0): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value)) return minimum;
  return Math.max(minimum, Math.floor(value));
}

function isPlainObject(value: object): value is Record<string, unknown> {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function canonicalJson(value: unknown, ancestors = new WeakSet<object>(), root = false): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('non-finite projection value');
    return Object.is(value, -0) ? '-0' : String(value);
  }
  if (typeof value !== 'object') throw new Error('non-json projection value');
  if (ancestors.has(value)) throw new Error('cyclic projection value');
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const entries: string[] = [];
      for (let i = 0; i < value.length; i += 1) entries.push(canonicalJson(value[i], ancestors));
      return `[${entries.join(',')}]`;
    }
    if (!isPlainObject(value)) throw new Error('non-plain projection value');
    const entries: string[] = [];
    for (const key of Object.keys(value).sort()) {
      if (root && key === '__privacy') continue;
      entries.push(`${JSON.stringify(key)}:${canonicalJson(value[key], ancestors)}`);
    }
    return `{${entries.join(',')}}`;
  } finally {
    ancestors.delete(value);
  }
}

function projectionDigest(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value, new WeakSet<object>(), true)).digest('hex');
}

function projectionSignature(digest: string, metadata: PrivacyEgressMetadata): string {
  return createHmac('sha256', PROJECTION_KEY)
    .update(PROJECTION_DOMAIN)
    .update('\0')
    .update(digest)
    .update('\0')
    .update(canonicalJson(metadata))
    .digest('hex');
}

function equalHex(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  return timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}

function validMetadataShape(metadata: Record<string, unknown>): metadata is PrivacyEgressMetadata & Record<string, unknown> {
  return (metadata.status === 'released' || metadata.status === 'redacted' || metadata.status === 'withheld')
    && typeof metadata.complete === 'boolean'
    && Array.isArray(metadata.reasons)
    && metadata.reasons.every((reason) => typeof reason === 'string')
    && Number.isSafeInteger(metadata.fieldsProjected) && (metadata.fieldsProjected as number) >= 0
    && Number.isSafeInteger(metadata.fieldsRedacted) && (metadata.fieldsRedacted as number) >= 0
    && Number.isSafeInteger(metadata.collectionsTruncated) && (metadata.collectionsTruncated as number) >= 0;
}

function inspectProjection(node: object): { candidate: boolean; metadata?: PrivacyEgressMetadata } {
  const record = node as Record<PropertyKey, unknown>;
  const marker = record[PROJECTED] as ProjectionMarker | undefined;
  const hasMetadata = Object.hasOwn(record, '__privacy');
  if (!marker && !hasMetadata) return { candidate: false };
  const metadata = hasMetadata ? record.__privacy : marker?.metadata;
  if (!metadata || typeof metadata !== 'object' || !isPlainObject(metadata) || !validMetadataShape(metadata)) {
    return { candidate: true };
  }
  if (marker && canonicalJson(marker.metadata) !== canonicalJson(metadata)) return { candidate: true };
  const binding = metadata.binding;
  if (!binding || typeof binding !== 'object' || !isPlainObject(binding)
      || binding.version !== 1 || typeof binding.digest !== 'string' || !/^[0-9a-f]{64}$/.test(binding.digest)
      || typeof binding.signature !== 'string' || !/^[0-9a-f]{64}$/.test(binding.signature)) {
    return { candidate: true };
  }
  const { binding: _binding, ...unsigned } = metadata;
  let digest: string;
  try {
    digest = projectionDigest(node);
  } catch {
    return { candidate: true };
  }
  if (digest !== binding.digest || !equalHex(projectionSignature(digest, unsigned), binding.signature)) {
    return { candidate: true };
  }
  return { candidate: true, metadata };
}

function bindMetadata(data: unknown, metadata: PrivacyEgressMetadata): PrivacyEgressMetadata {
  const { binding: _binding, ...unsigned } = metadata;
  const digest = projectionDigest(data);
  return {
    ...unsigned,
    reasons: [...unsigned.reasons],
    binding: { version: 1, digest, signature: projectionSignature(digest, unsigned) },
  };
}

function markProjection<T extends object>(data: T, metadata: PrivacyEgressMetadata): T {
  if (Object.isExtensible(data)) {
    if (!Object.hasOwn(data, PROJECTED)) {
      Object.defineProperty(data, PROJECTED, {
        value: { metadata } satisfies ProjectionMarker,
        enumerable: false,
        configurable: false,
        writable: false,
      });
    }
    if (!Array.isArray(data) && !Object.hasOwn(data, '__privacy')) {
      Object.defineProperty(data, '__privacy', {
        value: metadata,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
  }
  return data;
}

export class PrivacyEgress {
  private readonly accountant: PrivacyAccountant;
  private readonly maxFields: number;
  private readonly maxDepth: number;
  private readonly maxStringLength: number;
  private readonly maxCollectionEntries: number;
  private readonly sensitiveKeys: ReadonlySet<string>;

  constructor(accountant: PrivacyAccountant, options: PrivacyEgressOptions = {}) {
    this.accountant = accountant;
    this.maxFields = boundedInteger(options.maxFields, 24);
    this.maxDepth = boundedInteger(options.maxDepth, 12);
    this.maxStringLength = boundedInteger(options.maxStringLength, 512);
    this.maxCollectionEntries = boundedInteger(options.maxCollectionEntries, 200);
    this.sensitiveKeys = new Set(
      [...DEFAULT_SENSITIVE_KEYS, ...(options.sensitiveKeys ?? [])].map(normalizedKey),
    );
  }

  project<T>(view: T): PrivacyEgressProjection<T> {
    const reasons = new Set<PrivacyEgressReason>();
    const ancestors = new WeakSet<object>();
    let fieldsProjected = 0;
    let fieldsRedacted = 0;
    let collectionsTruncated = 0;

    const redact = (reason: PrivacyEgressReason): null => {
      reasons.add(reason);
      fieldsRedacted += 1;
      return null;
    };

    const walk = (node: unknown, key: string, depth: number): unknown => {
      if (depth > this.maxDepth) return redact('DEPTH_CAP');
      if (this.sensitiveKeys.has(normalizedKey(key))) return redact('SENSITIVE_FIELD');
      if (node !== null && typeof node === 'object') {
        const projection = inspectProjection(node);
        if (projection.candidate) {
          if (!projection.metadata) return redact('PROJECTION_TAMPERED');
          for (const reason of projection.metadata.reasons) reasons.add(reason);
          fieldsProjected += projection.metadata.fieldsProjected;
          fieldsRedacted += projection.metadata.fieldsRedacted;
          collectionsTruncated += projection.metadata.collectionsTruncated;
          return node;
        }
      }
      if (node === null || node === undefined || typeof node === 'boolean') return node ?? null;
      if (typeof node === 'string') {
        if (Buffer.byteLength(node, 'utf8') > this.maxStringLength) return redact('STRING_CAP');
        if (!isOpaqueStringKey(key) && isSensitiveString(node)) return redact('SENSITIVE_STRING');
        return node;
      }
      if (typeof node === 'number') {
        if (!Number.isFinite(node)) return redact('NON_FINITE_VALUE');
        if (isSafeNumericKey(key)) return node;
        if (fieldsProjected >= this.maxFields) return redact('FIELD_CAP');
        fieldsProjected += 1;
        const noisy = this.accountant.laplace(node, 1, key || 'value');
        if (typeof noisy === 'number' && Number.isFinite(noisy)) return noisy;
        const failure = this.accountant.status().lastFailure;
        return redact(failure === 'BUDGET_EXHAUSTED' ? 'BUDGET_EXHAUSTED' : failure === 'NOISE_FAILED' ? 'NOISE_FAILED' : 'INVALID_INPUT');
      }
      if (typeof node === 'bigint') return isSafeNumericKey(key) ? node.toString() : redact('SENSITIVE_BIGINT');
      if (typeof node !== 'object') return redact('INVALID_INPUT');
      if (ancestors.has(node)) return redact('CYCLIC_VIEW');
      ancestors.add(node);
      try {
        if (Array.isArray(node)) {
          const limit = Math.min(node.length, this.maxCollectionEntries);
          if (node.length > limit) {
            reasons.add('COLLECTION_CAP');
            collectionsTruncated += 1;
          }
          const out: unknown[] = [];
          for (let i = 0; i < limit; i += 1) out.push(walk(node[i], key, depth + 1));
          return out;
        }
        if (!isPlainObject(node)) return redact('NON_PLAIN_OBJECT');
        const out: Record<string, unknown> = {};
        for (const [childKey, value] of Object.entries(node)) {
          const projected = walk(value, childKey, depth + 1);
          Object.defineProperty(out, childKey, {
            value: projected,
            enumerable: true,
            configurable: true,
            writable: true,
          });
        }
        return out;
      } finally {
        ancestors.delete(node);
      }
    };

    try {
      const data = walk(view, '', 0) as T;
      const complete = reasons.size === 0;
      const metadata: PrivacyEgressMetadata = {
        status: complete ? 'released' : data === null ? 'withheld' : 'redacted',
        complete,
        reasons: [...reasons].sort(),
        fieldsProjected,
        fieldsRedacted,
        collectionsTruncated,
      };
      return { data, metadata };
    } catch {
      return {
        data: null as T,
        metadata: {
          status: 'withheld',
          complete: false,
          reasons: ['INVALID_VIEW'],
          fieldsProjected,
          fieldsRedacted: fieldsRedacted + 1,
          collectionsTruncated,
        },
      };
    }
  }

  external<T>(view: T): unknown {
    const projection = this.project(view);
    let metadata = projection.metadata;
    const data = projection.data;
    if (data !== null && typeof data === 'object') {
      const existing = inspectProjection(data);
      if (existing.metadata) {
        markProjection(data, existing.metadata);
        return data;
      }
      if (Array.isArray(data) && (!metadata.complete || metadata.fieldsProjected > 0)) {
        const envelope = { __privacy: metadata, data };
        const bound = bindMetadata(envelope, metadata);
        Object.defineProperty(envelope, '__privacy', {
          value: bound,
          enumerable: true,
          configurable: true,
          writable: true,
        });
        return markProjection(envelope, bound);
      }
      metadata = bindMetadata(data, metadata);
      markProjection(data, metadata);
      return data;
    }
    if (metadata.complete && metadata.fieldsProjected === 0) return data;
    const envelope = { __privacy: metadata, data };
    metadata = bindMetadata(envelope, metadata);
    Object.defineProperty(envelope, '__privacy', {
      value: metadata,
      enumerable: true,
      configurable: true,
      writable: true,
    });
    return markProjection(envelope, metadata);
  }
}
