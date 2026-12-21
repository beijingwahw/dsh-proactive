import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptPath), '..');
const collectorPath = path.join(repoRoot, 'scripts/collect-filesystem-telemetry.mjs');
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const stable = (value) => Array.isArray(value)
  ? `[${value.map(stable).join(',')}]`
  : value !== null && typeof value === 'object'
    ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`
    : JSON.stringify(value);
let passed = 0;
let failed = 0;

async function check(name, run) {
  try {
    await run();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function exactKeys(value, expected, label) {
  assert.deepEqual(Object.keys(value).sort(), [...expected].sort(), label);
}

function nonnegativeInteger(value, label) {
  assert.ok(Number.isSafeInteger(value) && value >= 0, `${label} must be a nonnegative safe integer`);
}

function validateAggregate(record) {
  nonnegativeInteger(record.fileCount, 'fileCount');
  nonnegativeInteger(record.totalBytes, 'totalBytes');
  assert.ok(Array.isArray(record.scopes));
  let fileCount = 0;
  let totalBytes = 0;
  let previous = null;
  for (const scope of record.scopes) {
    exactKeys(scope, ['scope', 'fileCount', 'totalBytes'], 'scope keys');
    assert.match(scope.scope, /^\.[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/);
    assert.ok(previous === null || previous < scope.scope, 'scopes must be sorted and unique');
    previous = scope.scope;
    nonnegativeInteger(scope.fileCount, 'scope.fileCount');
    nonnegativeInteger(scope.totalBytes, 'scope.totalBytes');
    fileCount += scope.fileCount;
    totalBytes += scope.totalBytes;
  }
  assert.equal(fileCount, record.fileCount);
  assert.equal(totalBytes, record.totalBytes);
}

function validateChanges(changes) {
  assert.ok(Array.isArray(changes));
  let previous = null;
  for (const change of changes) {
    exactKeys(change, ['scope', 'added', 'removed', 'modified', 'sizeDelta'], 'change keys');
    assert.match(change.scope, /^\.[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/);
    assert.ok(previous === null || previous < change.scope, 'changes must be sorted and unique');
    previous = change.scope;
    nonnegativeInteger(change.added, 'change.added');
    nonnegativeInteger(change.removed, 'change.removed');
    nonnegativeInteger(change.modified, 'change.modified');
    assert.ok(Number.isSafeInteger(change.sizeDelta), 'change.sizeDelta must be a safe integer');
    assert.ok(change.added || change.removed || change.modified || change.sizeDelta, 'empty change');
  }
}

function verifyLog(file) {
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.endsWith('\n'), 'log must end with newline');
  const lines = text.slice(0, -1).split('\n');
  assert.ok(lines.length >= 3, 'log must contain start, baseline, and stop');
  const records = lines.map((line) => JSON.parse(line));
  let previousHash = 'GENESIS';
  for (const [index, record] of records.entries()) {
    exactKeys(record, ['type', 'observedAt', 'elapsedMs', 'sequence', 'previousSha256', 'recordSha256', 'payload'], 'record keys');
    assert.equal(record.sequence, index);
    assert.equal(record.previousSha256, previousHash);
    const { recordSha256, ...body } = record;
    assert.equal(recordSha256, sha256(stable(body)));
    previousHash = recordSha256;
    assert.ok(Number.isFinite(Date.parse(record.observedAt)));
    nonnegativeInteger(record.elapsedMs, 'elapsedMs');
  }
  assert.equal(records[0].type, 'start');
  assert.equal(records[1].type, 'baseline');
  assert.equal(records.at(-1).type, 'stop');
  exactKeys(records[0].payload, ['rootSha256', 'intervalMs', 'ignored', 'privacy', 'integrity'], 'start payload');
  assert.match(records[0].payload.rootSha256, /^[a-f0-9]{64}$/);
  assert.ok(Number.isInteger(records[0].payload.intervalMs) && records[0].payload.intervalMs >= 1000 && records[0].payload.intervalMs <= 86400000);
  assert.equal(records[0].payload.privacy, 'extension-aggregates-only-no-paths-no-content');
  assert.equal(records[0].payload.integrity, 'unkeyed-sha256-chain-detects-accidental-tampering-not-adversarial-forgery');
  assert.deepEqual(records[0].payload.ignored, [...new Set(records[0].payload.ignored)].sort());
  for (const ignored of records[0].payload.ignored) assert.ok(ignored.length > 0 && ignored !== '.' && ignored !== '..' && !/[\\/\u0000-\u001f\u007f]/.test(ignored));
  for (const record of records.slice(1, -1)) {
    assert.ok(['baseline', 'snapshot', 'scan-error'].includes(record.type));
    if (record.type === 'scan-error') {
      exactKeys(record.payload, ['errorClass'], 'scan-error payload');
      assert.match(record.payload.errorClass, /^[A-Za-z][A-Za-z0-9]*$/);
      continue;
    }
    exactKeys(record.payload, ['fileCount', 'totalBytes', 'scopes', 'changes'], 'aggregate payload');
    validateAggregate(record.payload);
    validateChanges(record.payload.changes);
    if (record.type === 'baseline') assert.deepEqual(record.payload.changes, []);
  }
  exactKeys(records.at(-1).payload, ['signal'], 'stop payload');
  assert.ok(['SIGINT', 'SIGTERM', 'MAX_SNAPSHOTS', 'SCAN_ERROR'].includes(records.at(-1).payload.signal));
  if (records.at(-1).payload.signal === 'SCAN_ERROR') assert.equal(records.at(-2).type, 'scan-error');
  assert.ok(!/(?:^|["\\])(?:[A-Za-z]:[\\/]|\/)/.test(text), 'log must not contain absolute paths');
  return { recordCount: records.length, snapshotCount: records.filter((record) => record.type === 'snapshot').length, finalSha256: previousHash };
}

if (process.argv[2] === '--log') {
  assert.equal(process.argv.length, 4);
  console.log(JSON.stringify({ status: 'PASS', ...verifyLog(path.resolve(process.argv[3])) }, null, 2));
  process.exit(0);
}

const waitFor = async (predicate, timeoutMs = 10000) => {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('Timed out waiting for collector');
};

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-filesystem-telemetry-verify-'));
const fixtureRoot = path.join(tempRoot, 'fixture');
const out = path.join(tempRoot, 'evidence/events.jsonl');
const records = () => fs.existsSync(out) ? fs.readFileSync(out, 'utf8').trim().split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line)) : [];

try {
  fs.mkdirSync(path.join(fixtureRoot, 'src'), { recursive: true });
  fs.mkdirSync(path.join(fixtureRoot, 'node_modules'));
  fs.writeFileSync(path.join(fixtureRoot, 'src/a.ts'), 'one');
  fs.writeFileSync(path.join(fixtureRoot, 'README.md'), 'readme');
  fs.writeFileSync(path.join(fixtureRoot, 'node_modules/ignored.js'), 'ignored');

  await check('collector records aggregate changes with a valid hash chain and no paths or content', async () => {
    const child = spawn(process.execPath, [collectorPath, '--root', fixtureRoot, '--out', out, '--interval-ms', '1000', '--max-snapshots', '2'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    await waitFor(() => records().some((record) => record.type === 'baseline'));
    fs.writeFileSync(path.join(fixtureRoot, 'src/a.ts'), 'two-longer');
    fs.writeFileSync(path.join(fixtureRoot, 'src/b.js'), 'js');
    fs.unlinkSync(path.join(fixtureRoot, 'README.md'));
    await waitFor(() => records().some((record) => record.type === 'snapshot'));
    fs.writeFileSync(path.join(fixtureRoot, 'src/c.json'), '{}');
    const exit = await new Promise((resolve) => child.once('exit', resolve));
    assert.equal(exit, 0, stderr);
    const summary = verifyLog(out);
    assert.equal(summary.recordCount, 5);
    assert.equal(summary.snapshotCount, 2);
    const output = records();
    assert.equal(output[1].payload.fileCount, 2);
    assert.deepEqual(output[1].payload.scopes, [
      { scope: '.md', fileCount: 1, totalBytes: 6 },
      { scope: '.ts', fileCount: 1, totalBytes: 3 },
    ]);
    assert.deepEqual(output[2].payload.changes, [
      { scope: '.js', added: 1, removed: 0, modified: 0, sizeDelta: 2 },
      { scope: '.md', added: 0, removed: 1, modified: 0, sizeDelta: -6 },
      { scope: '.ts', added: 0, removed: 0, modified: 1, sizeDelta: 7 },
    ]);
    const text = fs.readFileSync(out, 'utf8');
    assert.ok(!text.includes('src/a.ts'));
    assert.ok(!text.includes('README.md'));
    assert.ok(!text.includes('two-longer'));
    const logMode = spawnSync(process.execPath, [scriptPath, '--log', out], { encoding: 'utf8' });
    assert.equal(logMode.status, 0, logMode.stderr);
    assert.equal(JSON.parse(logMode.stdout).status, 'PASS');
  });

  await check('log verifier rejects tampering and truncated evidence', () => {
    const original = fs.readFileSync(out, 'utf8');
    const tampered = path.join(tempRoot, 'tampered.jsonl');
    const lines = original.trim().split('\n');
    const record = JSON.parse(lines[2]);
    record.payload.fileCount += 1;
    lines[2] = stable(record);
    fs.writeFileSync(tampered, `${lines.join('\n')}\n`);
    assert.throws(() => verifyLog(tampered));
    const truncated = path.join(tempRoot, 'truncated.jsonl');
    fs.writeFileSync(truncated, lines.slice(0, -1).join('\n') + '\n');
    assert.throws(() => verifyLog(truncated));
  });

  await check('collector refuses overwrite and output inside the observed root', () => {
    const overwrite = spawnSync(process.execPath, [collectorPath, '--root', fixtureRoot, '--out', out, '--interval-ms', '1000'], { encoding: 'utf8' });
    assert.notEqual(overwrite.status, 0);
    const inside = spawnSync(process.execPath, [collectorPath, '--root', fixtureRoot, '--out', path.join(fixtureRoot, 'inside.jsonl'), '--interval-ms', '1000'], { encoding: 'utf8' });
    assert.notEqual(inside.status, 0);
    assert.equal(fs.existsSync(path.join(fixtureRoot, 'inside.jsonl')), false);
  });

  await check('collector rejects unsafe ignore segments and invalid intervals', () => {
    for (const args of [
      ['--ignore', '../secret'], ['--ignore', 'a/b'], ['--interval-ms', '999'], ['--interval-ms', 'NaN'],
    ]) {
      const result = spawnSync(process.execPath, [collectorPath, '--root', fixtureRoot, '--out', path.join(tempRoot, 'invalid.jsonl'), '--interval-ms', '1000', ...args], { encoding: 'utf8' });
      assert.notEqual(result.status, 0);
    }
  });

} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}

console.log(`FILESYSTEM_TELEMETRY_VERIFY PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exitCode = 1;
