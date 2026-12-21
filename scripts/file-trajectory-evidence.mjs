// Independent interpretation of the two file-change.v1 tariffs. No domain,
// learner, action selector or live filesystem is consulted at scoring time.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { signalRule, validSignalRead } from './lib/score-file-signal.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const validTime = value => Number.isSafeInteger(value) && value >= 0;
const text = value => typeof value === 'string' && value.length > 0;
const reject = reason => ({ ok: false, reason });
const fileBytes = base64 => {
  if (typeof base64 !== 'string' || base64.length > 87384) return null;
  const bytes = Buffer.from(base64, 'base64');
  return bytes.length <= 65536 && bytes.toString('base64') === base64 ? bytes : null;
};

function validConfig(bytes) {
  let config;
  try { config = JSON.parse(bytes.toString('utf8')); } catch { return false; }
  return Boolean(config && typeof config === 'object' && !Array.isArray(config)
    && Object.keys(config).sort().join(',') === 'revision,schema,unit,value'
    && config.schema === 'config.v1' && config.unit === 'ms'
    && Number.isSafeInteger(config.revision) && config.revision >= 0
    && Number.isFinite(config.value) && config.value >= 0 && config.value <= 1000);
}

function operationKey(event, occurrence) {
  return 'op1.' + hash(JSON.stringify([event.tenantId, event.taskId, occurrence]));
}

// Recognized terminal reports are facts even after later reconciliation.
// Custom host evidence can still describe an uncertain attempt.
const reportedState = new Map([
  ['handler-returned-success', 'tool-completed'],
  ['issuer-reported-completion', 'tool-completed'],
  ['handler-confirmed-effect', 'effect-confirmed'],
  ['issuer-reported-effect-committed', 'effect-confirmed'],
  ['process-restarted-during-execution', 'outcome-unknown'],
  ['handler-threw', 'outcome-unknown'],
  ['issuer-threw-without-nonexecution-proof', 'outcome-unknown'],
]);

// The bridge sorts object keys. These inventories contain only bounded base64
// strings, so the observation can be rebuilt without trusting its hash.
function rawDigestsMatch(evidence, scopes) {
  const sorted = [...scopes].sort();
  const inventory = files => Object.fromEntries(sorted.map(scope => [scope, files[scope]]));
  const { baseline, observation } = evidence.raw;
  const { artifact, at, files } = observation;
  return evidence.baselineDigest === hash(JSON.stringify(inventory(baseline)))
    && evidence.observationDigest === hash(JSON.stringify({ artifact, at, files: inventory(files) }))
    && evidence.artifactDigest === (artifact === null ? undefined : hash(JSON.stringify(artifact)));
}

// Events carry attempt IDs. When scoring the complete export also require the
// corresponding ledger entry, task/tenant identity, tool arguments and clock.
function checkAttempt(event, operations, inspection, missing = false) {
  const { taskId, tenantId, receipt, queryReceipt, evidence } = event;
  const config = receipt.context.metric === 'valid-config-change.v1';
  const occurrence = inspection ? (config ? 'inspect-config-v1' : 'inspect-byte-change-v1')
    : (config ? 'verify-valid-config-v1' : 'verify-window-v1');
  const id = operationKey(event, occurrence);
  const ids = inspection ? evidence.queryAttemptIds : event.attemptIds;
  if ((inspection ? evidence.queryOperationId : event.operationId) !== id
    || !Array.isArray(ids) || ids.length !== 1 || !text(ids[0])) return false;
  if (operations === undefined) return true;
  if (operations?.version !== 1 || !Array.isArray(operations.records)) return false;
  const matches = operations.records.filter(record => record?.id === id);
  const record = matches[0], attempt = record?.attempts?.[0];
  const tool = inspection ? 'file_change_inspection' : 'file_change_manifest';
  const decisionId = inspection ? queryReceipt.id : receipt.id;
  const scope = inspection ? evidence.raw.query.observation.scope : receipt.chosenModel;
  const binding = hash(JSON.stringify([tool, { decisionId, scope, taskId }]));
  const latest = inspection ? evidence.raw.query.observation.at : evidence.raw.observation.at;
  if (matches.length !== 1 || !equal(record.identity, { tenantId, instanceId: taskId, occurrence })
    || record.binding !== binding || typeof record.cancelRequested !== 'boolean'
    || !Array.isArray(record.attempts) || record.attempts.length !== 1 || attempt?.id !== ids[0]
    || operations.records.some(other => other !== record && Array.isArray(other?.attempts)
      && other.attempts.some(entry => entry?.id === attempt.id))
    || !validTime(attempt.startedAt) || attempt.startedAt < receipt.context.windowEnd + (inspection ? 0 : evidence.raw.task.dispatchDelayMs ?? 0)
    || attempt.startedAt < (inspection ? queryReceipt.at : receipt.at)
    || attempt.startedAt > Math.min(latest, evidence.deadlineAt) || !validTime(attempt.updatedAt)
    || attempt.updatedAt < attempt.startedAt || attempt.updatedAt > (inspection ? receipt.at : latest)
    || !text(attempt.evidence) || attempt.receiptId !== undefined && !text(attempt.receiptId)
    || reportedState.has(attempt.evidence) && reportedState.get(attempt.evidence) !== attempt.state
    || !['outcome-unknown', 'tool-completed', 'effect-confirmed'].includes(attempt.state)) return false;
  // Only the operation can be verified. A crash may leave the single attempt
  // uncertain even after the host has reconciled the durable result.
  const proof = record.reconciled;
  if (proof !== undefined && (!['effect-confirmed', 'goal-verified'].includes(proof?.state)
    || proof.receiptId !== decisionId || !text(proof.evidence) || !validTime(proof.at)
    || proof.at < latest || proof.at < attempt.updatedAt || inspection && proof.at > receipt.at)) return false;
  if (record.state !== (proof?.state ?? attempt.state)) return false;
  if (inspection) return proof?.state === 'effect-confirmed';
  return missing ? record.state !== 'goal-verified' : record.state !== 'outcome-unknown';
}

function checkInformation(event, operations, config) {
  const { originalReceipt: prior, receipt: action, queryReceipt: q, evidence } = event;
  const { raw } = evidence, ctx = action.context, read = raw.query?.observation;
  if (ctx.informationPolicy !== undefined) {
    const prefix = config ? 'file-information.v1/' : 'file-byte-change-information.v1/';
    if (!text(prior?.id) || !text(q?.id) || new Set([action.id, prior.id, q.id]).size !== 3
      || prior.nodeId !== event.taskId || q.nodeId !== event.taskId || prior.policyVersion !== action.policyVersion
      || prior.taskType !== action.taskType || !action.candidates.includes(prior.chosenModel)
      || q.taskType !== 'file-information-choice' || !text(q.policyVersion)
      || !['value', 'always', 'none', 'randomized'].includes(ctx.informationPolicy)
      || q.policyVersion.split('/').slice(0, 2).join('/') !== prefix + ctx.informationPolicy
      || !Array.isArray(q.candidates) || !q.candidates.includes(q.chosenModel) || !q.candidates.includes('none')
      || new Set(q.candidates).size !== q.candidates.length
      || q.candidates.some(key => key !== 'none' && !action.candidates.some(scope => key === 'inspect:' + scope))
      || !equal(q.context?.priorPredictions, prior.predictions)
      || q.chosenModel === 'none' && !equal(action.predictions, prior.predictions)
      || !equal(q.context?.informationAllowance, ctx.informationAllowance)
      || !equal(q.budget, action.budget) || !equal(prior.budget, action.budget)
      || !equal(prior.candidates, action.candidates) || !equal(q.context?.resourceBudget, ctx.resourceBudget)
      || !['metric', 'predictionTarget', 'mode', 'phase', 'windowStart', 'windowEnd', 'deadlineAt', 'dispatchDelayMs', 'informationPolicy',
        'actionEntropy', 'informationEntropy', 'informationAllowance', 'informationAccess', 'signalTrial', 'signalAllocation',
        'rawPredictions', 'conditionalPredictions', 'windowForecast', 'parameterAt',
        'baselineDigests', 'resourceBudget', 'policyDefinitionHash']
        .every(key => equal(prior.context?.[key], ctx[key]))
      || ctx.priorDecisionId !== prior.id || ctx.informationDecisionId !== q.id || q.context?.parentDecisionId !== prior.id
      || q.context.quotedCost !== 0.4 || q.context.unit !== 'work-credit'
      || !validTime(prior.at) || !validTime(q.at) || prior.at > q.at || q.at > ctx.windowStart
      || action.at < ctx.windowEnd || action.at > ctx.deadlineAt) return false;
  } else if (q !== undefined || prior !== undefined || action.at > ctx.windowStart
    || ctx.priorDecisionId !== undefined || ctx.informationDecisionId !== undefined) return false;

  if (!q || q.chosenModel === 'none') {
    const key = operationKey(event, config ? 'inspect-config-v1' : 'inspect-byte-change-v1');
    return raw.query === undefined && evidence.queryOperationId === undefined && evidence.queryAttemptIds === undefined
      && evidence.queryAttemptCount === undefined && evidence.queryState === undefined && ctx.observedRevision == null
      && !operations?.records?.some(record => record?.id === key);
  }
  const bytes = fileBytes(read?.bytes);
  if (!bytes || read.taskId !== event.taskId || read.decisionId !== q.id || raw.query.decisionId !== q.id
    || read.operationId !== evidence.queryOperationId || raw.query.operationId !== evidence.queryOperationId
    || read.version !== (config ? 'file-inspection.v1' : 'file-byte-change-inspection.v1')
    || !action.candidates.includes(read.scope) || q.chosenModel !== 'inspect:' + read.scope
    || !validTime(read.at) || read.at < ctx.windowEnd || read.at > action.at
    || read.digest !== hash(bytes) || read.qualifies !== (read.bytes !== raw.baseline[read.scope] && (!config || validConfig(bytes)))
    || (ctx.acquisitionRule === signalRule
      ? !validSignalRead(event) : action.predictions?.[read.scope] !== Number(read.qualifies))
    || !equal(ctx.observedRevision, { scope: read.scope, digest: read.digest, at: read.at, qualifies: read.qualifies })
    || evidence.queryAttemptCount !== 1 || evidence.queryState !== 'effect-confirmed'
    || !checkAttempt(event, operations, true) || event.attemptIds.includes(evidence.queryAttemptIds[0])) return false;
  // The inspected revision can be superseded before settlement. Only the
  // independently observed final revision determines the business outcome.
  return true;
}

function checkCosts(event, goal, inspections, extraReads) {
  const { task } = event.evidence.raw;
  const costs = {
    reasoning: 0.2, waiting: (task.windowEnd - task.windowStart
      + Math.min(task.dispatchDelayMs ?? 0, event.evidence.raw.observation.at - task.windowEnd)) * 0.0001, action: event.attemptIds.length,
    verification: 0.4 * (1 + extraReads), failure: goal === 0 ? 0.5 : 0, information: 0.4 * inspections,
  };
  costs.total = Object.values(costs).reduce((sum, x) => sum + x, 0);
  if (costs.total > event.receipt.context.resourceBudget.total + 1e-12) return reject('execution-over-budget');
  const reported = event.evidence.verdict?.costs;
  for (const [key, value] of Object.entries(costs)) {
    if (key === 'information' && !event.queryReceipt && reported?.information === undefined) continue;
    if (!Number.isFinite(reported?.[key])) return reject('unknown-costs');
    if (Math.abs(reported[key] - value) > 1e-12) return reject('cost-mismatch');
  }
  return { ok: true, costs };
}

/** Return a binary goal only for an attributable execution with an observed
 * result. A present malformed manifest and a late verification are measured
 * failures. A missing manifest supplies no business label. */
export function inspectTrajectoryOutcome(event, operations) {
  const action = event?.receipt, context = action?.context, evidence = event?.evidence;
  const raw = evidence?.raw, task = raw?.task, observed = raw?.observation;
  if (!observed || !task || !context) return reject('missing-trajectory-evidence');
  const delay = task.dispatchDelayMs ?? 0;
  if (context.dispatchDelayMs !== task.dispatchDelayMs || !validTime(delay) || delay > task.deadlineAt - task.windowEnd
    || (context.acquisitionRule === signalRule && !delay)
    || (task.dispatchDelayMs !== undefined && (!delay || action.at >= task.windowEnd + delay))
    || (event.attemptIds?.length && observed.at < task.windowEnd + delay)) return reject('unbound-dispatch-delay');
  const config = context.metric === 'valid-config-change.v1';
  if (!config && context.metric !== 'file-change.v1') return reject('unknown-file-goal');
  if (event.version !== 'file-trajectory-event.v1' || event.stage !== 'settlement'
    || !text(event.tenantId) || !text(event.taskId) || !/^[a-zA-Z0-9._-]{1,96}$/.test(event.taskId)
    || !text(action.id) || !text(action.policyVersion)
    || event.operationId !== operationKey(event, config ? 'verify-valid-config-v1' : 'verify-window-v1')
    || event.eventId !== 'file-event.' + hash(JSON.stringify([event.tenantId, event.taskId, event.operationId])).slice(0, 32)
    || action.nodeId !== event.taskId || action.taskType !== 'verified-file-change'
    || action.id !== event.decisionId || action.policyVersion !== event.policyVersion
    || !['train', 'eval'].includes(task.phase) || !['phase','windowStart','windowEnd','deadlineAt'].every(k => context[k] === task[k])
    || task.deadlineAt !== evidence.deadlineAt || ![task.windowStart, task.windowEnd, task.deadlineAt, action.at, observed.at].every(validTime)
    || task.windowEnd - task.windowStart !== 1000 || task.deadlineAt < task.windowEnd || task.deadlineAt - task.windowEnd > 1000
    || !equal(action.budget, { tokens: 0, cost: null, wallClockMs: task.deadlineAt - task.windowStart })
    || observed.at < task.windowEnd || observed.at < action.at) return reject('unbound-task-window');
  const scopes = action.candidates, chosen = action.chosenModel;
  if (!Array.isArray(scopes) || scopes.length < 2 || scopes.length > 16 || !scopes.includes(chosen)
    || new Set(scopes).size !== scopes.length || !scopes.every(name => text(name) && /^[a-z][a-z0-9_-]{0,31}$/.test(name))
    || ![raw.baseline, observed.files, context.baselineDigests].every(obj => obj && Object.keys(obj).length === scopes.length))
    return reject('invalid-file-inventory');
  for (const scope of scopes) {
    const baseline = fileBytes(raw.baseline[scope]);
    if (!baseline || hash(baseline) !== context.baselineDigests[scope] || !fileBytes(observed.files[scope]))
      return reject('invalid-file-bytes');
  }
  const missing = observed.artifact === null;
  if (!missing && (typeof observed.artifact !== 'string' || Buffer.byteLength(observed.artifact) > 65536))
    return reject('invalid-artifact-bytes');
  if (!rawDigestsMatch(evidence, scopes)) return reject('unbound-raw-evidence');
  if (operations !== undefined && (operations?.version !== 1 || !Array.isArray(operations.records)))
    return reject('unbound-action-attempt');
  // An omitted attempt or a changed status must not let a caller censor an
  // executed failure. A human assertion may coexist with any measured outcome.
  const record = operations?.records.find(entry => entry?.id === event.operationId);
  const budget = context.resourceBudget, extraReads = evidence.resultQueryDigests;
  const maxReads = budget?.resultQueries ?? 0, inspections = evidence.queryAttemptCount ?? 0;
  const observationOnly = context.purpose === 'observation-only';
  const target = config ? 'changed-schema-valid-file-with-bound-manifest-by-deadline' : 'changed-file-with-valid-manifest-by-deadline';
  if (!observationOnly && context.predictionTarget !== target) return reject('unbound-prediction-target');
  const allowance = context.informationAllowance;
  if (allowance !== undefined && (allowance?.version !== 'file-information-budget.v1'
    || ![allowance.limit, allowance.spent, allowance.remaining].every(validTime)
    || allowance.limit > 128 || allowance.limit - allowance.spent !== allowance.remaining))
    return reject('invalid-execution-budget');
  const informationAllowance = Number(Boolean(event.queryReceipt)
    && context.informationAccess !== 'unavailable' && (context.informationAllowance?.remaining ?? 1) > 0);
  if (budget?.unit !== 'work-credit' || budget.modelTokens !== 0 || budget.actionAttempts !== Number(!observationOnly)
    || budget.informationAttempts !== (event.queryReceipt ? informationAllowance : undefined)
    || ![0, 1].includes(inspections) || inspections > informationAllowance
    || !Number.isSafeInteger(maxReads) || maxReads < 0 || maxReads > 3 || !Array.isArray(extraReads)
    || budget.total !== (observationOnly ? 0.7 : 2.2) + delay * .0001 + 0.4 * informationAllowance + 0.4 * maxReads
    || extraReads.length > maxReads || extraReads.some(id => !text(id) || !/^[a-f0-9]{64}$/.test(id))
    || new Set(extraReads).size !== extraReads.length) return reject('invalid-execution-budget');
  if (Array.isArray(event.attemptIds) && event.attemptIds.length === 0) {
    if (record || !missing || extraReads.length || !['not-executed', 'manual-confirmed', 'outcome-unknown'].includes(event.outcome))
      return reject('unbound-action-attempt');
    // A prior read may have consumed resources even when dispatch was cancelled.
    // No final action receipt is required for a closed observation-only window.
    const key = operationKey(event, config ? 'inspect-config-v1' : 'inspect-byte-change-v1');
    const queries = operations?.records.filter(op => op?.id === key);
    if (queries && (queries.length !== inspections || inspections && (queries[0].attempts?.length !== 1
      || evidence.queryOperationId !== key || !equal(evidence.queryAttemptIds, [queries[0].attempts[0]?.id]))))
      return reject('unbound-information-attempt');
    const checked = checkCosts(event, null, inspections, 0);
    return checked.ok ? reject('not-executed') : checked;
  }
  if (observationOnly || !checkAttempt(event, operations, false, missing)) return reject('unbound-action-attempt');
  if (!checkInformation(event, operations, config)) return reject('unbound-information-attempt');

  let manifest;
  if (!missing) {
    try { manifest = JSON.parse(observed.artifact); } catch { /* a present malformed result fails the contract */ }
  }
  const bytes = fileBytes(observed.files[chosen]);
  const bound = manifest?.version === context.metric && manifest.taskId === event.taskId
    && manifest.decisionId === action.id && manifest.operationId === event.operationId
    && manifest.scope === chosen && manifest.digest === hash(bytes) && observed.at <= task.deadlineAt;
  const changed = scope => observed.files[scope] !== raw.baseline[scope];
  const goal = missing ? null : Number(bound && changed(chosen) && (!config || validConfig(bytes)));
  if (record?.state === 'goal-verified' && goal !== 1) return reject('unbound-verified-goal');
  const expected = missing ? ['result-missing', 'outcome-unknown'] : goal
    ? ['goal-verified'] : ['tool-completed', 'infrastructure-failure', 'capability-failure'];
  if (!expected.includes(event.outcome) && event.outcome !== 'manual-confirmed') return reject('unbound-outcome');
  const checked = checkCosts(event, goal, inspections, extraReads.length);
  if (!checked.ok) return checked;
  const { costs } = checked;
  if (missing) return reject('result-missing');
  let loss = 0;
  if (context.dispatchPolicy !== undefined) {
    if (!bound || config) return reject('unknown-opportunity-cost');
    if (!goal && scopes.some(changed)) loss = 2;
  }
  return { ok: true, goal, costs, net: 10 * goal - costs.total - loss };
}
