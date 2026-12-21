import assert from 'node:assert/strict';
import { evaluateActiveInformationValue } from '../src/runtime/active-information-value.ts';

const digest = 'a'.repeat(64);
const base = {
  version: 'active-information-value.v1', contextDigest: 'b'.repeat(64), candidates: ['safe', 'risky'],
  acquisitionPropensity: 0.5, acquisitionSource: 'host-lottery.v1', acquisitionCost: 1,
  baseline: { action: 'safe', downstreamNetReturn: { low: 2, high: 2 } }, margin: 0,
  branches: [
    { id: 'good', probability: 0.5, probabilitySource: 'frozen-belief.v1', evidenceDigest: digest, action: 'risky', downstreamNetReturn: { low: 8, high: 8 } },
    { id: 'bad', probability: 0.5, probabilitySource: 'frozen-belief.v1', evidenceDigest: digest, action: 'safe', downstreamNetReturn: { low: 2, high: 2 } },
  ],
};
const positive = evaluateActiveInformationValue(base);
assert.equal(positive.status, 'identified');
assert.equal(positive.selected, true);
assert.equal(positive.expectedDelta, 2);
assert.equal(positive.lowerDelta, 2);

// A better forecast with unchanged action is not value. The baseline and both
// branches choose the same action, so the fee makes the information harmful.
const noActionChange = evaluateActiveInformationValue({ ...base, acquisitionCost: 0.1, branches: base.branches.map(branch => ({ ...branch, action: 'safe', downstreamNetReturn: { low: 2, high: 2 } })) });
assert.equal(noActionChange.selected, false);
assert.equal(noActionChange.reason, 'nonpositive-risk-adjusted-value');
assert.equal(noActionChange.expectedDelta, -0.1);

// Missing probabilities remain unidentified. They are never repaired by a
// uniform assumption.
const missing = evaluateActiveInformationValue({ ...base, acquisitionPropensity: null });
assert.equal(missing.status, 'unidentifiable');
assert.equal(missing.reason, 'unknown-acquisition-propensity');
const missingBranch = evaluateActiveInformationValue({ ...base, branches: [{ ...base.branches[0], probability: null }, base.branches[1]] });
assert.equal(missingBranch.reason, 'unknown-branch-probability');

// A non-normalized branch support is rejected as unidentifiable.
const badMass = evaluateActiveInformationValue({ ...base, branches: base.branches.map(branch => ({ ...branch, probability: 0.4 })) });
assert.equal(badMass.reason, 'invalid-branch-support');

console.log(JSON.stringify({ status: 'PASS', checks: 6, evidenceClass: 'ACTIVE_INFORMATION_INCREMENTAL_NET_VALUE' }, null, 2));
