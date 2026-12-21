// Independent original-event, physical-artifact and raw-OS scorer. No production import.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {scoreProcessTree} from './process-tree-cost.mjs';
export function auditOutcomeBatchProbe(location) {
const root = path.resolve(location);
const read = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const hash = x => createHash('sha256').update(x).digest('hex');
const canonical = x => Array.isArray(x) ? x.map(canonical) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map(k => [k, canonical(x[k])])) : x;
const digest = x => hash(JSON.stringify(canonical(x)));
const p = read(path.join(root, 'protocol.json')); assert.equal(p.version, 'file-outcome-batch-probe.v1');
assert.deepEqual(p.cases.map(c => c.method), ['old-single', 'new-batch', 'new-single', 'new-single', 'new-batch', 'old-single']);
assert.equal(p.eventsPerCase, 12); assert.deepEqual(p.budgetPerProcess, {cpuMs: 30000, wallMs: 60000});
assert.deepEqual(Object.keys(p.sources).sort(), ['current.mjs', 'old.mjs', 'worker.mjs']);
for (const [f, sha] of Object.entries(p.sources)) assert.equal(hash(fs.readFileSync(path.join(root, f))), sha);
const runs = [];
for (const c of p.cases) {
  const dir = path.join(root, c.id), before = read(path.join(dir, 'original.json')), after = read(path.join(dir, 'state.json')), consumer = read(path.join(dir, 'consumer.json'));
  const events = before.decisions.policyOutbox; assert.equal(events.length, 12); assert.equal(before.decisions.records.length, 10);
  assert.deepEqual(consumer.events, events); assert.deepEqual(after.decisions.policyOutbox, []);
  assert.deepEqual(after.outcomeDelivery, {...before.outcomeDelivery, acknowledged: events.map(e => ({sequence: e.sequence, digest: digest(e)}))});
  const strip = s => { s = structuredClone(s); delete s.outcomeDelivery; delete s.decisions.policyOutbox; return s; };
  assert.deepEqual(strip(after), strip(before));
  let goals = 0;
  const independentlyVerified = [];
  const inventory = {s0: Buffer.from('before').toString('base64'), s1: Buffer.from('before').toString('base64')};
  assert.equal(before.records.length, 12); assert.deepEqual(before.initial, inventory);
  for (const [i, r] of before.records.entries()) {
    const event = events.find(e => e.decision.id === r.decision.id); assert.ok(event); assert.deepEqual(event.decision, r.decision);
    assert.equal(r.task.id, 'task-' + i); assert.equal(r.task.windowStart, 10000 + i * 2000);
    assert.equal(r.task.windowEnd, r.task.windowStart + 1000); assert.equal(r.task.deadlineAt, r.task.windowEnd + 100);
    assert.deepEqual(r.baseline, inventory);
    assert.ok(['s0', 's1'].includes(r.decision.chosenModel));
    if (i % 3) inventory[r.decision.chosenModel] = Buffer.from('after-' + i).toString('base64');
    assert.deepEqual(r.observation.files, inventory); assert.equal(r.observation.at, r.task.windowEnd);
    const bytes = fs.readFileSync(path.join(dir, 'artifacts', r.operationId + '.json'), 'utf8'); assert.equal(bytes, r.observation.artifact);
    const a = JSON.parse(bytes), scope = r.decision.chosenModel;
    assert.deepEqual(a, {version: 'file-change.v1', taskId: r.task.id, decisionId: r.decision.id, operationId: r.operationId, scope,
      digest: hash(Buffer.from(r.observation.files[scope], 'base64'))});
    const goal = r.baseline[scope] !== r.observation.files[scope] && r.observation.at <= r.task.deadlineAt;
    assert.equal(r.verdict.goalAchieved, goal); assert.equal(event.evidenceKind, 'tool-completed');
    assert.equal(after.operations.records.find(x => x.id === r.operationId).attempts.length, 1);
    independentlyVerified.push({decisionId: r.decision.id, goalAchieved: goal}); goals += Number(goal);
  }
  for (const scope of ['s0', 's1']) assert.equal(fs.readFileSync(path.join(dir, 'input', scope + '.txt')).toString('base64'), inventory[scope]);
  assert.deepEqual(consumer.goals, independentlyVerified); assert.equal(goals, 8);
  const raw = fs.readFileSync(path.join(root, c.id + '.request.json'), 'utf8'), request = JSON.parse(raw), report = read(path.join(root, c.id + '.report.json'));
  assert.deepEqual(request.budget, p.budgetPerProcess); assert.deepEqual(request.args, [path.join(root, 'worker.mjs'), '--worker', root, c.id]);
  assert.equal(read(path.join(root, c.id + '.launch.json')).requestHash, hash(raw));
  const processCost = scoreProcessTree(report, raw); assert.ok(processCost.identifiable && processCost.success && processCost.withinBudget);
  assert.equal(read(path.join(dir, 'completion.json')).pid, report.measurement.rootPid);
  runs.push({id: c.id, method: c.method, verifiedGoals: goals, originalEvents: events.length, unchangedFacts: true, process: processCost});
}
const means = Object.fromEntries(['old-single', 'new-single', 'new-batch'].map(method => {
  const group = runs.filter(r => r.method === method);
  return [method, Object.fromEntries(['cpuMs', 'wallMs', 'cost'].map(k => [k, group.reduce((n, r) => n + r.process[k], 0) / group.length]))];
}));
const report = {version: 'file-outcome-batch-independent-probe.v1', runs, means, fullSystemCostsMeasured: false,
  scope: p.scope, excluded: p.excluded, populationConfidenceClaimed: false, learningGainClaimed: false,
  classification: 'native delivery-only microbenchmark on synthetic task clocks and real filesystem outcomes; two runs per method'};
return report;
}
