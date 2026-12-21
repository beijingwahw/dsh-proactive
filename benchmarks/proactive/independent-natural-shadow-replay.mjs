import crypto from 'node:crypto';

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
export const stableCanonical = (value) => Array.isArray(value)
  ? `[${value.map(stableCanonical).join(',')}]`
  : value !== null && typeof value === 'object'
    ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableCanonical(value[key])}`).join(',')}}`
    : JSON.stringify(value);

export function exposureAssignment({ studyId, assignmentSeed, siteId, workflowClass }) {
  const digest = crypto.createHash('sha256').update(stableCanonical({ studyId, assignmentSeed, siteId, workflowClass })).digest();
  return digest[0] % 2 === 0 ? 'PROACTIVE' : 'ON_DEMAND';
}

export function fitTrailingPowerCalibration(samples, rule = {}) {
  const windowSize = rule.windowSize ?? 256;
  const minimumSamples = rule.minimumSamples ?? 16;
  const gammaMin = rule.gammaMin ?? 0.25;
  const gammaMax = rule.gammaMax ?? 4;
  const iterations = rule.iterations ?? 24;
  const selected = samples.slice(-windowSize);
  if (selected.length < minimumSamples) return { gamma: 1, sampleCount: selected.length };
  const loss = (gamma) => selected.reduce((total, sample) => total + (sample.probability ** gamma - sample.outcome) ** 2, 0) / selected.length;
  const ratio = (Math.sqrt(5) - 1) / 2;
  let lower = gammaMin;
  let upper = gammaMax;
  let left = upper - ratio * (upper - lower);
  let right = lower + ratio * (upper - lower);
  let leftLoss = loss(left);
  let rightLoss = loss(right);
  for (let index = 0; index < iterations; index += 1) {
    if (leftLoss <= rightLoss) {
      upper = right; right = left; rightLoss = leftLoss;
      left = upper - ratio * (upper - lower); leftLoss = loss(left);
    } else {
      lower = left; left = right; leftLoss = rightLoss;
      right = lower + ratio * (upper - lower); rightLoss = loss(right);
    }
  }
  const candidates = [gammaMin, gammaMax, left, right, (lower + upper) / 2];
  candidates.sort((a, b) => loss(a) - loss(b) || Math.abs(a - 1) - Math.abs(b - 1));
  return { gamma: candidates[0], sampleCount: selected.length };
}

export const SYNTHETIC_REFERENCE_MODELS = Object.freeze({
  production: 'synthetic-history-frequency-reference-v1',
  rawBlend: 'synthetic-history-frequency-recent-blend-reference-v1',
  calibration: 'synthetic-history-only-trailing256-reference-v1',
  importsRecordedProductionModel: false,
});

function causallyAvailable(observation, atMs) {
  return observation.observedAtMs <= atMs && observation.availableAtMs <= atMs && observation.stableAtMs <= atMs;
}

export function replayForecasts({ checkpoints, observationLedger, universe, calibrationRule = {}, witnessedCheckpointIds = new Set() }) {
  if (!(witnessedCheckpointIds instanceof Set)) throw new Error('witnessedCheckpointIds must be a Set');
  const observations = [...observationLedger].sort((a, b) => a.observedAtMs - b.observedAtMs || a.eventReference.localeCompare(b.eventReference));
  const priorCalibration = [];
  const completedOutcomes = [];
  let completedOutcomeIndex = 0;
  const forecastByCheckpoint = new Map();
  for (const checkpoint of checkpoints) {
    // Availability and stability are separate causal barriers. A pointer keyed by
    // either one alone can permanently skip late-available but otherwise valid input.
    const available = observations.filter((observation) => causallyAvailable(observation, checkpoint.atMs));
    const firstByScope = new Map();
    const countByScope = new Map();
    const recentByScope = new Map();
    for (const observation of available) {
      if (observation.observedAtMs > checkpoint.atMs) continue;
      if (!firstByScope.has(observation.scope)) firstByScope.set(observation.scope, observation.observedAtMs);
      countByScope.set(observation.scope, (countByScope.get(observation.scope) ?? 0) + 1);
      if (observation.observedAtMs >= checkpoint.atMs - 3_600_000) recentByScope.set(observation.scope, (recentByScope.get(observation.scope) ?? 0) + 1);
    }
    const first = available.find((observation) => observation.observedAtMs <= checkpoint.atMs)?.observedAtMs ?? checkpoint.atMs;
    const exposureSeconds = Math.max((checkpoint.atMs - first) / 1000, 1);
    const globalRate = countByScope.size === 0 ? 0 : [...countByScope.values()].reduce((sum, count) => sum + count, 0) / exposureSeconds;
    const production = {};
    const rawBlend = {};
    for (const scope of universe) {
      const seen = firstByScope.has(scope);
      const scopeExposure = seen ? Math.max((checkpoint.atMs - firstByScope.get(scope)) / 1000, 1) : 1;
      const productionProbability = seen ? 1 - Math.exp(-((countByScope.get(scope) + 2 * globalRate) / (scopeExposure + 2)) * 0.12) : 0.01;
      const recentProbability = seen ? 1 - Math.exp(-((recentByScope.get(scope) ?? 0) / scopeExposure) * 0.12) : 0.01;
      production[scope] = productionProbability;
      rawBlend[scope] = Math.min(1, 0.6 * productionProbability + 0.4 * recentProbability);
    }
    completedOutcomes.sort((a, b) => a.availableAtMs - b.availableAtMs);
    while (completedOutcomeIndex < completedOutcomes.length && completedOutcomes[completedOutcomeIndex].availableAtMs < checkpoint.atMs) {
      priorCalibration.push(...completedOutcomes[completedOutcomeIndex].samples);
      completedOutcomeIndex += 1;
    }
    const calibration = fitTrailingPowerCalibration(priorCalibration, calibrationRule);
    const candidate = Object.fromEntries(universe.map((scope) => [scope, rawBlend[scope] ** calibration.gamma]));
    const rank = (probabilities) => Object.entries(probabilities).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3).map(([scope]) => scope);
    forecastByCheckpoint.set(checkpoint.checkpointId, {
      production: { probabilities: production, alerts: rank(production) },
      candidate: {
        probabilities: candidate,
        alerts: rank(candidate),
        rawBlendProbabilities: rawBlend,
        rawBlendAlerts: rank(rawBlend),
        gamma: calibration.gamma,
        priorScopeSamples: calibration.sampleCount,
      },
    });
    // Calibration eligibility is frozen by outcome closure and watermark timing,
    // never by later witness selection or eventual analysis inclusion.
    if (checkpoint.status === 'COMPLETE'
      && Number.isSafeInteger(checkpoint.closedAtMs) && Number.isSafeInteger(checkpoint.observationWatermarkMs)
      && witnessedCheckpointIds.has(checkpoint.checkpointId) && Array.isArray(checkpoint.actualEvents)) {
      const outcomes = new Set(checkpoint.actualEvents.map((event) => event.scope));
      completedOutcomes.push({
        availableAtMs: Math.max(checkpoint.closedAtMs, checkpoint.observationWatermarkMs),
        samples: universe.map((scope) => ({ probability: rawBlend[scope], outcome: outcomes.has(scope) ? 1 : 0 })),
      });
    }
  }
  return forecastByCheckpoint;
}

function unionDurationMs(intervals) {
  const sorted = intervals.filter(([start, end]) => end > start).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let total = 0;
  let current = null;
  for (const interval of sorted) {
    if (current === null) current = [...interval];
    else if (interval[0] <= current[1]) current[1] = Math.max(current[1], interval[1]);
    else { total += current[1] - current[0]; current = [...interval]; }
  }
  return total + (current === null ? 0 : current[1] - current[0]);
}

export function evaluateRollingTechnicalGates({ checkpoints, downtimeIntervals, operationalTelemetry, startMs, endMs, limits, reorderGraceMs, uncertaintyMs }) {
  const failures = new Set();
  const checkpointGateEvaluations = [];
  let minimumRollingDeliveryRate = 1;
  let maximumRollingDowntimeRate = 0;
  let maximumConsecutiveUnreconciled = 0;
  let consecutiveUnreconciled = 0;
  let firstStopRequiredAtMs = null;
  const heartbeats = [...operationalTelemetry.heartbeatRecords].sort((a, b) => a.atMs - b.atMs);
  let heartbeatIndex = 0;
  let latestHeartbeat = null;
  let latestProgress = null;
  for (const [index, checkpoint] of checkpoints.entries()) {
    while (heartbeatIndex < heartbeats.length && heartbeats[heartbeatIndex].atMs <= checkpoint.atMs) latestHeartbeat = heartbeats[heartbeatIndex++];
    for (const record of operationalTelemetry.progressRecords) {
      if (record.atMs <= checkpoint.atMs && (latestProgress === null || record.atMs > latestProgress.atMs)) latestProgress = record;
    }
    const heartbeatHealthy = latestHeartbeat !== null && checkpoint.atMs - latestHeartbeat.atMs <= limits.heartbeatTimeoutMs;
    const watermarkHealthy = latestProgress !== null && latestProgress.watermarkMs >= checkpoint.atMs - reorderGraceMs - uncertaintyMs && latestProgress.watermarkMs <= checkpoint.atMs;
    if (!heartbeatHealthy || !watermarkHealthy) failures.add('HEARTBEAT_OR_WATERMARK_FAILURE');
    consecutiveUnreconciled = checkpoint.status === 'UNRECONCILED' ? consecutiveUnreconciled + 1 : 0;
    maximumConsecutiveUnreconciled = Math.max(maximumConsecutiveUnreconciled, consecutiveUnreconciled);
    if (consecutiveUnreconciled > limits.maximumConsecutiveUnreconciledCheckpoints) failures.add('STOP_RULE_CONSECUTIVE_UNRECONCILED_EXCEEDED');
    let rollingDeliveryRate = null;
    if (index + 1 >= limits.deliveryWindowCheckpoints) {
      const window = checkpoints.slice(index + 1 - limits.deliveryWindowCheckpoints, index + 1);
      const expected = window.reduce((sum, entry) => sum + entry.expectedEventCount, 0);
      const delivered = window.reduce((sum, entry) => sum + (entry.actualEvents?.length ?? 0) + entry.lateEvents.length, 0);
      rollingDeliveryRate = expected > 0 ? delivered / expected : 1;
      minimumRollingDeliveryRate = Math.min(minimumRollingDeliveryRate, rollingDeliveryRate);
      if (rollingDeliveryRate < limits.minimumDeliveryRatePerSite) failures.add('ROLLING_DELIVERY_RATE_BELOW_MINIMUM');
    }
    const rollingStart = Math.max(startMs, checkpoint.atMs - limits.rollingWindowMs);
    const downtimeMs = unionDurationMs(downtimeIntervals.map((interval) => [Math.max(interval.startMs, rollingStart), Math.min(interval.endMs, checkpoint.atMs)]));
    const rollingDowntimeRate = checkpoint.atMs > rollingStart ? downtimeMs / (checkpoint.atMs - rollingStart) : 0;
    maximumRollingDowntimeRate = Math.max(maximumRollingDowntimeRate, rollingDowntimeRate);
    if (rollingDowntimeRate > limits.maximumDowntimeRatePerSite) failures.add('ROLLING_DOWNTIME_RATE_EXCEEDED');
    if ((!heartbeatHealthy || !watermarkHealthy || rollingDeliveryRate !== null && rollingDeliveryRate < limits.minimumDeliveryRatePerSite || rollingDowntimeRate > limits.maximumDowntimeRatePerSite || consecutiveUnreconciled > limits.maximumConsecutiveUnreconciledCheckpoints) && firstStopRequiredAtMs === null) firstStopRequiredAtMs = checkpoint.atMs;
    checkpointGateEvaluations.push({ checkpointId: checkpoint.checkpointId, atMs: checkpoint.atMs, heartbeatHealthy, watermarkHealthy, rollingDeliveryRate, rollingDowntimeRate });
  }
  for (const interval of downtimeIntervals) {
    const rollingStart = Math.max(startMs, interval.endMs - limits.rollingWindowMs);
    const downtimeMs = unionDurationMs(downtimeIntervals.map((entry) => [Math.max(entry.startMs, rollingStart), Math.min(entry.endMs, interval.endMs)]));
    const duration = interval.endMs - rollingStart;
    const rate = duration > 0 ? downtimeMs / duration : 0;
    maximumRollingDowntimeRate = Math.max(maximumRollingDowntimeRate, rate);
    if (rate > limits.maximumDowntimeRatePerSite) failures.add('ROLLING_DOWNTIME_RATE_EXCEEDED');
    if (rate > limits.maximumDowntimeRatePerSite && firstStopRequiredAtMs === null) firstStopRequiredAtMs = interval.endMs;
  }
  return {
    failures: [...failures].sort(), firstStopRequiredAtMs,
    minimumRollingDeliveryRate, maximumRollingDowntimeRate, maximumConsecutiveUnreconciled,
    heartbeatTimeoutMs: limits.heartbeatTimeoutMs, rollingWindowMs: limits.rollingWindowMs,
    checkpointGateEvaluations,
  };
}

// Unpenalized binomial-logit calibration using pivoted 2x2 Newton steps.
export function calibrationInterceptSlope(pairs) {
  if (pairs.length < 20 || !pairs.some((pair) => pair.outcome === 0) || !pairs.some((pair) => pair.outcome === 1)) {
    return { intercept: null, slope: null, status: 'NOT_ESTIMABLE_MINIMUM_PAIRS_OR_CLASS_MISSING', pairCount: pairs.length };
  }
  const observations = pairs.map((pair) => ({
    outcome: pair.outcome,
    predictor: Math.log(Math.max(1e-12, pair.probability) / Math.max(1e-12, 1 - pair.probability)),
  }));
  if (new Set(observations.map((observation) => observation.predictor)).size < 2) {
    return { intercept: null, slope: null, status: 'NOT_ESTIMABLE_SINGULAR_HESSIAN', pairCount: pairs.length };
  }
  const zeroPredictors = observations.filter((observation) => observation.outcome === 0).map((observation) => observation.predictor);
  const onePredictors = observations.filter((observation) => observation.outcome === 1).map((observation) => observation.predictor);
  if (Math.max(...zeroPredictors) <= Math.min(...onePredictors) || Math.max(...onePredictors) <= Math.min(...zeroPredictors)) {
    return { intercept: null, slope: null, status: 'NOT_ESTIMABLE_SEPARATION', pairCount: pairs.length };
  }
  const logLikelihood = (intercept, slope) => observations.reduce((total, observation) => {
    const eta = intercept + slope * observation.predictor;
    return total + observation.outcome * eta - (eta >= 0 ? Math.log1p(Math.exp(-eta)) : eta + Math.log1p(Math.exp(eta)));
  }, 0);
  let intercept = 0;
  let slope = 0;
  let converged = false;
  for (let iteration = 0; iteration < 100; iteration += 1) {
    let h00 = 0; let h01 = 0; let h11 = 0;
    let g0 = 0; let g1 = 0;
    for (const observation of observations) {
      const eta = intercept + slope * observation.predictor;
      const probability = 1 / (1 + Math.exp(-eta));
      const variance = probability * (1 - probability);
      const residual = observation.outcome - probability;
      g0 += residual; g1 += residual * observation.predictor;
      h00 += variance; h01 += variance * observation.predictor; h11 += variance * observation.predictor ** 2;
    }
    const determinant = h00 * h11 - h01 * h01;
    if (!Number.isFinite(determinant) || determinant <= 1e-14) return { intercept: null, slope: null, status: 'NOT_ESTIMABLE_SINGULAR_HESSIAN', pairCount: pairs.length };
    const step0 = (h11 * g0 - h01 * g1) / determinant;
    const step1 = (h00 * g1 - h01 * g0) / determinant;
    if (!Number.isFinite(step0) || !Number.isFinite(step1)) return { intercept: null, slope: null, status: 'NOT_ESTIMABLE_NONFINITE_FIT', pairCount: pairs.length };
    const currentLikelihood = logLikelihood(intercept, slope);
    let scale = 1;
    let nextIntercept = intercept + step0;
    let nextSlope = slope + step1;
    while (logLikelihood(nextIntercept, nextSlope) < currentLikelihood && scale > 2 ** -30) {
      scale /= 2;
      nextIntercept = intercept + step0 * scale;
      nextSlope = slope + step1 * scale;
    }
    intercept = nextIntercept;
    slope = nextSlope;
    if (!Number.isFinite(intercept) || !Number.isFinite(slope)) return { intercept: null, slope: null, status: 'NOT_ESTIMABLE_NONFINITE_FIT', pairCount: pairs.length };
    if (Math.abs(step0 * scale) + Math.abs(step1 * scale) < 1e-9) {
      converged = true;
      break;
    }
  }
  if (!converged) return { intercept: null, slope: null, status: 'NOT_ESTIMABLE_NONCONVERGENCE', pairCount: pairs.length };
  return { intercept, slope, status: 'ESTIMATED_UNPENALIZED_LOGIT_NEWTON', pairCount: pairs.length };
}
