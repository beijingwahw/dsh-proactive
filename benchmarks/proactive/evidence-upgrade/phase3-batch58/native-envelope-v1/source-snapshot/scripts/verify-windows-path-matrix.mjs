/**
 * verify-windows-path-matrix.mjs — WP03-01 Windows 路径围栏负矩阵
 *
 * 覆盖 traversal、盘符/根相对、UNC/device、ADS、保留名、尾点/尾空格、非法字符、
 * symlink/junction 逃逸、大小写混淆、不存在叶子、真实路径越界与 requireExists。
 * 运行：npm run build && node scripts/verify-windows-path-matrix.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const api = await import(pathToFileURL(path.join(repoRoot, 'src/security/path-containment.ts')).href);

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
function denialOf(fn, code, label) {
  try {
    fn();
    ok(false, label);
  } catch (error) {
    ok(api.isPathContainmentError(error) && error.code === code, `${label}（${error?.code ?? error?.name ?? 'error'}）`);
  }
}
function section(title) {
  console.log(`\n■ ${title}`);
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-wp03-path-'));
const root = path.join(temp, 'tenant-a');
const outside = path.join(temp, 'outside');
const insideDir = path.join(root, 'Sub');
fs.mkdirSync(insideDir, { recursive: true });
fs.mkdirSync(outside, { recursive: true });
fs.writeFileSync(path.join(insideDir, 'Memory.json'), JSON.stringify({ owner: 'tenant-a' }));
fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside');

try {
  section('Windows 相对路径语法负矩阵');
  const windowsCases = [
    ['../outside.txt', 'PATH_TRAVERSAL'],
    ['a/../../outside.txt', 'PATH_TRAVERSAL'],
    ['..\\outside.txt', 'PATH_TRAVERSAL'],
    ['C:\\Windows\\win.ini', 'PATH_ABSOLUTE_FORBIDDEN'],
    ['C:relative.txt', 'PATH_ABSOLUTE_FORBIDDEN'],
    ['\\rooted.txt', 'PATH_ABSOLUTE_FORBIDDEN'],
    ['/rooted.txt', 'PATH_ABSOLUTE_FORBIDDEN'],
    ['\\\\server\\share\\file.txt', 'PATH_UNC_FORBIDDEN'],
    ['\\\\?\\C:\\Windows\\win.ini', 'PATH_DEVICE_FORBIDDEN'],
    ['\\\\.\\pipe\\dsh', 'PATH_DEVICE_FORBIDDEN'],
    ['Memory.json:stream', 'PATH_ADS_FORBIDDEN'],
    ['Sub\\Memory.json:stream', 'PATH_ADS_FORBIDDEN'],
    ['CON', 'PATH_RESERVED_NAME'],
    ['nul.txt', 'PATH_RESERVED_NAME'],
    ['COM1.log', 'PATH_RESERVED_NAME'],
    ['LPT9', 'PATH_RESERVED_NAME'],
    ['dir.', 'PATH_INVALID'],
    ['dir ', 'PATH_INVALID'],
    ['bad|name.txt', 'PATH_INVALID'],
    ['bad?.txt', 'PATH_INVALID'],
    ['bad*name.txt', 'PATH_INVALID'],
    ['bad"name.txt', 'PATH_INVALID'],
    ['bad<name.txt', 'PATH_INVALID'],
    ['bad>name.txt', 'PATH_INVALID'],
    ['', 'PATH_INVALID'],
    ['bad\0name.txt', 'PATH_INVALID'],
    ['a//b.txt', 'PATH_INVALID'],
    ['./file.txt', 'PATH_INVALID'],
  ];
  for (const [candidate, code] of windowsCases) {
    denialOf(() => api.assertSafeRelativePath(candidate, { platform: 'win32' }), code, `拒绝 ${JSON.stringify(candidate)}`);
  }
  const safe = ['Sub/Memory.json', 'Sub\\Memory.json', 'new/nested/file.txt', 'unicode-中文.json', 'tenant-a.memory.json'];
  for (const candidate of safe) {
    let accepted = false;
    try {
      api.assertSafeRelativePath(candidate, { platform: 'win32' });
      accepted = true;
    } catch {
      accepted = false;
    }
    ok(accepted, `允许安全相对路径 ${JSON.stringify(candidate)}`);
  }

  section('真实文件系统解析与大小写安全');
  const platform = process.platform;
  const normalize = (value) => (platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value));
  const existing = api.resolveContainedPath(root, 'Sub/Memory.json', { platform });
  ok(normalize(existing) === normalize(path.join(insideDir, 'Memory.json')), '已存在目标解析到根内规范路径');
  const missing = api.resolveContainedPath(root, 'new/nested/file.txt', { platform });
  ok(normalize(missing) === normalize(path.join(root, 'new', 'nested', 'file.txt')), '不存在的叶子安全拼接且不要求父目录先存在');
  if (platform === 'win32') {
    const caseInsensitive = api.resolveContainedPath(root, 'sub/memory.JSON', { platform });
    ok(normalize(caseInsensitive) === normalize(path.join(insideDir, 'Memory.json')), 'Windows 大小写差异在真实解析后仍保持围栏');
  } else {
    ok(true, '非 Windows 平台跳过大小写真实解析断言');
  }
  denialOf(() => api.resolveContainedPath(root, '../outside/secret.txt', { platform }), 'PATH_TRAVERSAL', '真实解析拒绝父目录遍历');
  denialOf(() => api.resolveContainedPath(root, 'missing/file.txt', { platform, requireExists: true }), 'PATH_INVALID', 'requireExists 拒绝不存在目标');

  section('symlink / junction 逃逸与显式允许语义');
  const escapeLink = path.join(root, 'escape-junction');
  let linkKind = 'symlink';
  try {
    fs.symlinkSync(outside, escapeLink, 'junction');
    linkKind = 'junction';
  } catch {
    fs.symlinkSync(outside, escapeLink, 'dir');
  }
  denialOf(() => api.resolveContainedPath(root, 'escape-junction/secret.txt', { platform }), 'PATH_SYMLINK_FORBIDDEN', `拒绝 ${linkKind} 越界路径`);
  denialOf(() => api.resolveContainedPath(root, 'escape-junction/secret.txt', { platform, allowSymlinks: true }), 'PATH_OUTSIDE_ROOT', '显式允许链接也不能越出真实根目录');
  denialOf(() => api.assertContainedPath(root, path.join(outside, 'secret.txt'), { platform }), 'PATH_OUTSIDE_ROOT', '绝对目标真实路径越界拒绝');
  const insideReal = api.assertContainedPath(root, path.join(insideDir, 'Memory.json'), { platform });
  ok(normalize(insideReal) === normalize(path.join(insideDir, 'Memory.json')), '绝对目标在根内时通过');
  ok(api.isPathContained(root, path.join(insideDir, 'Memory.json'), { platform }), 'isPathContained 对根内目标返回 true');
  ok(!api.isPathContained(root, path.join(outside, 'secret.txt'), { platform }), 'isPathContained 对越界目标返回 false');
  denialOf(() => api.assertContainedPath(root, 'Sub/Memory.json', { platform }), 'PATH_INVALID', '绝对目标断言拒绝相对路径');
  denialOf(() => api.assertContainedPath(root, path.join(temp, 'absent.txt'), { platform }), 'PATH_INVALID', '不存在的绝对目标拒绝');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}

console.log(`\nWP03-PATH RESULT ${failed === 0 ? 'PASS' : 'FAIL'} — assertions ${passed + failed}, passed ${passed}, failed ${failed}`);
process.exitCode = failed === 0 ? 0 : 1;
