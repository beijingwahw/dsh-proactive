// Independent scorer. The caller supplies the fixed original decision and resolves
// raw samples within its own tenant store. Unavailable evidence is unscorable.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

export function scoreSignalConfigGoal({decision, planId, feedback, resolveBytes}) {
  const fact = feedback.goalObservation;
  if (!fact) return {status: 'unobserved', achieved: null};
  assert.equal(fact.version, 'signal-goal-observation.v1');
  assert.equal(fact.metric, 'changed-valid-config.v1');
  assert.deepEqual(fact.decision, decision);
  assert.equal(JSON.parse(decision.originalAssessment).action, 'execute');
  assert.equal(decision.behaviorProbability, null);
  assert.equal(fact.planId, planId);
  assert.equal(feedback.executionPlanId, planId);
  const times = [decision.decidedAt, fact.baseline.at, fact.current.at, fact.observedAt];
  assert.ok(times.every((t, i) => Number.isSafeInteger(t) && t >= 0 && (i === 0 || t >= times[i - 1])));
  assert.ok(decision.deadline === null || fact.observedAt <= decision.deadline);
  function load(ref) {
    const raw = resolveBytes(decision.tenantId, fact.sourceId, ref.evidenceId);
    if (raw == null) return null;
    assert.ok(raw instanceof Uint8Array && raw.byteLength <= 65536);
    assert.equal(raw.byteLength, ref.byteLength);
    assert.equal(createHash('sha256').update(raw).digest('hex'), ref.sha256);
    return Buffer.from(raw);
  }
  const before = load(fact.baseline), after = load(fact.current);
  if (!before || !after) return {status: 'evidence-missing', achieved: null};
  let parsed;
  try { parsed = JSON.parse(after.toString('utf8')); } catch { /* invalid configuration */ }
  const valid = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) &&
    Object.keys(parsed).sort().join(',') === 'revision,schema,unit,value' &&
    parsed.schema === 'config.v1' && parsed.unit === 'ms' &&
    Number.isSafeInteger(parsed.revision) && parsed.revision >= 0 && Number.isFinite(parsed.value) &&
    parsed.value >= 0 && parsed.value <= 1000;
  const achieved = !before.equals(after) && valid;
  assert.equal(fact.achieved, achieved);
  return {status: 'verified', achieved};
}
