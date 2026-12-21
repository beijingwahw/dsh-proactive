// Checks the paired intervention and observable decision channels. Requires a
// completed, independently scored experiment and a new temporary directory.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(process.argv[2]), temp = path.resolve(process.argv[3]);
const read = f => JSON.parse(fs.readFileSync(f));
const p = read(path.join(root, 'protocol.json'));
assert.equal(p.pilot, false);
const f = p.config.finiteEvidence, pairs = f.pairs;
assert.deepEqual(Object.keys(p.config).sort(), ['tenantId', 'scopes', 'seed', 'objective', 'forecast', 'information',
  'trainingInformation', 'informationBudget', 'observationLearning', 'evidencePersistence', 'actionSampling', 'finiteEvidence'].sort());
assert.deepEqual(Object.keys(f).sort(), ['version', 'world', 'pairs', 'horizon', 'tariffBudget', 'maxNodes',
  'forecastGuard', 'diagnostic', 'processCostProfile'].sort());
assert.equal(pairs.length, 16); assert.ok(p.config.informationBudget >= pairs.length);
assert.ok(f.tariffBudget > 3.3 * pairs.length, 'remaining budget could reveal the treatment or restrict an arm');
const context = pairs[0].query.evidencePlan.context;
assert.match(context, /^[0-9a-f]{24}$/);
const ids = new Set();
for (const [i, { query, goal }] of pairs.entries()) {
  const start = 10000 + 6000 * i, phase = i < 8 ? 'train' : 'eval';
  const target = { id: goal.id, windowStart: start + 3000, windowEnd: start + 4000, deadlineAt: start + 5000 };
  for (const { id } of [query, goal]) { assert.match(id, /^[0-9a-f]{24}$/); ids.add(id); }
  assert.deepEqual(query, { id: query.id, phase, purpose: 'observation-only', windowStart: start,
    windowEnd: start + 1000, deadlineAt: start + 2000, evidencePlan: { context, target } });
  assert.deepEqual(goal, { ...target, phase, informationAccess: 'unavailable', evidenceFrom: { context, taskId: query.id } });
}
assert.equal(ids.size, 32);
const histories = new Map(), futures = new Map(), trainChoices = new Map(), trainingStats = {};
let firstBaseline;
for (const c of p.cases) {
  const state = read(path.join(root, c.id, 'state.json'));
  const past = state.records.slice(0, 16), future = state.records.slice(16);
  const trajectory = rs => rs.map(r => r.observation.files);
  const equalWithin = (map, k, v) => { if (map.has(k)) assert.deepEqual(v, map.get(k)); else map.set(k, v); };
  equalWithin(histories, c.history, trajectory(past));
  equalWithin(futures, c.future, trajectory(future));
  firstBaseline ??= future[0].baseline;
  assert.deepEqual(future[0].baseline, firstBaseline);
  const decisions = past.map((r, i) => i % 2
    ? [r.decision.chosenModel, r.decision.predictions, r.decision.behaviorProbabilities]
    : [r.information.decision.chosenModel, r.information.decision.predictions, r.information.decision.behaviorProbabilities]);
  equalWithin(trainChoices, c.history, decisions);
  const associations = [], queryCounts = [0, 0], targetCounts = [0, 0];
  for (let i = 0; i < 8; i++) {
    const q = past[2 * i], g = past[2 * i + 1];
    assert.equal(q.information.attempts, 1, 'released training evidence was never acquired');
    const chosen = g.decision.chosenModel;
    // Decode the two observable bits from the inspected scope and actual
    // chosen-action result, using only the stipulated complementary support.
    const signal = (q.information.observation.scope === 's0') === q.information.observation.qualifies ? 0 : 1;
    const target = (chosen === 's0') === g.verdict.goalAchieved ? 0 : 1;
    queryCounts[signal]++; targetCounts[target]++; associations.push(signal === target);
  }
  assert.deepEqual(queryCounts, [4, 4]); assert.deepEqual(targetCounts, [4, 4]);
  const same = associations.filter(Boolean).length;
  assert.equal(same, ({ direct: 6, uncorrelated: 4, inverse: 2 })[c.history]);
  trainingStats[c.history] = { queries: 8, equalPairs: same, queryCounts, targetCounts };
}
assert.equal(histories.size, 3); assert.equal(futures.size, 2);

// Keep the registered evidence immutable. Only the first run is required
// because each corrupted input must fail before the second run could be read.
assert.ok(!fs.existsSync(temp)); fs.mkdirSync(temp, { recursive: true });
const c = p.cases[0];
for (const name of fs.readdirSync(root)) {
  if (['protocol.json', 'engine.mjs', 'actor.mjs', c.id].includes(name) || name.startsWith(c.id + '.'))
    fs.cpSync(path.join(root, name), path.join(temp, name), { recursive: true });
}
const candidate = path.join(root, 'registered/scripts/score-file-history-intervention.mjs');
const scorer = process.argv[4] ? path.resolve(process.argv[4]) : fs.existsSync(candidate) ? candidate :
  fileURLToPath(new URL('./score-file-history-intervention.mjs', import.meta.url));
const score = () => spawnSync(process.execPath, [scorer, temp], { encoding: 'utf8', maxBuffer: 1024 * 1024 });
const intact = score();
assert.equal(intact.status, 1);
assert.match(intact.stderr, /ENOENT/);
assert.ok(intact.stderr.includes(p.cases[1].id), 'unaltered first lifetime did not finish scoring');
const rejected = [];
function corrupt(name, file, transform) {
  const location = path.join(temp, file), original = fs.readFileSync(location);
  try {
    fs.writeFileSync(location, transform(original.toString('utf8')));
    const result = score();
    assert.equal(result.status, 1, name);
    assert.match(result.stderr, /AssertionError/, name);
    assert.doesNotMatch(result.stderr, /ENOENT/, name);
    rejected.push(name);
  } finally { fs.writeFileSync(location, original); }
}
corrupt('changed-action-before-release', c.id + '.eval.jsonl', raw => {
  const lines = raw.trimEnd().split('\n'), a = JSON.parse(lines[1]);
  a.decision.predictions[a.decision.chosenModel] = .1234567;
  lines[1] = JSON.stringify(a); return lines.join('\n') + '\n';
});
const state = read(path.join(root, c.id, 'state.json')), action = state.records[17];
corrupt('substituted-physical-manifest', path.join(c.id, 'artifacts', action.operationId + '.json'), raw => {
  const v = JSON.parse(raw); v.digest = '0'.repeat(64); return JSON.stringify(v);
});
corrupt('fabricated-measured-cpu', c.id + '.eval.report.json', raw => {
  const v = JSON.parse(raw); v.measurement.cpuMs += 50; return JSON.stringify(v);
});
corrupt('changed-chosen-propensity', path.join(c.id, 'state.json'), raw => {
  const v = JSON.parse(raw), d = v.records[17].decision;
  d.behaviorProbabilities[d.chosenModel] = .5; return JSON.stringify(v);
});
console.log(JSON.stringify({ lifetimes: p.cases.length, publicTaskIds: ids.size, trainingStats,
  commonFirstEvaluationBaseline: true, equalTrainingChoicesWithinHistory: true,
  sameRawEvaluationBytesWithinFuture: true, capsAllowEveryQuery: true, rejected }));
