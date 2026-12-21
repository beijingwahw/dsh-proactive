import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const expectedVerifierCount = 371;
// These offline audits consume caller-supplied archived trajectories and output paths.
const archiveAudits = new Set([
  'verify-information-value-review.mjs', 'verify-file-history-isolation.mjs', 'verify-file-history-checkpoints.mjs',
  'verify-file-study-provenance.mjs', 'verify-file-temporal-release.mjs', 'verify-file-temporal-cases.mjs',
  'verify-file-family-transfer.mjs', 'verify-file-family-cases.mjs', 'verify-file-regime-transfer.mjs',
  'verify-file-regime-contrasts.mjs',
]);
const verifierTimeoutMs = 240000;
const independentNaturalShadowVerifierTimeoutMs = 600000;
const r5IntegrationVerifierTimeoutMs = 600000;
const agentclVerifierTimeoutMs = 1050000;
const buildTimeoutMs = 600000;
const ignoredNames = new Set(['.git', 'node_modules', '.scheduler', '.verifier-tmp']);
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const isIgnored = (name, includeLogs = false) => ignoredNames.has(name) || name === '.env' || name.startsWith('.env.') || (!includeLogs && name.endsWith('.log'));

// Opt-in only for these two verifiers. Include the prior studies whose panels
// are used to check disjointness, as well as the two partition studies.
const focusedVerifiers = new Set(['verify-file-partition-oracle.mjs', 'verify-file-partition-study.mjs']);
const partitionRoots = [
  'evidence-investment-v1', 'evidence-stream-v1', 'evidence-reliability-v1',
  'joint-action-v1', 'cross-role-v1', 'marginal-v1', 'joint-filter-v1', 'contingent-v1',
  'partition-v1', 'partition-confirmation-v1',
].map(name => 'benchmarks/proactive/evidence-upgrade/' + name);
const isBenchmark = relative => relative === 'benchmarks' || relative.startsWith('benchmarks/');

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

const workspaceFiles = (root, benchmarkRoots = null) => {
  const files = [];
  const walk = (current, prefix) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const relative = prefix + entry.name;
      const evidence = isBenchmark(relative);
      if (isIgnored(entry.name, evidence)) continue;
      if (evidence && benchmarkRoots && !benchmarkRoots.some(dir =>
        relative === dir || relative.startsWith(dir + '/') || dir.startsWith(relative + '/'))) continue;
      if (entry.isDirectory()) walk(path.join(current, entry.name), relative + '/');
      else if (entry.isFile()) files.push(relative);
      else if (evidence) throw new Error('Unsupported benchmark entry: ' + relative);
    }
  };
  walk(root, '');
  return files.sort();
};

const captureWorkspace = (root, benchmarkRoots = null) => {
  const files = workspaceFiles(root, benchmarkRoots).map((relative) => {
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

const copyWorkspace = (sourceRoot, targetRoot, files, record) => {
  const directories = new Set();
  // COPYFILE_FICLONE requests copy-on-write where available, otherwise Node
  // falls back to a normal independent copy. Never link evidence to the source.
  const flags = fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE;
  for (const [index, { path: relative }] of files.entries()) {
    assertSafeRelative(relative);
    const target = path.join(targetRoot, relative);
    const directory = path.dirname(target);
    if (!directories.has(directory)) {
      fs.mkdirSync(directory, { recursive: true });
      directories.add(directory);
    }
    fs.copyFileSync(path.join(sourceRoot, relative), target, flags);
    if ((index + 1) % 5000 === 0) record('copying', { copied: index + 1, total: files.length });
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
      DSH_VERIFIER_ORIGINAL_REPO: repoRoot,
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
  // Keep explicitly declared plain Node checks on their native loader. For
  // undeclared TypeScript imports use tsx, which handles parameter properties
  // and resolves ESM .js specifiers to the corresponding .ts source files.
  const importsTypeScript = /^\s*import\s+(?:[^;'"`]+?\s*from\s*)?['"]\.{1,2}\/[^'"\r\n]+\.tsx?['"]/m.test(source);
  if (importsTypeScript && !source.includes('node scripts/' + script)) {
    return { mode: 'tsx', args: ['--import', 'tsx'] };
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
    archiveVerifiers: [...archiveAudits].sort().map(name => 'scripts/' + name),
    nodeInvocationCounts: Object.fromEntries(['default', 'tsx', 'transform-types', 'strip-types'].map((mode) => [mode, invocations.filter((entry) => entry.mode === mode).length])),
    scripts: invocations.map(({ file, mode }) => ({ file, nodeMode: mode })),
  }, null, 2));
};

const main = async () => {
  const scripts = fs.readdirSync(path.join(repoRoot, 'scripts'))
    .filter((name) => /^verify-.*\.mjs$/.test(name) && name !== 'verify-all.mjs' && !archiveAudits.has(name))
    .sort();
  if (scripts.length !== expectedVerifierCount) throw new Error(`Expected ${expectedVerifierCount} verifier scripts, found ${scripts.length}`);
  const invocations = new Map(scripts.map((script) => [script, resolveInvocation(script)]));
  const rawArgs = process.argv.slice(2);
  const focused = rawArgs.includes('--focused');
  const args = rawArgs.filter(arg => arg !== '--focused');
  if (focused && (rawArgs.length !== args.length + 1 || !args.some(arg => arg === '--only' || arg.startsWith('--only=')))) {
    throw new Error('--focused requires a single --only partition verifier');
  }
  if (args.length === 1 && args[0] === '--list') {
    listMode(scripts);
    return;
  }
  let selected = scripts;
  const onlyIndex = args.indexOf('--only');
  const onlyEquals = args.find((argument) => argument.startsWith('--only='));
  if (onlyIndex >= 0 || onlyEquals !== undefined) {
    const requested = onlyEquals?.slice('--only='.length) ?? args[onlyIndex + 1];
    if (!requested || args.length !== (onlyEquals ? 1 : 2) || (!onlyEquals && onlyIndex !== 0)) throw new Error('Usage: --only=<verify-script-name>');
    const normalized = requested.replaceAll('\\', '/').replace(/^scripts\//, '');
    selected = scripts.filter((script) => script === normalized || `scripts/${script}` === requested);
    if (selected.length !== 1) throw new Error(`Unknown verifier: ${requested}`);
  } else if (args.length > 0) {
    throw new Error('Usage: node scripts/verify-all.mjs [--list | --only=<verify-script-name> [--focused]]');
  }
  if (focused && !focusedVerifiers.has(selected[0])) throw new Error('--focused is only available for partition verifiers');
  const benchmarkRoots = focused ? partitionRoots : null;
  const benchmarkScope = { mode: focused ? 'focused' : 'all', roots: benchmarkRoots ?? ['benchmarks'], includesLogs: true };

  const npmCliCandidates = [
    path.resolve(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.resolve(path.dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    '/usr/local/lib/node_modules/npm/bin/npm-cli.js',
    '/usr/lib/node_modules/npm/bin/npm-cli.js',
  ];
  const npmCli = npmCliCandidates.find((candidate) => fs.existsSync(candidate));
  const npmVersionResult = npmCli ? spawnSync(process.execPath, [npmCli, '--version'], { encoding: 'buffer', timeout: 30000, windowsHide: true }) : null;
  const npmVersion = npmCli && npmVersionResult.status === 0 && !npmVersionResult.error ? npmVersionResult.stdout.toString('utf8').trim() : null;
  // Some pinned Node distributions ship node without npm. The checked-in
  // dependency graph still provides a reproducible build entrypoint.
  const directBuildRelative = path.join('node_modules', 'tsdown', 'dist', 'run.mjs');
  const directBuildAvailable = fs.existsSync(path.join(repoRoot, directBuildRelative));
  if (!npmCli && !directBuildAvailable) throw new Error('npm CLI and direct tsdown build entrypoint were not found');
  // A terminated parent used to lose the entire verification history. Only
  // the last "finished" entry certifies a complete, drift-checked run.
  const progressDir = path.join(repoRoot, '.verifier-tmp');
  fs.mkdirSync(progressDir, { recursive: true });
  const progressFile = path.join(progressDir, 'verify-' + crypto.randomUUID() + '.log');
  const record = (stage, fields = {}) => fs.appendFileSync(progressFile,
    JSON.stringify({ at: new Date().toISOString(), stage, ...fields }) + '\n', { flush: true });
  record('started', { scripts: selected, inventoryCount: scripts.length, benchmarkScope });
  const before = captureWorkspace(repoRoot, benchmarkRoots);
  const inputs = before.files.filter(file => !file.path.startsWith('dist/'));
  record('workspace', { tree: before.treeSha256, files: before.fileCount, bytes: before.totalBytes });
  const originalDist = captureDistTree(repoRoot);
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
  let copiedEvidenceLogCount = 0;
  const results = [];
  try {
    const dependencyRoot = path.join(repoRoot, 'node_modules');
    if (!fs.existsSync(dependencyRoot)) throw new Error('node_modules is missing; run npm ci first');
    copyWorkspace(repoRoot, tempRoot, inputs, record);
    copiedEvidenceLogCount = inputs.filter(file => isBenchmark(file.path) && file.path.endsWith('.log')).length;
    record('copied', { files: inputs.length, copiedEvidenceLogCount });
    fs.mkdirSync(path.join(tempRoot, '.verifier-tmp'), { recursive: true });
    fs.symlinkSync(dependencyRoot, path.join(tempRoot, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    isolatedBuildInput = captureWorkspace(tempRoot);
    if (compareWorkspace({ files: inputs }, isolatedBuildInput).length > 0) {
      throw new Error('Isolated build inputs differ from captured workspace');
    }
    record('building', { tree: isolatedBuildInput.treeSha256 });
    const buildArgs = npmCli
      ? [npmCli, 'run', 'build']
      : [path.join(tempRoot, directBuildRelative), 'src/index.ts', '--format', 'esm', '--dts'];
    build = runCommand(tempRoot, 'build', buildArgs, buildTimeoutMs);
    record('build', { status: build.status, durationMs: build.durationMs });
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
          record('running', { script });
          const run = runCommand(tempRoot, `scripts/${script}`, [...invocation.args, path.join(tempRoot, 'scripts', script)], timeout);
          results.push({ file: `scripts/${script}`, nodeMode: invocation.mode, ...run });
          record('result', { script, status: run.status, exitCode: run.exitCode, durationMs: run.durationMs,
            timedOut: run.timedOut, stdoutSha256: run.stdoutSha256, stderrSha256: run.stderrSha256 });
        }
      }
    }
  } catch (error) {
    fatalError = error instanceof Error ? sanitize(error.message) : 'UNKNOWN_ERROR';
    failureReason ??= 'harness-error';
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
    tempCopyRemoved = !fs.existsSync(tempRoot);
    record('checking-drift', { tempCopyRemoved });
    after = captureWorkspace(repoRoot, benchmarkRoots);
  }
  const drift = compareWorkspace(before, after);
  const passCount = results.filter((entry) => entry.status === 'PASS').length;
  const failCount = results.filter((entry) => entry.status === 'FAIL').length;
  const timeoutCount = results.filter((entry) => entry.timedOut).length;
  const completed = fatalError === null && failureReason === null && results.length === selected.length;
  const passed = completed && failCount === 0 && timeoutCount === 0 && drift.length === 0 && tempCopyRemoved;
  record('finished', { completed, passed, passCount, failCount, timeoutCount,
    skippedCount: selected.length - results.length, driftCount: drift.length, tempCopyRemoved, failureReason });
  console.log(JSON.stringify({
    progressLog: path.relative(repoRoot, progressFile).replaceAll('\\', '/'),
    schemaVersion: '1.0.1',
    status: passed ? 'PASS' : 'FAIL',
    verificationStatus: failureReason !== null || fatalError !== null ? 'FAIL' : !completed ? 'INCOMPLETE' : failCount === 0 && timeoutCount === 0 ? 'PASS' : 'FAIL',
    failureReason,
    selection: selected.length === scripts.length ? 'all' : 'only',
    toolchain: { node: process.version, npm: npmVersion, buildDriver: npmCli ? 'npm' : 'direct-tsdown', platform: process.platform, arch: process.arch },
    build,
    buildInOriginalWorkspace: false,
    copiedDist: false,
    benchmarkScope,
    copiedEvidenceLogCount,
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
      ...(focused ? ['Benchmark copying and original drift checks cover only the declared benchmark roots in this focused run.'] : []),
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
