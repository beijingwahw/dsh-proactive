import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FileChangeDomain } from '../src/runtime/file-change-domain.ts';
import { exportFileTrajectory } from '../src/runtime/file-trajectory-bridge.ts';
import { compareFileTrajectories, scoreFileTrajectory } from './score-file-trajectory.mjs';

const scratch = path.join(process.cwd(), '.verifier-tmp'); fs.mkdirSync(scratch, { recursive: true });
const roots = [fs.mkdtempSync(path.join(scratch, 'trajectory-paired-full-')), fs.mkdtempSync(path.join(scratch, 'trajectory-paired-static-'))];
const makeDomain = (root, mode) => {
  const input = path.join(root, 'input'); fs.mkdirSync(input);
  for (const name of ['a', 'b']) fs.writeFileSync(path.join(input, `${name}.txt`), JSON.stringify({ schema: 'config.v1', revision: 0, unit: 'ms', value: 0 }));
  let now = 1000;
  const actionEntropy = { method: 'host-uniform-48.v1', sourceId: 'trajectory-paired.v1', draw: (id, stage) => {
    let value = 0; for (const character of `${id}:${stage}`) value = (value * 131 + character.charCodeAt(0)) % 2 ** 48; return value;
  } };
  return { domain: new FileChangeDomain({ root, scopes: ['a', 'b'], tenantId: 'trajectory-paired-tenant', seed: 23, mode, objective: 'valid-config', forecast: 'task-window', information: 'none', actionSampling: 'epsilon-uniform-48.v1', actionEntropy, now: () => now }), setNow: value => { now = value; } };
};

try {
  const runs = roots.map((root, index) => makeDomain(root, index === 0 ? 'full' : 'static'));
  for (let index = 0; index < 6; index += 1) {
    const phase = index < 2 ? 'train' : 'eval';
    const task = { id: `${phase}-${index}`, phase, windowStart: 1000 + index * 3000, windowEnd: 2000 + index * 3000, deadlineAt: 3000 + index * 3000 };
    const changedScope = index % 2 === 0 ? 'a' : 'b';
    for (const [{ domain, setNow }, root] of runs.map((run, runIndex) => [run, roots[runIndex]])) {
      const planned = await domain.plan(task);
      setNow(task.windowEnd);
      fs.writeFileSync(path.join(root, 'input', `${changedScope}.txt`), JSON.stringify({ schema: 'config.v1', revision: index + 1, unit: 'ms', value: index + 10 }));
      await domain.execute(task.id);
      setNow(task.deadlineAt);
      domain.settle(task.id);
      assert.equal(planned.task.id, task.id);
    }
  }
  const candidate = exportFileTrajectory(runs[0].domain.snapshot());
  const comparator = exportFileTrajectory(runs[1].domain.snapshot());
  const badSplit = { trainUntil: 5000, evalFrom: 8000 };
  assert.equal(scoreFileTrajectory(candidate, { timeSplit: badSplit }).reason, 'time-split-violation');
  assert.equal(compareFileTrajectories(candidate, comparator, { timeSplit: badSplit }).reason, 'time-split-violation');
  assert.equal(compareFileTrajectories(candidate, comparator, { minPairs: NaN }).reason, 'invalid-sample-threshold');
  const timeSplit = { trainUntil: 6000, evalFrom: 6000 };
  const candidateScore = scoreFileTrajectory(candidate, { minSamples: 4, minEss: 4, timeSplit });
  const comparatorScore = scoreFileTrajectory(comparator, { minSamples: 4, minEss: 4, timeSplit });
  assert.equal(candidateScore.identifiable, true, JSON.stringify(candidateScore));
  assert.equal(comparatorScore.identifiable, true, JSON.stringify(comparatorScore));
  const paired = compareFileTrajectories(candidate, comparator, { minPairs: 4 });
  const strict = compareFileTrajectories(candidate, comparator, { minPairs: 4, strictPairing: true });
  assert.equal(strict.identifiable, true, strict.reason);
  const reordered = runs[0].domain.snapshot();
  [reordered.records[3],reordered.records[4]] = [reordered.records[4],reordered.records[3]];
  assert.equal(compareFileTrajectories(exportFileTrajectory(reordered), comparator, { strictPairing: true }).reason, 'paired-order-mismatch');
  const alteredTraining = runs[0].domain.snapshot();
  alteredTraining.records[0].observation.files.b = 'ZmFrZQ==';
  assert.equal(compareFileTrajectories(exportFileTrajectory(alteredTraining), comparator, { strictPairing: true }).reason, 'paired-source-mismatch');
  assert.equal(paired.identifiable, true, JSON.stringify(paired));
  assert.equal(paired.pairs, 4);
  assert.equal(paired.candidate.totalCost, candidateScore.costs.total);
  assert.equal(paired.comparator.totalCost, comparatorScore.costs.total);
  assert.equal(paired.delta.realizedNet, candidateScore.realizedNet - comparatorScore.realizedNet);
  assert.equal(paired.causalEffect.identifiable, false);
  console.log(JSON.stringify({ paired: true, candidate: candidateScore, comparator: comparatorScore, delta: paired.delta, causalEffect: paired.causalEffect }));
} finally {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
}
