import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { auditReleaseWeeks } from './audit-release-week-index.mjs';

const source = new URL('../../benchmarks/proactive/evidence-upgrade/phase3-batch76/', import.meta.url);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
// Pin the offline selection and learning rules separately. The actor never
// imports the evaluator or receives these files as decision inputs.
export function firstVetoAnalysisDigest() {
  const base = new URL('../', import.meta.url);
  const files = ['score-file-trajectory.mjs', 'score-file-adaptive-window.mjs',
    'score-file-signal-release.mjs', 'file-trajectory-evidence.mjs', 'file-evidence-horizon-score.mjs',
    'evidence-horizon-source.mjs', 'lib/file-action-audit.mjs', 'file-investment-oracle.mjs',
    '../src/runtime/finite-evidence-audit/file-action-audit.mjs',
    ...readdirSync(base).filter(name => name.startsWith('evidence-') && name.endsWith('-oracle.mjs')),
    'lib/learn-first-veto.mjs', 'lib/signal-chain-bounds.mjs', 'lib/adaptive-release-panel.mjs',
    'lib/audit-release-week-index.mjs',
    ...readdirSync(new URL('lib/', base)).filter(name => name.startsWith('score-') && name.endsWith('.mjs'))
      .map(name => 'lib/' + name)];
  return sha(JSON.stringify(files.sort().map(name => [name, sha(readFileSync(new URL(name, base)))])));
}

export function adaptiveProgramDigest() {
  const base = new URL('../../', import.meta.url);
  const files = ['scripts/lib/native-file-history-actor.mjs', 'scripts/lib/adaptive-release-panel.mjs',
    'scripts/lib/audit-release-week-index.mjs', 'scripts/run-file-adaptive-window.mjs'];
  const visit = prefix => {
    for (const item of readdirSync(new URL(prefix, base), { withFileTypes: true })) {
      if (item.isDirectory()) visit(prefix + item.name + '/');
      else if (item.isFile() && item.name.endsWith('.ts')) files.push(prefix + item.name);
    }
  };
  visit('src/');
  return sha(JSON.stringify(files.sort().map(name => [name, sha(readFileSync(new URL(name, base)))])));
}
// Only the fixed historical inputs and common random numbers are reused.
// This experiment has mandatory dispatch and a new policy and outcome series.
export function adaptiveReleasePanel(id) {
  const staggered = ['staggered-eslint-late', 'staggered-webpack-late'].includes(id);
  const sourceId = staggered ? id.replace(/^staggered-/, 'weekly-') : id;
  if (!['weekly-eslint-late', 'weekly-webpack-late'].includes(sourceId)) throw Error('unknown release panel');
  const protocol = JSON.parse(readFileSync(new URL('protocol.json', source)));
  const panel = protocol.panels.find(row => row.id === sourceId);
  const inputBytes = readFileSync(new URL('inputs/' + sourceId + '.json.gz', source));
  const catalogBytes = readFileSync(new URL('inputs/release-catalog.json.gz', source));
  const tapeBytes = readFileSync(new URL(sourceId + '-tape.json', source));
  const data = JSON.parse(gunzipSync(inputBytes)), tape = JSON.parse(tapeBytes);
  assert.deepEqual(protocol.scopes, ['root', 'secondary']);
  assert.equal(protocol.informationBudget, 21);
  assert.equal(panel.train, 21);
  assert.equal(panel.parents, 63);
  assert.equal(data.panel, sourceId);
  assert.deepEqual(data.paths, panel.paths);
  assert.equal(data.rows.length, panel.parents + 1);
  auditReleaseWeeks(panel, data, JSON.parse(gunzipSync(catalogBytes)));
  const scopes = protocol.scopes;
  const files = row => Object.fromEntries(scopes.map((s, i) => [s, data.blobs[row.blobs[i]]]));
  // In v2 each decision consumes two disjoint weekly increments. Its final
  // observation supplies the next baseline. The last unpaired week is unused.
  const stride = staggered ? 2 : 1;
  const count = Math.floor(panel.parents / stride);
  const train = staggered ? 10 : panel.train;
  const tasks = Array.from({ length: count }, (_, index) => {
    const startRow = index * stride, row = data.rows[startRow + stride];
    const draw = tape[row.id], phase = index < train ? 'train' : 'eval';
    assert.deepEqual(Object.keys(draw).sort(), ['action', 'prior']);
    assert.ok(Object.values(draw).every(x => Number.isSafeInteger(x) && x >= 0 && x < 2 ** 48));
    const start = 10000 + index * 3000;
    // Neither real dates nor package names are encoded in a task id.
    const task = { id: 'window-' + (index + 1), phase, windowStart: start, windowEnd: start + 1000,
      deadlineAt: start + 2000, ...(staggered ? { dispatchDelayMs: 500 } : {}),
      ...(phase === 'eval' ? { remainingTasks: count - index } : {}) };
    return { task, draw, baseline: files(data.rows[startRow]),
      ...(staggered ? { earlyFiles: files(data.rows[startRow + 1]) } : {}), files: files(row) };
  });
  const binding = { panel: id, input: sha(inputBytes), catalog: sha(catalogBytes), tape: sha(tapeBytes),
    study: staggered ? 'staggered-release-replay.v2' : 'adaptive-release-replay.v1',
    sourceClass: 'previously-examined-release-weeks', train,
    evaluation: count - train, informationBudget: staggered ? 10 : protocol.informationBudget,
    taskBudget: { cpuMs: 500, wallMs: 3000 }, modelTokens: 0, actionAttempts: 1, program: adaptiveProgramDigest() };
  return { binding, tasks, scopes, tenantId: 'release-replay-' + sha(JSON.stringify(binding)) };
}
