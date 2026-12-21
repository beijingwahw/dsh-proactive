// Run: node --import tsx scripts/verify-file-outcome-batch.mjs
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {finiteGoalFixture} from './lib/finite-goal-fixture.mjs';

const api = await import(process.argv.includes('--baseline') ? '../.verifier-tmp/evidence-upgrade-batch62/dist/index.mjs' : process.argv.includes('--dist') ? '../dist/index.mjs' : '../src/index.ts');
const arg = key => { const i = process.argv.indexOf(key); return i < 0 ? undefined : process.argv[i + 1]; };
const root = path.resolve(arg('--fixtures') ?? '.verifier-tmp/file-outcome-batch-' + Date.now());
assert.ok(!fs.existsSync(root)); fs.mkdirSync(root, {recursive: true});
const results = [];
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
async function check(name, work) {
  if (arg('--filter') && !name.includes(arg('--filter'))) return;
  const dir = path.join(root, String(results.length)); fs.mkdirSync(dir);
  try { results.push({name, passed: true, ...await work(dir)}); }
  catch (e) { results.push({name, passed: false, error: String(e.stack).slice(0, 1600)}); }
}
function fixture(root, extra = {}) {
  let now = 10000;
  fs.mkdirSync(path.join(root, 'input'));
  for (const s of ['s0', 's1']) fs.writeFileSync(path.join(root, 'input', s + '.txt'), 'before');
  const options = {root, scopes: ['s0', 's1'], tenantId: 'batch-tenant', seed: 17, mode: 'full', now: () => now, ...extra};
  return {options, d: new api.FileChangeDomain(options), setNow: t => now = t};
}
async function task(f, i, changed = true) {
  const start = 10000 + 2000 * i; f.setNow(start);
  const r = await f.d.plan({id: 'task-' + i, phase: 'train', windowStart: start, windowEnd: start + 1000, deadlineAt: start + 1100});
  if (changed) fs.writeFileSync(path.join(f.options.root, 'input', r.decision.chosenModel + '.txt'), 'after-' + i);
  f.setNow(start + 1000); await f.d.execute(r.task.id, i % 2 ? 'prospective' : 'ordinary');
  return f.d.settle(r.task.id);
}
function facts(snapshot) {
  const s = structuredClone(snapshot); delete s.outcomeDelivery; delete s.decisions.policyOutbox; return s;
}
function writes(file, work, failure) {
  const rename = fs.renameSync; let commits = 0, bytes = 0;
  fs.renameSync = (from, to) => {
    if (path.resolve(String(to)) !== path.resolve(file)) return rename(from, to);
    if (failure === 'before') throw Error('injected before atomic rename');
    bytes += fs.statSync(from).size; const value = rename(from, to); commits++;
    if (failure === 'after') throw Error('injected after atomic rename');
    return value;
  };
  try { return {value: work(), commits, bytes}; } finally { fs.renameSync = rename; }
}
function restart(f) {
  const file = path.join(f.options.root, 'state.json'), bytes = fs.readFileSync(file);
  f.d = new api.FileChangeDomain(f.options);
  assert.deepEqual(f.d.snapshot(), JSON.parse(bytes)); assert.deepEqual(fs.readFileSync(file), bytes);
}
function consumer(file) {
  return events => {
    const s = fs.existsSync(file) ? read(file) : {events: [], terminalDecisionIds: []};
    for (const e of events) {
      const old = s.events.find(x => x.sequence === e.sequence);
      if (old) { assert.deepEqual(old, e); continue; }
      assert.equal(e.sequence, s.events.length + 1); s.events.push(e);
      if (e.evidenceKind === 'tool-completed') {
        assert.ok(!s.terminalDecisionIds.includes(e.decision.id)); s.terminalDecisionIds.push(e.decision.id);
      }
    }
    const temp = file + '.tmp', fd = fs.openSync(temp, 'w');
    try { fs.writeFileSync(fd, JSON.stringify(s)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temp, file);
  };
}

await check('single-event baseline records real producer commits and retains all facts', async root => {
  const f = fixture(root); f.d.enableOutcomeDelivery();
  for (let i = 0; i < 12; i++) await task(f, i, i % 3 !== 0);
  const before = f.d.snapshot(), file = path.join(root, 'state.json');
  assert.equal(before.records.filter(r => r.verdict.goalAchieved).length, 8);
  const measured = writes(file, () => { for (let i = 0; i < 12; i++) f.d.acknowledgeOutcomeDelivery(f.d.pendingOutcomeDeliveries(1)[0]); });
  assert.deepEqual(facts(f.d.snapshot()), facts(before)); assert.equal(f.d.snapshot().outcomeDelivery.acknowledged.length, 12);
  restart(f); return {events: 12, producerCommits: measured.commits, serializedBytes: measured.bytes, verifiedGoals: before.records.filter(r => r.verdict.goalAchieved).length};
});
await check('one batch checkpoints a trimmed audit backlog once without changing outcomes', async root => {
  const f = fixture(root); f.d.enableOutcomeDelivery();
  for (let i = 0; i < 12; i++) await task(f, i, i % 3 !== 0);
  const before = f.d.snapshot(), file = path.join(root, 'state.json');
  assert.equal(before.records.filter(r => r.verdict.goalAchieved).length, 8);
  assert.equal(before.decisions.records.length, 10); assert.equal(before.decisions.policyOutbox.length, 12);
  const measured = writes(file, () => f.d.acknowledgeOutcomeDeliveries(f.d.pendingOutcomeDeliveries()));
  assert.equal(measured.value, 12); assert.equal(measured.commits, 2, 'one publish barrier plus one batch checkpoint');
  assert.deepEqual(facts(f.d.snapshot()), facts(before)); assert.equal(f.d.snapshot().decisions.policyOutbox.length, 0);
  assert.deepEqual(f.d.snapshot().outcomeDelivery.acknowledged.map(x => x.sequence), Array.from({length: 12}, (_, i) => i + 1));
  restart(f); return {events: 12, producerCommits: measured.commits, serializedBytes: measured.bytes, verifiedGoals: before.records.filter(r => r.verdict.goalAchieved).length};
});
await check('mixed acknowledged prefix retries are idempotent and preserve later arrivals', async root => {
  const f = fixture(root); f.d.enableOutcomeDelivery(); for (let i = 0; i < 4; i++) await task(f, i);
  const events = f.d.pendingOutcomeDeliveries(); f.d.acknowledgeOutcomeDelivery(events[0]); f.d.acknowledgeOutcomeDelivery(events[1]);
  await task(f, 4); const before = facts(f.d.snapshot());
  assert.equal(f.d.acknowledgeOutcomeDeliveries(events), 2);
  assert.deepEqual(f.d.pendingOutcomeDeliveries().map(e => e.sequence), [5]);
  const once = f.d.snapshot(); assert.equal(f.d.acknowledgeOutcomeDeliveries(events), 0); assert.deepEqual(f.d.snapshot(), once);
  assert.deepEqual(facts(f.d.snapshot()), before); restart(f);
});
await check('invalid batches fail atomically before any producer commit', async root => {
  const f = fixture(root); f.d.enableOutcomeDelivery(); for (let i = 0; i < 3; i++) await task(f, i);
  const events = f.d.pendingOutcomeDeliveries(), file = path.join(root, 'state.json'), before = f.d.snapshot(), bytes = fs.readFileSync(file);
  const forged = structuredClone(events); forged[2].decision.predictions[forged[2].chosenModel] = .123;
  const wrongCost = structuredClone(events); wrongCost[2].costs.actionMs += 1;
  const inputs = [forged, wrongCost, [events[1]], [events[0], events[2]], [events[0], events[0]], [...events].reverse(), Array(257).fill(events[0]), null];
  for (const input of inputs) {
    const measured = writes(file, () => assert.throws(() => f.d.acknowledgeOutcomeDeliveries(input), /batch|acknowledgement|original|prefix|limit|sequence/));
    assert.equal(measured.commits, 0); assert.deepEqual(f.d.snapshot(), before); assert.deepEqual(fs.readFileSync(file), bytes);
  }
  const empty = writes(file, () => f.d.acknowledgeOutcomeDeliveries([])); assert.equal(empty.value, 0); assert.equal(empty.commits, 0);
  f.d.acknowledgeOutcomeDeliveries(events); const altered = structuredClone(events); altered[0].decision.policyVersion = 'foreign';
  assert.throws(() => f.d.acknowledgeOutcomeDeliveries(altered), /identity conflict/);
});
await check('single acknowledgement preserves the post-rename failure instead of masking it with cleanup', async root => {
  const f = fixture(root); f.d.enableOutcomeDelivery(); await task(f, 0);
  const event = f.d.pendingOutcomeDeliveries()[0], file = path.join(root, 'state.json'), before = f.d.snapshot();
  assert.throws(() => writes(file, () => f.d.acknowledgeOutcomeDelivery(event), 'after'), /injected after atomic rename/);
  assert.deepEqual(f.d.snapshot(), before); assert.equal(read(file).decisions.policyOutbox.length, 0);
  assert.deepEqual(facts(read(file)), facts(before)); restart(f);
});
for (const failure of ['before', 'after']) await check(failure + '-write failure preserves batch facts and disk recovery decides acknowledgement', async root => {
  const f = fixture(root); f.d.enableOutcomeDelivery(); for (let i = 0; i < 3; i++) await task(f, i);
  const events = f.d.pendingOutcomeDeliveries(), file = path.join(root, 'state.json'), before = f.d.snapshot();
  const artifacts = before.records.map(r => [f.d.artifactPath(r.operationId), sha(fs.readFileSync(f.d.artifactPath(r.operationId)))]);
  assert.throws(() => writes(file, () => f.d.acknowledgeOutcomeDeliveries(events), failure), /injected/);
  assert.deepEqual(f.d.snapshot(), before);
  const durable = read(file); assert.equal(durable.decisions.policyOutbox.length, failure === 'before' ? 3 : 0);
  assert.deepEqual(facts(durable), facts(before)); restart(f);
  assert.equal(f.d.acknowledgeOutcomeDeliveries(events), failure === 'before' ? 3 : 0);
  for (const [p, digest] of artifacts) assert.equal(sha(fs.readFileSync(p)), digest);
  assert.ok(f.d.snapshot().operations.records.every(r => r.attempts.length === 1)); restart(f);
});
await check('consumer commit followed by a crash replays the batch without duplicate effects', async root => {
  const f = fixture(root); f.d.enableOutcomeDelivery(); for (let i = 0; i < 3; i++) await task(f, i);
  const accept = consumer(path.join(root, 'consumer.json')), events = f.d.pendingOutcomeDeliveries();
  accept(events); const once = read(path.join(root, 'consumer.json')); restart(f);
  const replay = f.d.pendingOutcomeDeliveries(); assert.deepEqual(replay, events); accept(replay);
  assert.deepEqual(read(path.join(root, 'consumer.json')), once); f.d.acknowledgeOutcomeDeliveries(replay);
  assert.equal(f.d.snapshot().decisions.policyOutbox.length, 0); assert.equal(once.terminalDecisionIds.length, 3); restart(f);
});
await check('standalone ledger batch rollback retains both queues and original evidence', async root => {
  let now = 1;
  const Ledger = fixture(root).d.decisions.constructor;
  const l = new Ledger({clock: () => now++, maxEntries: 1, policyDeliveryEnabled: true});
  for (let i = 0; i < 3; i++) {
    const d = l.capture({nodeId: 'n' + i, taskType: 'batch-test', chosenModel: 'm', candidates: ['m'], policyVersion: 'v1', context: {i}, predictions: {m: .2}, behaviorProbabilities: {m: 1}, budget: {tokens: 0, cost: 2, wallClockMs: 10}});
    l.settle('batch-test', {nodeId: d.nodeId, modelId: 'm', success: true, quality: 1}, d.id);
  }
  const before = l.snapshot(), events = before.policyOutbox; let checkpoints = 0;
  assert.throws(() => l.acknowledgePolicyBatch(events, () => { checkpoints++; throw Error('checkpoint failed'); }), /checkpoint failed/);
  assert.deepEqual(l.snapshot(), before); assert.equal(checkpoints, 1);
  assert.equal(l.acknowledgePolicyBatch(events, () => { checkpoints++; }), 3);
  assert.deepEqual(l.snapshot().outbox, before.outbox); assert.deepEqual(l.snapshot().records, before.records);
  assert.deepEqual(l.snapshot().consumed, before.consumed); assert.equal(checkpoints, 2);
});
await check('unknown and resolved events share the original decision without repeating execution', async root => {
  const f = fixture(root, {resultQueryLimit: 2}); f.d.enableOutcomeDelivery(); await task(f, 0);
  // Use an actual unresolved action, not a manufactured outcome record.
  f.setNow(12000); const r = await f.d.plan({id: 'unknown', phase: 'train', windowStart: 12000, windowEnd: 13000, deadlineAt: 14000});
  const invoke = f.d.gateway.invoke.bind(f.d.gateway);
  f.d.gateway.invoke = (req, fn) => invoke(req, async () => { await fn(); throw Error('lost reply'); });
  fs.writeFileSync(path.join(root, 'input', r.decision.chosenModel + '.txt'), 'changed'); f.setNow(13000); await f.d.execute(r.task.id);
  const artifact = f.d.artifactPath(r.operationId), bytes = fs.readFileSync(artifact); fs.unlinkSync(artifact); f.d.settle(r.task.id);
  assert.equal(f.d.pendingOutcomeDeliveries().at(-1).evidenceKind, 'outcome-unknown'); fs.writeFileSync(artifact, bytes);
  f.setNow(13500); f.d.reconcileResult(r.task.id, 'recover');
  const events = f.d.pendingOutcomeDeliveries(), pair = events.filter(e => e.decision.id === r.decision.id);
  assert.equal(pair.length, 2); assert.equal(pair[0].outcome, null); assert.equal(pair[1].evidenceKind, 'tool-completed');
  assert.deepEqual(pair[0].decision, pair[1].decision); assert.equal(f.d.operations.get(r.operationId).attempts.length, 1);
  f.d.acknowledgeOutcomeDeliveries(events); restart(f);
});

async function live(root) {
  const f = await finiteGoalFixture(api, root); let now = 260000;
  const options = {root: path.join(root, 'release'), programs: Object.values(f.programs), initialPolicyId: 'baseline', limits: f.c.snapshot().limits,
    now: () => now, actionDraw: () => 2 ** 47, outcomeDelivery: 'policy-outbox.v1'};
  const c = new api.FileFiniteReleaseController(options); c.onDeploy(f.programs.candidate.policy);
  const spec = structuredClone(f.plan.runs[0]); spec.id = 'batch-live'; delete spec.role; delete spec.expected;
  for (const [i, p] of spec.pairs.entries()) {
    const at = 280000 + 6000 * i; p.query.id = 'live-q' + i; p.goal.id = 'live-g' + i;
    Object.assign(p.query, {windowStart: at, windowEnd: at + 1000, deadlineAt: at + 2000});
    Object.assign(p.goal, {windowStart: at + 3000, windowEnd: at + 4000, deadlineAt: at + 5000});
    p.query.evidencePlan.target = {id: p.goal.id, windowStart: p.goal.windowStart, windowEnd: p.goal.windowEnd, deadlineAt: p.goal.deadlineAt}; p.goal.evidenceFrom.taskId = p.query.id;
  }
  c.reserveRun(spec);
  await c.withRun(spec.id, async d => {
    for (const [i, p] of spec.pairs.entries()) for (const [stage, t] of [p.query, p.goal].entries()) {
      now = t.windowStart; await d.plan(t);
      for (let j = 0; j < 2; j++) fs.writeFileSync(path.join(d.root, 'input', 's' + j + '.txt'), JSON.stringify({schema: 'config.v1', revision: 2 * i + stage + 1, value: j === i ? 42 : -1, unit: 'ms'}));
      now = t.windowEnd;
      if (stage) { await d.execute(t.id); d.settle(t.id); } else { await d.acquireInformation(t.id); d.closeUnexecuted(t.id, 'observation only'); }
    }
  }); return {f, c, options, spec};
}
await check('release batch runs outside lease and uses the actual execution version', async root => {
  const f = await live(root), accepted = [];
  const n = await f.c.drainRunOutcomeBatch(f.spec.id, (events, binding) => {
    assert.equal(binding.policyId, 'candidate'); assert.equal(binding.purpose, 'live');
    for (const e of events) assert.equal(e.decision.policyVersion, e.taskType === 'file-observation-choice' ? 'candidate/finite-query.v1' : 'candidate');
    consumer(path.join(root, 'consumer.json'))(events); accepted.push(...events); f.c.onDeploy(f.f.programs.baseline.policy);
  });
  assert.equal(n, 8); assert.equal(accepted.length, 8); assert.equal(f.c.deploymentState().id, 'baseline');
  assert.equal(await f.c.drainRunOutcomeBatch(f.spec.id, () => assert.fail('empty batch called consumer')), 0);
  assert.equal(new api.FileFiniteReleaseController(f.options).snapshot().activeId, 'baseline');
});
await check('release partial consumer failure and async replies never acknowledge unaccepted events', async root => {
  const f = await live(root), accept = consumer(path.join(root, 'consumer.json'));
  await assert.rejects(() => f.c.drainRunOutcomeBatch(f.spec.id, events => { accept(events.slice(0, 3)); throw Error('partial consumer crash'); }), /partial consumer crash/);
  assert.equal((await f.c.withRun(f.spec.id, d => d.pendingOutcomeDeliveries())).length, 8);
  await assert.rejects(() => f.c.drainRunOutcomeBatch(f.spec.id, async () => undefined), /synchronously/);
  assert.equal((await f.c.withRun(f.spec.id, d => d.pendingOutcomeDeliveries())).length, 8);
  assert.equal(await f.c.drainRunOutcomeBatch(f.spec.id, accept, 4), 4);
  assert.equal(await f.c.drainRunOutcomeBatch(f.spec.id, accept), 4);
  assert.equal(read(path.join(root, 'consumer.json')).events.length, 8);
  assert.equal(read(path.join(root, 'consumer.json')).terminalDecisionIds.length, 4);
});

const report = {version: 'file-outcome-batch-verifier.v1', passed: results.every(r => r.passed), kind: 'real-file-fault-regressions-with-synthetic-task-clocks', results,
  nativePerformanceClaimed: false, llmCalls: 0};
if (arg('--report')) fs.writeFileSync(arg('--report'), JSON.stringify(report, null, 2) + '\n', {flag: 'wx'});
console.log(JSON.stringify({checks: results.length, passed: report.passed, failures: results.filter(r => !r.passed).map(r => ({name: r.name, error: r.error.slice(0, 220)}))}));
if (!report.passed) process.exitCode = 1;
