// Native delivery-only microbenchmark. Setup executes real local file tasks with
// synthetic task clocks, outside the measured delivery process. No profit claim.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
const [mode, location, id] = process.argv.slice(2), root = path.resolve(location);
const read = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const hash = x => createHash('sha256').update(x).digest('hex');
const save = (f, x) => fs.writeFileSync(f, JSON.stringify(x, null, 2) + '\n', {flag: 'wx'});
function atomic(file, value) {
  const temp = file + '.tmp', fd = fs.openSync(temp, 'wx');
  try { fs.writeFileSync(fd, JSON.stringify(value)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(temp, file);
}
if (mode === '--prepare') {
  assert.ok(!fs.existsSync(root)); fs.mkdirSync(root, {recursive: true});
  const api = await import(pathToFileURL(path.resolve('dist/index.mjs')));
  const cases = [ ['a', 'old-single'], ['b', 'new-batch'], ['c', 'new-single'], ['d', 'new-single'], ['e', 'new-batch'], ['f', 'old-single'] ].map(([id, method]) => ({id, method}));
  const engines = {old: path.join(root, 'old.mjs'), current: path.join(root, 'current.mjs')};
  fs.copyFileSync('.verifier-tmp/evidence-upgrade-batch62/dist/index.mjs', engines.old);
  fs.copyFileSync('dist/index.mjs', engines.current);
  fs.copyFileSync('scripts/probe-file-outcome-batch.mjs', path.join(root, 'worker.mjs'));
  const sources = Object.fromEntries(['old.mjs', 'current.mjs', 'worker.mjs'].map(f => [f, hash(fs.readFileSync(path.join(root, f)))]));
  const protocol = {version: 'file-outcome-batch-probe.v1', cases, sources, eventsPerCase: 12,
    budgetPerProcess: {cpuMs: 30000, wallMs: 60000}, taskClock: 'synthetic',
    scope: 'process import, recovery, durable consumer delivery, producer acknowledgements and final recovery',
    excluded: ['task generation and business execution', 'measurement supervisor', 'post-hoc independent scoring'], fullSystemCostsMeasured: false};
  save(path.join(root, 'protocol.json'), protocol);
  for (const c of cases) {
    const dir = path.join(root, c.id); fs.mkdirSync(dir); fs.mkdirSync(path.join(dir, 'input'));
    for (const s of ['s0', 's1']) fs.writeFileSync(path.join(dir, 'input', s + '.txt'), 'before');
    let now = 10000;
    const d = new api.FileChangeDomain({root: dir, scopes: ['s0', 's1'], tenantId: 'batch-probe', seed: 17, mode: 'full', now: () => now}); d.enableOutcomeDelivery();
    for (let i = 0; i < 12; i++) {
      now = 10000 + i * 2000;
      const r = await d.plan({id: 'task-' + i, phase: 'train', windowStart: now, windowEnd: now + 1000, deadlineAt: now + 1100});
      if (i % 3) fs.writeFileSync(path.join(dir, 'input', r.decision.chosenModel + '.txt'), 'after-' + i);
      now += 1000; await d.execute(r.task.id, i % 2 ? 'prospective' : 'ordinary'); d.settle(r.task.id);
    }
    save(path.join(dir, 'original.json'), d.snapshot());
    save(path.join(root, c.id + '.request.json'), {version: 'process-tree-request.v1', executable: process.execPath,
      args: [path.join(root, 'worker.mjs'), '--worker', root, c.id], cwd: process.cwd(), budget: protocol.budgetPerProcess, pollMs: 10});
  }
  console.log(JSON.stringify({prepared: true, cases: cases.length, originalBusinessActions: 72, measuredBusinessActions: 0}));
} else if (mode === '--launch') {
  const p = read(path.join(root, 'protocol.json'));
  for (const [f, digest] of Object.entries(p.sources)) assert.equal(hash(fs.readFileSync(path.join(root, f))), digest);
  for (const c of p.cases) {
    // One launch per registered case, including failures; never infer no effect
    // from a missing report and never restart an ambiguous measurement.
    save(path.join(root, c.id + '.launch.json'), {id: c.id, at: Date.now(), requestHash: hash(fs.readFileSync(path.join(root, c.id + '.request.json')))});
    const exit = await new Promise((resolve, reject) => {
      const child = spawn('pwsh', ['-NoProfile', '-File', path.resolve('scripts/measure-process-tree.ps1'), '-Request', path.join(root, c.id + '.request.json'), '-Report', path.join(root, c.id + '.report.json')], {windowsHide: true, stdio: ['ignore', 'ignore', 'pipe']});
      let error = ''; child.stderr.on('data', b => error = (error + b).slice(-2000)); child.once('error', reject); child.once('close', code => resolve({code, error}));
    });
    assert.equal(exit.code, 0, exit.error); console.log(JSON.stringify({id: c.id, method: c.method, closed: true}));
  }
} else if (mode === '--worker') {
  const p = read(path.join(root, 'protocol.json')), c = p.cases.find(c => c.id === id); assert.ok(c);
  for (const [f, digest] of Object.entries(p.sources)) assert.equal(hash(fs.readFileSync(path.join(root, f))), digest);
  const claim = read(path.join(root, id + '.launch.json')); assert.equal(claim.id, id);
  assert.equal(claim.requestHash, hash(fs.readFileSync(path.join(root, id + '.request.json'))));
  const api = await import(pathToFileURL(path.join(root, c.method === 'old-single' ? 'old.mjs' : 'current.mjs')));
  const dir = path.join(root, id), file = path.join(dir, 'state.json'), original = read(path.join(dir, 'original.json'));
  assert.deepEqual(read(file), original); assert.ok(!fs.existsSync(path.join(dir, 'consumer.json')));
  const restore = () => new api.FileChangeDomain({...original.config, root: dir, now: () => 40000});
  let d = restore(); assert.deepEqual(d.snapshot(), original);
  const accept = events => {
    const file = path.join(dir, 'consumer.json'), s = fs.existsSync(file) ? read(file) : {events: [], goals: []};
    for (const event of events) {
      const old = s.events.find(e => e.sequence === event.sequence); if (old) { assert.deepEqual(old, event); continue; }
      assert.equal(event.sequence, s.events.length + 1); s.events.push(event);
      const record = original.records.find(r => r.decision.id === event.decision.id); assert.ok(record);
      s.goals.push({decisionId: record.decision.id, goalAchieved: record.verdict.goalAchieved});
    }
    atomic(file, s);
  };
  if (c.method === 'new-batch') { const events = d.pendingOutcomeDeliveries(); accept(events); d.acknowledgeOutcomeDeliveries(events); }
  else for (let i = 0; i < p.eventsPerCase; i++) { const event = d.pendingOutcomeDeliveries(1)[0]; accept([event]); d.acknowledgeOutcomeDelivery(event); }
  const after = d.snapshot(), bytes = fs.readFileSync(file); d = restore(); assert.deepEqual(d.snapshot(), after); assert.deepEqual(fs.readFileSync(file), bytes);
  save(path.join(dir, 'completion.json'), {pid: process.pid, at: Date.now()});
} else throw Error('expected --prepare, --launch or --worker');
