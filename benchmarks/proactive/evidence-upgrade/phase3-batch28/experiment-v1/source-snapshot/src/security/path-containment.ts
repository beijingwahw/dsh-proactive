import fs from 'node:fs';
import path from 'node:path';

export type PathContainmentDenyCode =
  | 'PATH_INVALID'
  | 'PATH_ROOT_INVALID'
  | 'PATH_ABSOLUTE_FORBIDDEN'
  | 'PATH_TRAVERSAL'
  | 'PATH_UNC_FORBIDDEN'
  | 'PATH_DEVICE_FORBIDDEN'
  | 'PATH_ADS_FORBIDDEN'
  | 'PATH_RESERVED_NAME'
  | 'PATH_SYMLINK_FORBIDDEN'
  | 'PATH_OUTSIDE_ROOT';

export class PathContainmentError extends Error {
  readonly code: PathContainmentDenyCode;

  constructor(code: PathContainmentDenyCode, message: string) {
    super(message);
    this.name = 'PathContainmentError';
    this.code = code;
  }
}

export function isPathContainmentError(error: unknown): error is PathContainmentError {
  return error instanceof PathContainmentError || (typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'PathContainmentError');
}

export interface PathContainmentOptions {
  platform?: NodeJS.Platform;
  allowSymlinks?: boolean;
  requireExists?: boolean;
}

const WINDOWS_RESERVED = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;

function deny(code: PathContainmentDenyCode, message: string): never {
  throw new PathContainmentError(code, message);
}

function pathApi(platform: NodeJS.Platform): typeof path.win32 {
  return platform === 'win32' ? path.win32 : path.posix;
}

export function assertSafeRelativePath(candidate: string, options: Pick<PathContainmentOptions, 'platform'> = {}): void {
  const platform = options.platform ?? process.platform;
  if (typeof candidate !== 'string' || candidate.length === 0 || candidate.includes('\0')) {
    deny('PATH_INVALID', '相对路径非法');
  }
  const api = pathApi(platform);
  if (api.isAbsolute(candidate)) {
    if (platform === 'win32' && /^[\\/]{2}[?.\/]/.test(candidate)) {
      deny('PATH_DEVICE_FORBIDDEN', 'Windows 设备路径禁止');
    }
    if (platform === 'win32' && /^[\\/]{2}/.test(candidate)) {
      deny('PATH_UNC_FORBIDDEN', 'UNC 路径禁止');
    }
    deny('PATH_ABSOLUTE_FORBIDDEN', '绝对路径禁止');
  }
  if (platform === 'win32' && /^[A-Za-z]:/.test(candidate)) {
    deny('PATH_ABSOLUTE_FORBIDDEN', '盘符路径禁止');
  }
  if (platform === 'win32' && /^[\\/]/.test(candidate)) {
    deny('PATH_ABSOLUTE_FORBIDDEN', '根相对路径禁止');
  }
  const segments = candidate.split(/[\\/]/);
  for (const segment of segments) {
    if (segment.length === 0 || segment === '.') deny('PATH_INVALID', '路径段非法');
    if (segment === '..') deny('PATH_TRAVERSAL', '路径遍历禁止');
    if (segment.includes('\0')) deny('PATH_INVALID', '路径包含 NUL');
    if (platform === 'win32') {
      if (segment.includes(':')) deny('PATH_ADS_FORBIDDEN', 'NTFS 备用数据流禁止');
      if (/[<>"|?*\x00-\x1F]/.test(segment)) deny('PATH_INVALID', '路径包含禁止字符');
      if (/[. ]$/.test(segment)) deny('PATH_INVALID', '路径段尾点或尾空格禁止');
      if (WINDOWS_RESERVED.test(segment)) deny('PATH_RESERVED_NAME', 'Windows 保留设备名禁止');
      if (Buffer.byteLength(segment, 'utf-8') > 255) deny('PATH_INVALID', '路径段过长');
    }
  }
  if (Buffer.byteLength(candidate, 'utf-8') > 32767) deny('PATH_INVALID', '路径过长');
}

function canonicalRoot(root: string, platform: NodeJS.Platform): string {
  if (typeof root !== 'string' || root.length === 0 || root.includes('\0')) {
    deny('PATH_ROOT_INVALID', '根目录非法');
  }
  let real: string;
  try {
    real = fs.realpathSync.native(path.resolve(root));
  } catch {
    return deny('PATH_ROOT_INVALID', '根目录不存在或不可解析');
  }
  const stat = fs.lstatSync(real);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    deny('PATH_ROOT_INVALID', '根目录不是可信目录');
  }
  return platform === 'win32' ? real.toLowerCase() : real;
}

function withinRoot(root: string, candidate: string, platform: NodeJS.Platform): boolean {
  const api = pathApi(platform);
  const left = platform === 'win32' ? root.toLowerCase() : root;
  const right = platform === 'win32' ? candidate.toLowerCase() : candidate;
  const relative = api.relative(left, right);
  return relative === '' || (!relative.startsWith(`..${api.sep}`) && relative !== '..' && !api.isAbsolute(relative));
}

function existingCanonicalAncestor(root: string, candidate: string, platform: NodeJS.Platform, allowSymlinks: boolean): { canonical: string; remaining: string[] } {
  const api = pathApi(platform);
  let current = root;
  let canonicalCurrent = root;
  const segments = api.relative(root, candidate).split(api.sep).filter(Boolean);
  for (let index = 0; index < segments.length; index += 1) {
    const next = api.join(current, segments[index]);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(next);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'ENOTDIR') {
        return { canonical: canonicalCurrent, remaining: segments.slice(index) };
      }
      return deny('PATH_INVALID', '路径节点不可解析');
    }
    if (stat.isSymbolicLink() && !allowSymlinks) {
      deny('PATH_SYMLINK_FORBIDDEN', '符号链接或联接禁止');
    }
    if (index < segments.length - 1 && !stat.isDirectory() && !stat.isSymbolicLink()) {
      deny('PATH_INVALID', '路径中间节点不是目录');
    }
    let canonicalNext: string;
    try {
      canonicalNext = fs.realpathSync.native(next);
      if (index < segments.length - 1 && !fs.statSync(canonicalNext).isDirectory()) {
        deny('PATH_INVALID', '路径中间节点不是目录');
      }
    } catch {
      return deny('PATH_INVALID', '路径节点不可解析');
    }
    canonicalCurrent = canonicalNext;
    current = next;
  }
  return { canonical: canonicalCurrent, remaining: [] };
}

/**
 * 校验一个本身不受根目录围栏约束的绝对路径（如租户 workDir）：
 * 必须是绝对路径，且拒绝 UNC / 设备路径 / ADS / 遍历段 / 保留名 / 尾点尾空格。
 * 不要求路径存在（workDir 可以在注册后才创建）。
 */
export function assertSafeAbsolutePath(candidate: string, options: Pick<PathContainmentOptions, 'platform'> = {}): void {
  const platform = options.platform ?? process.platform;
  const api = pathApi(platform);
  if (typeof candidate !== 'string' || candidate.length === 0 || candidate.includes('\0')) {
    deny('PATH_INVALID', '路径非法');
  }
  if (!api.isAbsolute(candidate)) {
    deny('PATH_ABSOLUTE_FORBIDDEN', '必须是绝对路径');
  }
  if (platform === 'win32') {
    if (/^[\\/]{2}[?.\/]/.test(candidate)) deny('PATH_DEVICE_FORBIDDEN', 'Windows 设备路径禁止');
    if (/^[\\/]{2}/.test(candidate)) deny('PATH_UNC_FORBIDDEN', 'UNC 路径禁止');
  }
  const segments = candidate.split(/[\\/]/);
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!;
    // 盘符前缀（C:）与 POSIX 根的前导空段不参与段级校验
    if (index === 0 && platform === 'win32' && /^[A-Za-z]:$/.test(segment)) continue;
    if (segment.length === 0) continue;
    if (segment === '.') deny('PATH_INVALID', '路径段非法');
    if (segment === '..') deny('PATH_TRAVERSAL', '路径遍历禁止');
    if (platform === 'win32') {
      if (segment.includes(':')) deny('PATH_ADS_FORBIDDEN', 'NTFS 备用数据流禁止');
      if (/[<>"|?*\x00-\x1F]/.test(segment)) deny('PATH_INVALID', '路径包含禁止字符');
      if (/[. ]$/.test(segment)) deny('PATH_INVALID', '路径段尾点或尾空格禁止');
      if (WINDOWS_RESERVED.test(segment)) deny('PATH_RESERVED_NAME', 'Windows 保留设备名禁止');
      if (Buffer.byteLength(segment, 'utf-8') > 255) deny('PATH_INVALID', '路径段过长');
    }
  }
  if (Buffer.byteLength(candidate, 'utf-8') > 32767) deny('PATH_INVALID', '路径过长');
}

export function resolveContainedPath(root: string, candidate: string, options: PathContainmentOptions = {}): string {
  const platform = options.platform ?? process.platform;
  assertSafeRelativePath(candidate, { platform });
  const rootReal = canonicalRoot(root, platform);
  const api = pathApi(platform);
  const lexical = api.resolve(rootReal, candidate);
  if (!withinRoot(rootReal, lexical, platform)) {
    deny('PATH_OUTSIDE_ROOT', '路径越出根目录');
  }
  const ancestor = existingCanonicalAncestor(rootReal, lexical, platform, options.allowSymlinks === true);
  if (!withinRoot(rootReal, ancestor.canonical, platform)) {
    deny('PATH_OUTSIDE_ROOT', '真实路径越出根目录');
  }
  const resolved = api.resolve(ancestor.canonical, ...ancestor.remaining);
  if (!withinRoot(rootReal, resolved, platform)) {
    deny('PATH_OUTSIDE_ROOT', '真实路径越出根目录');
  }
  if (options.requireExists) {
    if (!fs.existsSync(resolved)) deny('PATH_INVALID', '目标路径不存在');
    try {
      const real = fs.realpathSync.native(resolved);
      if (!withinRoot(rootReal, real, platform)) deny('PATH_OUTSIDE_ROOT', '真实路径越出根目录');
    } catch {
      return deny('PATH_INVALID', '目标路径不可解析');
    }
  }
  return platform === 'win32' ? resolved : resolved;
}

export function assertContainedPath(root: string, absoluteCandidate: string, options: PathContainmentOptions = {}): string {
  const platform = options.platform ?? process.platform;
  const api = pathApi(platform);
  const rootReal = canonicalRoot(root, platform);
  if (typeof absoluteCandidate !== 'string' || absoluteCandidate.length === 0 || absoluteCandidate.includes('\0')) {
    deny('PATH_INVALID', '目标路径非法');
  }
  if (!api.isAbsolute(absoluteCandidate)) {
    deny('PATH_INVALID', '目标路径必须是绝对路径');
  }
  let candidateReal: string;
  try {
    candidateReal = fs.realpathSync.native(absoluteCandidate);
  } catch {
    return deny('PATH_INVALID', '目标路径不存在或不可解析');
  }
  if (!withinRoot(rootReal, candidateReal, platform)) {
    deny('PATH_OUTSIDE_ROOT', '目标路径越出根目录');
  }
  return candidateReal;
}

export function isPathContained(root: string, absoluteCandidate: string, options: PathContainmentOptions = {}): boolean {
  try {
    assertContainedPath(root, absoluteCandidate, options);
    return true;
  } catch {
    return false;
  }
}
