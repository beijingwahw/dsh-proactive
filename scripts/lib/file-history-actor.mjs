// This process receives public tasks and independent entropy through stdin.
// The environment releases each revision only after receiving its frozen decision.
import assert from 'node:assert/strict';
import readline from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { FileChangeDomain } from './engine.mjs';

const input = readline.createInterface({ input: process.stdin })[Symbol.asyncIterator]();
async function receive(kind) {
  const { value, done } = await input.next();
  assert.ok(!done, 'environment disconnected');
  const message = JSON.parse(value);
  assert.equal(message.kind, kind);
  return message;
}
function send(kind, payload = {}) {
  process.stdout.write(JSON.stringify({ kind, ...payload }) + '\n');
}

const { config, phase } = await receive('open');
const root = process.cwd();
// The fixed local adapter uses these synchronous entry points. Enforce and
// count their data paths after module import. This is a trusted-code experiment.
let pathReads = 0;
for (const method of ['readFileSync', 'openSync', 'readdirSync', 'existsSync', 'statSync', 'lstatSync']) {
  const native = fs[method];
  fs[method] = function(file, ...args) {
    if (typeof file !== 'number') {
      const relative = path.relative(root, path.resolve(file));
      assert.ok(relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative), 'foreign task path');
      pathReads++;
    }
    return native.call(this, file, ...args);
  };
}
syncBuiltinESMExports();
assert.throws(() => fs.readFileSync('../protocol.json'), /foreign task path/);
let clock = config.finiteEvidence.pairs.find(p => p.query.phase === phase).query.windowStart;
let entropy;
const options = {
  ...config, root, now: () => clock,
  actionEntropy: { method: 'host-uniform-48.v1', sourceId: 'public-action-tape',
    draw: (id, stage) => entropy[id][stage] },
  ...(config.mode === 'shuffled' ? { finiteFeedbackEntropy: { method: 'host-uniform-48.v1',
    sourceId: 'independent-feedback-tape', draw: id => entropy[id].feedback } } : {})
};
const domain = new FileChangeDomain(options);
for (const [i, { query, goal }] of config.finiteEvidence.pairs.entries()) {
  if (query.phase !== phase) continue;
  entropy = (await receive('entropy')).values;
  clock = query.windowStart;
  const planned = await domain.plan(query);
  send('query-frozen', { task: query.id, decision: planned.information.decision });
  await receive('query-released');
  clock = query.windowEnd;
  await domain.acquireInformation(query.id);
  domain.closeUnexecuted(query.id, 'observation only');
  clock = goal.windowStart;
  const prior = await domain.plan(goal);
  clock = goal.windowEnd;
  const prepared = await domain.prepareAction(goal.id);
  send('action-frozen', { task: goal.id, prior: prior.decision, decision: prepared.decision });
  await receive('target-released');
  await domain.execute(goal.id, i % 2 ? 'prospective' : 'ordinary');
  const settled = domain.settle(goal.id);
  assert.ok(settled.applied);
  send('settled', { task: goal.id, operation: settled.operationId });
}
assert.deepEqual(new FileChangeDomain(options).snapshot(), domain.snapshot());
send('complete', { pid: process.pid, node: process.version, pathReads });
