import { ARM_INDEX, PREREGISTRATION, deriveSeed, loadFixture, stableStringify } from '../benchmarks/agentcl/fixture.mjs';

const failures = [];
const first = loadFixture();
const second = loadFixture();
if (stableStringify(first) !== stableStringify(second)) failures.push('fixture-reload-differs');
if (first.fixtureSha256 !== second.fixtureSha256 || first.preregistrationSha256 !== second.preregistrationSha256) failures.push('fixture-hash-differs');
if (PREREGISTRATION.minimumIndependentRepeats !== 5) failures.push('repeat-count');
if (PREREGISTRATION.pairedBootstrapResamples !== 10000) failures.push('bootstrap-count');
if (stableStringify(PREREGISTRATION.primaryMetrics) !== stableStringify(['PG', 'SG', 'GG'])) failures.push('primary-metrics');
if (stableStringify(ARM_INDEX) !== stableStringify({ B: 0, F: 1, S: 2, H: 3 })) failures.push('arm-index');

const all = [...first.train, ...first.heldout];
let seedCount = 0;
for (let repeatIndex = 0; repeatIndex < PREREGISTRATION.minimumIndependentRepeats; repeatIndex += 1) {
  for (const [arm, armIndex] of Object.entries(ARM_INDEX)) {
    const tasks = arm === 'B' ? all : arm === 'F' || arm === 'S' ? first.train : first.heldout;
    tasks.forEach((task, taskIndex) => {
      const expected = 20261126 + repeatIndex * 1009 + armIndex * 101 + taskIndex;
      if (deriveSeed(repeatIndex, arm, taskIndex) !== expected) failures.push(`seed:${arm}:${repeatIndex}:${taskIndex}`);
      if (task.id !== all.find((entry) => entry.taskSeed === task.taskSeed)?.id) failures.push(`task-seed:${task.id}`);
      seedCount += 1;
    });
  }
}
if (seedCount !== 150) failures.push(`seed-count:${seedCount}`);
if (new Set(all.map((task) => task.contentHash ?? first.contentHashes[task.id])).size !== all.length) failures.push('content-hash-uniqueness');

console.log(JSON.stringify({
  status: failures.length === 0 ? 'PASS' : 'FAIL',
  fixtureSha256: first.fixtureSha256,
  deterministicReload: stableStringify(first) === stableStringify(second),
  derivedSeedCount: seedCount,
  repeatCount: PREREGISTRATION.minimumIndependentRepeats,
  bootstrapResamples: PREREGISTRATION.pairedBootstrapResamples,
  failures,
}, null, 2));
if (failures.length > 0) process.exitCode = 1;
