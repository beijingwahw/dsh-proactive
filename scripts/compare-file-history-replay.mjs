import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const [original, corrected, oldScore, newScore, destination] = process.argv.slice(2);
const read = f => JSON.parse(fs.readFileSync(f));
const hash = f => createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const runs = [original, corrected].map(root => path.join(root, 'protocol.json'));
const [a, b] = runs.map(read), [s, t] = [oldScore, newScore].map(read);
assert.equal(s.protocol, hash(runs[0])); assert.equal(t.protocol, hash(runs[1]));
assert.equal(b.pairedProtocol, s.protocol);
assert.equal(a.config.finiteEvidence.world.version, 'file-finite-evidence-world.v1');
assert.equal(b.config.finiteEvidence.world.version, 'file-finite-evidence-world.v2');
const expected = structuredClone(a.config);
expected.finiteEvidence.world.version = b.config.finiteEvidence.world.version;
assert.deepEqual(b.config, expected);
for (const key of ['cases', 'entropy', 'budgetPerPhase', 'scores', 'node', 'modelTokens']) assert.deepEqual(a[key], b[key]);
assert.equal(s.runs.length, 36); assert.equal(t.runs.length, 36);
const choiceChanges = [], delays = [];
for (const [i, after] of t.runs.entries()) {
  const before = s.runs[i]; assert.equal(after.id, before.id);
  for (const [j, row] of after.evaluation.entries()) {
    const old = before.evaluation[j];
    assert.equal(old.task, row.task);
    if (old.chosen !== row.chosen) choiceChanges.push({ id: after.id, history: after.history, future: after.future,
      mode: after.mode, queryControl: after.queryControl, index: j + 1, old, corrected: row });
  }
  if (after.mode === 'full' && after.queryControl === 'none') {
    const fixed = t.runs.find(r => r.history === after.history && r.future === after.future && r.mode === 'static');
    assert.deepEqual(after.evaluation.map(r => [r.query, r.chosen, r.probability, r.prediction, r.goal]),
      fixed.evaluation.map(r => [r.query, r.chosen, r.probability, r.prediction, r.goal]));
  }
  if (after.mode === 'full' && after.queryControl === 'value') {
    const first = after.evaluation.findIndex(r => r.goal);
    delays.push({ history: after.history, future: after.future, firstVerifiedGoal: first < 0 ? null : first + 1,
      goalSequence: after.evaluation.map(r => Number(r.goal)), initialWeights: after.evaluation[0].weights });
  }
}
const differences = {};
const full = t.summary['full/value'];
for (const [control, groups] of Object.entries(t.summary)) {
  if (control === 'full/value') continue;
  differences[control] = Object.fromEntries(Object.entries(groups).map(([group, g]) => [group, {
    goals: full[group].goals - g.goals, postTrainingNet: full[group].evalNet - g.evalNet,
    lifetimeNet: full[group].lifetimeNet - g.lifetimeNet
  }]));
}
const report = { version: 'file-history-paired-replay-comparison.v1', original: s.protocol, corrected: t.protocol,
  sameRegisteredTasksAndDraws: true, correctedNoQueryMatchesStaticOnEveryEvaluation: true, choiceChanges, delays,
  corrected: t.summary, fullMinusControl: differences, independentPopulationDraws: null, policyPromoted: false };
fs.writeFileSync(destination, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ changedChoices: choiceChanges.length, delays, differences }));
