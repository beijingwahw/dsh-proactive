// Read-only semantic recovery of completed registered runs, not a new trial.
// Run: node scripts/replay-file-finite-native-state.mjs <experiment> <new-report>
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { FileChangeDomain } from '../dist/index.mjs';
import { scoreFileFiniteNativeRuns } from './lib/file-finite-native-audit.mjs';

const root = path.resolve(process.argv[2]);
const output = process.argv[3];
if (!output || fs.existsSync(output)) throw Error('A new explicit report path is required');
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const score = scoreFileFiniteNativeRuns(root);
assert.equal(score.complete, true);
const rows = [];
for (const run of score.runs) {
  const dir = path.join(root, run.caseId);
  const file = path.join(dir, 'state.json');
  const digest = hash(file);
  const saved = JSON.parse(fs.readFileSync(file));
  const noDraw = () => { throw Error('Recovery must not consume fresh entropy'); };
  const options = { root: dir, ...saved.config };
  for (const key of ['actionEntropy', 'informationEntropy', 'finiteFeedbackEntropy']) {
    if (saved.config[key]) options[key] = { ...saved.config[key], draw: noDraw };
  }
  const restored = new FileChangeDomain(options).snapshot();
  // These compare all actual values, not just hashes or success flags. The
  // independent score above separately reconstructs goals, forecasts and model.
  assert.deepEqual(restored, saved);
  assert.equal(hash(file), digest);
  const plastic = restored.learner.plasticity;
  rows.push({ caseId: run.caseId, records: restored.records.length,
    finiteEvents: restored.finiteEvidence.model.events.length,
    feedbackTraces: restored.finiteEvidence.model.feedback?.length ?? 0,
    learningEventsRetained: plastic.events.length,
    consumedLearningEvents: plastic.received.length,
    calibrationSteps: plastic.learner.calibrator.platt.steps,
    nonGenesisAuditAnchor: plastic.chainAnchor !== '0'.repeat(64),
    exactWholeSnapshot: true, freshEntropyConsumed: false,
    independentlyRecomputedGoals: run.goals,
    independentlyScoredOriginalBrier: run.originalGoalBrier,
    originalStateSha256: digest });
}
const report = { version: 'file-finite-native-recovery.v1', runtime: process.version,
  classification: 'read-only recovery of existing evidence; not additional experimental samples',
  snapshots: rows.length, rows, passed: true,
  recoveryContract: ['original predictions and propensities', 'finite weights, events and feedback sources',
    'world state, calibrator and cost profiles', 'consumed events and bounded-log audit anchors',
    'goals, operation facts and original receipts'],
  independentScoringPassed: true, budgetMatched: score.budgetMatched };
fs.writeFileSync(output, JSON.stringify(report, null, 2), { flag: 'wx' });
console.log(JSON.stringify(report, null, 2));
