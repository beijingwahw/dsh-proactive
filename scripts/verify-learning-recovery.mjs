// Run: node --import tsx scripts/verify-learning-recovery.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PlasticityLoop } from '../src/plasticity/loop.ts';
import { ForgettingProbeSet } from '../src/plasticity/probes.ts';

const now = 1700000000000;
const config = { eventLimit: 10, calibrator: { drift: { minCount: 1, checkPeriod: 1, consecutive: 1, thresholdK: 0.01 } } };
function feed(loop, n, success, prefix) {
  for (let i = 0; i < n; i++) loop.observeTask({ taskId: `${prefix}-${i}`, success,
    contributors: [{ agentId: 'arm', tokens: success ? 100 + i : 900, cost: success ? 0.2 : 5 }], forecastP: 0.6, at: now });
}
function view(loop) { return { profile: loop.armProfile('arm', now), stats: loop.stats(now).arms,
  calibrated: [0.1, 0.5, 0.9].map(p => loop.calibrated(p)), calibrator: loop.stats(now).calibrator,
  events: loop.eventLog(), anchor: loop.snapshotState().chainAnchor, head: loop.snapshotState().chainHead }; }
const results = [];
function check(name, fn) { try { fn(); results.push({ name, passed: true }); } catch (e) { results.push({ name, passed: false, error: e.message }); } }
check('trimmed rollback restores predictions, costs, calibrator, event set and both audit anchors', () => {
  const loop = new PlasticityLoop(config); feed(loop, 40, true, 'good');
  const before = view(loop), probes = new ForgettingProbeSet([{ agentId: 'arm', truth: 1, frozenAt: now }]);
  loop.beginBatch(probes, now); feed(loop, 15, false, 'poison');
  const decision = loop.endBatch(probes, now);
  assert.equal(decision.committed, false); assert.equal(decision.rejectedEvents, 15);
  assert.deepEqual(view(loop), before); assert.equal(loop.verifyLearningChain(), true);
});
check('trimmed restart preserves full learner state, including registered but unobserved arms', () => {
  const loop = new PlasticityLoop(config); loop.register(['unseen'], now); feed(loop, 40, true, 'good');
  const restored = new PlasticityLoop(config); restored.restoreState(JSON.parse(JSON.stringify(loop.snapshotState())));
  assert.deepEqual(view(restored), view(loop));
  assert.deepEqual(restored.armProfile('unseen', now), loop.armProfile('unseen', now));
  feed(loop, 7, false, 'next'); feed(restored, 7, false, 'next');
  assert.deepEqual(view(restored), view(loop)); assert.equal(restored.verifyLearningChain(), true);
});
check('caller mutation cannot rewrite accepted learning events', () => {
  const loop = new PlasticityLoop(config), contributors = [{ agentId: 'arm', tokens: 10 }];
  loop.observeTask({ taskId: 'immutable', contributors, success: true, forecastP: 0.6, at: now });
  contributors[0].tokens = 10000;
  assert.equal(loop.eventLog()[0].contributors[0].tokens, 10); assert.equal(loop.verifyLearningChain(), true);
});
check('restart mid automatic window retains frozen probes and rolls back the whole trimmed window', () => {
  const options = { ...config, autoGate: { window: 5, probeSize: 10, minHistory: 5, seed: 73 } };
  const loop = new PlasticityLoop(options); feed(loop, 40, true, 'good');
  const before = view(loop);
  feed(loop, 3, false, 'bad-a');
  const restarted = new PlasticityLoop(options); restarted.restoreState(JSON.parse(JSON.stringify(loop.snapshotState())));
  feed(loop, 2, false, 'bad-b'); feed(restarted, 2, false, 'bad-b');
  assert.deepEqual(view(loop), before); assert.deepEqual(view(restarted), before);
  assert.deepEqual(restarted.snapshotState(), loop.snapshotState());
  feed(loop, 10, true, 'later'); feed(restarted, 10, true, 'later');
  assert.deepEqual(restarted.snapshotState(), loop.snapshotState());
});
check('empty rejected batch restores the genesis chain and registered arm', () => {
  const loop = new PlasticityLoop(config); loop.register(['arm'], now);
  const before = view(loop), probes = new ForgettingProbeSet([{ agentId: 'arm', truth: 1, frozenAt: now }]);
  loop.beginBatch(probes, now); feed(loop, 15, false, 'bad');
  assert.equal(loop.endBatch(probes, now).rejectedEvents, 15);
  assert.deepEqual(view(loop), before); assert.equal(loop.verifyLearningChain(), true);
});
check('accepted batch closes before restart; manual nested batches are rejected', () => {
  const loop = new PlasticityLoop(config), probes = new ForgettingProbeSet([{ agentId: 'arm', truth: 1, frozenAt: now }]);
  loop.beginBatch(probes, now); assert.throws(() => loop.beginBatch(probes, now), /already open/);
  feed(loop, 15, true, 'good'); assert.equal(loop.endBatch(probes, now).committed, true);
  assert.equal(loop.snapshotState().batch, undefined);
  const restored = new PlasticityLoop(config); restored.restoreState(JSON.parse(JSON.stringify(loop.snapshotState())));
  assert.deepEqual(view(restored), view(loop));
});
for (const r of results) console.log(`${r.passed ? 'PASS' : 'FAIL'} ${r.name}${r.error ? `: ${r.error.slice(0, 1800)}` : ''}`);
const i = process.argv.indexOf('--report'); if (i >= 0) fs.writeFileSync(process.argv[i + 1], JSON.stringify({ suite: 'learning-recovery', results }, null, 2));
if (results.some(r => !r.passed)) process.exitCode = 1;
