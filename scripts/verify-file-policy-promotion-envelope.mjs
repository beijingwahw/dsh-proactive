import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { FilePolicyPromotionEnvelope, FILE_TRAJECTORY_PROMOTION_METRIC } from '../src/runtime/file-policy-promotion-envelope.ts';
import { goalPolicyFingerprint, validateGoalEvidence } from '../src/policy/goal-evidence.ts';

const canonical = value => {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') return Number.isFinite(value) ? (Object.is(value, -0) ? '-0' : String(value)) : (()=>{throw new Error('non-finite')})();
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
};
const digest = value => crypto.createHash('sha256').update(canonical(value)).digest('hex');
const policy = (id, version) => ({ id, version, type: 'scheduler', params: { costWeight: version / 10 }, origin: id === 'baseline' ? 'baseline' : 'mutation', generation: version, createdAt: 1 });
const makeTrajectory = policyVersion => {
  const events = [];
  let previous = '0'.repeat(64);
  for (let i = 0; i < 3; i += 1) {
    const decisionId = `decision-${policyVersion}-${i}`;
    const attemptId = `attempt-${policyVersion}-${i}`;
    const body = { version: 'file-trajectory-event.v1', sequence: i + 1, eventId: `event-${policyVersion}-${i}`, tenantId: 'tenant', taskId: `task-${i}`, stage: 'settlement', decisionId, policyVersion, operationId: `operation-${i}`, attemptIds: [attemptId], receipt: { id: decisionId, policyVersion }, evidence: {}, outcome: 'goal-verified', previousHash: previous };
    const event = { ...body, hash: digest(body) }; events.push(event); previous = event.hash;
  }
  return { version: 'file-trajectory-export.v1', cursorSource: 'record-ordinal', tenantId: 'tenant', events, operations: { version: 1, records: events.map(event => ({ id: event.operationId, attempts: [{ id: event.attemptIds[0] }] })) }, head: previous };
};
const candidate = policy('candidate', 2), baseline = policy('baseline', 1);
const candidateTrajectory = makeTrajectory('candidate.v2'), baselineTrajectory = makeTrajectory('baseline.v1');
const score = trajectory => {
  const candidateRun = trajectory.events[0].policyVersion === 'candidate.v2';
  return { identifiable: true, effectIdentifiable: true, designDigest: 'd'.repeat(64), samples: trajectory.events.length, effectiveSampleSize: 3, policyVersion: trajectory.events[0].policyVersion,
    decisionIds: trajectory.events.map(e => e.decisionId), window: { start: 10, end: 30 }, verifiedGoalCount: trajectory.events.filter(e => e.outcome === 'goal-verified').length, unknownCount: trajectory.events.filter(e => e.outcome === 'outcome-unknown' || e.outcome === 'result-missing').length,
    costs: { known: true, total: 3, unit: 'work-credit' }, returnBounds: candidateRun ? { estimate: 12, lower: 10, upper: 12, unit: 'work-credit' } : { estimate: 4, lower: 3, upper: 5, unit: 'work-credit' } };
};
let saved;
const make = (overrides = {}) => new FilePolicyPromotionEnvelope({ tenantId: 'tenant', candidatePolicy: candidate, baselinePolicy: baseline,
  candidateVersion: 'candidate.v2', baselineVersion: 'baseline.v1', candidateTrajectory, baselineTrajectory, designDigest: 'd'.repeat(64), independentScorer: score,
  minimumNetGain: 1, minimumSamples: 3, minimumEffectiveSampleSize: 3, persist: snapshot => { saved = structuredClone(snapshot); }, ...overrides });
const envelope = make();
const accepted = envelope.evaluate(candidate, baseline, 'promotion');
assert.equal(accepted.status, 'accepted');
assert.equal(accepted.metric.id, FILE_TRAJECTORY_PROMOTION_METRIC.id);
assert.deepEqual(accepted.decisionIds, [...candidateTrajectory.events.map(e => e.decisionId), ...baselineTrajectory.events.map(e => e.decisionId)]);
assert.equal(envelope.snapshot().status, 'accepted');
assert.deepEqual(saved, envelope.snapshot());
assert.throws(() => envelope.evaluate({ ...candidate, id: 'forged' }, baseline, 'promotion'), /identity mismatch/);
assert.throws(() => envelope.evaluate(candidate, baseline, 'admission'), /only supports promotion/);
const restored = make(); restored.restore(saved); assert.deepEqual(restored.snapshot(), saved); assert.deepEqual(restored.evaluate(candidate, baseline, 'promotion'), accepted);
restored.rollback('operator rejected candidate'); assert.equal(restored.snapshot().status, 'rolled-back'); assert.equal(restored.snapshot().rollback.toPolicyVersion, 'baseline.v1');
assert.throws(() => restored.restore({ ...saved, evidenceDigest: '0'.repeat(64) }), /identity mismatch/);
assert.throws(() => restored.restore({ ...saved, designDigest: '1'.repeat(64) }), /identity mismatch/);
assert.throws(() => restored.restore({ ...saved, status: 'accepted', rollback: { at: 1, toPolicyVersion: 'baseline.v1', reason: 'forged' } }), /status\/verdict mismatch|rollback attached/);
for (const [name, mutate] of [
  ['unknown', s => { s.identifiable = false; }],
  ['missing-support', s => { s.effectiveSampleSize = 1; }],
  ['missing-cost', s => { s.costs.known = false; }],
  ['version-mismatch', s => { s.policyVersion = 'other'; }],
  ['effect-unidentified', s => { s.effectIdentifiable = false; }],
  ['design-missing', s => { s.designDigest = 'bad'; }],
  ['goal-count-mismatch', s => { s.verifiedGoalCount = 0; }],
]) {
  const badScorer = trajectory => { const output = score(trajectory); if (trajectory.events[0].policyVersion === 'candidate.v2') mutate(output); return output; };
  const bad = make({ independentScorer: badScorer });
  const verdict = bad.evaluate(candidate, baseline, 'promotion');
  assert.equal(verdict.status, 'unidentifiable', name);
}
const tampered = structuredClone(candidateTrajectory); tampered.events[0].receipt.policyVersion = 'forged';
assert.throws(() => make({ candidateTrajectory: tampered }), /hash mismatch|policy version/);
const duplicateTask = structuredClone(candidateTrajectory); duplicateTask.events[1].taskId = duplicateTask.events[0].taskId;
assert.throws(() => make({ candidateTrajectory: duplicateTask }), /identity mismatch/);
const duplicateOperation = structuredClone(candidateTrajectory); duplicateOperation.events[1].operationId = duplicateOperation.events[0].operationId;
assert.throws(() => make({ candidateTrajectory: duplicateOperation }), /identity mismatch/);
const duplicateReceipt = structuredClone(candidateTrajectory); duplicateReceipt.events[1].receipt.id = duplicateReceipt.events[0].receipt.id;
const duplicateReceiptBody = { ...duplicateReceipt.events[1], hash: undefined }; delete duplicateReceiptBody.hash;
duplicateReceipt.events[1].hash = digest(duplicateReceiptBody); duplicateReceipt.head = duplicateReceipt.events[1].hash;
assert.throws(() => make({ candidateTrajectory: duplicateReceipt }), /identity mismatch/);
validateGoalEvidence(accepted, candidate, baseline, FILE_TRAJECTORY_PROMOTION_METRIC);
console.log('File policy promotion envelope regression passed');
