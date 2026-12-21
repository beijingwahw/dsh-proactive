/** Shared fail-closed validation for JSON values accepted by proactive engine restores. */
export type PersistedStateErrorCode = 'INVALID_SNAPSHOT' | 'UNSAFE_KEY' | 'SNAPSHOT_TOO_LARGE' | 'LIMIT_EXCEEDED';

export class PersistedStateValidationError extends TypeError {
  readonly code: PersistedStateErrorCode;

  constructor(code: PersistedStateErrorCode, message: string) {
    super(message);
    this.name = 'PersistedStateValidationError';
    this.code = code;
  }
}

export type SnapshotJsonValue = null | boolean | number | string | SnapshotJsonValue[] | SnapshotJsonObject;
export interface SnapshotJsonObject { [key: string]: SnapshotJsonValue }

export interface SnapshotJsonOptions {
  maxBytes?: number;
  maxNodes?: number;
  maxDepth?: number;
  maxStringLength?: number;
}

const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const UNSAFE_TEXT = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u;
const UNSAFE_SINGLE_LINE = /[\x00-\x1f\x7f]/u;

export function invalidSnapshot(message: string): never {
  throw new PersistedStateValidationError('INVALID_SNAPSHOT', message);
}

export function limitSnapshot(message: string): never {
  throw new PersistedStateValidationError('LIMIT_EXCEEDED', message);
}

export function isSnapshotObject(value: unknown): value is SnapshotJsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function snapshotObject(
  value: unknown,
  label: string,
  required: readonly string[] = [],
  optional: readonly string[] = [],
): SnapshotJsonObject {
  if (!isSnapshotObject(value)) invalidSnapshot(`${label} must be an object`);
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(value)) {
    if (UNSAFE_KEYS.has(key)) throw new PersistedStateValidationError('UNSAFE_KEY', `${label} contains unsafe key ${key}`);
    if (!allowed.has(key)) invalidSnapshot(`${label} contains unknown field ${key}`);
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) invalidSnapshot(`${label} is missing ${key}`);
  }
  return value;
}

export function snapshotArray(value: unknown, label: string, maxLength: number): SnapshotJsonValue[] {
  if (!Array.isArray(value)) invalidSnapshot(`${label} must be an array`);
  if (value.length > maxLength) limitSnapshot(`${label} exceeds ${maxLength} entries`);
  return value;
}

export function snapshotString(
  value: unknown,
  label: string,
  maxLength = 4096,
  options: { nonempty?: boolean; singleLine?: boolean } = {},
): string {
  if (typeof value !== 'string') invalidSnapshot(`${label} must be a string`);
  if (value.length > maxLength) limitSnapshot(`${label} exceeds ${maxLength} characters`);
  if (options.nonempty && !value.trim()) invalidSnapshot(`${label} must not be empty`);
  if ((options.singleLine ? UNSAFE_SINGLE_LINE : UNSAFE_TEXT).test(value)) invalidSnapshot(`${label} contains unsafe control characters`);
  return value;
}

export function snapshotNumber(
  value: unknown,
  label: string,
  options: { min?: number; max?: number; integer?: boolean } = {},
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) invalidSnapshot(`${label} must be a finite number`);
  if (options.integer && !Number.isSafeInteger(value)) invalidSnapshot(`${label} must be a safe integer`);
  if (options.min !== undefined && value < options.min) invalidSnapshot(`${label} is below ${options.min}`);
  if (options.max !== undefined && value > options.max) invalidSnapshot(`${label} exceeds ${options.max}`);
  return value;
}

export function snapshotTimestamp(value: unknown, label: string): number {
  return snapshotNumber(value, label, { min: 0, max: 8_640_000_000_000_000 });
}

export function snapshotRecord(
  value: unknown,
  label: string,
  maxEntries: number,
): Record<string, number> {
  if (!isSnapshotObject(value)) invalidSnapshot(`${label} must be an object`);
  const keys = Object.keys(value);
  if (keys.length > maxEntries) limitSnapshot(`${label} exceeds ${maxEntries} entries`);
  const result: Record<string, number> = {};
  for (const key of keys) {
    if (UNSAFE_KEYS.has(key)) throw new PersistedStateValidationError('UNSAFE_KEY', `${label} contains unsafe key ${key}`);
    snapshotString(key, `${label} key`, 128, { nonempty: true, singleLine: true });
    result[key] = snapshotNumber(value[key], `${label}.${key}`, { min: 0, max: Number.MAX_SAFE_INTEGER });
  }
  return result;
}

/**
 * Copy untrusted data without invoking getters, toJSON, prototypes, or functions.
 * Counting bytes while copying rejects oversized input before a large clone can accumulate.
 */
export function cloneSnapshotJson(value: unknown, label: string, options: SnapshotJsonOptions = {}): SnapshotJsonValue {
  const maxBytes = options.maxBytes ?? 1_048_576;
  const maxNodes = options.maxNodes ?? 20_000;
  const maxDepth = options.maxDepth ?? 16;
  const maxStringLength = options.maxStringLength ?? 16_384;
  let nodes = 0;
  let bytes = 0;
  const ancestors = new WeakSet<object>();

  const addBytes = (amount: number): void => {
    bytes += amount;
    if (bytes > maxBytes) throw new PersistedStateValidationError('SNAPSHOT_TOO_LARGE', `${label} exceeds ${maxBytes} bytes`);
  };
  const copy = (input: unknown, path: string, depth: number): SnapshotJsonValue => {
    if (depth > maxDepth) limitSnapshot(`${path} exceeds depth ${maxDepth}`);
    nodes += 1;
    if (nodes > maxNodes) limitSnapshot(`${label} exceeds ${maxNodes} nodes`);
    if (input === null || typeof input === 'boolean') {
      addBytes(input === null ? 4 : 5);
      return input;
    }
    if (typeof input === 'number') {
      if (!Number.isFinite(input)) invalidSnapshot(`${path} must be finite`);
      addBytes(24);
      return input;
    }
    if (typeof input === 'string') {
      const copied = snapshotString(input, path, maxStringLength);
      addBytes(Buffer.byteLength(JSON.stringify(copied), 'utf8'));
      return copied;
    }
    if (typeof input !== 'object') invalidSnapshot(`${path} must contain only JSON data`);
    if (ancestors.has(input)) invalidSnapshot(`${path} contains a cycle`);
    ancestors.add(input);
    try {
      if (Array.isArray(input)) {
        addBytes(2);
        const output: SnapshotJsonValue[] = [];
        const keys = Reflect.ownKeys(input);
        if (keys.length !== input.length + 1 || !keys.includes('length')) invalidSnapshot(`${path} must be a dense JSON array`);
        for (let index = 0; index < input.length; index += 1) {
          const descriptor = Object.getOwnPropertyDescriptor(input, String(index));
          if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) invalidSnapshot(`${path}[${index}] is not a JSON value`);
          addBytes(index === 0 ? 0 : 1);
          output.push(copy(descriptor.value, `${path}[${index}]`, depth + 1));
        }
        return output;
      }
      const prototype = Object.getPrototypeOf(input);
      if (prototype !== Object.prototype && prototype !== null) invalidSnapshot(`${path} must be a plain object`);
      const output: SnapshotJsonObject = {};
      for (const key of Reflect.ownKeys(input)) {
        if (typeof key !== 'string') invalidSnapshot(`${path} contains a symbol key`);
        if (UNSAFE_KEYS.has(key)) throw new PersistedStateValidationError('UNSAFE_KEY', `${path} contains unsafe key ${key}`);
        snapshotString(key, `${path} key`, 128, { nonempty: true, singleLine: true });
        const descriptor = Object.getOwnPropertyDescriptor(input, key)!;
        if (!('value' in descriptor) || !descriptor.enumerable) invalidSnapshot(`${path}.${key} is not a JSON value`);
        // serialize() may carry explicit undefined optionals; JSON omits them.
        if (descriptor.value === undefined) continue;
        addBytes(Buffer.byteLength(JSON.stringify(key), 'utf8') + 2);
        output[key] = copy(descriptor.value, `${path}.${key}`, depth + 1);
      }
      return output;
    } finally {
      ancestors.delete(input);
    }
  };

  return copy(value, label, 0);
}
