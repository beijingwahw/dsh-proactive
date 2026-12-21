import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const expectedVerifierCount = 314;
const verifierTimeoutMs = 240000;
const independentNaturalShadowVerifierTimeoutMs = 600000;
const r5IntegrationVerifierTimeoutMs = 600000;
const agentclVerifierTimeoutMs = 1050000;
const buildTimeoutMs = 600000;
const ignoredNames = new Set(['.git', 'node_modules', '.scheduler', '.verifier-tmp']);
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fileSha256 = (file) => sha256(fs.readFileSync(file));
const isIgnored = (name, includeLogs = false) => ignoredNames.has(name) || name === '.env' || name.startsWith('.env.') || (!includeLogs && name.endsWith('.log'));

const sanitize = (line) => {
  let value = line.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '').trim();
  if (/\b(?:api[_-]?key|authorization|bearer|credential|secret|token|password)\b/i.test(value) && /[=:]/i.test(value)) return '<redacted-sensitive-assertion>';
  return value
    .replace(/\bhttps?:\/\/[^\s]+/gi, '<url>')
    .replace(/\b[A-Za-z]:\\[^\s]+/g, '<path>')
    .replace(/(?:^|\s)\/[^\s]+/g, ' <path>')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '<token>')
    .replace(/\b[a-f0-9]{32,}\b/gi, '<hash>')
    .slice(0, 300);
};

const workspaceFiles = (root, includeLogs = false) => {
  const files = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (isIgnored(entry.name, includeLogs)) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) files.push(path.relative(root, full).split(path.sep).join('/'));
    }
  };
  walk(root);
  return files.sort();
};

const captureWorkspace = (root) => {
  const files = workspaceFiles(root).map((relative) => {
    const data = fs.readFileSync(path.join(root, relative));
    return { path: relative, bytes: data.length, sha256: sha256(data) };
  });
  return {
    fileCount: files.length,
    totalBytes: files.reduce((sum, file) => sum + file.bytes, 0),
    treeSha256: sha256(files.map((file) => `${file.path}\0${file.sha256}\n`).join('')),
    files,
  };
};

const compareWorkspace = (before, after) => {
  const previous = new Map(before.files.map((file) => [file.path, file.sha256]));
  const current = new Map(after.files.map((file) => [file.path, file.sha256]));
  return [...new Set([...previous.keys(), ...current.keys()])]
    .filter((relative) => previous.get(relative) !== current.get(relative))
    .sort();
};

const assertSafeRelative = (relative) => {
  const normalized = relative.replaceAll('\\', '/');
  if (path.posix.isAbsolute(normalized) || /^[A-Za-z]:/.test(normalized) || normalized.split('/').includes('..')) {
    throw new Error(`Unsafe workspace path: ${normalized}`);
  }
};

const copyWorkspace = (sourceRoot, targetRoot, files) => {
  for (const relative of files) {
    assertSafeRelative(relative);
    const target = path.join(targetRoot, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(sourceRoot, relative), target);
  }
};

const runCommand = (cwd, label, args, timeout, tempRoot = path.join(cwd, '.verifier-tmp')) => {
  const startedAt = Date.now();
  const result = spawnSync(process.execPath, args, {
    cwd,
    encoding: 'buffer',
    timeout,
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
    env: {
      ...process.env,
      CI: '1',
      NO_COLOR: '1',
      FORCE_COLOR: '0',
      TMP: tempRoot ?? process.env.TMP,
      TEMP: tempRoot ?? process.env.TEMP,
      TMPDIR: tempRoot ?? process.env.TMPDIR,
    },
  });
  const stdout = result.stdout ?? Buffer.alloc(0);
  const stderr = result.stderr ?? Buffer.alloc(0);
  const lines = `${stdout.toString('utf8')}\n${stderr.toString('utf8')}`.split(/\r?\n/);
  const failureSignals = lines
    .filter((line) => /^\s*✗\s*/.test(line) || /^\s*FAIL(?:ED|URE)?\b/i.test(line) || /AssertionError/.test(line))
    .map(sanitize)
    .filter(Boolean);
  const failed = result.status !== 0 || result.error;
  const diagnosticLines = (buffer) => buffer.toString('utf8').split(/\r?\n/).filter((line) => line.trim().length > 0).slice(-24).map(sanitize);
  return {
    label,
    status: failed ? 'FAIL' : 'PASS',
    exitCode: result.status,
    signal: result.signal,
    timedOut: result.error?.code === 'ETIMEDOUT' || result.signal === 'SIGTERM',
    durationMs: Date.now() - startedAt,
    stdoutBytes: stdout.length,
    stderrBytes: stderr.length,
    stdoutSha256: sha256(stdout),
    stderrSha256: sha256(stderr),
    failureSignalCount: failureSignals.length,
    failureSignals,
    ...(failed ? { diagnosticTail: { stdout: diagnosticLines(stdout), stderr: diagnosticLines(stderr) } } : {}),
    errorClasses: [...new Set(lines.flatMap((line) => {
      const match = line.match(/^\s*([A-Za-z][A-Za-z0-9]*Error)(?:\s+\[([A-Z0-9_]+)\])?:/);
      return match ? [`${match[1]}${match[2] ? `[${match[2]}]` : ''}`] : [];
    }))],
    errorCodes: [...new Set(lines.flatMap((line) => line.match(/\bERR_[A-Z0-9_]+\b/g) ?? []))],
    compilerErrorCodes: [...new Set(lines.flatMap((line) => line.match(/\berror TS\d+\b/g) ?? []))],
    ...(result.error ? { spawnErrorCode: result.error.code ?? 'UNKNOWN' } : {}),
  };
};

const resolveInvocation = (script) => {
  const source = fs.readFileSync(path.join(repoRoot, 'scripts', script), 'utf8').slice(0, 12000);
  const declarations = [
    ['tsx', ['--import', 'tsx'], `node --import tsx scripts/${script}`],
    ['transform-types', ['--experimental-transform-types'], `node --experimental-transform-types scripts/${script}`],
    ['strip-types', ['--experimental-strip-types'], `node --experimental-strip-types scripts/${script}`],
  ].filter(([, , command]) => source.includes(command));
  if (declarations.length > 1) throw new Error(`Ambiguous Node invocation declaration: scripts/${script}`);
  if (declarations.length === 1) {
    const [mode, args] = declarations[0];
    return { mode, args };
  }
  if (new RegExp(`node\\s+--[^\\n]*scripts\\/${script.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(source)) {
    throw new Error(`Unsupported Node invocation declaration: scripts/${script}`);
  }
  return { mode: 'default', args: [] };
};

const checkDistFreshness = (root = repoRoot) => {
  const sourceFiles = workspaceFiles(path.join(root, 'src')).filter((relative) => relative.endsWith('.ts'));
  const distRoot = path.join(root, 'dist');
  if (!fs.existsSync(distRoot)) return { fresh: false, reason: 'dist-missing', sourceFileCount: sourceFiles.length };
  const distFiles = workspaceFiles(distRoot);
  if (distFiles.length === 0) return { fresh: false, reason: 'dist-empty', sourceFileCount: sourceFiles.length };
  const newestSource = Math.max(...sourceFiles.map((relative) => fs.statSync(path.join(root, 'src', relative)).mtimeMs));
  const oldestDist = Math.min(...distFiles.map((relative) => fs.statSync(path.join(distRoot, relative)).mtimeMs));
  return { fresh: oldestDist >= newestSource, reason: oldestDist >= newestSource ? 'dist-not-stale' : 'dist-older-than-source', sourceFileCount: sourceFiles.length, distFileCount: distFiles.length };
};

const captureDistTree = (root = repoRoot) => {
  const distRoot = path.join(root, 'dist');
  if (!fs.existsSync(distRoot)) return null;
  const files = workspaceFiles(distRoot).map((relative) => {
    const data = fs.readFileSync(path.join(distRoot, relative));
    return { path: relative, bytes: data.length, sha256: sha256(data) };
  }).sort((a, b) => a.path.localeCompare(b.path));
  return { fileCount: files.length, totalBytes: files.reduce((sum, file) => sum + file.bytes, 0), treeSha256: sha256(files.map((file) => `${file.path}\0${file.sha256}\n`).join('')), files };
};

const listMode = (scripts) => {
  const invocations = scripts.map((script) => ({ file: `scripts/${script}`, ...resolveInvocation(script) }));
  console.log(JSON.stringify({
    status: 'PASS',
    scriptCount: scripts.length,
    expectedVerifierCount,
    nodeInvocationCounts: Object.fromEntries(['default', 'tsx', 'transform-types', 'strip-types'].map((mode) => [mode, invocations.filter((entry) => entry.mode === mode).length])),
    scripts: invocations.map(({ file, mode }) => ({ file, nodeMode: mode })),
  }, null, 2));
};

const main = async () => {
  const scripts = fs.readdirSync(path.join(repoRoot, 'scripts'))
    // This historical audit requires the frozen batch43 tree and an explicit
    // output directory; it is not a regression against subsequently edited code.
    .filter((name) => /^verify-.*\.mjs$/.test(name) && !['verify-all.mjs','verify-information-value-review.mjs'].includes(name))
    .sort();
  if (scripts.length !== expectedVerifierCount) throw new Error(`Expected ${expectedVerifierCount} verifier scripts, found ${scripts.length}`);
  const invocations = new Map(scripts.map((script) => [script, resolveInvocation(script)]));
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--list') {
    listMode(scripts);
    return;
  }
  let selected = scripts;
  const onlyIndex = args.indexOf('--only');
  const onlyEquals = args.find((argument) => argument.startsWith('--only='));
  if (onlyIndex >= 0 || onlyEquals !== undefined) {
    const requested = onlyEquals?.slice('--only='.length) ?? args[onlyIndex + 1];
    if (!requested || args.length > (onlyEquals ? 1 : 2)) throw new Error('Usage: --only=<verify-script-name>');
    const normalized = requested.replaceAll('\\', '/').replace(/^scripts\//, '');
    selected = scripts.filter((script) => script === normalized || `scripts/${script}` === requested);
    if (selected.length !== 1) throw new Error(`Unknown verifier: ${requested}`);
  } else if (args.length > 0) {
    throw new Error('Usage: node scripts/verify-all.mjs [--list] [--only=<verify-script-name>]');
  }

  const npmCliCandidates = [
    path.resolve(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.resolve(path.dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    '/usr/local/lib/node_modules/npm/bin/npm-cli.js',
    '/usr/lib/node_modules/npm/bin/npm-cli.js',
  ];
  const npmCli = npmCliCandidates.find((candidate) => fs.existsSync(candidate));
  if (!npmCli) throw new Error('npm CLI was not found; install npm alongside the pinned Node binary');
  const npmVersionResult = spawnSync(process.execPath, [npmCli, '--version'], { encoding: 'buffer', timeout: 30000, windowsHide: true });
  const npmVersion = npmVersionResult.status === 0 && !npmVersionResult.error ? npmVersionResult.stdout.toString('utf8').trim() : null;
  const before = captureWorkspace(repoRoot);
  const originalDist = captureDistTree(repoRoot);
  const evidenceLogFiles = workspaceFiles(path.join(repoRoot, 'benchmarks'), true)
    .filter((relative) => relative.endsWith('.log'))
    .map((relative) => `benchmarks/${relative}`);
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-verify-all-'));
  let after;
  let tempCopyRemoved = false;
  let fatalError = null;
  let failureReason = null;
  let build = null;
  let freshness = null;
  let isolatedBuildInput = null;
  let isolatedBuildOutput = null;
  let buildWorkspaceDrift = [];
  let buildMutationWithinDist = false;
  let isolatedDist = null;
  const results = [];
  try {
    const dependencyRoot = path.join(repoRoot, 'node_modules');
    if (!fs.existsSync(dependencyRoot)) throw new Error('node_modules is missing; run npm ci first');
    copyWorkspace(repoRoot, tempRoot, [...before.files.map((file) => file.path).filter((relative) => !relative.startsWith('dist/')), ...evidenceLogFiles]);
    fs.mkdirSync(path.join(tempRoot, '.verifier-tmp'), { recursive: true });
    fs.symlinkSync(dependencyRoot, path.join(tempRoot, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    isolatedBuildInput = captureWorkspace(tempRoot);
    build = runCommand(tempRoot, 'build', [npmCli, 'run', 'build'], buildTimeoutMs);
    isolatedBuildOutput = captureWorkspace(tempRoot);
    buildWorkspaceDrift = compareWorkspace(isolatedBuildInput, isolatedBuildOutput);
    buildMutationWithinDist = buildWorkspaceDrift.every((relative) => relative.startsWith('dist/'));
    if (build.status !== 'PASS') failureReason = 'build-failed';
    else if (!buildMutationWithinDist) failureReason = 'build-mutated-non-dist-workspace';
    else {
      freshness = checkDistFreshness(tempRoot);
      if (!freshness.fresh) failureReason = 'stale-dist';
      else {
        isolatedDist = captureDistTree(tempRoot);
        for (const script of selected) {
          const invocation = invocations.get(script);
          const timeout = script === 'verify-agentcl-old-version-baseline.mjs'
            ? agentclVerifierTimeoutMs
            : script === 'verify-independent-natural-shadow.mjs'
              ? independentNaturalShadowVerifierTimeoutMs
              : script === 'verify-r5-integration.mjs'
                ? r5IntegrationVerifierTimeoutMs
                : verifierTimeoutMs;
          const run = runCommand(tempRoot, `scripts/${script}`, [...invocation.args, path.join(tempRoot, 'scripts', script)], timeout);
          results.push({ file: `scripts/${script}`, nodeMode: invocation.mode, ...run });
        }
      }
    }
  } catch (error) {
    fatalError = error instanceof Error ? sanitize(error.message) : 'UNKNOWN_ERROR';
    failureReason ??= 'harness-error';
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
    tempCopyRemoved = !fs.existsSync(tempRoot);
    after = captureWorkspace(repoRoot);
  }
  const drift = compareWorkspace(before, after);
  const passCount = results.filter((entry) => entry.status === 'PASS').length;
  const failCount = results.filter((entry) => entry.status === 'FAIL').length;
  const timeoutCount = results.filter((entry) => entry.timedOut).length;
  const completed = fatalError === null && failureReason === null && results.length === selected.length;
  const passed = completed && failCount === 0 && timeoutCount === 0 && drift.length === 0 && tempCopyRemoved;
  console.log(JSON.stringify({
    schemaVersion: '1.0.1',
    status: passed ? 'PASS' : 'FAIL',
    verificationStatus: failureReason !== null || fatalError !== null ? 'FAIL' : !completed ? 'INCOMPLETE' : failCount === 0 && timeoutCount === 0 ? 'PASS' : 'FAIL',
    failureReason,
    selection: selected.length === scripts.length ? 'all' : 'only',
    toolchain: { node: process.version, npm: npmVersion, platform: process.platform, arch: process.arch },
    build,
    buildInOriginalWorkspace: false,
    copiedDist: false,
    copiedEvidenceLogCount: evidenceLogFiles.length,
    isolatedBuildInputTreeSha256: isolatedBuildInput?.treeSha256 ?? null,
    isolatedBuildOutputTreeSha256: isolatedBuildOutput?.treeSha256 ?? null,
    buildWorkspaceDrift,
    buildMutationWithinDist,
    isolatedDist,
    originalDist,
    freshness,
    scriptCount: scripts.length,
    executedScriptCount: results.length,
    passCount,
    failCount,
    timeoutCount,
    skippedCount: selected.length - results.length,
    failedScripts: results.filter((entry) => entry.status === 'FAIL').map((entry) => entry.file),
    nodeInvocationCounts: Object.fromEntries(['default', 'tsx', 'transform-types', 'strip-types'].map((mode) => [mode, [...invocations.values()].filter((entry) => entry.mode === mode).length])),
    canonicalInventorySha256: sha256(results.map((entry) => `${entry.file}\0${entry.nodeMode}\0${entry.status}\0${entry.exitCode ?? 'null'}`).join('\n')),
    workspaceTreeSha256: before.treeSha256,
    workspaceDrift: drift,
    tempCopyRemoved,
    rawOutputPersisted: false,
    fatalError,
    isolationLimitations: [
      'Build and verifier processes run in a temporary repository copy; the original workspace and dist are not build outputs.',
      'Verifier processes share a node_modules junction and are not network-isolated.',
      'Filesystem/process isolation is not an OS sandbox; the junction is not enforced read-only.',
      'Workspace hashes detect additional drift but cannot prevent out-of-copy writes.',
      'Timing-sensitive outcomes may vary with host load; failures remain visible.',
    ],
    results,
  }, null, 2));
  process.exitCode = passed ? 0 : 1;
};

main().catch((error) => {
  console.log(JSON.stringify({ status: 'FAIL', verificationStatus: 'INCOMPLETE', fatalError: sanitize(error instanceof Error ? error.message : String(error)), rawOutputPersisted: false }, null, 2));
  process.exitCode = 1;
});
