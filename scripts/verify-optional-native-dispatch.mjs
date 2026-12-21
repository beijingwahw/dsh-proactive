import assert from 'node:assert/strict';
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { scoreOptional } from './score-optional-native-dispatch.mjs';

const archive = new URL('../benchmarks/proactive/evidence-upgrade/phase3-batch72/', import.meta.url);
function load(name) {
  const bytes = fs.readFileSync(new URL(name, archive));
  return JSON.parse(name.endsWith('.gz') ? gunzipSync(bytes) : bytes);
}
const protocol = load('protocol.json');
const catalog = load('inputs/release-catalog.json.gz');
const cases = [
  ['early', 113.4, 237.3, -23.5, -15.425],
  ['late', 75.9, 167.8, 82, 67.95],
];

for (const [period, trainingNet, holdoutNet, realized, integrated] of cases) {
  const panel = 'weekly-rollup-' + period;
  const data = load('inputs/' + panel + '.json.gz');
  function trajectories(dir) {
    return protocol.arms.map(([mode, information, dispatch]) => {
      const suffix = information === 'none' && dispatch === 'execute' ? '-execute' : '';
      return load(dir + '/' + [panel, mode, information].join('-') + suffix + '-joint-pair.v1.json.gz');
    });
  }
  const tape = load('runs/' + panel + '-tape.json');
  const runs = trajectories('runs');
  const reference = load(panel + '-tape.json');
  const score = () => scoreOptional(protocol, data, tape, runs, catalog, reference);
  const result = score();
  // Independent integer-tenths ledger for the registered 21/42 week split.
  assert.equal(result.trainingSelectedFixed.rule, 'inspectRoot');
  assert.equal(result.trainingSelectedFixed.trainingNets.inspectRoot, trainingNet);
  assert.equal(result.trainingSelectedFixed.holdoutNet, holdoutNet);
  assert.equal(result.trainingSelectedFixed.realizedDifference, realized);
  assert.equal(result.trainingSelectedFixed.integratedDifference, integrated);
  assert.equal(result.gatePassed, false);
  assert.equal(result.tapeStatus, 'different-run-tape');
  if (period === 'early') {
    const row = runs[0].records.find(r => r.queryArtifact && r.artifact);
    const sibling = runs[0].records.find(r => r !== row && r.queryArtifact && r.artifact);
    function rejectChange(object, key, forged) {
      const original = object[key];
      object[key] = forged;
      try { assert.throws(score, { code: 'ERR_ASSERTION' }); }
      finally { object[key] = original; }
    }
    rejectChange(row.artifact, 'decisionId', sibling.action.id);
    rejectChange(row.queryArtifact, 'operationId', sibling.queryOperation);
    rejectChange(row.artifact, 'digest', '0'.repeat(64));
    rejectChange(row, 'verifiedAt', row.task.deadlineAt + 1);
    rejectChange(row.action.behaviorProbabilities, 'root', row.action.behaviorProbabilities.root + 1 / 2 ** 48);
  }
  const reruns = trajectories('protocol-tape-replay');
  const rerunTape = load('protocol-tape-replay/' + panel + '-tape.json');
  assert.deepEqual(rerunTape, reference);
  const replay = scoreOptional(protocol, data, rerunTape, reruns, catalog, reference);
  assert.equal(replay.tapeStatus, 'matches-protocol-directory');
  assert.equal(replay.gatePassed, false);
  assert.equal(replay.trainingSelectedFixed.holdoutNet, holdoutNet);
  assert.equal(replay.trainingSelectedFixed.realizedDifference, period === 'early' ? -11 : 71);
  assert.equal(replay.trainingSelectedFixed.integratedDifference, integrated);
  assert.equal(replay.noQuerySupport.supportGaps, 42);
  assert.equal(replay.noQuerySupport.effectiveSampleSize, 0);
  assert.equal(replay.noQuerySupport.trajectoryValue, null);
  assert.deepEqual(replay.noQuerySupport.oneTaskNoQueryNetBounds, [-4.2, 8.3]);
  for (const [file, expected] of [['score-' + period + '.json', result],
      ['protocol-tape-replay/score-' + period + '.json', replay]]) {
    assert.deepEqual(load(file), expected);
  }
  console.log(panel, 'training-selected fixed rule', holdoutNet, 'verified');
}
