/**
 * Standalone, fail-closed persistence for proactive state restored before heartbeat startup.
 * Engine values are accepted after serialize(); load() decodes to replacement values and never
 * mutates live engines. Callbacks must therefore decode/validate without mutating live state.
 */

import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  assertSafeAbsolutePath,
  resolveContainedPath,
  isPathContainmentError,
} from '../security/path-containment.js';

export const PROACTIVE_STATE_SCHEMA_VERSION = 'dsh.proactive-state.v1' as const;
export const DEFAULT_PROACTIVE_STATE_MAX_BYTES = 4 * 1_024 * 1_024;
const MAX_PROACTIVE_STATE_BYTES = 16 * 1_024 * 1_024;
const MAX_JSON_NODES = 100_000;
const MAX_JSON_DEPTH = 64;
const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type ProactiveStateSection = 'goals' | 'worldModel' | 'curiosity' | 'lessons' | 'prospectiveMemory';
export type ProactiveStateValues = Record<ProactiveStateSection, JsonValue>;
export type ProactiveStateDeserializer<T = unknown> = (value: JsonValue) => T;
export type ProactiveStateDeserializers<T = unknown> = Record<ProactiveStateSection, ProactiveStateDeserializer<T>>;

export interface ProactiveStateStoreOptions {
  /** Optional trusted root. Relative and absolute candidates are both confined to it. */
  rootDir?: string;
  /** Defaults to 4 MiB; values above the 16 MiB hard ceiling are rejected. */
  maxBytes?: number;
}

export type ProactiveStateStoreErrorCode =
  | 'INVALID_PATH'
  | 'PATH_OUTSIDE_ROOT'
  | 'INVALID_STATE'
  | 'UNSAFE_KEY'
  | 'VERSION_MISMATCH'
  | 'FILE_TOO_LARGE'
  | 'INVALID_JSON'
  | 'NOT_FOUND'
  | 'IO_ERROR'
  | 'DESERIALIZE_FAILED';

export class ProactiveStateStoreError extends Error {
  readonly code: ProactiveStateStoreErrorCode;
  readonly filePath?: string;
  readonly section?: string;
  override readonly cause?: unknown;

  constructor(
    code: ProactiveStateStoreErrorCode,
    message: string,
    options: { filePath?: string; section?: string; cause?: unknown } = {},
  ) {
    super(message);
    this.name = 'ProactiveStateStoreError';
    this.code = code;
    this.filePath = options.filePath;
    this.section = options.section;
    this.cause = options.cause;
  }
}

const SECTIONS: readonly ProactiveStateSection[] = ['goals', 'worldModel', 'curiosity', 'lessons', 'prospectiveMemory'];

/** Synchronous atomic snapshot store; every operation takes an explicit file path. */
export class ProactiveStateStore {
  private readonly rootDir?: string;
  private readonly maxBytes: number;

  constructor(options: ProactiveStateStoreOptions = {}) {
    const maxBytes = options.maxBytes ?? DEFAULT_PROACTIVE_STATE_MAX_BYTES;
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_PROACTIVE_STATE_BYTES) {
      throw new ProactiveStateStoreError('INVALID_STATE', `maxBytes must be in 1..${MAX_PROACTIVE_STATE_BYTES}`);
    }
    if (options.rootDir !== undefined && (typeof options.rootDir !== 'string' || !options.rootDir.trim() || options.rootDir.includes('\0'))) {
      throw new ProactiveStateStoreError('INVALID_PATH', 'rootDir must be a nonempty path without NUL');
    }
    this.rootDir = options.rootDir === undefined ? undefined : path.resolve(options.rootDir);
    this.maxBytes = maxBytes;
  }

  /** Validate and atomically replace a snapshot using exclusive 0600 temp file + fsync + rename. */
  save(filePath: string, values: ProactiveStateValues): void {
    const normalized = this.normalizeValues(values);
    const serialized = JSON.stringify({ schemaVersion: PROACTIVE_STATE_SCHEMA_VERSION, ...normalized });
    this.assertSerializedBound(serialized, filePath);
    const resolved = this.resolvePath(filePath, true);
    this.atomicWrite(resolved, serialized);
  }

  /** Read and fully validate a snapshot without invoking any deserializer. */
  read(filePath: string): ProactiveStateValues {
    const resolved = this.resolvePath(filePath, false);
    const serialized = this.readBounded(resolved);
    let raw: unknown;
    try {
      raw = JSON.parse(serialized);
    } catch (error) {
      throw new ProactiveStateStoreError('INVALID_JSON', 'proactive state snapshot is truncated or invalid JSON', {
        filePath: resolved,
        cause: error,
      });
    }
    return this.normalizeSnapshot(raw, resolved);
  }

  /**
   * Decode every section to replacement values. Nothing is returned if any callback fails.
   * The store itself performs no live-engine mutation, preventing partial bundle application.
   */
  load<T = unknown>(filePath: string, deserializers: ProactiveStateDeserializers<T>): Record<ProactiveStateSection, T> {
    this.assertDeserializers(deserializers);
    const values = this.read(filePath);
    const decoded = {} as Record<ProactiveStateSection, T>;
    for (const section of SECTIONS) {
      try {
        decoded[section] = deserializers[section](cloneJson(values[section], section, this.maxBytes, 0, { nodes: 0 }, new WeakSet()));
      } catch (error) {
        throw new ProactiveStateStoreError('DESERIALIZE_FAILED', `failed to deserialize proactive state section ${section}`, {
          filePath,
          section,
          cause: error,
        });
      }
    }
    return decoded;
  }

  private normalizeValues(value: unknown): ProactiveStateValues {
    const input = jsonObject(value, 'state', SECTIONS, []);
    const normalized = {} as ProactiveStateValues;
    for (const section of SECTIONS) {
      normalized[section] = cloneJson(input[section], section, this.maxBytes, 0, { nodes: 0 }, new WeakSet());
    }
    return normalized;
  }

  private normalizeSnapshot(value: unknown, filePath: string): ProactiveStateValues {
    const root = jsonObject(value, 'snapshot', ['schemaVersion', ...SECTIONS], [], filePath);
    if (root.schemaVersion !== PROACTIVE_STATE_SCHEMA_VERSION) {
      throw new ProactiveStateStoreError('VERSION_MISMATCH', 'unsupported proactive state snapshot version', { filePath });
    }
    const normalized = {} as ProactiveStateValues;
    for (const section of SECTIONS) {
      normalized[section] = cloneJson(root[section], section, this.maxBytes, 0, { nodes: 0 }, new WeakSet());
    }
    return normalized;
  }

  private assertDeserializers(value: unknown): asserts value is ProactiveStateDeserializers {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new ProactiveStateStoreError('INVALID_STATE', 'deserializers must be an object', { section: 'deserializers' });
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new ProactiveStateStoreError('INVALID_STATE', 'deserializers must be a plain object', { section: 'deserializers' });
    }
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string' || !SECTIONS.includes(key as ProactiveStateSection)) {
        throw new ProactiveStateStoreError('INVALID_STATE', 'deserializers contain an unknown section', { section: 'deserializers' });
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
      if (!('value' in descriptor) || typeof descriptor.value !== 'function') {
        throw new ProactiveStateStoreError('INVALID_STATE', 'each deserializer must be a function', { section: key });
      }
    }
    for (const section of SECTIONS) {
      if (!Object.hasOwn(value, section)) {
        throw new ProactiveStateStoreError('INVALID_STATE', `missing deserializer for ${section}`, { section });
      }
    }
  }

  private resolvePath(filePath: string, createParents: boolean): string {
    if (typeof filePath !== 'string' || !filePath.trim() || filePath.includes('\0')) {
      throw new ProactiveStateStoreError('INVALID_PATH', 'snapshot path must be a nonempty string without NUL');
    }
    try {
      if (this.rootDir === undefined) {
        const absolute = path.resolve(filePath);
        assertSafeAbsolutePath(absolute);
        this.rejectFinalSymlink(absolute);
        if (createParents) fs.mkdirSync(path.dirname(absolute), { recursive: true, mode: 0o700 });
        this.rejectFinalSymlink(absolute);
        return absolute;
      }
      if (createParents) fs.mkdirSync(this.rootDir, { recursive: true, mode: 0o700 });
      const absolute = path.resolve(this.rootDir, filePath);
      const relative = path.relative(this.rootDir, absolute);
      if (relative === '' || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        throw new ProactiveStateStoreError('PATH_OUTSIDE_ROOT', 'snapshot path escapes the configured root');
      }
      let resolved = resolveContainedPath(this.rootDir, relative, { allowSymlinks: false });
      if (createParents) {
        fs.mkdirSync(path.dirname(resolved), { recursive: true, mode: 0o700 });
        // Re-resolve after mkdir to detect a replaced parent before creating the temp file.
        resolved = resolveContainedPath(this.rootDir, relative, { allowSymlinks: false });
      }
      return resolved;
    } catch (error) {
      if (error instanceof ProactiveStateStoreError) throw error;
      if (isPathContainmentError(error)) {
        throw new ProactiveStateStoreError(error.code === 'PATH_OUTSIDE_ROOT' ? 'PATH_OUTSIDE_ROOT' : 'INVALID_PATH', error.message, {
          filePath,
          cause: error,
        });
      }
      throw new ProactiveStateStoreError('IO_ERROR', 'could not resolve snapshot path', { filePath, cause: error });
    }
  }

  private rejectFinalSymlink(filePath: string): void {
    try {
      if (fs.lstatSync(filePath).isSymbolicLink()) {
        throw new ProactiveStateStoreError('INVALID_PATH', 'snapshot path must not be a symbolic link', { filePath });
      }
    } catch (error) {
      if (error instanceof ProactiveStateStoreError) throw error;
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new ProactiveStateStoreError('IO_ERROR', 'could not inspect snapshot path', { filePath, cause: error });
      }
    }
  }

  private readBounded(filePath: string): string {
    let descriptor: number | undefined;
    try {
      const entry = fs.lstatSync(filePath);
      if (!entry.isFile() || entry.isSymbolicLink()) {
        throw new ProactiveStateStoreError('INVALID_STATE', 'snapshot path is not a regular file', { filePath });
      }
      descriptor = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
      const stat = fs.fstatSync(descriptor);
      if (!stat.isFile()) throw new ProactiveStateStoreError('INVALID_STATE', 'snapshot path is not a regular file', { filePath });
      if (stat.size > this.maxBytes) throw new ProactiveStateStoreError('FILE_TOO_LARGE', 'snapshot exceeds maxBytes', { filePath });
      const buffer = Buffer.allocUnsafe(this.maxBytes + 1);
      let length = 0;
      while (length < buffer.length) {
        const read = fs.readSync(descriptor, buffer, length, buffer.length - length, null);
        if (read === 0) break;
        length += read;
      }
      if (length > this.maxBytes) throw new ProactiveStateStoreError('FILE_TOO_LARGE', 'snapshot exceeds maxBytes', { filePath });
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length));
      } catch (error) {
        throw new ProactiveStateStoreError('INVALID_JSON', 'snapshot is not valid UTF-8', { filePath, cause: error });
      }
    } catch (error) {
      if (error instanceof ProactiveStateStoreError) throw error;
      const code = (error as NodeJS.ErrnoException).code;
      throw new ProactiveStateStoreError(code === 'ENOENT' ? 'NOT_FOUND' : 'IO_ERROR', code === 'ENOENT' ? 'snapshot file does not exist' : 'could not read snapshot file', {
        filePath,
        cause: error,
      });
    } finally {
      if (descriptor !== undefined) {
        try { fs.closeSync(descriptor); } catch { /* Preserve the primary result. */ }
      }
    }
  }

  private atomicWrite(filePath: string, serialized: string): void {
    const temporary = `${filePath}.tmp.${process.pid}.${randomBytes(8).toString('hex')}`;
    let descriptor: number | undefined;
    try {
      descriptor = fs.openSync(temporary, 'wx', 0o600);
      fs.writeFileSync(descriptor, serialized, 'utf8');
      fs.fsyncSync(descriptor);
      fs.closeSync(descriptor);
      descriptor = undefined;
      fs.renameSync(temporary, filePath);
      if (process.platform !== 'win32') {
        const directory = fs.openSync(path.dirname(filePath), 'r');
        try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
      }
    } catch (error) {
      if (descriptor !== undefined) {
        try { fs.closeSync(descriptor); } catch { /* Preserve the primary result. */ }
      }
      try { fs.unlinkSync(temporary); } catch { /* Temp may not exist or may already be renamed. */ }
      throw new ProactiveStateStoreError('IO_ERROR', 'atomic snapshot write failed', { filePath, cause: error });
    }
  }

  private assertSerializedBound(serialized: string, filePath: string): void {
    if (Buffer.byteLength(serialized, 'utf8') > this.maxBytes) {
      throw new ProactiveStateStoreError('FILE_TOO_LARGE', 'serialized snapshot exceeds maxBytes', { filePath });
    }
  }
}

function jsonObject(
  value: unknown,
  label: string,
  required: readonly string[],
  optional: readonly string[],
  filePath?: string,
): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalidJson(`${label} must be an object`, filePath);
  const input = value as Record<string, unknown>;
  const prototype = Object.getPrototypeOf(input);
  if (prototype !== Object.prototype && prototype !== null) invalidJson(`${label} must be a plain object`, filePath);
  const allowed = new Set([...required, ...optional]);
  for (const key of Reflect.ownKeys(input)) {
    if (typeof key !== 'string') invalidJson(`${label} contains a symbol`, filePath);
    if (UNSAFE_KEYS.has(key)) throw new ProactiveStateStoreError('UNSAFE_KEY', `${label} contains unsafe key ${key}`, { filePath });
    if (!allowed.has(key)) invalidJson(`${label} contains unknown field ${key}`, filePath);
    const descriptor = Object.getOwnPropertyDescriptor(input, key)!;
    if (!('value' in descriptor) || !descriptor.enumerable) invalidJson(`${label} contains a non-data field`, filePath);
  }
  for (const key of required) if (!Object.hasOwn(input, key)) invalidJson(`${label} is missing ${key}`, filePath);
  return input;
}

function cloneJson(
  value: unknown,
  label: string,
  maxBytes: number,
  depth: number,
  budget: { nodes: number },
  ancestors: WeakSet<object>,
): JsonValue {
  if (depth > MAX_JSON_DEPTH) throw new ProactiveStateStoreError('INVALID_STATE', `${label} is too deeply nested`, { section: label });
  if (++budget.nodes > MAX_JSON_NODES) throw new ProactiveStateStoreError('INVALID_STATE', `${label} contains too many JSON nodes`, { section: label });
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) invalidJson(`${label} contains a non-finite number`);
    return value;
  }
  if (typeof value === 'string') {
    if (Buffer.byteLength(value, 'utf8') > maxBytes) throw new ProactiveStateStoreError('FILE_TOO_LARGE', `${label} exceeds maxBytes`, { section: label });
    return value;
  }
  if (typeof value !== 'object') invalidJson(`${label} contains a non-JSON value`);
  if (ancestors.has(value)) invalidJson(`${label} contains a cycle`);
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      if (value.length > MAX_JSON_NODES || Reflect.ownKeys(value).length !== value.length + 1) {
        invalidJson(`${label} contains an invalid or unbounded array`);
      }
      const result: JsonValue[] = [];
      for (let index = 0; index < value.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) invalidJson(`${label} contains a sparse or accessor array`);
        result.push(cloneJson(descriptor.value, `${label}[${index}]`, maxBytes, depth + 1, budget, ancestors));
      }
      return result;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) invalidJson(`${label} must contain only plain objects`);
    const result: { [key: string]: JsonValue } = {};
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string') invalidJson(`${label} contains a symbol key`);
      if (UNSAFE_KEYS.has(key)) throw new ProactiveStateStoreError('UNSAFE_KEY', `${label} contains unsafe key ${key}`, { section: label });
      if (Buffer.byteLength(key, 'utf8') > maxBytes) throw new ProactiveStateStoreError('FILE_TOO_LARGE', `${label} key exceeds maxBytes`, { section: label });
      const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
      if (!('value' in descriptor) || !descriptor.enumerable) invalidJson(`${label} contains a non-data field`);
      result[key] = cloneJson(descriptor.value, `${label}.${key}`, maxBytes, depth + 1, budget, ancestors);
    }
    return result;
  } finally {
    ancestors.delete(value);
  }
}

function invalidJson(message: string, filePath?: string): never {
  throw new ProactiveStateStoreError('INVALID_STATE', message, { filePath });
}
