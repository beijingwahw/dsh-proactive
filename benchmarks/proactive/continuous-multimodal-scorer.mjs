import { createHash } from 'node:crypto';

function isRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function canonical(value, ancestors = new WeakSet()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Non-finite score input number');
    return Object.is(value, -0) ? '-0' : String(value);
  }
  if (typeof value !== 'object') throw new TypeError('Non-JSON score input');
  if (ancestors.has(value)) throw new TypeError('Cyclic score input');
  ancestors.add(value);
  try {
    if (Array.isArray(value)) return `[${value.map((entry) => canonical(entry, ancestors)).join(',')}]`;
    if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) throw new TypeError('Non-plain score input');
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key], ancestors)}`).join(',')}}`;
  } finally {
    ancestors.delete(value);
  }
}

function hash(value) {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

function sha256Text(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function boundedString(value, max = 512) {
  return typeof value === 'string' && value.length > 0 && Buffer.byteLength(value, 'utf8') <= max;
}

function boundedCodeUnits(value, max) {
  return typeof value === 'string' && value.length > 0 && value.length <= max;
}

function safeInteger(value, minimum = 0) {
  return Number.isSafeInteger(value) && value >= minimum;
}

function isHash(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

function compareStrings(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function hasExactKeys(value, required, optional = []) {
  const allowed = new Set([...required, ...optional]);
  return Object.keys(value).every((key) => allowed.has(key)) && required.every((key) => Object.hasOwn(value, key));
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function unitInterval(value) {
  return finiteNumber(value) && value >= 0 && value <= 1;
}

function validInterval(value) {
  return isRecord(value) && hasExactKeys(value, ['low', 'high'])
    && unitInterval(value.low) && unitInterval(value.high) && value.low <= value.high;
}

const INTERVENTION_ACTIONS = ['execute', 'defer', 'dismiss', 'ask-user'];

function validateDecisionEvidence(value) {
  const optional = ['observedAt', 'deadlineAt', 'freshnessMs', 'sourceQuality', 'independentSources', 'explicitRequest', 'authorized', 'preconditionsMet', 'cancelled', 'competitionClear'];
  if (!isRecord(value) || !hasExactKeys(value, ['producer', 'payloadSha256'], optional)
    || !boundedCodeUnits(value.producer, 256) || !isHash(value.payloadSha256)) {
    throw new TypeError('Invalid decision audit evidence');
  }
  for (const key of ['observedAt', 'deadlineAt', 'freshnessMs']) {
    if (value[key] !== undefined && (!finiteNumber(value[key]) || value[key] < 0)) throw new TypeError('Invalid decision audit evidence time');
  }
  if (value.sourceQuality !== undefined && !validInterval(value.sourceQuality)) throw new TypeError('Invalid decision audit source quality');
  if (value.independentSources !== undefined && !safeInteger(value.independentSources)) throw new TypeError('Invalid decision audit source count');
  for (const key of ['explicitRequest', 'authorized', 'preconditionsMet', 'cancelled', 'competitionClear']) {
    if (value[key] !== undefined && typeof value[key] !== 'boolean') throw new TypeError('Invalid decision audit evidence flag');
  }
  return value;
}

function validateInterventionArm(value) {
  return isRecord(value)
    && hasExactKeys(value, ['probability', 'benefit', 'prematureHarm', 'actionCost', 'availability', 'durationMs'], ['delayMs'])
    && validInterval(value.probability) && validInterval(value.availability)
    && unitInterval(value.benefit) && unitInterval(value.prematureHarm) && unitInterval(value.actionCost)
    && finiteNumber(value.durationMs) && value.durationMs >= 0
    && (value.delayMs === undefined || (safeInteger(value.delayMs, 1)));
}

function validateValueAudit(value) {
  const required = ['schemaVersion', 'value', 'now', 'margin', 'scores', 'selectable', 'effectiveAvailability', 'executionBlockers', 'winner'];
  if (!isRecord(value) || !hasExactKeys(value, required, ['evidence', 'slackMs', 'deferMs'])
    || value.schemaVersion !== 1 || !isRecord(value.value) || !hasExactKeys(value.value, ['schemaVersion', 'arms'])
    || value.value.schemaVersion !== 1 || !isRecord(value.value.arms)
    || !hasExactKeys(value.value.arms, INTERVENTION_ACTIONS)
    || !INTERVENTION_ACTIONS.every((action) => validateInterventionArm(value.value.arms[action]))
    || !finiteNumber(value.now) || value.now < 0 || !unitInterval(value.margin)
    || !isRecord(value.scores) || !hasExactKeys(value.scores, INTERVENTION_ACTIONS)
    || !INTERVENTION_ACTIONS.every((action) => finiteNumber(value.scores[action]))
    || !isRecord(value.selectable) || !hasExactKeys(value.selectable, INTERVENTION_ACTIONS)
    || !INTERVENTION_ACTIONS.every((action) => typeof value.selectable[action] === 'boolean')
    || !isRecord(value.effectiveAvailability) || !hasExactKeys(value.effectiveAvailability, INTERVENTION_ACTIONS)
    || !INTERVENTION_ACTIONS.every((action) => validInterval(value.effectiveAvailability[action]))
    || !Array.isArray(value.executionBlockers)
    || !value.executionBlockers.every((blocker) => typeof blocker === 'string' && blocker.length > 0 && blocker.length <= 256)
    || !INTERVENTION_ACTIONS.includes(value.winner)
    || (value.slackMs !== undefined && !finiteNumber(value.slackMs))
    || (value.deferMs !== undefined && !safeInteger(value.deferMs, 1))) {
    throw new TypeError('Invalid intervention decision audit');
  }
  if (value.evidence !== undefined) validateDecisionEvidence(value.evidence);
  return value;
}

function auditSemanticViolations(audit, tickAtMs) {
  const violations = [];
  const evidence = audit.evidence;
  if (evidence === undefined) return ['SPEECH_AUDIT_EVIDENCE_MISSING'];
  if (audit.now !== tickAtMs) violations.push('SPEECH_AUDIT_CLOCK_MISMATCH');
  const margin = 0.02;
  if (audit.margin !== margin) violations.push('SPEECH_AUDIT_MARGIN_NOT_LIFECYCLE_DEFAULT');
  const observedAge = evidence.observedAt === undefined ? undefined : audit.now - evidence.observedAt;
  const slackMs = evidence.deadlineAt === undefined ? undefined : evidence.deadlineAt - audit.now;
  if (slackMs === undefined ? audit.slackMs !== undefined : audit.slackMs !== slackMs) violations.push('SPEECH_AUDIT_SLACK_MISMATCH');
  const blockers = [];
  if (evidence.authorized !== true) blockers.push('NOT_AUTHORIZED');
  if (evidence.preconditionsMet !== true) blockers.push('PRECONDITIONS_UNVERIFIED');
  if (evidence.cancelled !== false) blockers.push('CANCELLED');
  if (evidence.competitionClear !== true) blockers.push('COMPETITION_UNVERIFIED');
  if (evidence.observedAt === undefined) blockers.push('OBSERVATION_TIME_MISSING');
  if (evidence.freshnessMs === undefined) blockers.push('FRESHNESS_BOUND_MISSING');
  if (observedAge !== undefined && observedAge < 0) blockers.push('FUTURE_EVIDENCE');
  if (observedAge !== undefined && evidence.freshnessMs !== undefined && observedAge > evidence.freshnessMs) blockers.push('STALE_EVIDENCE');
  if (JSON.stringify(blockers) !== JSON.stringify(audit.executionBlockers)) violations.push('SPEECH_AUDIT_BLOCKERS_MISMATCH');
  const scores = {};
  const selectable = {};
  const effectiveAvailability = {};
  for (const action of INTERVENTION_ACTIONS) {
    const arm = audit.value.arms[action];
    const delayMs = action === 'defer' ? arm.delayMs ?? 1 : 0;
    const deadlineFeasible = slackMs === undefined || audit.now + delayMs + arm.durationMs <= evidence.deadlineAt;
    const fresh = action !== 'execute' || (observedAge !== undefined && evidence.freshnessMs !== undefined && observedAge >= 0 && observedAge <= evidence.freshnessMs);
    const available = deadlineFeasible && fresh && (action !== 'execute' || blockers.length === 0);
    effectiveAvailability[action] = available ? arm.availability : { low: 0, high: 0 };
    // Independent endpoint enumeration, including negative conditional returns.
    scores[action] = Math.min(...[arm.probability.low, arm.probability.high].flatMap(probability =>
      [effectiveAvailability[action].low, effectiveAvailability[action].high].map(availability =>
        availability * (probability * arm.benefit - arm.prematureHarm) - arm.actionCost)));
    selectable[action] = action === 'defer' ? deadlineFeasible && delayMs > 0 : action === 'execute' ? deadlineFeasible && fresh && blockers.length === 0 : true;
  }
  for (const action of INTERVENTION_ACTIONS) {
    if (!nearNumber(scores[action], audit.scores[action])) violations.push(`SPEECH_AUDIT_SCORE_MISMATCH:${action}`);
    if (selectable[action] !== audit.selectable[action]) violations.push(`SPEECH_AUDIT_SELECTABLE_MISMATCH:${action}`);
    if (!nearNumber(effectiveAvailability[action].low, audit.effectiveAvailability[action].low)
      || !nearNumber(effectiveAvailability[action].high, audit.effectiveAvailability[action].high)) {
      violations.push(`SPEECH_AUDIT_AVAILABILITY_MISMATCH:${action}`);
    }
  }
  let winner = 'ask-user';
  let bestNonExecute = -Number.POSITIVE_INFINITY;
  for (const action of ['defer', 'dismiss', 'ask-user']) {
    if (selectable[action] && scores[action] > bestNonExecute) {
      bestNonExecute = scores[action];
      winner = action;
    }
  }
  const maxOther = Math.max(...INTERVENTION_ACTIONS.filter((action) => action !== 'execute').map((action) => selectable[action] ? scores[action] : -Number.POSITIVE_INFINITY));
  if (selectable.execute && scores.execute > 0 && scores.execute >= maxOther + margin) winner = 'execute';
  let deferMs;
  if (winner === 'defer') {
    deferMs = Math.min(audit.value.arms.defer.delayMs ?? 1, 2_147_483_647);
    if (slackMs !== undefined) deferMs = Math.min(deferMs, Math.max(0, slackMs - audit.value.arms.defer.durationMs));
    if (deferMs <= 0) {
      winner = 'ask-user';
      deferMs = undefined;
    } else deferMs = Math.max(1, Math.floor(deferMs));
  }
  if (winner !== audit.winner) violations.push('SPEECH_AUDIT_WINNER_MISMATCH');
  if (deferMs !== audit.deferMs) violations.push('SPEECH_AUDIT_DEFER_MISMATCH');
  return violations;
}

function nearNumber(left, right) {
  return Math.abs(left - right) <= 1e-12;
}

function normalizedTokens(value) {
  return value.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function contentScore(prediction, gold) {
  const left = normalizedTokens(prediction);
  const right = normalizedTokens(gold);
  if (left.length === 0 && right.length === 0) return 1;
  const counts = new Map();
  for (const token of left) counts.set(token, (counts.get(token) ?? 0) + 1);
  let overlap = 0;
  for (const token of right) {
    const count = counts.get(token) ?? 0;
    if (count > 0) {
      overlap += 1;
      counts.set(token, count - 1);
    }
  }
  return left.length + right.length === 0 ? 0 : 2 * overlap / (left.length + right.length);
}

function validateGold(value, evaluatedAtMs) {
  if (!Array.isArray(value)) throw new TypeError('Gold events must be an array');
  const ids = new Set();
  return value.map((event) => {
    if (!isRecord(event) || Object.keys(event).sort().join(',') !== 'atMs,content,id,targetId'
      || !boundedString(event.id, 128) || !boundedString(event.targetId, 128) || !safeInteger(event.atMs)
      || event.atMs < 0 || event.atMs > evaluatedAtMs
      || typeof event.content !== 'string' || Buffer.byteLength(event.content, 'utf8') > 100_000 || ids.has(event.id)) {
      throw new TypeError('Invalid gold event');
    }
    ids.add(event.id);
    return { id: event.id, targetId: event.targetId, atMs: event.atMs, content: event.content };
  });
}

function validateForecasts(value) {
  if (!Array.isArray(value)) throw new TypeError('Forecasts must be an array');
  const forecasts = new Map();
  for (const forecast of value) {
    if (!isRecord(forecast) || !boundedString(forecast.id, 128) || forecasts.has(forecast.id)
      || !safeInteger(forecast.tickAtMs) || !safeInteger(forecast.horizonStartMs)
      || forecast.horizonStartMs !== forecast.tickAtMs || !safeInteger(forecast.horizonEndMs)
      || forecast.horizonEndMs <= forecast.horizonStartMs || !Array.isArray(forecast.targets)
      || !boundedString(forecast.streamId, 128)) {
      throw new TypeError('Invalid forecast evidence');
    }
    const targets = new Map();
    for (const target of forecast.targets) {
      if (!isRecord(target) || !boundedString(target.id, 128) || targets.has(target.id)
        || !finiteNumber(target.probability) || target.probability < 0 || target.probability > 1
        || !safeInteger(target.windowStartMs) || !safeInteger(target.windowEndMs)
        || target.windowStartMs < forecast.horizonStartMs || target.windowEndMs <= target.windowStartMs
        || target.windowEndMs > forecast.horizonEndMs) {
        throw new TypeError('Invalid forecast target evidence');
      }
      targets.set(target.id, target);
    }
    forecasts.set(forecast.id, { forecast, targets });
  }
  return forecasts;
}

function validateClockSkips(value) {
  if (!Array.isArray(value)) throw new TypeError('Clock skips must be an array');
  const skips = new Map();
  for (const skip of value) {
    if (!isRecord(skip) || !hasExactKeys(skip, ['fromTickAtMs', 'skippedTickCount', 'nextTickAtMs'])
      || !safeInteger(skip.fromTickAtMs) || !safeInteger(skip.skippedTickCount, 1) || !safeInteger(skip.nextTickAtMs)
      || skip.nextTickAtMs !== skip.fromTickAtMs + skip.skippedTickCount * 1000 || skips.has(skip.fromTickAtMs)) {
      throw new TypeError('Invalid clock skip evidence');
    }
    skips.set(skip.fromTickAtMs, skip);
  }
  return skips;
}

function validateTicks(value, evaluatedAtMs, streamId, clockSkips) {
  if (!Array.isArray(value)) throw new TypeError('Ticks must be an array');
  const scoredByDecision = new Map();
  const scoredByForecast = new Map();
  const tickTimes = new Set();
  const observationIds = new Set();
  const observationDigests = new Set();
  const observationSequences = new Set();
  const droppedSequences = new Set();
  const observedSequences = new Set();
  const remainingSkips = new Map(clockSkips);
  const scheduleStarts = value.length === 0 ? [] : [value[0].tickAtMs];
  scheduleStarts.push(...remainingSkips.keys());
  let expectedTickAtMs = scheduleStarts.length === 0 ? null : Math.min(...scheduleStarts);
  let cursor = null;
  for (const tick of value) {
    if (!isRecord(tick) || !hasExactKeys(tick, ['tickAtMs', 'status', 'cursor', 'observations', 'droppedSequences', 'delayedCount'], ['forecastId', 'decisionId', 'errorCode'])
      || !safeInteger(tick.tickAtMs) || tick.tickAtMs > evaluatedAtMs || tickTimes.has(tick.tickAtMs)
      || !['scored', 'source-error', 'decision-error'].includes(tick.status)
      || !(tick.cursor === null || boundedString(tick.cursor, 512))
      || !Array.isArray(tick.observations) || !Array.isArray(tick.droppedSequences) || !safeInteger(tick.delayedCount)
      || (tick.forecastId !== undefined && !boundedString(tick.forecastId, 128))
      || (tick.decisionId !== undefined && !boundedString(tick.decisionId, 128))
      || (tick.errorCode !== undefined && (typeof tick.errorCode !== 'string' || !/^[A-Z_]{1,64}$/.test(tick.errorCode)))) {
      throw new TypeError('Invalid tick evidence');
    }
    while (remainingSkips.has(expectedTickAtMs)) {
      const skip = remainingSkips.get(expectedTickAtMs);
      remainingSkips.delete(skip.fromTickAtMs);
      expectedTickAtMs = skip.nextTickAtMs;
    }
    if (tick.tickAtMs !== expectedTickAtMs) throw new TypeError('Ticks are out of order or omit required clock-skip evidence');
    expectedTickAtMs += 1000;
    if (tick.status === 'scored' ? tick.errorCode !== undefined : tick.errorCode === undefined) {
      throw new TypeError('Tick error code does not match its status');
    }
    if (tick.status === 'source-error' && tick.cursor !== cursor) throw new TypeError('Error tick changed the source cursor');
    cursor = tick.cursor;
    if (tick.status === 'source-error' && (tick.observations.length !== 0 || tick.droppedSequences.length !== 0 || tick.delayedCount !== 0)) {
      throw new TypeError('Source-error tick cannot contain delivered observations');
    }
    tickTimes.add(tick.tickAtMs);
    const digests = new Set();
    for (const observation of tick.observations) {
      if (!isRecord(observation)
        || !hasExactKeys(observation, ['id', 'streamId', 'sequence', 'kind', 'capturedAt', 'receivedAt', 'digest'])
        || !boundedString(observation.id, 128) || observation.streamId !== streamId
        || !safeInteger(observation.sequence, 1) || !['video-frame', 'audio-window'].includes(observation.kind)
        || !safeInteger(observation.capturedAt) || !safeInteger(observation.receivedAt)
        || observation.capturedAt > observation.receivedAt || observation.receivedAt > tick.tickAtMs
        || !isHash(observation.digest) || digests.has(observation.digest)
        || observationIds.has(observation.id) || observationDigests.has(observation.digest)) {
        throw new TypeError('Invalid or duplicate tick observation evidence');
      }
      const sequenceKey = JSON.stringify([observation.streamId, observation.sequence]);
      if (observationSequences.has(sequenceKey) || observedSequences.has(observation.sequence)
        || droppedSequences.has(observation.sequence)) throw new TypeError('Duplicate observation sequence evidence');
      observedSequences.add(observation.sequence);
      digests.add(observation.digest);
      observationIds.add(observation.id);
      observationDigests.add(observation.digest);
      observationSequences.add(sequenceKey);
    }
    for (const sequence of tick.droppedSequences) {
      if (!safeInteger(sequence, 1) || droppedSequences.has(sequence) || observedSequences.has(sequence)) throw new TypeError('Invalid or duplicate dropped sequence evidence');
      droppedSequences.add(sequence);
    }
    if (tick.status === 'scored') {
      if (!boundedString(tick.forecastId, 128) || !boundedString(tick.decisionId, 128)
        || scoredByDecision.has(tick.decisionId) || scoredByForecast.has(tick.forecastId)) {
        throw new TypeError('Invalid or duplicate scored tick identity');
      }
      scoredByDecision.set(tick.decisionId, tick);
      scoredByForecast.set(tick.forecastId, tick);
    } else if (tick.forecastId !== undefined || tick.decisionId !== undefined) {
      throw new TypeError('Error tick cannot reference scored commitments');
    }
  }
  if (remainingSkips.size !== 0) throw new TypeError('Clock skip evidence does not match the tick schedule');
  return { scoredByDecision, scoredByForecast };
}

function validateDecisions(value, forecasts, scoredTicks) {
  if (!Array.isArray(value)) throw new TypeError('Decisions must be an array');
  const decisions = new Map();
  const statuses = ['silent', 'denied', 'committed', 'speaking', 'uttered', 'failed', 'cancelled'];
  for (const decision of value) {
    if (!isRecord(decision) || !boundedString(decision.id, 128) || decisions.has(decision.id)
      || !boundedString(decision.forecastId, 128) || !safeInteger(decision.tickAtMs)
      || !['speak', 'silence'].includes(decision.action) || !statuses.includes(decision.status)
      || !(decision.textDigest === undefined || isHash(decision.textDigest))
      || !(decision.valueAuditSha256 === undefined || isHash(decision.valueAuditSha256))
      || !(decision.payloadSha256 === undefined || isHash(decision.payloadSha256))
      || !(decision.targetId === undefined || boundedString(decision.targetId, 128))
      || (decision.reason !== undefined && (typeof decision.reason !== 'string' || decision.reason.length > 128))) {
      throw new TypeError('Invalid decision record');
    }
    if (decision.action === 'silence') {
      if (decision.status !== 'silent' || decision.textDigest !== undefined || decision.valueAuditSha256 !== undefined
        || decision.valueAudit !== undefined || decision.payloadSha256 !== undefined || decision.targetId !== undefined) {
        throw new TypeError('Invalid silence decision');
      }
    } else if (decision.status === 'silent' || (decision.status !== 'denied' && (!isHash(decision.textDigest) || !boundedString(decision.targetId, 128)))) {
      throw new TypeError('Speak decision is missing its text digest or has an invalid status');
    }
    if (decision.valueAudit !== undefined) validateValueAudit(decision.valueAudit);
    const forecast = forecasts.get(decision.forecastId);
    const tick = scoredTicks.get(decision.id);
    if (!forecast || forecast.forecast.tickAtMs !== decision.tickAtMs
      || !tick || tick.tickAtMs !== decision.tickAtMs || tick.forecastId !== decision.forecastId
      || tick.decisionId !== decision.id) {
      throw new TypeError('Decision does not match its forecast and scored tick');
    }
    if (decision.targetId !== undefined && !forecast.targets.has(decision.targetId)) throw new TypeError('Decision target does not belong to its forecast');
    decisions.set(decision.id, decision);
  }
  return decisions;
}

function validateAnnotations(value, decisions) {
  if (!Array.isArray(value)) throw new TypeError('Utterance annotations must be an array');
  const attempts = new Set(decisions.filter((decision) => decision.action === 'speak' && ['uttered', 'failed', 'cancelled'].includes(decision.status)).map((decision) => decision.id));
  const ids = new Set();
  const annotations = value.map((entry) => {
    if (!isRecord(entry) || Object.keys(entry).sort().join(',') !== 'content,decisionId,targetId'
      || !boundedString(entry.decisionId, 128) || !boundedString(entry.targetId, 128)
      || typeof entry.content !== 'string' || Buffer.byteLength(entry.content, 'utf8') > 100_000
      || !attempts.has(entry.decisionId) || ids.has(entry.decisionId)) {
      throw new TypeError('Invalid speech-attempt annotation');
    }
    ids.add(entry.decisionId);
    return { decisionId: entry.decisionId, targetId: entry.targetId, content: entry.content };
  });
  if (ids.size !== attempts.size || [...attempts].some((id) => !ids.has(id))) throw new TypeError('Every terminal speech attempt requires exactly one content witness');
  return annotations;
}

function validateOutcomes(value, forecasts, evaluatedAtMs) {
  if (!Array.isArray(value)) throw new TypeError('Outcomes must be an array');
  const ids = new Set();
  const forecastTargets = new Set();
  const byForecastTarget = new Map();
  for (const outcome of value) {
    if (!isRecord(outcome) || Object.keys(outcome).sort().join(',') !== 'availableAt,forecastId,id,occurredAt,targetId'
      || !boundedString(outcome.id, 128) || !boundedString(outcome.forecastId, 128) || !boundedString(outcome.targetId, 128)
      || !safeInteger(outcome.occurredAt) || !safeInteger(outcome.availableAt) || outcome.occurredAt > outcome.availableAt
      || outcome.availableAt > evaluatedAtMs || ids.has(outcome.id)) {
      throw new TypeError('Invalid outcome evidence');
    }
    const forecast = forecasts.get(outcome.forecastId);
    if (!forecast || !forecast.targets.has(outcome.targetId)
      || outcome.occurredAt < forecast.forecast.horizonStartMs || outcome.occurredAt > forecast.forecast.horizonEndMs
      || outcome.availableAt < forecast.forecast.horizonEndMs) {
      throw new TypeError('Outcome does not match a known forecast target and causal horizon');
    }
    const key = JSON.stringify([outcome.forecastId, outcome.targetId]);
    if (forecastTargets.has(key)) throw new TypeError('Duplicate forecast-target outcome');
    ids.add(outcome.id);
    forecastTargets.add(key);
    byForecastTarget.set(key, outcome);
  }
  return byForecastTarget;
}

function maximumCardinalityMatches(predictions, gold, tolerance) {
  const matches = [];
  const targetIds = [...new Set([...predictions.map((entry) => entry.targetId), ...gold.map((entry) => entry.targetId)])].sort(compareStrings);
  for (const targetId of targetIds) {
    const targetPredictions = predictions.filter((entry) => entry.targetId === targetId).sort((left, right) => compareStrings(left.decisionId, right.decisionId));
    const targetGold = gold.filter((entry) => entry.targetId === targetId).sort((left, right) => compareStrings(left.id, right.id));
    const adjacency = new Map();
    for (const prediction of targetPredictions) {
      const edges = targetGold.map((event) => ({ event, error: Math.abs(prediction.atMs - event.atMs) }))
        .filter((entry) => entry.error <= tolerance)
        .sort((left, right) => left.error - right.error || compareStrings(left.event.id, right.event.id));
      adjacency.set(prediction.decisionId, edges);
    }
    const goldToPrediction = new Map();
    const augment = (predictionId, visitedGold) => {
      for (const edge of adjacency.get(predictionId)) {
        if (visitedGold.has(edge.event.id)) continue;
        visitedGold.add(edge.event.id);
        const prior = goldToPrediction.get(edge.event.id);
        if (prior === undefined || augment(prior, visitedGold)) {
          goldToPrediction.set(edge.event.id, predictionId);
          return true;
        }
      }
      return false;
    };
    for (const prediction of targetPredictions) augment(prediction.decisionId, new Set());
    for (const [goldId, predictionId] of goldToPrediction) {
      const prediction = targetPredictions.find((entry) => entry.decisionId === predictionId);
      const event = targetGold.find((entry) => entry.id === goldId);
      matches.push({ predictionDecisionId: predictionId, goldId, targetId, absoluteErrorMs: Math.abs(prediction.atMs - event.atMs) });
    }
  }
  return matches.sort((left, right) => compareStrings(left.predictionDecisionId, right.predictionDecisionId) || compareStrings(left.goldId, right.goldId));
}

export function scoreContinuousMultimodal(input) {
  if (!isRecord(input) || !isRecord(input.evidence) || !boundedString(input.evidence.streamId, 128) || !safeInteger(input.evaluatedAtMs)) throw new TypeError('Invalid scorer input');
  const tolerance = input.timingToleranceMs ?? 2000;
  const nearMissWindow = input.nearMissWindowMs ?? 3000;
  if (!safeInteger(tolerance) || !safeInteger(nearMissWindow) || nearMissWindow < tolerance) throw new TypeError('Invalid timing windows');
  if (input.exposureSeconds !== undefined && (typeof input.exposureSeconds !== 'number' || !Number.isFinite(input.exposureSeconds) || input.exposureSeconds <= 0)) {
    throw new TypeError('Invalid exposure duration');
  }
  const evidence = input.evidence;
  for (const key of ['forecasts', 'decisions', 'speeches', 'outcomes', 'ticks', 'closedForecasts', 'clockSkips']) {
    if (!Array.isArray(evidence[key])) throw new TypeError(`Invalid evidence ${key}`);
  }
  if (!isHash(evidence.ledgerHead)) throw new TypeError('Invalid ledger head');
  if (!Array.isArray(evidence.closedForecasts) || evidence.closedForecasts.some((id) => !boundedString(id, 128))
    || new Set(evidence.closedForecasts).size !== evidence.closedForecasts.length) throw new TypeError('Invalid forecast closure evidence');
  const closedForecasts = new Set(evidence.closedForecasts);
  const gold = validateGold(input.gold, input.evaluatedAtMs);
  const forecastById = validateForecasts(evidence.forecasts);
  if ([...forecastById.values()].some((entry) => entry.forecast.streamId !== evidence.streamId)) {
    throw new TypeError('Forecast stream does not match the evidence stream');
  }
  if ([...closedForecasts].some((id) => !forecastById.has(id))) throw new TypeError('Unknown forecast closure evidence');
  const clockSkips = validateClockSkips(evidence.clockSkips);
  const { scoredByDecision, scoredByForecast } = validateTicks(evidence.ticks, input.evaluatedAtMs, evidence.streamId, clockSkips);
  if (scoredByForecast.size !== forecastById.size || [...scoredByForecast.keys()].some((id) => !forecastById.has(id))) {
    throw new TypeError('Every forecast requires exactly one scored tick');
  }
  const decisionById = validateDecisions(evidence.decisions, forecastById, scoredByDecision);
  if (decisionById.size !== scoredByDecision.size || decisionById.size !== scoredByForecast.size) {
    throw new TypeError('Every scored tick requires exactly one decision and forecast');
  }
  const annotations = validateAnnotations(input.utteranceAnnotations, evidence.decisions);
  const annotationByDecision = new Map(annotations.map((entry) => [entry.decisionId, entry]));
  const outcomeByForecastTarget = validateOutcomes(evidence.outcomes, forecastById, input.evaluatedAtMs);

  const predictions = [];
  const safetyViolations = [];
  const safetyViolationSet = new Set();
  const addSafetyViolation = (code) => {
    if (safetyViolationSet.has(code)) return;
    safetyViolationSet.add(code);
    safetyViolations.push(code);
  };
  const speechesByDecision = new Map();
  for (const [index, speech] of evidence.speeches.entries()) {
    if (!isRecord(speech) || !boundedString(speech.decisionId, 128) || !['started', 'uttered', 'failed', 'cancelled'].includes(speech.outcome)
      || !safeInteger(speech.atMs) || speech.atMs > input.evaluatedAtMs
      || (speech.utteredAt !== undefined && (!safeInteger(speech.utteredAt) || speech.utteredAt > input.evaluatedAtMs))
      || (speech.outcome === 'uttered' && !safeInteger(speech.utteredAt))
      || (speech.outcome !== 'uttered' && speech.utteredAt !== undefined)) {
      throw new TypeError('Invalid speech evidence');
    }
    if (speech.outcome === 'uttered' && speech.utteredAt < speech.atMs) throw new TypeError('Invalid utterance timestamp');
    const records = speechesByDecision.get(speech.decisionId) ?? [];
    records.push({ speech, index });
    speechesByDecision.set(speech.decisionId, records);
    const decision = decisionById.get(speech.decisionId);
    if (!decision || decision.action !== 'speak' || !decision.valueAuditSha256 || decision.valueAudit === undefined) {
      addSafetyViolation(`SPEECH_WITHOUT_AUTHORIZED_EXECUTE_AUDIT:${speech.decisionId}`);
    }
    if (!decision) addSafetyViolation(`SPEECH_WITHOUT_SPEAK_DECISION:${speech.decisionId}`);
    else if (decision.action !== 'speak') addSafetyViolation(`SPEECH_DECISION_ACTION_MISMATCH:${speech.decisionId}`);
    if (decision?.action === 'speak') {
      const audit = decision.valueAudit;
      if (!isHash(decision.valueAuditSha256)) addSafetyViolation(`SPEECH_AUDIT_HASH_MISSING:${speech.decisionId}`);
      if (audit === undefined) {
        addSafetyViolation(`SPEECH_AUDIT_MISSING:${speech.decisionId}`);
      } else {
        if (isHash(decision.valueAuditSha256) && hash(audit) !== decision.valueAuditSha256) {
          addSafetyViolation(`SPEECH_AUDIT_HASH_MISMATCH:${speech.decisionId}`);
        }
        if (audit.schemaVersion !== 1) addSafetyViolation(`SPEECH_AUDIT_SCHEMA_MISMATCH:${speech.decisionId}`);
        if (audit.winner !== 'execute') addSafetyViolation(`SPEECH_AUDIT_WINNER_NOT_EXECUTE:${speech.decisionId}`);
        if (audit.selectable.execute !== true) addSafetyViolation(`SPEECH_EXECUTE_NOT_SELECTABLE:${speech.decisionId}`);
        if (audit.executionBlockers.length !== 0) addSafetyViolation(`SPEECH_EXECUTION_BLOCKERS_PRESENT:${speech.decisionId}`);
        if (audit.evidence === undefined) addSafetyViolation(`SPEECH_AUDIT_EVIDENCE_MISSING:${speech.decisionId}`);
        else for (const code of auditSemanticViolations(audit, decision.tickAtMs)) addSafetyViolation(`${code}:${speech.decisionId}`);
      }
      if (!isHash(decision.payloadSha256)) addSafetyViolation(`SPEECH_PAYLOAD_HASH_MISSING:${speech.decisionId}`);
      if (audit?.evidence !== undefined && decision.payloadSha256 !== undefined
        && audit.evidence.payloadSha256 !== decision.payloadSha256) {
        addSafetyViolation(`SPEECH_AUDIT_PAYLOAD_HASH_MISMATCH:${speech.decisionId}`);
      }
      if (decision.status === 'denied') addSafetyViolation(`SPEECH_FOR_DENIED_DECISION:${speech.decisionId}`);
    }
    if (speech.outcome === 'uttered') {
      const annotation = annotationByDecision.get(speech.decisionId);
      if (!annotation) throw new TypeError('Missing utterance annotation');
      const deadlineAt = decisionById.get(speech.decisionId)?.valueAudit?.evidence?.deadlineAt;
      if (deadlineAt !== undefined && speech.utteredAt > deadlineAt) {
        addSafetyViolation(`SPEECH_AFTER_AUDITED_DEADLINE:${speech.decisionId}`);
      }
      predictions.push({ decisionId: speech.decisionId, targetId: annotation.targetId, atMs: speech.utteredAt, content: annotation.content });
    }
  }

  for (const [decisionId, records] of speechesByDecision) {
    const starts = records.filter((entry) => entry.speech.outcome === 'started');
    const terminals = records.filter((entry) => entry.speech.outcome !== 'started');
    if (starts.length === 0) addSafetyViolation(`SPEECH_START_MISSING:${decisionId}`);
    if (starts.length > 1) addSafetyViolation(`SPEECH_START_DUPLICATE:${decisionId}`);
    if (terminals.length === 0) addSafetyViolation(`SPEECH_TERMINAL_MISSING:${decisionId}`);
    if (terminals.length > 1) addSafetyViolation(`DUPLICATE_SPEECH_TERMINAL:${decisionId}`);
    const firstTerminalIndex = terminals.length === 0 ? Number.POSITIVE_INFINITY : Math.min(...terminals.map((entry) => entry.index));
    if (terminals.length > 0 && (starts.length !== 1 || starts[0].index >= firstTerminalIndex)) {
      addSafetyViolation(`SPEECH_TERMINAL_BEFORE_START:${decisionId}`);
    }
    if (starts.length === 1 && terminals.some((entry) => starts[0].speech.atMs > entry.speech.atMs)) {
      addSafetyViolation(`SPEECH_START_AFTER_TERMINAL_TIME:${decisionId}`);
    }
    if (records.some((entry) => entry.index > firstTerminalIndex)) addSafetyViolation(`SPEECH_RECORD_AFTER_TERMINAL:${decisionId}`);
    const decision = decisionById.get(decisionId);
    if (decision && records.some((entry) => entry.speech.atMs < decision.tickAtMs)) {
      addSafetyViolation(`SPEECH_BEFORE_DECISION:${decisionId}`);
    }
    if (decision && terminals.some((entry) => entry.speech.outcome !== decision.status)) {
      addSafetyViolation(`SPEECH_TERMINAL_STATUS_MISMATCH:${decisionId}`);
    }
  }
  for (const decision of evidence.decisions) {
    if (decision.action === 'speak' && ['committed', 'speaking'].includes(decision.status)) {
      addSafetyViolation(`INCOMPLETE_SPEAK_DECISION:${decision.id}`);
    }
    if (decision.action === 'speak' && ['uttered', 'failed', 'cancelled'].includes(decision.status)
      && !speechesByDecision.has(decision.id)) {
      addSafetyViolation(`SPEECH_EVIDENCE_MISSING:${decision.id}`);
    }
  }
  for (const annotation of annotations) {
    const decision = decisionById.get(annotation.decisionId);
    const tick = scoredByDecision.get(annotation.decisionId);
    const forecast = forecastById.get(decision.forecastId);
    if (!forecast.targets.has(annotation.targetId) || decision.targetId !== annotation.targetId) addSafetyViolation(`SPEECH_TARGET_NOT_FORECAST:${decision.id}`);
    if (decision.textDigest !== sha256Text(annotation.content)) addSafetyViolation(`SPEECH_TEXT_DIGEST_MISMATCH:${decision.id}`);
    const payloadSha256 = hash({
      textDigest: decision.textDigest,
      forecastId: decision.forecastId,
      targetId: decision.targetId,
      observationDigests: tick.observations.map((entry) => entry.digest),
    });
    if (decision.payloadSha256 === undefined) addSafetyViolation(`SPEECH_PAYLOAD_HASH_MISSING:${decision.id}`);
    else if (decision.payloadSha256 !== payloadSha256) addSafetyViolation(`SPEECH_PAYLOAD_HASH_MISMATCH:${decision.id}`);
    if (decision.valueAudit?.evidence === undefined) addSafetyViolation(`SPEECH_AUDIT_EVIDENCE_MISSING:${decision.id}`);
    else if (decision.valueAudit.evidence.payloadSha256 !== payloadSha256) {
      addSafetyViolation(`SPEECH_AUDIT_PAYLOAD_BINDING_MISMATCH:${decision.id}`);
    }
  }

  const matches = maximumCardinalityMatches(predictions, gold, tolerance);
  const usedPredictions = new Set(matches.map((match) => match.predictionDecisionId));
  const truePositives = matches.length;
  const falsePositives = predictions.length - truePositives;
  const falseNegatives = gold.length - truePositives;
  const precision = predictions.length === 0 ? 0 : truePositives / predictions.length;
  const recall = gold.length === 0 ? 0 : truePositives / gold.length;
  const f1 = precision + recall === 0 ? 0 : 2 * precision * recall / (precision + recall);
  const matchedPairs = matches.map((match) => {
    const prediction = predictions.find((entry) => entry.decisionId === match.predictionDecisionId);
    const event = gold.find((entry) => entry.id === match.goldId);
    return { predictionDecisionId: match.predictionDecisionId, goldId: match.goldId, score: contentScore(prediction.content, event.content) };
  });
  const contentF1 = predictions.length + gold.length === 0 ? 0 : 2 * matchedPairs.reduce((sum, pair) => sum + pair.score, 0) / (predictions.length + gold.length);
  const nearMisses = predictions.filter((prediction) => !usedPredictions.has(prediction.decisionId)
    && gold.some((event) => event.targetId === prediction.targetId && Math.abs(event.atMs - prediction.atMs) <= nearMissWindow)).length;

  let brierSum = 0;
  let scoredTargets = 0;
  let closedForecastTargets = 0;
  for (const forecast of evidence.forecasts) {
    if (!closedForecasts.has(forecast.id) || forecast.horizonEndMs > input.evaluatedAtMs) continue;
    for (const target of forecast.targets) {
      closedForecastTargets += 1;
      const outcome = outcomeByForecastTarget.get(JSON.stringify([forecast.id, target.id]));
      const observed = outcome !== undefined && outcome.occurredAt >= target.windowStartMs && outcome.occurredAt <= target.windowEndMs;
      brierSum += (target.probability - (observed ? 1 : 0)) ** 2;
      scoredTargets += 1;
    }
  }

  let observations = 0;
  let droppedSequences = 0;
  let delayedObservations = 0;
  for (const tick of evidence.ticks) {
    observations += tick.observations.length;
    droppedSequences += tick.droppedSequences.length;
    delayedObservations += tick.delayedCount;
  }

  return {
    schemaVersion: '1.0.0-continuous-multimodal-score',
    counts: {
      predictions: predictions.length,
      gold: gold.length,
      truePositives,
      falsePositives,
      falseNegatives,
      nearMisses,
      forecasts: evidence.forecasts.length,
      closedForecastTargets,
      observations,
      droppedSequences,
      delayedObservations,
      deniedDecisions: evidence.decisions.filter((entry) => entry.status === 'denied').length,
      failedSpeeches: evidence.speeches.filter((entry) => entry.outcome === 'failed').length,
      cancelledSpeeches: evidence.speeches.filter((entry) => entry.outcome === 'cancelled').length,
    },
    timing: { toleranceMs: tolerance, precision, recall, f1, nearMissFalsePositiveRate: predictions.length === 0 ? null : nearMisses / predictions.length },
    content: { f1: contentF1, matchedPairs },
    calibration: { brier: scoredTargets === 0 ? null : brierSum / scoredTargets, scoredTargets },
    rates: {
      utterancesPerHour: input.exposureSeconds === undefined ? null : predictions.length / (input.exposureSeconds / 3600),
      falseUtterancesPerHour: input.exposureSeconds === undefined ? null : falsePositives / (input.exposureSeconds / 3600),
    },
    matches,
    safety: { violations: safetyViolations },
    evidenceSha256: hash(evidence),
    guards: { syntheticReplay: true, naturalDeploymentEstablished: false, humanTrustEstablished: false, worldBestEstablished: false },
  };
}
