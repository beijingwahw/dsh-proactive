// Replay the frozen Dec 3 objective. No current artifact is re-hashed into the
// old index. Its digest was recorded by phase3-batch78/verification.json.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { verifyObjectiveAudit } from '../../benchmarks/proactive/verify-objective-completion-audit.mjs';

const repo = fs.realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const objectivePath = 'benchmarks/proactive/objective-completion-audit.json';
const archivePath = 'benchmarks/proactive/evidence-upgrade/phase3-batch78/replay/';
const snapshotPath = 'benchmarks/proactive/evidence-upgrade/phase3-batch58/native-envelope-v1/source-snapshot/';
const snapshotMembers = new Set([
  'package.json',
  'scripts/verify-forecast-power-calibration.mjs',
  'scripts/verify-forecast-power-calibration-replication.mjs',
  'scripts/verify-mutable-filesystem.mjs',
  'scripts/verify-independent-safety-evidence-audit.mjs',
]);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function read(relative) {
  const target = path.join(repo, relative);
  const stat = fs.lstatSync(target);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), relative);
  assert.equal(path.relative(repo, fs.realpathSync(target)).split(path.sep).join('/'), relative);
  return fs.readFileSync(target);
}

function unpack(file, digest) {
  const compressed = read(archivePath + file);
  assert.equal(sha(compressed), digest, file);
  return gunzipSync(compressed, { maxOutputLength: 4_000_000 });
}

/** The callback is synchronous and sees a private copy only after all 449
 * bindings, the objective's claims and the checklist have been verified. */
export function withArchivedObjective(run = () => {}) {
  const bytes = read(objectivePath);
  const digest = sha(bytes);
  assert.equal(digest, '5439da1e82369a9bb163d4176041dd3d5d27b33ba47453986cc510f87316ba6d', objectivePath);
  const audit = JSON.parse(bytes);
  assert.equal(audit.status, 'NOT_ACHIEVED');
  assert.equal(audit.artifactIndex.length, 449);
  const legacy = JSON.parse(unpack('legacy-index-members.json.gz',
    'ce81dd31e28ece9f9153a050712737165bd4700e1d1c48c2cb9c179b28b37f02'));
  legacy['scripts/verify-long-horizon.mjs'] = unpack('verify-long-horizon.mjs.gz',
    'f22130c602aa102896538b99923f106ad10fe4686269ead82c93eb275444bb74').toString('base64');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-obj-'));
  function write(relative, data) {
    const dest = path.resolve(root, relative);
    assert.ok(dest.startsWith(root + path.sep), relative);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, data, { flag: 'wx' });
  }
  try {
    write(objectivePath, bytes);
    const sources = { batch78: 0, batch58: 0, unchanged: 0 };
    for (const entry of audit.artifactIndex) {
      const relative = entry.path;
      const source = Object.hasOwn(legacy, relative) ? 'batch78' : snapshotMembers.has(relative) ? 'batch58' : 'unchanged';
      const data = source === 'batch78' ? Buffer.from(legacy[relative], 'base64')
        : read(source === 'batch58' ? snapshotPath + relative : relative);
      assert.equal(sha(data), entry.sha256, relative);
      write(relative, data);
      sources[source]++;
    }
    assert.deepEqual(sources, { batch78: 26, batch58: 5, unchanged: 418 });
    const file = path.join(root, objectivePath);
    const checks = verifyObjectiveAudit(file, root);
    assert.equal(checks.length, 7);
    const result = run({ root, file, audit });
    assert.equal(sha(read(objectivePath)), digest, 'objective changed during verification');
    return { digest, checks, sources, count: audit.artifactIndex.length, status: audit.status, result };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
