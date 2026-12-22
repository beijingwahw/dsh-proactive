import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { auditReleaseWeeks } from './audit-release-week-index.mjs';

const source = new URL('../../benchmarks/proactive/evidence-upgrade/phase3-batch76/', import.meta.url);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

export const chronologicalPanels = Object.freeze([
  'staggered-history-early', 'staggered-history-late', 'staggered-rollup-early', 'staggered-rollup-late',
]);

// Both archives contain Rollup and PostCSS. Batch 73 pins its runs/ tapes
// in the protocol. Batch 72 has two sets, so use only the protocol directory.
const earlier = { base: new URL('../phase3-batch73/', source), compressed: false, tapes: 'runs/',
  protocol: '58a7e24b4ad7ab4d3a32588d96c36824904ae9bcef25b3f39cd74e9d383ed872',
  catalog: '1b7645da097a02956adfde792cf19421bc55d3dbd2da9b66d617fc6b25a58ccc' };
const later = { base: new URL('../phase3-batch72/', source), compressed: true, tapes: '',
  protocol: '70fb8d7e1b32faf9285869d97a9e2f197f1cfcf532cc8de900553f1acbadc673',
  catalog: '6db305f90466a2192a0b0c8e58e51130860bdc1c2e71b988b05080119211db35' };
const calendars = [
  { archive: earlier, first: '2022-01-09', last: '2023-03-26',
    input: 'dbf0c3ddcf9e6b9bf87791010f695ba39ecfb57ab97ab58e13225414a42a2084',
    tape: 'ada735e18f7c44f8e067254e3e938c36c7ede614246478541368686aab0fcbf8' },
  { archive: earlier, first: '2023-04-02', last: '2024-06-16',
    input: '872a211eb48ef81bf3f26c8e9adfe38748029c09fed15428b77e5ea224905549',
    tape: '56d844d620aac39da89d7661d96e08e1b8381311eaa58d2bf84bfb4a6352e660' },
  { archive: later, first: '2024-06-23', last: '2025-09-07',
    input: '664cb3f16263f6a20a1f7468bf29fa45548b94ac9523104734fb9077c1bc2703',
    tape: 'de5f5a193a256f65167dd2a97666f4fa3aefeba0afbbccaeb87a078cdece7a91' },
  { archive: later, first: '2025-09-14', last: '2026-11-29',
    input: '8dfed3f65be8012315f0c063504d7d92d71a128388893d7af2e5ffd44113dd1f',
    tape: 'e1313b4afe86ad6b17bb07c88ce68f0d7f5b3fe5f933e44987599efbecac8079' },
];

function checkDraw(draw) {
  assert.deepEqual(Object.keys(draw).sort(), ['action', 'prior']);
  assert.ok(Object.values(draw).every(x => Number.isSafeInteger(x) && x >= 0 && x < 2 ** 48));
}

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
    'lib/audit-release-week-index.mjs', 'lib/file-evidence-learning-audit.mjs',
    ...readdirSync(new URL('lib/', base)).filter(name => name.startsWith('score-') && name.endsWith('.mjs'))
      .map(name => 'lib/' + name)];
  return sha(JSON.stringify(files.sort().map(name => [name, sha(readFileSync(new URL(name, base)))])));
}

export function adaptiveProgramDigest() {
  const base = new URL('../../', import.meta.url);
  const files = ['scripts/lib/native-file-history-actor.mjs', 'scripts/lib/adaptive-release-panel.mjs',
    'scripts/lib/audit-release-week-index.mjs', 'scripts/run-file-adaptive-window.mjs',
    'scripts/lib/commit-history-prior.mjs'];
  const visit = prefix => {
    for (const item of readdirSync(new URL(prefix, base), { withFileTypes: true })) {
      if (item.isDirectory()) visit(prefix + item.name + '/');
      else if (item.isFile() && item.name.endsWith('.ts')) files.push(prefix + item.name);
    }
  };
  visit('src/');
  return sha(JSON.stringify(files.sort().map(name => [name, sha(readFileSync(new URL(name, base)))])));
}

// Register the complete schedule from public pins alone. Even the host must
// not open a later calendar's catalog, observations or draws to build this.
function declaredCalendar(id, program) {
  const index = chronologicalPanels.indexOf(id);
  if (index < 0) throw Error('unknown chronological release panel');
  const { archive, first, last, input, tape } = calendars[index];
  if (index) assert.equal(Date.parse(first) - Date.parse(calendars[index - 1].last), 7 * 86400000);
  return { panel: id, input, catalog: archive.catalog, tape,
    study: 'staggered-release-replay.v2', sourceClass: 'previously-examined-release-weeks',
    train: 10, evaluation: 21, informationBudget: 10,
    taskBudget: { cpuMs: 500, wallMs: 3000 }, modelTokens: 0, actionAttempts: 1, program,
    history: { version: 'release-history.v1', index, first, last, protocol: archive.protocol } };
}

export function chronologicalBinding(id) {
  return declaredCalendar(id, adaptiveProgramDigest());
}

// Only the fixed historical inputs and common random numbers are reused.
// This experiment has mandatory dispatch and a new policy and outcome series.
export function adaptiveReleasePanel(id) {
  const index = chronologicalPanels.indexOf(id), calendar = calendars[index];
  const staggered = !!calendar || ['staggered-eslint-late', 'staggered-webpack-late'].includes(id);
  const sourceId = staggered ? id.replace(/^staggered-/, 'weekly-') : id;
  if (!calendar && !['weekly-eslint-late', 'weekly-webpack-late'].includes(sourceId)) throw Error('unknown release panel');
  const { base, compressed, tapes } = calendar?.archive ?? { base: source, compressed: true, tapes: '' };
  const read = name => readFileSync(new URL(name, base));
  const extension = compressed ? '.json.gz' : '.json';
  const decode = bytes => JSON.parse(compressed ? gunzipSync(bytes) : bytes);
  const protocolBytes = read('protocol.json'), tapeFile = sourceId + '-tape.json';
  const inputBytes = read('inputs/' + sourceId + extension);
  const catalogBytes = read('inputs/release-catalog' + extension), tapeBytes = read(tapes + tapeFile);
  const input = sha(inputBytes), catalog = sha(catalogBytes), tapeDigest = sha(tapeBytes);
  const protocolDigest = calendar && sha(protocolBytes);
  if (calendar) {
    assert.equal(protocolDigest, calendar.archive.protocol);
    assert.equal(catalog, calendar.archive.catalog);
    assert.equal(input, calendar.input);
    assert.equal(tapeDigest, calendar.tape);
  }
  const protocol = JSON.parse(protocolBytes);
  const panel = protocol.panels.find(row => row.id === sourceId);
  const data = decode(inputBytes), tape = JSON.parse(tapeBytes);
  assert.deepEqual(protocol.scopes, ['root', 'secondary']);
  assert.equal(panel.train, 21);
  assert.equal(panel.parents, 63);
  assert.equal(data.panel, sourceId);
  assert.deepEqual(data.paths, panel.paths);
  assert.equal(data.rows.length, panel.parents + 1);
  auditReleaseWeeks(panel, data, decode(catalogBytes));
  let history;
  if (calendar) {
    const { first, last, archive } = calendar;
    assert.equal(protocol.sourceKind, 'npm-release-weeks.v1');
    assert.deepEqual(panel.paths, ['rollup/package.json', 'postcss/package.json']);
    assert.equal(panel.first, first);
    assert.equal(panel.last, last);
    assert.equal(panel.tip, 'week-' + last);
    assert.equal(data.tip, panel.tip);
    if (archive === earlier) assert.equal(protocol.actionTapeSha256[tapeFile], tapeDigest);
    assert.deepEqual(Object.keys(tape).sort(), data.rows.slice(1).map(row => row.id));
    Object.values(tape).forEach(checkDraw);
    history = { version: 'release-history.v1', index, first: panel.first, last: panel.last, protocol: protocolDigest };
  } else assert.equal(protocol.informationBudget, 21);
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
    if (!calendar) checkDraw(draw);
    const start = 10000 + index * 3000;
    // Neither real dates nor package names are encoded in a task id.
    const task = { id: 'window-' + (index + 1), phase, windowStart: start, windowEnd: start + 1000,
      deadlineAt: start + 2000, ...(staggered ? { dispatchDelayMs: 500 } : {}),
      ...(phase === 'eval' ? { remainingTasks: count - index } : {}) };
    return { task, draw, baseline: files(data.rows[startRow]),
      ...(staggered ? { earlyFiles: files(data.rows[startRow + 1]) } : {}), files: files(row) };
  });
  const binding = { panel: id, input, catalog, tape: tapeDigest,
    study: staggered ? 'staggered-release-replay.v2' : 'adaptive-release-replay.v1',
    sourceClass: 'previously-examined-release-weeks', train,
    evaluation: count - train, informationBudget: staggered ? 10 : protocol.informationBudget,
    taskBudget: { cpuMs: 500, wallMs: 3000 }, modelTokens: 0, actionAttempts: 1, program: adaptiveProgramDigest(),
    ...(history ? { history } : {}) };
  // Field order is part of the tenant identity as well as the registration.
  const serialized = JSON.stringify(binding);
  if (calendar) assert.equal(serialized, JSON.stringify(declaredCalendar(id, binding.program)));
  return { binding, tasks, scopes, tenantId: 'release-replay-' + sha(serialized) };
}
