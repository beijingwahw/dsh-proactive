import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { FileChangeDomain } from '../dist/index.mjs';

// Exercise the public API across both sides of the exact 48-bit boundary.
for (const draw of [2 ** 47 - 1, 2 ** 47]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pair-law-'));
  try {
    fs.mkdirSync(path.join(root, 'input'));
    for (const scope of ['root', 'secondary']) fs.writeFileSync(path.join(root, 'input', scope + '.txt'), 'v1');
    let now = 10_000;
    const draws = [];
    const options = {
      root, now: () => now, scopes: ['root', 'secondary'], mode: 'full', seed: 1,
      tenantId: 'pair-fixture', objective: 'change', forecast: 'task-window', byteChangeModel: 'joint-pair.v1',
      information: 'value', trainingInformation: 'none', informationBudget: 1,
      acquisitionRule: 'paired-random.v1', dispatchPolicy: 'observed-value', actionSampling: 'epsilon-uniform-48.v1',
      informationEntropy: { method: 'host-uniform-48.v1', sourceId: 'pair-fixture', draw(id) { draws.push(id); return draw; } },
    };
    let domain = new FileChangeDomain(options);
    for (const [index, id] of ['train', 'first', 'second', 'exhausted'].entries()) {
      const task = { id, phase: index === 0 ? 'train' : 'eval', windowStart: now, windowEnd: now + 1000, deadlineAt: now + 2000 };
      const plan = await domain.plan(task);
      const decision = plan.information.decision;
      if (id === 'first') {
        assert.equal(decision.behaviorProbabilities.none, 0.5);
        assert.deepEqual(Object.values(decision.behaviorProbabilities).sort(), [0, 0.5, 0.5]);
        assert.equal(decision.chosenModel === 'none', draw >= 2 ** 47);
        assert.equal(decision.context.randomization.numerator, draw);
      } else {
        assert.equal(decision.behaviorProbabilities[decision.chosenModel], 1);
        assert.equal(decision.context.randomization, undefined);
        if (id === 'second') assert.equal(decision.chosenModel === 'none', draw < 2 ** 47);
        else assert.equal(decision.chosenModel, 'none');
      }
      const before = domain.snapshot();
      domain = new FileChangeDomain(options);
      assert.deepEqual(domain.snapshot(), before);
      now += 1000;
      await domain.execute(id);
      if (!domain.records().at(-1).closure) domain.settle(id);
      now += 1000;
    }
    assert.deepEqual(draws, ['first']);
    const file = path.join(root, 'state.json'), checkpoint = JSON.parse(fs.readFileSync(file));
    checkpoint.records[1].information.decision.behaviorProbabilities.none = 1;
    fs.writeFileSync(file, JSON.stringify(checkpoint));
    assert.throws(() => new FileChangeDomain(options), /recovery contradicts original evidence/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
console.log('Verified boundary draws, actual propensities, remaining allowance, restart and altered receipt rejection.');

// The host can preallocate entropy even when a zero budget means the actor
// never consumes it. Resuming a finished benchmark must preserve that fact.
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-zero-pair-budget-'));
try {
  const source = new URL('../benchmarks/proactive/evidence-upgrade/',import.meta.url);
  const load = file => JSON.parse(fs.readFileSync(new URL(file,source)));
  const protocol = load('phase3-batch78/protocol.json'), panel = protocol.panels[0];
  const data = JSON.parse(gunzipSync(fs.readFileSync(new URL('phase3-batch76/inputs/'+panel.id+'.json.gz',source))));
  data.rows = data.rows.slice(0,5);
  data.tip = data.rows.at(-1).id;
  Object.assign(panel,{parents:4,train:2,tip:data.tip});
  Object.assign(protocol,{panels:[panel],informationBudget:0,arms:[['full','value','observed-value','paired-random.v1']]});
  // This fixture tests the running build, outside the historical experiment.
  delete protocol.frozenBuildSha256;
  const tape = Object.fromEntries(data.rows.slice(1).map((r,i) => [r.id,{prior:0,action:0,...(i===2?{pair:10}:{})}]));
  const save = (name,object) => fs.writeFileSync(path.join(scratch,name),JSON.stringify(object));
  save('protocol.json',protocol); save('data.json',data); save(panel.id+'-tape.json',tape);
  const output = path.join(scratch,'runs');
  const run = () => execFileSync(process.execPath,[fileURLToPath(new URL('./run-native-file-history.mjs',import.meta.url)),
    path.join(scratch,'protocol.json'),path.join(scratch,'data.json'),output],{windowsHide:true});
  run();
  const files = fs.readdirSync(output).filter(f => f.endsWith('.json.gz'));
  assert.equal(files.length,1);
  const saved = fs.readFileSync(path.join(output,files[0]));
  const records = JSON.parse(gunzipSync(saved)).records;
  assert.ok(records.every(r => r.query.chosenModel==='none' && r.queryAttempts.length===0 && !r.query.context.randomization));
  run();
  assert.deepEqual(fs.readFileSync(path.join(output,files[0])),saved);
} finally {
  fs.rmSync(scratch,{recursive:true,force:true});
}
console.log('Verified an exhausted benchmark resumes without consuming its preallocated timing draw.');
