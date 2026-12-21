import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { prepareDesign, revisions, actorConfig, temporalDesign, temporalRevisions, transitionDesign, transitionRevisions, regimeDesign, regimeRevisions } from './lib/file-history-design.mjs';

const script = fileURLToPath(import.meta.url), repo = path.dirname(path.dirname(script));
const [cmd, location, id, phase] = process.argv.slice(2);
const root = path.resolve(location), at = (...parts) => path.join(root, ...parts);
const read = file => JSON.parse(fs.readFileSync(file));
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function save(file, value) {
  const fd = fs.openSync(file, 'wx');
  try { fs.writeFileSync(fd, JSON.stringify(value) + '\n'); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
}
function closed(child) {
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => code === 0 ? resolve() : reject(Error('process exited ' + (signal ?? code))));
  });
}
const phases = ['train', 'eval'];
function request(p, c, phase) {
  const host=p.executionSource==='registered-host.v1'?at('registered','scripts','run-file-history-intervention.mjs'):script;
  return { version: 'process-tree-request.v1', executable: process.execPath, cwd: p.registeredRepo,
    args: [host, '--phase', root, c.id, phase], budget: p.budgetPerPhase, pollMs: 10 };
}
if (['--prepare','--pilot','--paired-replay','--temporal','--transition','--regime'].includes(cmd)) {
  assert.ok(!fs.existsSync(root), 'experiment location already exists');
  fs.mkdirSync(root, { recursive: true });
  fs.copyFileSync(path.join(repo, 'dist/index.mjs'), at('engine.mjs'));
  fs.copyFileSync(path.join(repo, 'scripts/lib/file-history-actor.mjs'), at('actor.mjs'));
  const p = cmd === '--paired-replay' ? read(path.resolve(id)) : cmd==='--regime'?regimeDesign():cmd === '--transition'?transitionDesign():cmd === '--temporal' ? temporalDesign() : prepareDesign();
  if (cmd === '--paired-replay') {
    assert.equal(p.version, 'file-history-intervention.v1'); assert.equal(p.pilot, false);
    assert.equal(p.config.finiteEvidence.world.version, 'file-finite-evidence-world.v1');
    p.pairedProtocol = hash(path.resolve(id));
    p.config.finiteEvidence.world.version = 'file-finite-evidence-world.v2';
  }
  p.registeredRoot = root;
  p.registeredRepo = repo;
  p.executionSource = 'registered-host.v1';
  p.pilot = cmd === '--pilot';
  if (p.pilot) p.cases = [p.cases.find(c => c.mode === 'full' && c.queryControl === 'value')];
  const auditDir = 'src/runtime/finite-evidence-audit';
  const files = ['scripts/run-file-history-intervention.mjs', 'scripts/lib/file-history-design.mjs',
    'scripts/lib/file-history-actor.mjs', 'scripts/measure-process-tree.ps1', 'scripts/lib/ProcessTreeMeter.cs',
    'scripts/score-file-history-intervention.mjs', ...fs.readdirSync(path.join(repo, auditDir)).filter(f => f.endsWith('.mjs')).map(f => auditDir + '/' + f)];
  p.sources = Object.fromEntries(files.map(f => [f, hash(path.join(repo, f))]));
  p.engineHash = hash(at('engine.mjs')); p.node = { version: process.version, sha256: hash(process.execPath) };
  for (const f of files) {
    const dest = at('registered', f);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(repo, f), dest);
  }
  save(at('protocol.json'), p);
  for (const c of p.cases) for (const stage of phases) save(at(c.id + '.' + stage + '.request.json'), request(p, c, stage));
  console.log(JSON.stringify({ pilot: p.pilot, cases: p.cases.length, protocol: hash(at('protocol.json')) }));
} else if (cmd === '--launch') {
  const p = read(at('protocol.json'));
  assert.equal(hash(process.execPath), p.node.sha256);
  assert.equal(hash(at('engine.mjs')), p.engineHash);
  assert.equal(hash(at('actor.mjs')), p.sources['scripts/lib/file-history-actor.mjs']);
  const hostRoot=p.executionSource==='registered-host.v1'?at('registered'):repo;
  for (const [f, h] of Object.entries(p.sources)) assert.equal(hash(path.join(hostRoot, f)), h, f);
  for (const c of p.cases) for (const stage of phases) {
    const prefix = at(c.id + '.' + stage);
    const req = prefix + '.request.json', report = prefix + '.report.json', claim = prefix + '.claim.json';
    assert.deepEqual(read(req), request(p, c, stage));
    if (fs.existsSync(claim)) {
      // A known successful invocation can be skipped after supervisor restart.
      // Any ambiguous invocation remains reserved.
      assert.deepEqual(read(claim), { protocol: hash(at('protocol.json')), request: hash(req) });
      const { scoreProcessTree } = await import('../src/runtime/finite-evidence-audit/process-tree-cost.mjs');
      const os = scoreProcessTree(read(report), fs.readFileSync(req, 'utf8'));
      assert.ok(os.success && os.withinBudget && fs.existsSync(prefix + '.done.json'), 'unresolved prior launch');
      continue;
    }
    save(claim, { protocol: hash(at('protocol.json')), request: hash(req) });
    const child = spawn('pwsh', ['-NoProfile', '-File', path.join(hostRoot, 'scripts/measure-process-tree.ps1'),
      '-Request', req, '-Report', report], { windowsHide: true, stdio: 'inherit' });
    await closed(child);
    console.log(c.id, stage);
  }
} else if (cmd === '--phase') {
  assert.ok(phases.includes(phase));
  const p = read(at('protocol.json')), c = p.cases.find(c => c.id === id);
  assert.ok(c);
  const dir = at(id), config = actorConfig(p, c), prefix = at(id + '.' + phase);
  assert.deepEqual(read(prefix + '.claim.json'), { protocol: hash(at('protocol.json')), request: hash(prefix + '.request.json') });
  function write(revision, good) {
    for (const [i, s] of config.scopes.entries()) {
      fs.writeFileSync(path.join(dir, 'input', s + '.txt'), JSON.stringify({ schema: 'config.v1', revision, value: i === good ? 42 : -1, unit: 'ms' }));
    }
  }
  if (phase === 'train') { fs.mkdirSync(dir); fs.mkdirSync(path.join(dir, 'input')); write(0, 1); }
  else assert.ok(fs.existsSync(at(id + '.train.done.json')));
  const child = spawn(process.execPath, [at('actor.mjs')], { cwd: dir, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  const status = closed(child);
  status.catch(() => {}); // Observe early process exits even before the next protocol read.
  const input = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const journal = fs.openSync(prefix + '.jsonl', 'wx');
  function send(kind, data = {}) { child.stdin.write(JSON.stringify({ kind, ...data }) + '\n'); }
  async function receive(kind, task) {
    const { done, value } = await input.next();
    assert.ok(!done, 'missing ' + kind);
    const message = JSON.parse(value);
    assert.equal(message.kind, kind);
    if (task) assert.equal(message.task, task);
    fs.writeSync(journal, value + '\n'); fs.fsyncSync(journal);
    return message;
  }
  try {
    send('open', { config, phase });
    const trajectory = p.version==='file-regime-switch-comparison.v1'?regimeRevisions(p,c):p.version==='file-transition-family-comparison.v1'?transitionRevisions(p,c):
      p.version === 'file-temporal-comparison.v1' ? temporalRevisions(p,c) : revisions(c.history, c.future);
    for (const [i, { query, goal }] of config.finiteEvidence.pairs.entries()) {
      if (query.phase !== phase) continue;
      send('entropy', { values: { [query.id]: p.entropy[query.id], [goal.id]: p.entropy[goal.id] } });
      await receive('query-frozen', query.id);
      write(2 * i + 1, trajectory[i][0]); send('query-released');
      await receive('action-frozen', goal.id);
      write(2 * i + 2, trajectory[i][1]); send('target-released');
      await receive('settled', goal.id);
    }
    const completion = await receive('complete');
    child.stdin.end(); await status;
    save(prefix + '.done.json', { environmentPid: process.pid, ...completion });
  } finally { fs.closeSync(journal); child.stdin.destroy(); if (child.exitCode === null) child.kill(); }
} else throw Error('expected --prepare, --pilot, --paired-replay, --temporal, --transition, --launch or --phase');
