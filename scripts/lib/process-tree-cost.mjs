// Shared independent verifier; imports no production model, planner or learner.
export * from '../../src/runtime/finite-evidence-audit/process-tree-cost.mjs';

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const replayRepo = fileURLToPath(new URL('../../', import.meta.url));
const evidenceDirectory = path.join('benchmarks', 'proactive', 'evidence-upgrade');

/** Check the recorded launch while reading all evidence from the replay copy. */
export function assertArchiveWorker(request, root, script, caseId) {
  let expectedRoot = path.resolve(root);
  const originalRepo = process.env.DSH_VERIFIER_ORIGINAL_REPO;
  const relative = path.relative(path.join(replayRepo, evidenceDirectory), expectedRoot);
  if (originalRepo && relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) {
    assert.ok(path.isAbsolute(originalRepo), 'absolute original repository required');
    assert.equal(request.cwd, originalRepo);
    expectedRoot = path.join(originalRepo, evidenceDirectory, relative);
  }
  assert.deepEqual(request.args, ['--import', 'tsx', script, expectedRoot, caseId]);
}
