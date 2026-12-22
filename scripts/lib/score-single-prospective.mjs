import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';

const sha = text => createHash('sha256').update(text).digest('hex');
const digest = value => sha(JSON.stringify(value, (_, item) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item));

// Build both observations from the dispatched task. Only the second one can
// authorize issuance, even though the replay clock is fixed during execute.
function issuedIntention({ tenantId, taskId, receipt }, at, counter, observations) {
  const source = 'file-change-domain', objective = 'verify ' + taskId;
  function observe(id) {
    const body = { id, source, type: taskId, tenantId, payload: {}, receivedAt: at };
    const observation = { ...body, digest: digest(body) };
    observations.push({ sequence: observations.length, observation });
    return observation;
  }
  const reference = observation => ({ source, observationId: observation.id, receivedAt: at, digest: observation.digest });
  const formation = reference(observe('formed-' + taskId));
  const cue = observe('cue-' + taskId), activation = reference(cue);
  const id = 'pmi_' + counter.toString(36) + '_' + digest([counter, formation.digest, objective]);
  const action = { kind: 'file_change_manifest', automation: 'manual',
    parameters: { taskId, decisionId: receipt.id, scope: receipt.chosenModel },
    operation: { instanceId: taskId, occurrence: 'verify-window-v1' } };

  // Reservations are transient. The issuer's receipt binds the original
  // unissued proposal, including its empty token and 30 second lifetime.
  const proposal = { token: '', intentionId: id, objective, action, occurrence: 'ONCE', tenantId,
    observation: cue, observationIdentity: cue.digest, generation: 0, revision: 0,
    createdAt: at, expiresAt: at + 30_000 };
  const token = 'pm1.' + digest({ counter, proposal });
  const receiptId = sha('dsh.prospective.receipt.v1\0' + token);
  return { id, objective, action, occurrence: 'ONCE', tenantId,
    condition: { kind: 'observation', source, type: taskId, minSupport: 1 },
    formation, evidenceRefs: [formation, activation], issuedObservationIds: [cue.digest],
    status: 'issued', generation: 1, revision: 1, createdAt: at, updatedAt: at, lastIssuedAt: at,
    issuanceReceiptId: receiptId, audit: [{ kind: 'formed', at, observation: formation },
      { kind: 'issued', at, observation: activation, receiptId }] };
}

// The trajectory audit checks operation identities and payloads. The single
// worker additionally commits the entry path on the one shared attempt.
function matchesAttempt(operation, ids, at, receiptId) {
  if (!Number.isSafeInteger(at) || !Array.isArray(ids) || ids.length !== 1 || typeof ids[0] !== 'string' || !ids[0])
    return false;
  return equal(operation?.attempts, [{ id: ids[0], state: 'tool-completed', startedAt: at, updatedAt: at,
    ...(receiptId === undefined ? { evidence: 'handler-returned-success' }
      : { evidence: 'issuer-reported-completion', receiptId }) }]);
}

export function singleProspectiveMatches(prospective, events, operations) {
  try {
    if (!Array.isArray(events) || events.length !== 31 || operations?.version !== 1
      || !Array.isArray(operations.records)) return false;
    const ledger = new Map(operations.records.map(op => [op.id, op]));
    if (ledger.size !== operations.records.length) return false;
    const observations = [], issued = [];
    for (const [i, event] of events.entries()) {
      const { raw, queryAttemptIds } = event.evidence;
      const at = raw.task.windowEnd + raw.task.dispatchDelayMs;
      if (raw.query) {
        if (!matchesAttempt(ledger.get(raw.query.operationId), queryAttemptIds, raw.task.windowEnd)) return false;
        ledger.delete(raw.query.operationId);
      }
      const intention = i % 2 ? issuedIntention(event, at, issued.length, observations) : undefined;
      if (!matchesAttempt(ledger.get(event.operationId), event.attemptIds, at, intention?.issuanceReceiptId))
        return false;
      ledger.delete(event.operationId);
      if (intention) issued.push(intention);
    }
    // The training restart preserves both counters. All 30 observations fit
    // in the 32-entry store, but only the ten latest terminal intentions do.
    const intentions = issued.slice(-10).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    return ledger.size === 0 && equal(prospective, {
      version: 2, intentionCounter: issued.length, reservationCounter: issued.length,
      evidenceCounter: observations.length, observations, intentions, operations });
  } catch {
    return false;
  }
}
