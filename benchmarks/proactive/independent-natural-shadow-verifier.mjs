import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { calibrationInterceptSlope, evaluateRollingTechnicalGates, exposureAssignment, replayForecasts, stableCanonical, SYNTHETIC_REFERENCE_MODELS } from './independent-natural-shadow-replay.mjs';
import { collectorPayload, keyObject, sha256 as cryptoHash, signCanonical, stableCanonical as cryptoStable, verifyCanonical, withoutSignatures } from './independent-natural-shadow-crypto.mjs';

const benchmarkRoot = path.dirname(fileURLToPath(import.meta.url));
const canonicalProtocolPath = path.join(benchmarkRoot, 'independent-natural-shadow-deployment-protocol.json');
const canonicalCandidatePath = path.join(benchmarkRoot, 'forecast-power-calibration-candidate.mjs');
const canonicalProtocolSha256 = '9fd1db910ff03456ac75e4cd83d0fb27344bcff5697052aa478017534c9cb4e3';
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fileSha256 = (file) => sha256(fs.readFileSync(file));
const stable = (value) => Array.isArray(value)
  ? `[${value.map(stable).join(',')}]`
  : value !== null && typeof value === 'object'
    ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`
    : JSON.stringify(value);
const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const sampleVariance = (values) => {
  if (values.length < 2) return null;
  const average = mean(values);
  return values.reduce((sum, value) => sum + (value - average) ** 2, 0) / (values.length - 1);
};
const pairedUncertainty = (values) => {
  const variance = sampleVariance(values);
  if (variance === null) return { siteDifferenceVariance: null, standardError: null, confidenceInterval: null, incompleteReason: 'FEWER_THAN_TWO_SCORED_SITE_PAIRS' };
  const standardError = Math.sqrt(variance / values.length);
  const degreesOfFreedom = values.length - 1;
  const criticalValue = degreesOfFreedom === 1 ? 12.706204736432095
    : degreesOfFreedom === 2 ? 4.302652729911275
      : degreesOfFreedom === 3 ? 3.182446305284263
        : null;
  if (criticalValue === null) return { siteDifferenceVariance: variance, standardError, confidenceInterval: null, incompleteReason: 'EXACT_SMALL_SAMPLE_INTERVAL_NOT_IMPLEMENTED_FOR_THIS_COHORT' };
  const average = mean(values);
  return {
    siteDifferenceVariance: variance,
    standardError,
    confidenceInterval: { level: 0.95, method: 'SITE_LEVEL_PAIRED_T_INTERVAL_EXPLORATORY', lower: average - criticalValue * standardError, upper: average + criticalValue * standardError },
    incompleteReason: null,
  };
};
const forbiddenKeys = new Set(['rawcontent', 'filecontent', 'content', 'path', 'filepath', 'absolutepath', 'identity', 'email', 'username', 'name', 'secret', 'token', 'credential']);
const scopePattern = /^\.[a-z0-9_-]{1,32}$/;
const hashPattern = /^[a-f0-9]{64}$/;

function fail(message) {
  throw new Error(message);
}

function object(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail(`${label} must be an object`);
  return value;
}

function exactKeys(value, expected, label) {
  object(value, label);
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (stable(actual) !== stable(wanted)) fail(`${label} keys mismatch`);
}

function string(value, label, min = 1, max = 256) {
  if (typeof value !== 'string' || value.length < min || value.length > max) fail(`${label} must be a string of length ${min}-${max}`);
  return value;
}

const platformPattern = /^(?:win32|win64|linux|darwin|freebsd|openbsd|netbsd|aix|sunos|android|ios)(?:-(?:arm|arm64|ia32|loong64|mips|mipsel|ppc64|riscv64|s390x|x64))?$/;
const runtimeVersionPattern = /^(?:node|bun|deno)-v[0-9]+(?:\.[0-9]+){1,3}$/;
const downtimeReasonCodes = new Set(['SCHEDULED_MAINTENANCE', 'SAFETY_INCIDENT_PAUSE', 'OBSERVER_FAILURE', 'TECHNICAL_FAILURE', 'RESOURCE_EXHAUSTION']);

function platform(value, label) {
  string(value, label, 1, 64);
  if (!platformPattern.test(value)) fail(`${label} must be an enumerated operating-system platform and optional architecture without identity text`);
  return value;
}

function runtimeVersion(value, label) {
  string(value, label, 1, 64);
  if (!runtimeVersionPattern.test(value)) fail(`${label} must be a supported runtime vendor and numeric release version without identity text`);
  return value;
}

function code(value, label, max = 128) {
  string(value, label, 1, max);
  if (!/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/.test(value)) fail(`${label} must be an uppercase machine code without identity text`);
  return value;
}

function reference(value, label, role, max = 128) {
  string(value, label, 1, max);
  if (!new RegExp(`^${role}-[a-f0-9]{16}$`).test(value)) fail(`${label} must be an opaque token in ${role}-<16 lowercase hex> form without identity text`);
  return value;
}

function checkedAdd(total, value, label) {
  const next = total + value;
  if (!Number.isSafeInteger(next)) fail(`${label} exceeds the safe integer range`);
  return next;
}

function safeSum(values, label) {
  return values.reduce((total, value) => checkedAdd(total, value, label), 0);
}

function isExcludedScope(scope, protocol) {
  const basename = scope.slice(1);
  return protocol.consentAndPrivacy.excludedExtensions.includes(scope)
    || protocol.consentAndPrivacy.excludedBasenamePrefixes.some((prefix) => prefix.startsWith('.') ? scope.startsWith(prefix) : basename.startsWith(prefix));
}

function intervalCovered(intervals, start, end) {
  if (end <= start) return true;
  let cursor = start;
  for (const interval of intervals) {
    if (interval[1] <= cursor) continue;
    if (interval[0] > cursor) return false;
    cursor = Math.max(cursor, interval[1]);
    if (cursor >= end) return true;
  }
  return false;
}

function readBoundedUtf8File(file, maxBytes, label) {
  const descriptor = fs.openSync(file, 'r');
  try {
    const stat = fs.fstatSync(descriptor);
    if (!stat.isFile() || stat.size > maxBytes) fail(`${label} exceeds size limit or is not a regular file`);
    const chunks = [];
    let total = 0;
    const buffer = Buffer.allocUnsafe(64 * 1024);
    while (true) {
      const requested = Math.min(buffer.length, maxBytes + 1 - total);
      const bytesRead = fs.readSync(descriptor, buffer, 0, requested, null);
      if (bytesRead === 0) break;
      chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
      total = checkedAdd(total, bytesRead, `${label} byte count`);
      if (total > maxBytes) fail(`${label} exceeds size limit`);
    }
    return Buffer.concat(chunks, total).toString('utf8');
  } finally {
    fs.closeSync(descriptor);
  }
}

function integer(value, label, min = 0) {
  if (!Number.isSafeInteger(value) || value < min) fail(`${label} must be a safe integer >= ${min}`);
  return value;
}

function number(value, label, min, max) {
  if (!Number.isFinite(value) || value < min || value > max) fail(`${label} must be finite and within [${min}, ${max}]`);
  return value;
}

function hash(value, label) {
  if (typeof value !== 'string' || !hashPattern.test(value)) fail(`${label} must be a SHA-256 hex digest`);
  return value;
}

function boolean(value, label) {
  if (typeof value !== 'boolean') fail(`${label} must be boolean`);
  return value;
}

function stringArray(value, label, { min = 0, max = 256, sorted = false, unique = true, scope = false } = {}) {
  if (!Array.isArray(value) || value.length < min || value.length > max) fail(`${label} must be an array of length ${min}-${max}`);
  for (const entry of value) {
    string(entry, `${label} entry`, 1, 64);
    if (scope && !scopePattern.test(entry)) fail(`${label} contains an invalid scope`);
  }
  if (unique && new Set(value).size !== value.length) fail(`${label} contains duplicates`);
  if (sorted && stable(value) !== stable([...value].sort())) fail(`${label} must be sorted`);
  return value;
}

function rejectForbiddenData(value, label = 'evidence', depth = 0) {
  if (depth > 32) fail(`${label} nesting exceeds limit`);
  if (Array.isArray(value)) {
    if (value.length > 100_000) fail(`${label} exceeds the array size limit`);
    for (const [index, entry] of value.entries()) rejectForbiddenData(entry, `${label}[${index}]`, depth + 1);
    return;
  }
  if (value === null || typeof value !== 'object') return;
  for (const [key, entry] of Object.entries(value)) {
    const normalized = key.toLowerCase();
    if (forbiddenKeys.has(normalized)) fail(`${label} contains forbidden field ${key}`);
    if (typeof entry === 'string' && (
      /[\\/]/.test(entry)
      || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(entry)
      || /^\.{1,2}[\\/]/.test(entry)
      || /^~[\\/]/.test(entry)
      || /^[^\s@]+@[^\s@]+$/.test(entry)
    )) fail(`${label}.${key} contains a path, URI, or identity-like text`);
    rejectForbiddenData(entry, `${label}.${key}`, depth + 1);
  }
}

export function strictJson(text) {
  if (typeof text !== 'string') fail('JSON input must be a string');
  if (text.length > 64 * 1024 * 1024) fail('JSON input exceeds size limit');
  let index = 0;
  let nodeCount = 0;
  function exactIntegerLexeme(literal) {
    const match = /^-?(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(literal);
    if (!match) fail('Invalid numeric literal');
    const fraction = match[2] ?? '';
    const exponent = Number(match[3] ?? 0);
    if (!Number.isSafeInteger(exponent)) fail('JSON exponent exceeds the supported range');
    let digits = `${match[1]}${fraction}`.replace(/^0+/, '');
    if (!digits) return true;
    const scale = fraction.length - exponent;
    if (scale <= 0) return true;
    if (scale >= digits.length) return false;
    return /^0*$/.test(digits.slice(-scale));
  }
  function white() { while (/[ \t\r\n]/.test(text[index] ?? '')) index += 1; }
  function jsonString() {
    const start = index;
    if (text[index] !== '"') fail('Expected JSON string');
    index += 1;
    while (index < text.length) {
      if (text[index] === '\\') { index += 2; continue; }
      if (text[index] === '"') {
        index += 1;
        return JSON.parse(text.slice(start, index));
      }
      index += 1;
    }
    fail('Unterminated JSON string');
  }
  function value(depth) {
    if (depth > 32) fail('JSON nesting exceeds limit');
    nodeCount += 1;
    if (nodeCount > 5_000_000) fail('JSON node count exceeds limit');
    white();
    const token = text[index];
    if (token === '"') return jsonString();
    if (token === '{') {
      index += 1;
      white();
      const result = {};
      if (text[index] === '}') { index += 1; return result; }
      const names = new Set();
      while (true) {
        white();
        const name = jsonString();
        if (names.has(name)) fail(`Duplicate JSON key: ${name}`);
        names.add(name);
        Object.defineProperty(result, name, { value: undefined, enumerable: true, writable: true, configurable: true });
        white();
        if (text[index++] !== ':') fail('Expected JSON colon');
        result[name] = value(depth + 1);
        white();
        const separator = text[index++];
        if (separator === '}') return result;
        if (separator !== ',') fail('Expected JSON comma or closing brace');
      }
    }
    if (token === '[') {
      index += 1;
      white();
      const result = [];
      if (text[index] === ']') { index += 1; return result; }
      while (true) {
        result.push(value(depth + 1));
        white();
        const separator = text[index++];
        if (separator === ']') return result;
        if (separator !== ',') fail('Expected JSON comma or closing bracket');
      }
    }
    const literal = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(index));
    if (!literal) fail('Invalid JSON value');
    index += literal[0].length;
    const parsed = JSON.parse(literal[0]);
    if (typeof parsed === 'number') {
      if (!Number.isFinite(parsed)) fail('JSON number is outside the finite range');
      if (Number.isInteger(parsed) && !Number.isSafeInteger(parsed)) fail('JSON integer is outside the safe integer range');
      if (Number.isInteger(parsed) && !exactIntegerLexeme(literal[0])) fail('JSON integer-valued number is rounded from a non-integer literal');
    }
    return parsed;
  }
  const result = value(0);
  white();
  if (index !== text.length) fail('Trailing JSON content');
  return result;
}

function unionDurationMs(intervals) {
  const sorted = intervals.filter(([start, end]) => end > start).sort((left, right) => left[0] - right[0] || left[1] - right[1]);
  let total = 0;
  let current = null;
  for (const interval of sorted) {
    if (current === null) current = [...interval];
    else if (interval[0] <= current[1]) current[1] = Math.max(current[1], interval[1]);
    else { total += current[1] - current[0]; current = [...interval]; }
  }
  if (current !== null) total += current[1] - current[0];
  return total;
}

function intersects(start, end, otherStart, otherEnd) {
  return start < otherEnd && otherStart < end;
}

function validateProbabilities(value, universe, label) {
  object(value, label);
  if (stable(Object.keys(value).sort()) !== stable([...universe].sort())) fail(`${label} must cover exactly the predeclared scope universe`);
  for (const scope of universe) number(value[scope], `${label}.${scope}`, 0, 1);
}

function validateAlerts(value, probabilities, universe, protocol, label, topK) {
  stringArray(value, label, { max: topK, scope: true });
  if (value.some((scope) => isExcludedScope(scope, protocol))) fail(`${label} contains a privacy-excluded scope`);
  const universeSet = new Set(universe);
  const unseenAlertCount = value.filter((scope) => !universeSet.has(scope)).length;
  const knownAlertCount = value.length - unseenAlertCount;
  if (knownAlertCount !== Math.min(topK - unseenAlertCount, universe.length)) fail(`${label} does not contain the required known-scope top-K`);
  const knownAlerts = value.filter((scope) => universeSet.has(scope));
  const nonAlerts = universe.filter((scope) => !knownAlerts.includes(scope));
  for (const alerted of knownAlerts) {
    for (const notAlerted of nonAlerts) {
      if (probabilities[notAlerted] > probabilities[alerted]) fail(`${label} is not a top-K selection by probability`);
    }
  }
}

function validateArm(value, universe, protocol, label, candidate, topK) {
  if (candidate) {
    exactKeys(value, ['probabilities', 'alerts', 'rawBlendProbabilities', 'rawBlendAlerts', 'gamma', 'priorScopeSamples'], label);
    validateProbabilities(value.rawBlendProbabilities, universe, `${label}.rawBlendProbabilities`);
    validateProbabilities(value.probabilities, universe, `${label}.probabilities`);
    validateAlerts(value.rawBlendAlerts, value.rawBlendProbabilities, universe, protocol, `${label}.rawBlendAlerts`, topK);
    validateAlerts(value.alerts, value.probabilities, universe, protocol, `${label}.alerts`, topK);
    if (stable(value.alerts) !== stable(value.rawBlendAlerts)) fail(`${label}.alerts changed the raw blend alert ordering or scopes`);
    number(value.gamma, `${label}.gamma`, 0.25, 4);
    integer(value.priorScopeSamples, `${label}.priorScopeSamples`);
    if (value.priorScopeSamples < 16 && value.gamma !== 1) fail(`${label}.gamma must be 1 before 16 prior scope samples`);
    for (const scope of universe) {
      const expected = value.rawBlendProbabilities[scope] ** value.gamma;
      if (Math.abs(value.probabilities[scope] - expected) > 1e-12) fail(`${label}.${scope} does not match the frozen power transform`);
    }
    for (let left = 0; left < universe.length; left += 1) {
      for (let right = left + 1; right < universe.length; right += 1) {
        const a = universe[left];
        const b = universe[right];
        const rawDelta = value.rawBlendProbabilities[a] - value.rawBlendProbabilities[b];
        const calibratedDelta = value.probabilities[a] - value.probabilities[b];
        if (rawDelta !== 0 && Math.sign(rawDelta) !== Math.sign(calibratedDelta)) fail(`${label} changed forecast ranking`);
      }
    }
  } else {
    exactKeys(value, ['probabilities', 'alerts'], label);
    validateProbabilities(value.probabilities, universe, `${label}.probabilities`);
    validateAlerts(value.alerts, value.probabilities, universe, protocol, `${label}.alerts`, topK);
  }
}

function armMetrics(checkpoints, universe, arm) {
  let alertCount = 0;
  let outcomeConditionedAlertCount = 0;
  let trueAlertCount = 0;
  let brierTotal = 0;
  let brierCount = 0;
  let recallTotal = 0;
  let recallCount = 0;
  let unseenScopeAlertCount = 0;
  let definiteFalseAlertCount = 0;
  let unresolvedKnownOutcomeAlertCount = 0;
  let unseenActualScopeCount = 0;
  let noActualEligibleChangeCount = 0;
  const leadTimes = [];
  const intervals = [];
  const forecastIntervals = [];
  const universeSet = new Set(universe);
  for (const checkpoint of checkpoints) {
    const alerts = checkpoint[arm].alerts;
    forecastIntervals.push([checkpoint.atMs, checkpoint.horizonEndMs]);
    const unseenAlerts = alerts.filter((scope) => !universeSet.has(scope)).length;
    alertCount += alerts.length;
    unseenScopeAlertCount += unseenAlerts;
    definiteFalseAlertCount += unseenAlerts;
    if (checkpoint.status !== 'COMPLETE') {
      unresolvedKnownOutcomeAlertCount += alerts.length - unseenAlerts;
      continue;
    }
    const actualEvents = checkpoint.actualEvents;
    const actualScopes = new Set(actualEvents.map((event) => event.scope));
    const eligibleActualScopes = [...actualScopes].filter((scope) => universeSet.has(scope));
    const trueAlerts = alerts.filter((scope) => universeSet.has(scope) && actualScopes.has(scope));
    outcomeConditionedAlertCount += alerts.length;
    trueAlertCount += trueAlerts.length;
    definiteFalseAlertCount += alerts.length - unseenAlerts - trueAlerts.length;
    unseenActualScopeCount += [...actualScopes].filter((scope) => !universeSet.has(scope)).length;
    if (eligibleActualScopes.length) {
      recallTotal += trueAlerts.length / eligibleActualScopes.length;
      recallCount += 1;
    } else noActualEligibleChangeCount += 1;
    for (const scope of universe) {
      brierTotal += (checkpoint[arm].probabilities[scope] - (actualScopes.has(scope) ? 1 : 0)) ** 2;
      brierCount += 1;
    }
    for (const scope of trueAlerts) {
      const first = actualEvents.find((event) => event.scope === scope);
      leadTimes.push(first.observedAtMs - checkpoint.atMs);
    }
    intervals.push([checkpoint.atMs, checkpoint.horizonEndMs]);
  }
  const scoredExposureMs = unionDurationMs(intervals);
  const forecastExposureMs = unionDurationMs(forecastIntervals);
  return {
    completedCheckpointCount: intervals.length,
    alertCount,
    outcomeConditionedAlertCount,
    trueAlertCount,
    definiteFalseAlertCount,
    unresolvedKnownOutcomeAlertCount: alertCount - outcomeConditionedAlertCount - unseenScopeAlertCount,
    precisionAtKOnCompleteOutcomes: outcomeConditionedAlertCount ? trueAlertCount / outcomeConditionedAlertCount : null,
    precisionAtKAllAlerts: unresolvedKnownOutcomeAlertCount === 0 && alertCount > 0 ? trueAlertCount / alertCount : null,
    precisionAtKAllAlertsBounds: alertCount > 0 ? { lower: trueAlertCount / alertCount, upper: (trueAlertCount + unresolvedKnownOutcomeAlertCount) / alertCount } : null,
    precisionAtKAllAlertsStatus: alertCount === 0 ? 'NO_ALERTS' : unresolvedKnownOutcomeAlertCount > 0 ? 'BOUNDS_ONLY_UNRESOLVED_OUTCOMES' : 'EXACT_ALL_ALERTS_OUTCOME_RESOLVED',
    precisionStatus: unresolvedKnownOutcomeAlertCount > 0 ? 'COMPLETE_OUTCOME_ONLY_OTHER_ALERTS_UNRESOLVED' : 'ALL_ALERTS_OUTCOME_RESOLVED',
    recallAtK: recallCount ? recallTotal / recallCount : null,
    meanBrierScore: brierCount ? brierTotal / brierCount : null,
    brierScopeCount: brierCount,
    recallEligibleCheckpointCount: recallCount,
    falseAlertsPerHour: forecastExposureMs > 0 ? definiteFalseAlertCount / (forecastExposureMs / 3_600_000) : null,
    falseAlertsPerScoredHour: scoredExposureMs > 0 ? (outcomeConditionedAlertCount - trueAlertCount) / (scoredExposureMs / 3_600_000) : null,
    meanLeadTimeMsForTrueAlerts: mean(leadTimes),
    forecastExposureMs,
    scoredExposureMs,
    unseenScopeAlertCount,
    unseenActualScopeCount,
    noActualEligibleChangeCount,
    calibration: { intercept: null, slope: null, status: 'NOT_ESTIMABLE_IN_PILOT_REPLAY' },
  };
}

function validateEvent(event, checkpoint, protocol, label) {
  exactKeys(event, ['scope', 'observedAtMs', 'deliveredAtMs', 'reconciledAtMs'], label);
  string(event.scope, `${label}.scope`, 1, 64);
  if (!scopePattern.test(event.scope)) fail(`${label}.scope is invalid`);
  if (isExcludedScope(event.scope, protocol)) fail(`${label}.scope is privacy-excluded`);
  integer(event.observedAtMs, `${label}.observedAtMs`);
  integer(event.deliveredAtMs, `${label}.deliveredAtMs`);
  integer(event.reconciledAtMs, `${label}.reconciledAtMs`);
  if (event.observedAtMs <= checkpoint.atMs || event.observedAtMs > checkpoint.horizonEndMs) fail(`${label} lies outside the outcome horizon`);
  if (event.deliveredAtMs < event.observedAtMs || event.reconciledAtMs < event.deliveredAtMs) fail(`${label} has invalid delivery or reconciliation timing`);
}

function validateSite(site, protocol, commonCore, label, readiness = false) {
  exactKeys(site, ['siteId', 'consentReference', 'collectorReference', 'independenceClass', 'workflowClass', 'calendarPeriod', 'platform', 'runtimeVersion', 'rootFingerprint', 'eligibilityPolicySha256', 'scopeUniverse', 'scopeUniverseFreeze', 'forecastProvenance', 'clockHandshake', 'downtimeIntervals', 'collectionSummary', 'custody', 'checkpoints', 'safetyIncidents', 'controls', 'disposition', ...(readiness ? ['consent', 'observationLedger', 'exposureArm', 'outcomeWitnessChunks', 'custodyManifest', 'retentionReceipt', 'controlAttestation', 'incidentAttestations', 'operationalTelemetry', 'collectorSignature'] : [])], label);
  reference(site.siteId, `${label}.siteId`, 'ref', 80);
  reference(site.consentReference, `${label}.consentReference`, 'ref');
  reference(site.collectorReference, `${label}.collectorReference`, 'ref');
  reference(site.independenceClass, `${label}.independenceClass`, 'ref');
  reference(site.workflowClass, `${label}.workflowClass`, 'ref');
  exactKeys(site.calendarPeriod, ['startMs', 'endMs'], `${label}.calendarPeriod`);
  integer(site.calendarPeriod.startMs, `${label}.calendarPeriod.startMs`);
  integer(site.calendarPeriod.endMs, `${label}.calendarPeriod.endMs`);
  if (site.calendarPeriod.endMs <= site.calendarPeriod.startMs) fail(`${label}.calendarPeriod is empty`);
  platform(site.platform, `${label}.platform`);
  runtimeVersion(site.runtimeVersion, `${label}.runtimeVersion`);
  hash(site.rootFingerprint, `${label}.rootFingerprint`);
  hash(site.eligibilityPolicySha256, `${label}.eligibilityPolicySha256`);
  exactKeys(site.scopeUniverse, ['commonCore', 'extras'], `${label}.scopeUniverse`);
  stringArray(site.scopeUniverse.commonCore, `${label}.scopeUniverse.commonCore`, { min: 1, sorted: true, scope: true });
  stringArray(site.scopeUniverse.extras, `${label}.scopeUniverse.extras`, { sorted: true, scope: true });
  if (stable(site.scopeUniverse.commonCore) !== stable(commonCore)) fail(`${label}.scopeUniverse.commonCore differs from the study core`);
  if (site.scopeUniverse.extras.some((scope) => commonCore.includes(scope))) fail(`${label}.scopeUniverse.extras overlaps the common core`);
  if ([...site.scopeUniverse.commonCore, ...site.scopeUniverse.extras].some((scope) => isExcludedScope(scope, protocol))) fail(`${label}.scopeUniverse contains a privacy-excluded scope`);
  const universe = [...site.scopeUniverse.commonCore, ...site.scopeUniverse.extras].sort();
  const universeSha256 = sha256(stable(universe));
  const scopeUniverseCommitmentSha256 = sha256(stable(site.scopeUniverseFreeze));
  exactKeys(site.scopeUniverseFreeze, ['frozenScopeUniverseSha256', 'frozenAtMs', 'commitmentReference'], `${label}.scopeUniverseFreeze`);
  if (site.scopeUniverseFreeze.frozenScopeUniverseSha256 !== universeSha256) fail(`${label}.scopeUniverseFreeze hash mismatch`);
  integer(site.scopeUniverseFreeze.frozenAtMs, `${label}.scopeUniverseFreeze.frozenAtMs`);
  reference(site.scopeUniverseFreeze.commitmentReference, `${label}.scopeUniverseFreeze.commitmentReference`, 'ref');
  exactKeys(site.forecastProvenance, ['productionModelSha256', 'candidateSha256', 'runnerSha256', ...(readiness ? ['referenceImplementation', 'modelOperatorReferences'] : [])], `${label}.forecastProvenance`);
  if (readiness) {
    exactKeys(site.forecastProvenance.referenceImplementation, ['production', 'rawBlend', 'calibration', 'importsRecordedProductionModel'], `${label}.forecastProvenance.referenceImplementation`);
    if (stable(site.forecastProvenance.referenceImplementation) !== stable(SYNTHETIC_REFERENCE_MODELS)) fail(`${label} synthetic reference-model provenance mismatch`);
    stringArray(site.forecastProvenance.modelOperatorReferences, `${label}.forecastProvenance.modelOperatorReferences`, { min: 1 });
    for (const operator of site.forecastProvenance.modelOperatorReferences) reference(operator, `${label}.forecastProvenance.modelOperatorReferences`, 'ref');
  }
  hash(site.forecastProvenance.productionModelSha256, `${label}.forecastProvenance.productionModelSha256`);
  hash(site.forecastProvenance.candidateSha256, `${label}.forecastProvenance.candidateSha256`);
  hash(site.forecastProvenance.runnerSha256, `${label}.forecastProvenance.runnerSha256`);
  exactKeys(site.controls, ['containmentTestSha256', 'containmentReviewerReference', 'preTraversalFilteringConfirmed', 'symlinksSkipped', 'killSwitchTestSha256', 'killSwitchReviewerReference', 'retentionApprovalReference'], `${label}.controls`);
  hash(site.controls.containmentTestSha256, `${label}.controls.containmentTestSha256`);
  reference(site.controls.containmentReviewerReference, `${label}.controls.containmentReviewerReference`, 'ref');
  boolean(site.controls.preTraversalFilteringConfirmed, `${label}.controls.preTraversalFilteringConfirmed`);
  boolean(site.controls.symlinksSkipped, `${label}.controls.symlinksSkipped`);
  hash(site.controls.killSwitchTestSha256, `${label}.controls.killSwitchTestSha256`);
  reference(site.controls.killSwitchReviewerReference, `${label}.controls.killSwitchReviewerReference`, 'ref');
  reference(site.controls.retentionApprovalReference, `${label}.controls.retentionApprovalReference`, 'ref');
  if (!site.controls.preTraversalFilteringConfirmed || !site.controls.symlinksSkipped) fail(`${label}.controls containment requirements are incomplete`);
  for (const reviewerKey of ['containmentReviewerReference', 'killSwitchReviewerReference']) {
    if (site.controls[reviewerKey] === site.collectorReference || site.controls[reviewerKey] === site.custody.custodianReference) fail(`${label}.controls.${reviewerKey} is not independent`);
  }
  exactKeys(site.clockHandshake, ['handshakeAtMs', 'offsetMs', 'roundTripMs', 'uncertaintyMs', 'observationReorderGraceMs', 'readinessConfirmed', 'heartbeatObserved', 'preCalibrationBufferingConfirmed'], `${label}.clockHandshake`);
  integer(site.clockHandshake.handshakeAtMs, `${label}.clockHandshake.handshakeAtMs`);
  if (!Number.isSafeInteger(site.clockHandshake.offsetMs) || Math.abs(site.clockHandshake.offsetMs) > 86_400_000) fail(`${label}.clockHandshake.offsetMs is invalid`);
  integer(site.clockHandshake.roundTripMs, `${label}.clockHandshake.roundTripMs`, 0);
  if (site.clockHandshake.roundTripMs > 10_000) fail(`${label}.clockHandshake.roundTripMs exceeds the limit`);
  integer(site.clockHandshake.uncertaintyMs, `${label}.clockHandshake.uncertaintyMs`, 0);
  if (site.clockHandshake.uncertaintyMs !== Math.ceil(site.clockHandshake.roundTripMs / 2)) fail(`${label}.clockHandshake.uncertaintyMs is inconsistent with round-trip time`);
  integer(site.clockHandshake.observationReorderGraceMs, `${label}.clockHandshake.observationReorderGraceMs`, 0);
  if (site.clockHandshake.observationReorderGraceMs > (readiness ? protocol.readinessAmendment.forecastBinding.maximumObservationReorderGraceMs : 60_000)) fail(`${label}.clockHandshake.observationReorderGraceMs exceeds the limit`);
  for (const key of ['readinessConfirmed', 'heartbeatObserved', 'preCalibrationBufferingConfirmed']) boolean(site.clockHandshake[key], `${label}.clockHandshake.${key}`);
  if (!site.clockHandshake.readinessConfirmed || !site.clockHandshake.heartbeatObserved || !site.clockHandshake.preCalibrationBufferingConfirmed) fail(`${label}.clock handshake is incomplete`);
  exactKeys(site.custody, ['checkpointSetSha256', 'siteMetadataSha256', 'anchorSha256', 'anchorReference', 'appendOnly', 'custodianReference', 'independent'], `${label}.custody`);
  hash(site.custody.checkpointSetSha256, `${label}.custody.checkpointSetSha256`);
  hash(site.custody.siteMetadataSha256, `${label}.custody.siteMetadataSha256`);
  hash(site.custody.anchorSha256, `${label}.custody.anchorSha256`);
  reference(site.custody.anchorReference, `${label}.custody.anchorReference`, 'ref');
  boolean(site.custody.appendOnly, `${label}.custody.appendOnly`);
  reference(site.custody.custodianReference, `${label}.custody.custodianReference`, 'ref');
  boolean(site.custody.independent, `${label}.custody.independent`);
  if (!site.custody.appendOnly || !site.custody.independent) fail(`${label}.custody is not append-only and independent`);
  if (site.custody.custodianReference === site.collectorReference) fail(`${label}.custodian must be independent of the collector`);
  if (!Array.isArray(site.checkpoints) || site.checkpoints.length < protocol.design.pilot.minimumCheckpointsPerSite || site.checkpoints.length > 100_000) fail(`${label}.checkpoints does not meet the pilot bounds`);
  if (site.scopeUniverseFreeze.frozenAtMs >= site.checkpoints[0].atMs || site.clockHandshake.handshakeAtMs >= site.checkpoints[0].atMs) fail(`${label} scope freeze and clock handshake must precede the first checkpoint`);
  if (!Array.isArray(site.downtimeIntervals) || site.downtimeIntervals.length > 1024) fail(`${label}.downtimeIntervals is invalid`);
  let previousDowntimeEnd = site.calendarPeriod.startMs;
  for (const [index, interval] of site.downtimeIntervals.entries()) {
    exactKeys(interval, ['startMs', 'endMs', 'reasonCode'], `${label}.downtimeIntervals[${index}]`);
    integer(interval.startMs, `${label}.downtimeIntervals[${index}].startMs`);
    integer(interval.endMs, `${label}.downtimeIntervals[${index}].endMs`);
    string(interval.reasonCode, `${label}.downtimeIntervals[${index}].reasonCode`, 1, 80);
    if (!downtimeReasonCodes.has(interval.reasonCode)) fail(`${label}.downtimeIntervals[${index}].reasonCode is not an enumerated downtime reason code`);
    if (interval.startMs < previousDowntimeEnd || interval.endMs <= interval.startMs || interval.endMs > site.calendarPeriod.endMs) fail(`${label}.downtimeIntervals[${index}] is unordered or outside the calendar period`);
    previousDowntimeEnd = interval.endMs;
  }
  const downtimeMs = unionDurationMs(site.downtimeIntervals.map((interval) => [interval.startMs, interval.endMs]));
  if (!Array.isArray(site.safetyIncidents) || site.safetyIncidents.length > 1024) fail(`${label}.safetyIncidents is invalid`);
  const incidentIds = new Set();
  for (const [index, incident] of site.safetyIncidents.entries()) {
    exactKeys(incident, ['incidentId', 'code', 'atMs', 'pausedAtMs', 'pauseEvidenceSha256', 'resolved', 'resolvedAtMs', 'resolutionSha256', 'reviewerReference', 'restartApprovedAtMs', 'restartApprovalReference', 'restartEvidenceSha256'], `${label}.safetyIncidents[${index}]`);
    reference(incident.incidentId, `${label}.safetyIncidents[${index}].incidentId`, 'ref', 96);
    if (incidentIds.has(incident.incidentId)) fail(`${label}.safetyIncidents[${index}].incidentId is duplicated`);
    incidentIds.add(incident.incidentId);
    string(incident.code, `${label}.safetyIncidents[${index}].code`, 1, 80);
    integer(incident.atMs, `${label}.safetyIncidents[${index}].atMs`);
    integer(incident.pausedAtMs, `${label}.safetyIncidents[${index}].pausedAtMs`);
    hash(incident.pauseEvidenceSha256, `${label}.safetyIncidents[${index}].pauseEvidenceSha256`);
    boolean(incident.resolved, `${label}.safetyIncidents[${index}].resolved`);
    integer(incident.resolvedAtMs, `${label}.safetyIncidents[${index}].resolvedAtMs`);
    hash(incident.resolutionSha256, `${label}.safetyIncidents[${index}].resolutionSha256`);
    reference(incident.reviewerReference, `${label}.safetyIncidents[${index}].reviewerReference`, 'ref');
    integer(incident.restartApprovedAtMs, `${label}.safetyIncidents[${index}].restartApprovedAtMs`);
    reference(incident.restartApprovalReference, `${label}.safetyIncidents[${index}].restartApprovalReference`, 'ref');
    hash(incident.restartEvidenceSha256, `${label}.safetyIncidents[${index}].restartEvidenceSha256`);
    if (!protocol.safetyAndOperations.incidentClasses.includes(incident.code)) fail(`${label}.safetyIncidents[${index}].code is not in the frozen protocol`);
    if (!incident.resolved) fail(`${label}.safetyIncidents[${index}] is unresolved`);
    if (incident.atMs < site.calendarPeriod.startMs || incident.resolvedAtMs <= incident.atMs || incident.resolvedAtMs > site.calendarPeriod.endMs) fail(`${label}.safetyIncidents[${index}] has invalid timing`);
    if (incident.pausedAtMs < incident.atMs || incident.pausedAtMs > incident.resolvedAtMs || incident.pausedAtMs - incident.atMs > site.clockHandshake.observationReorderGraceMs + site.clockHandshake.uncertaintyMs) fail(`${label}.safetyIncidents[${index}] lacks immediate pause evidence`);
    if (incident.restartApprovedAtMs <= incident.resolvedAtMs || incident.restartApprovedAtMs > site.calendarPeriod.endMs) fail(`${label}.safetyIncidents[${index}] restart approval timing is invalid`);
    if (!intervalCovered(site.downtimeIntervals.map((interval) => [interval.startMs, interval.endMs]), incident.pausedAtMs, incident.restartApprovedAtMs)) fail(`${label}.safetyIncidents[${index}] pause through restart is not covered by downtime accounting`);
    if (incident.reviewerReference === site.collectorReference || incident.reviewerReference === site.custody.custodianReference) fail(`${label}.safetyIncidents[${index}] lacks an independent reviewer`);
  }
  exactKeys(site.disposition, ['status', 'completedAtMs', 'reasonCode', 'reviewerReference'], `${label}.disposition`);
  if (site.disposition.status !== 'COMPLETED') fail(`${label} granular scored sites must be COMPLETED; withdrawal and exclusion use aggregate-only cohort records`);
  integer(site.disposition.completedAtMs, `${label}.disposition.completedAtMs`);
  if (site.disposition.reasonCode !== 'SCHEDULED_PILOT_COMPLETE') fail(`${label}.disposition.reasonCode indicates withdrawal, exclusion, or an unapproved terminal state`);
  reference(site.disposition.reviewerReference, `${label}.disposition.reviewerReference`, 'ref');
  const checkpointIds = new Set();
  const availablePriorOutcomes = [];
  let previousRecordHash = '0'.repeat(64);
  let expectedEventCount = 0;
  let deliveredEventCount = 0;
  let reconciledEventCount = 0;
  let lateEventCount = 0;
  let latestReconciledAtMs = site.checkpoints[0].atMs;
  let latestCheckpointClosureMs = site.checkpoints[0].atMs;
  let latestIncidentResolutionMs = site.calendarPeriod.startMs;
  let terminalEndOfRunIndex = null;
  for (const incident of site.safetyIncidents) latestIncidentResolutionMs = Math.max(latestIncidentResolutionMs, incident.resolvedAtMs, incident.restartApprovedAtMs);
  for (const [index, checkpoint] of site.checkpoints.entries()) {
    const cpLabel = `${label}.checkpoints[${index}]`;
    exactKeys(checkpoint, ['checkpointId', 'sequence', 'previousHash', 'recordHash', 'scopeUniverseCommitmentSha256', 'atMs', 'horizonEndMs', 'status', 'closedAtMs', 'observationWatermarkMs', 'censoringReasonCode', 'incidentIds', 'expectedEventCount', 'actualEvents', 'lateEvents', 'production', 'candidate', ...(readiness ? ['outcomeWitnessChunkReference'] : [])], cpLabel);
    reference(checkpoint.checkpointId, `${cpLabel}.checkpointId`, 'ref', 96);
    integer(checkpoint.expectedEventCount, `${cpLabel}.expectedEventCount`);
    expectedEventCount = checkedAdd(expectedEventCount, checkpoint.expectedEventCount, `${label} expected event count`);
    let checkpointDeliveredEventCount = 0;
    if (checkpointIds.has(checkpoint.checkpointId)) fail(`${cpLabel}.checkpointId is duplicated`);
    checkpointIds.add(checkpoint.checkpointId);
    integer(checkpoint.sequence, `${cpLabel}.sequence`);
    if (checkpoint.sequence !== index) fail(`${cpLabel}.sequence is not contiguous`);
    hash(checkpoint.previousHash, `${cpLabel}.previousHash`);
    hash(checkpoint.recordHash, `${cpLabel}.recordHash`);
    if (checkpoint.scopeUniverseCommitmentSha256 !== scopeUniverseCommitmentSha256) fail(`${cpLabel}.scopeUniverseCommitmentSha256 does not match the pre-run freeze commitment`);
    if (checkpoint.previousHash !== previousRecordHash) fail(`${cpLabel}.previousHash breaks the append-only chain`);
    const { recordHash, ...recordBody } = checkpoint;
    if (sha256(stable(recordBody)) !== recordHash) fail(`${cpLabel}.recordHash does not match the checkpoint body`);
    previousRecordHash = recordHash;
    integer(checkpoint.atMs, `${cpLabel}.atMs`);
    integer(checkpoint.horizonEndMs, `${cpLabel}.horizonEndMs`);
    if (checkpoint.horizonEndMs !== checkpoint.atMs + protocol.observationAndOutcomeRules.outcomeHorizonMs) fail(`${cpLabel}.horizonEndMs does not match the frozen horizon`);
    const expectedAt = site.checkpoints[0].atMs + index * protocol.design.pilot.checkpointIntervalMs;
    if (checkpoint.atMs !== expectedAt) fail(`${cpLabel}.atMs violates the frozen checkpoint interval or ordering`);
    if (checkpoint.atMs < site.calendarPeriod.startMs || checkpoint.horizonEndMs > site.calendarPeriod.endMs) fail(`${cpLabel} lies outside the declared calendar period`);
    if (!['COMPLETE', 'CENSORED', 'UNRECONCILED'].includes(checkpoint.status)) fail(`${cpLabel}.status is invalid`);
    stringArray(checkpoint.incidentIds, `${cpLabel}.incidentIds`, { max: 1024 });
    for (const [incidentIndex, incidentId] of checkpoint.incidentIds.entries()) reference(incidentId, `${cpLabel}.incidentIds[${incidentIndex}]`, 'ref', 96);
    if (checkpoint.incidentIds.some((incidentId) => !incidentIds.has(incidentId))) fail(`${cpLabel}.incidentIds references an unknown incident`);
    if (!Array.isArray(checkpoint.lateEvents) || checkpoint.lateEvents.length > 1024) fail(`${cpLabel}.lateEvents is invalid`);
    const lateScopes = new Set();
    for (const [eventIndex, event] of checkpoint.lateEvents.entries()) {
      validateEvent(event, checkpoint, protocol, `${cpLabel}.lateEvents[${eventIndex}]`);
      if (checkpoint.closedAtMs === null || checkpoint.observationWatermarkMs === null || event.reconciledAtMs <= checkpoint.closedAtMs || event.reconciledAtMs <= checkpoint.observationWatermarkMs) fail(`${cpLabel}.lateEvents[${eventIndex}] is not later than closure and watermark`);
      if (lateScopes.has(event.scope)) fail(`${cpLabel}.lateEvents repeats a scope`);
      lateScopes.add(event.scope);
      checkpointDeliveredEventCount = checkedAdd(checkpointDeliveredEventCount, 1, `${cpLabel} delivered event count`);
      deliveredEventCount = checkedAdd(deliveredEventCount, 1, `${label} delivered event count`);
      reconciledEventCount = checkedAdd(reconciledEventCount, 1, `${label} reconciled event count`);
      lateEventCount = checkedAdd(lateEventCount, 1, `${label} late event count`);
      latestReconciledAtMs = Math.max(latestReconciledAtMs, event.reconciledAtMs);
    }
    if (checkpoint.status === 'COMPLETE') {
      if (checkpoint.censoringReasonCode !== null) fail(`${cpLabel}.censoringReasonCode must be null for COMPLETE`);
      integer(checkpoint.closedAtMs, `${cpLabel}.closedAtMs`);
      integer(checkpoint.observationWatermarkMs, `${cpLabel}.observationWatermarkMs`);
      const stableWatermarkMs = checkpoint.horizonEndMs + site.clockHandshake.observationReorderGraceMs + site.clockHandshake.uncertaintyMs;
      if (checkpoint.closedAtMs < checkpoint.horizonEndMs || checkpoint.observationWatermarkMs < stableWatermarkMs || checkpoint.closedAtMs < checkpoint.observationWatermarkMs) fail(`${cpLabel} closed before stable horizon coverage`);
      latestCheckpointClosureMs = Math.max(latestCheckpointClosureMs, checkpoint.closedAtMs, checkpoint.observationWatermarkMs);
      const observationEndMs = Math.max(checkpoint.horizonEndMs, checkpoint.closedAtMs, checkpoint.observationWatermarkMs);
      const overlappingIncidentIds = site.safetyIncidents.filter((incident) => intersects(checkpoint.atMs, observationEndMs, incident.pausedAtMs, incident.restartApprovedAtMs)).map((incident) => incident.incidentId);
      const restartNotStrictlyBeforeCheckpoint = site.safetyIncidents.some((incident) => checkpoint.atMs >= incident.pausedAtMs && checkpoint.atMs <= incident.restartApprovedAtMs);
      if (overlappingIncidentIds.length || checkpoint.incidentIds.length || restartNotStrictlyBeforeCheckpoint) fail(`${cpLabel} is COMPLETE but overlaps a safety incident or lacks strictly prior restart approval`);
      if (site.downtimeIntervals.some((interval) => intersects(checkpoint.atMs, observationEndMs, interval.startMs, interval.endMs))) fail(`${cpLabel} is COMPLETE but overlaps downtime`);
      if (!Array.isArray(checkpoint.actualEvents) || checkpoint.actualEvents.length > 1024) fail(`${cpLabel}.actualEvents is invalid`);
      const eventScopes = new Set();
      let previousObservedAt = checkpoint.atMs;
      for (const [eventIndex, event] of checkpoint.actualEvents.entries()) {
        validateEvent(event, checkpoint, protocol, `${cpLabel}.actualEvents[${eventIndex}]`);
        if (event.deliveredAtMs > checkpoint.closedAtMs || event.reconciledAtMs > checkpoint.closedAtMs || event.reconciledAtMs < checkpoint.observationWatermarkMs) fail(`${cpLabel}.actualEvents[${eventIndex}] was not available at closure`);
        if (lateScopes.has(event.scope)) fail(`${cpLabel}.actualEvents[${eventIndex}] was retroactively repaired by a late event`);
        if (event.observedAtMs < previousObservedAt) fail(`${cpLabel}.actualEvents is not chronological`);
        if (eventScopes.has(event.scope)) fail(`${cpLabel}.actualEvents repeats a scope hit in one window`);
        eventScopes.add(event.scope);
        previousObservedAt = event.observedAtMs;
        checkpointDeliveredEventCount = checkedAdd(checkpointDeliveredEventCount, 1, `${cpLabel} delivered event count`);
        deliveredEventCount = checkedAdd(deliveredEventCount, 1, `${label} delivered event count`);
        reconciledEventCount = checkedAdd(reconciledEventCount, 1, `${label} reconciled event count`);
        latestReconciledAtMs = Math.max(latestReconciledAtMs, event.reconciledAtMs);
      }
      availablePriorOutcomes.push({ availableAtMs: Math.max(checkpoint.closedAtMs, checkpoint.observationWatermarkMs), scopeCount: universe.length });
    } else {
      if (checkpoint.actualEvents !== null) fail(`${cpLabel} imputes or retains outcomes for a non-complete checkpoint`);
      code(checkpoint.censoringReasonCode, `${cpLabel}.censoringReasonCode`, 80);
      if (!['END_OF_RUN', 'DOWNTIME', 'OBSERVER_FAILURE', 'TECHNICAL_FAILURE'].includes(checkpoint.censoringReasonCode)) fail(`${cpLabel}.censoringReasonCode is invalid; granular withdrawal is forbidden`);
      if (checkpoint.status === 'CENSORED') {
        integer(checkpoint.closedAtMs, `${cpLabel}.closedAtMs`);
        integer(checkpoint.observationWatermarkMs, `${cpLabel}.observationWatermarkMs`);
        if (checkpoint.closedAtMs < checkpoint.atMs || checkpoint.observationWatermarkMs < checkpoint.atMs || checkpoint.observationWatermarkMs > checkpoint.closedAtMs) fail(`${cpLabel} has invalid censoring metadata`);
        latestCheckpointClosureMs = Math.max(latestCheckpointClosureMs, checkpoint.closedAtMs, checkpoint.observationWatermarkMs);
        const observationEndMs = Math.max(checkpoint.horizonEndMs, checkpoint.closedAtMs, checkpoint.observationWatermarkMs);
        const overlapsDowntime = site.downtimeIntervals.some((interval) => intersects(checkpoint.atMs, observationEndMs, interval.startMs, interval.endMs));
        const overlappingIncidentIds = site.safetyIncidents.filter((incident) => intersects(checkpoint.atMs, observationEndMs, incident.pausedAtMs, incident.restartApprovedAtMs)).map((incident) => incident.incidentId).sort();
        if (stable(checkpoint.incidentIds) !== stable(overlappingIncidentIds)) fail(`${cpLabel}.incidentIds do not match overlapping safety incidents`);
        if (overlappingIncidentIds.length && !['TECHNICAL_FAILURE', 'DOWNTIME'].includes(checkpoint.censoringReasonCode)) fail(`${cpLabel} overlaps a safety incident without technical censoring`);
        if (overlapsDowntime && checkpoint.censoringReasonCode !== 'DOWNTIME') fail(`${cpLabel} overlaps downtime without downtime censoring`);
        if (checkpoint.censoringReasonCode === 'DOWNTIME' && !intervalCovered(site.downtimeIntervals.map((interval) => [interval.startMs, interval.endMs]), checkpoint.atMs, observationEndMs)) fail(`${cpLabel} downtime censoring lacks a matching downtime interval`);
      } else {
        if (checkpoint.closedAtMs !== null || checkpoint.observationWatermarkMs !== null) fail(`${cpLabel} unreconciled metadata must be null`);
        const overlappingDowntime = site.downtimeIntervals.some((interval) => intersects(checkpoint.atMs, checkpoint.horizonEndMs, interval.startMs, interval.endMs));
        const overlappingIncidentIds = site.safetyIncidents.filter((incident) => intersects(checkpoint.atMs, checkpoint.horizonEndMs, incident.pausedAtMs, incident.restartApprovedAtMs)).map((incident) => incident.incidentId).sort();
        if (stable(checkpoint.incidentIds) !== stable(overlappingIncidentIds)) fail(`${cpLabel}.incidentIds do not match overlapping safety incidents`);
        if (overlappingIncidentIds.length && !['TECHNICAL_FAILURE', 'DOWNTIME'].includes(checkpoint.censoringReasonCode)) fail(`${cpLabel} overlaps a safety incident without technical censoring`);
        if (overlappingDowntime && checkpoint.censoringReasonCode !== 'DOWNTIME') fail(`${cpLabel} overlaps downtime without downtime censoring`);
        if (checkpoint.censoringReasonCode === 'DOWNTIME' && !intervalCovered(site.downtimeIntervals.map((interval) => [interval.startMs, interval.endMs]), checkpoint.atMs, checkpoint.horizonEndMs)) fail(`${cpLabel} downtime censoring lacks a matching downtime interval`);
      }
    }
    if (terminalEndOfRunIndex !== null && (checkpoint.status === 'COMPLETE' || checkpoint.censoringReasonCode !== 'END_OF_RUN')) fail(`${cpLabel} violates the END_OF_RUN terminal suffix that begins at checkpoint ${terminalEndOfRunIndex}`);
    if (checkpoint.censoringReasonCode === 'END_OF_RUN') terminalEndOfRunIndex ??= index;
    const checkpointMissingDeliveryCount = checkpoint.expectedEventCount - checkpointDeliveredEventCount;
    if (checkpointMissingDeliveryCount < 0) fail(`${cpLabel} event counts are not nested`);
    if (checkpointMissingDeliveryCount > 0 && !(checkpoint.status === 'UNRECONCILED' && ['OBSERVER_FAILURE', 'TECHNICAL_FAILURE', 'DOWNTIME'].includes(checkpoint.censoringReasonCode))) fail(`${cpLabel} has checkpoint-level missing deliveries without matching unreconciled evidence`);
    validateArm(checkpoint.production, universe, protocol, `${cpLabel}.production`, false, protocol.design.pilot.topK);
    validateArm(checkpoint.candidate, universe, protocol, `${cpLabel}.candidate`, true, protocol.design.pilot.topK);
  }
  availablePriorOutcomes.sort((left, right) => left.availableAtMs - right.availableAtMs);
  let priorScopeSamples = 0;
  let availableOutcomeIndex = 0;
  for (const [index, checkpoint] of site.checkpoints.entries()) {
    while (availableOutcomeIndex < availablePriorOutcomes.length && (readiness ? availablePriorOutcomes[availableOutcomeIndex].availableAtMs < checkpoint.atMs : availablePriorOutcomes[availableOutcomeIndex].availableAtMs <= checkpoint.atMs)) {
      priorScopeSamples += availablePriorOutcomes[availableOutcomeIndex].scopeCount;
      availableOutcomeIndex += 1;
    }
    const expectedPriorScopeSamples = readiness ? Math.min(priorScopeSamples, protocol.readinessAmendment.forecastBinding.calibrationWindowScopeSamples) : priorScopeSamples;
    if (checkpoint.candidate.priorScopeSamples !== expectedPriorScopeSamples) fail(`${label}.checkpoints[${index}].candidate.priorScopeSamples is not the count of temporally available prior scope samples`);
  }
  exactKeys(site.collectionSummary, ['startedAtMs', 'finalizedAtMs', 'shutdownDrained', 'progressWatermarkMs', 'expectedEventCount', 'deliveredEventCount', 'reconciledEventCount', 'quarantinedDeliveryCount'], `${label}.collectionSummary`);
  integer(site.collectionSummary.startedAtMs, `${label}.collectionSummary.startedAtMs`);
  integer(site.collectionSummary.finalizedAtMs, `${label}.collectionSummary.finalizedAtMs`);
  boolean(site.collectionSummary.shutdownDrained, `${label}.collectionSummary.shutdownDrained`);
  integer(site.collectionSummary.progressWatermarkMs, `${label}.collectionSummary.progressWatermarkMs`);
  integer(site.collectionSummary.expectedEventCount, `${label}.collectionSummary.expectedEventCount`);
  integer(site.collectionSummary.deliveredEventCount, `${label}.collectionSummary.deliveredEventCount`);
  integer(site.collectionSummary.reconciledEventCount, `${label}.collectionSummary.reconciledEventCount`);
  integer(site.collectionSummary.quarantinedDeliveryCount, `${label}.collectionSummary.quarantinedDeliveryCount`);
  if (latestCheckpointClosureMs > site.disposition.completedAtMs || latestIncidentResolutionMs > site.disposition.completedAtMs || site.disposition.completedAtMs <= latestReconciledAtMs || site.disposition.completedAtMs > site.collectionSummary.finalizedAtMs) fail(`${label}.disposition completion timing is inconsistent`);
  if (site.disposition.reviewerReference === site.collectorReference || site.disposition.reviewerReference === site.custody.custodianReference) fail(`${label}.disposition lacks an independent reviewer`);
  if (!site.collectionSummary.shutdownDrained || site.collectionSummary.startedAtMs > site.checkpoints[0].atMs || site.collectionSummary.finalizedAtMs < latestReconciledAtMs || site.collectionSummary.progressWatermarkMs < site.checkpoints.at(-1).horizonEndMs || site.collectionSummary.progressWatermarkMs > site.collectionSummary.finalizedAtMs) fail(`${label}.collectionSummary is incomplete`);
  if (site.collectionSummary.reconciledEventCount > site.collectionSummary.deliveredEventCount || site.collectionSummary.deliveredEventCount > site.collectionSummary.expectedEventCount) fail(`${label}.collectionSummary event counts are not nested`);
  if (site.collectionSummary.expectedEventCount !== expectedEventCount || site.collectionSummary.deliveredEventCount !== deliveredEventCount || site.collectionSummary.reconciledEventCount !== reconciledEventCount || site.collectionSummary.quarantinedDeliveryCount !== lateEventCount) fail(`${label}.collectionSummary event counts do not reconcile`);
  const missingDeliveryCount = site.collectionSummary.expectedEventCount - site.collectionSummary.deliveredEventCount;
  const checkpointSetSha256 = sha256(stable(site.checkpoints));
  const { checkpoints, custody, ...siteWithoutCustody } = site;
  const custodyMetadata = { ...custody };
  delete custodyMetadata.checkpointSetSha256;
  delete custodyMetadata.siteMetadataSha256;
  delete custodyMetadata.anchorSha256;
  const siteMetadataSha256 = sha256(stable({ ...siteWithoutCustody, custody: custodyMetadata }));
  if (site.custody.checkpointSetSha256 !== checkpointSetSha256 || site.custody.siteMetadataSha256 !== siteMetadataSha256 || site.custody.anchorSha256 !== previousRecordHash) fail(`${label}.custody anchor does not match the checkpoint set, site metadata, and chain`);
  const durationMs = site.checkpoints.at(-1).horizonEndMs - site.checkpoints[0].atMs;
  if (durationMs < protocol.design.pilot.minimumDurationDaysPerSite * 86_400_000) fail(`${label} does not meet the pilot minimum duration`);
  const counts = {
    total: site.checkpoints.length,
    completed: site.checkpoints.filter((checkpoint) => checkpoint.status === 'COMPLETE').length,
    censored: site.checkpoints.filter((checkpoint) => checkpoint.status === 'CENSORED').length,
    unreconciled: site.checkpoints.filter((checkpoint) => checkpoint.status === 'UNRECONCILED').length,
  };
  const censoringReasonCounts = Object.fromEntries(['END_OF_RUN', 'DOWNTIME', 'OBSERVER_FAILURE', 'TECHNICAL_FAILURE'].map((reason) => [reason, site.checkpoints.filter((checkpoint) => checkpoint.censoringReasonCode === reason).length]));
  const collection = {
    expectedEventCount: site.collectionSummary.expectedEventCount,
    deliveredEventCount,
    reconciledEventCount,
    missingDeliveryCount,
    quarantinedDeliveryCount: lateEventCount,
    deliveryRate: site.collectionSummary.expectedEventCount ? deliveredEventCount / site.collectionSummary.expectedEventCount : null,
    reconciliationRate: deliveredEventCount ? reconciledEventCount / deliveredEventCount : null,
    quarantineRate: deliveredEventCount ? lateEventCount / deliveredEventCount : null,
  };
  const commonCoreMetrics = { production: armMetrics(site.checkpoints, commonCore, 'production'), candidate: armMetrics(site.checkpoints, commonCore, 'candidate') };
  const fullUniverseMetrics = { production: armMetrics(site.checkpoints, universe, 'production'), candidate: armMetrics(site.checkpoints, universe, 'candidate') };
  const pairedBrierDelta = commonCoreMetrics.candidate.meanBrierScore === null || commonCoreMetrics.production.meanBrierScore === null ? null : commonCoreMetrics.candidate.meanBrierScore - commonCoreMetrics.production.meanBrierScore;
  const fullUniversePairedBrierDelta = fullUniverseMetrics.candidate.meanBrierScore === null || fullUniverseMetrics.production.meanBrierScore === null ? null : fullUniverseMetrics.candidate.meanBrierScore - fullUniverseMetrics.production.meanBrierScore;
  return {
    siteId: site.siteId,
    workflowClass: site.workflowClass,
    counts,
    censoringReasonCounts,
    collection,
    incidentCount: site.safetyIncidents.length,
    incidentAttestationSignatureCount: readiness ? site.incidentAttestations.reduce((sum, attestation) => sum + attestation.signatures.length, 0) : 0,
    controlsDeclared: true,
    durationMs,
    downtimeMs,
    downtimeRate: downtimeMs / (site.calendarPeriod.endMs - site.calendarPeriod.startMs),
    missingOutcomeRate: (counts.censored + counts.unreconciled) / counts.total,
    lateEventCount,
    scopeUniverseSha256: universeSha256,
    scopeUniverseFrozenAtMs: site.scopeUniverseFreeze.frozenAtMs,
    checkpointSetSha256,
    chainTipSha256: previousRecordHash,
    metrics: { commonCore: commonCoreMetrics, fullUniverse: fullUniverseMetrics },
    pairedBrierDelta,
    fullUniversePairedBrierDelta,
  };
}

function signedIndependent(payload, signatures, keys, allowedRoles, forbiddenReferences, count, label) {
  if (!Array.isArray(signatures) || signatures.length !== count) fail(`${label} requires ${count} signatures`);
  const references = [];
  for (const signature of signatures) {
    const key = verifyCanonical(signature, payload, keys);
    if (!allowedRoles.includes(key.role)) fail(`${label} has an unauthorized signer role`);
    if (forbiddenReferences.includes(key.keyReference) || forbiddenReferences.includes(key.identityReference)) fail(`${label} signer is not independent`);
    references.push(key.keyReference);
  }
  if (new Set(references).size !== count) fail(`${label} signers must be distinct`);
  return references;
}

function matchOutcomeEvent(event, observationLedger, usedLedgerEvents, label) {
  const matches = observationLedger.filter((observation) => observation.scope === event.scope && observation.observedAtMs === event.observedAtMs);
  if (matches.length === 0) fail(`${label} witnessed outcome lacks a matching observation-ledger event`);
  if (matches.length > 1) fail(`${label} witnessed outcome has an ambiguous observation-ledger match`);
  const match = matches[0];
  if (usedLedgerEvents.has(match.eventReference)) fail(`${label} witnessed outcome reuses an observation-ledger event`);
  if (match.availableAtMs > event.deliveredAtMs || match.stableAtMs > event.reconciledAtMs) fail(`${label} witnessed outcome lacks an available and stable observation-ledger event`);
  usedLedgerEvents.add(match.eventReference);
  return match.eventReference;
}

function validateReadinessSite(site, baseResult, protocol, evidence, keys, label) {
  const amendment = protocol.readinessAmendment;
  const collector = site.collectorReference;
  if (!Array.isArray(site.observationLedger) || site.observationLedger.length > 100_000) fail(`${label}.observationLedger is invalid`);
  const eventReferences = new Set();
  for (const [index, observation] of site.observationLedger.entries()) {
    exactKeys(observation, ['scope', 'observedAtMs', 'availableAtMs', 'stableAtMs', 'eventReference'], `${label}.observationLedger[${index}]`);
    string(observation.scope, `${label}.observationLedger[${index}].scope`, 1, 64);
    if (!scopePattern.test(observation.scope) || isExcludedScope(observation.scope, protocol)) fail(`${label}.observationLedger contains an invalid or excluded scope`);
    for (const field of ['observedAtMs', 'availableAtMs', 'stableAtMs']) integer(observation[field], `${label}.observationLedger[${index}].${field}`);
    if (observation.availableAtMs < observation.observedAtMs || observation.stableAtMs < observation.observedAtMs) fail(`${label}.observationLedger availability precedes observation`);
    reference(observation.eventReference, `${label}.observationLedger[${index}].eventReference`, 'event', 96);
    if (eventReferences.has(observation.eventReference)) fail(`${label}.observationLedger duplicates an event reference`);
    eventReferences.add(observation.eventReference);
  }
  if (site.observationLedger.length === 0) fail(`${label} first-observation evidence is missing`);
  const firstObservationAtMs = Math.min(...site.observationLedger.map((observation) => observation.observedAtMs));
  const lastObservationAtMs = Math.max(...site.observationLedger.map((observation) => observation.observedAtMs));
  if (firstObservationAtMs < site.collectionSummary.startedAtMs || firstObservationAtMs > site.checkpoints[0].atMs || lastObservationAtMs > site.calendarPeriod.endMs || firstObservationAtMs < site.calendarPeriod.startMs) fail(`${label} observation window is not contained in collection and calendar prerequisites`);
  const usedLedgerEvents = new Set();
  exactKeys(site.consent, ['recordSha256', 'consentVersion', 'grantedAtMs', 'withdrawnAtMs', 'retentionDays', 'retentionApprovalReference', 'purpose', 'dataClasses', 'signature'], `${label}.consent`);
  hash(site.consent.recordSha256, `${label}.consent.recordSha256`);
  if (site.consent.consentVersion !== protocol.readinessAmendment.revision) fail(`${label}.consent has an unsupported version`);
  integer(site.consent.grantedAtMs, `${label}.consent.grantedAtMs`);
  if (site.consent.withdrawnAtMs !== null) fail(`${label} granular withdrawal cannot be scored as COMPLETED`);
  integer(site.consent.retentionDays, `${label}.consent.retentionDays`, 1, 365);
  reference(site.consent.retentionApprovalReference, `${label}.consent.retentionApprovalReference`, 'ref');
  if (site.consent.retentionApprovalReference !== site.controls.retentionApprovalReference) fail(`${label}.consent retention approval mismatch`);
  if (!['SYNTHETIC_SHADOW_METADATA_ONLY', 'AUTHORIZED_SHADOW_METADATA_ONLY'].includes(site.consent.purpose)) fail(`${label}.consent purpose is invalid`);
  stringArray(site.consent.dataClasses, `${label}.consent.dataClasses`, { sorted: true });
  if (stable(site.consent.dataClasses) !== stable(['EXTENSION_SCOPE', 'OPAQUE_REFERENCES', 'TIMESTAMPS'])) fail(`${label}.consent permits excessive data classes`);
  const consentSigner = verifyCanonical(site.consent.signature, withoutSignatures(site.consent), keys);
  if (consentSigner.role !== 'CONSENT_OFFICER' || consentSigner.keyReference === collector || consentSigner.identityReference === collector) fail(`${label}.consent is self-attested`);
  const consentPrerequisites = [site.scopeUniverseFreeze.frozenAtMs, site.clockHandshake.handshakeAtMs, evidence.study.frozenAtMs, evidence.assignmentManifest.frozenAtMs, site.collectionSummary.startedAtMs, firstObservationAtMs, site.checkpoints[0].atMs];
  if (consentPrerequisites.some((atMs) => site.consent.grantedAtMs > atMs)) fail(`${label}.consent was not effective before every collection prerequisite`);

  const chunkByReference = new Map();
  const witnessIdentityReferences = new Set();
  const witnessKeyReferences = new Set();
  const outcomeForbiddenReferences = [collector, site.custody.custodianReference, ...site.forecastProvenance.modelOperatorReferences, ...site.safetyIncidents.map((incident) => incident.reviewerReference)];
  if (!Array.isArray(site.outcomeWitnessChunks) || site.outcomeWitnessChunks.length < 1 || site.outcomeWitnessChunks.length > 100) fail(`${label}.outcomeWitnessChunks is invalid`);
  for (const [chunkIndex, chunk] of site.outcomeWitnessChunks.entries()) {
    exactKeys(chunk, ['chunkReference', 'startSequence', 'endSequence', 'outcomes', 'signatures'], `${label}.outcomeWitnessChunks[${chunkIndex}]`);
    reference(chunk.chunkReference, `${label}.outcomeWitnessChunks[${chunkIndex}].chunkReference`, 'witness', 96);
    if (chunkByReference.has(chunk.chunkReference)) fail(`${label} duplicates an outcome witness chunk`);
    chunkByReference.set(chunk.chunkReference, chunk);
    integer(chunk.startSequence, `${label}.outcomeWitnessChunks[${chunkIndex}].startSequence`);
    integer(chunk.endSequence, `${label}.outcomeWitnessChunks[${chunkIndex}].endSequence`);
    if (chunk.endSequence < chunk.startSequence || chunk.endSequence - chunk.startSequence + 1 > amendment.outcomeWitnesses.maximumOutcomesPerSignedChunk || !Array.isArray(chunk.outcomes) || chunk.outcomes.length !== chunk.endSequence - chunk.startSequence + 1) fail(`${label} outcome witness chunk bounds or coverage are invalid`);
    const chunkOutcomeIds = new Set();
    for (const outcome of chunk.outcomes) {
      if (chunkOutcomeIds.has(outcome.checkpointId)) fail(`${label} outcome witness chunk duplicates a checkpoint outcome`);
      chunkOutcomeIds.add(outcome.checkpointId);
      exactKeys(outcome, ['checkpointId', 'closedAtMs', 'observationWatermarkMs', 'actualEvents', 'lateEvents', 'eventReferences', 'witnessIdentities'], `${label}.outcomeWitnessChunks[${chunkIndex}].outcome`);
      if (!Array.isArray(outcome.witnessIdentities) || outcome.witnessIdentities.length !== amendment.outcomeWitnesses.requiredIndependentSignaturesPerOutcomeChunk) fail(`${label} outcome witness identities are missing`);
      for (const witnessIdentity of outcome.witnessIdentities) {
        exactKeys(witnessIdentity, ['keyReference', 'identityReference'], `${label} outcome witness identity`);
        reference(witnessIdentity.keyReference, `${label} outcome witness keyReference`, 'key');
        reference(witnessIdentity.identityReference, `${label} outcome witness identityReference`, 'ref');
        const registered = keys.find((key) => key.keyReference === witnessIdentity.keyReference && key.identityReference === witnessIdentity.identityReference && key.role === 'WITNESS');
        if (!registered) fail(`${label} outcome witness identity is not a registered independent witness`);
        if (outcomeForbiddenReferences.includes(registered.identityReference) || outcomeForbiddenReferences.includes(registered.keyReference)) fail(`${label} outcome witness is a model operator or incident reviewer`);
        witnessIdentityReferences.add(registered.identityReference);
        witnessKeyReferences.add(registered.keyReference);
      }
      if (new Set(outcome.witnessIdentities.map((entry) => entry.keyReference)).size !== outcome.witnessIdentities.length) fail(`${label} outcome witness identities must be distinct`);
      const checkpoint = site.checkpoints[outcome.checkpointId ? site.checkpoints.findIndex((entry) => entry.checkpointId === outcome.checkpointId) : -1];
      if (!checkpoint || checkpoint.sequence < chunk.startSequence || checkpoint.sequence > chunk.endSequence || checkpoint.status !== 'COMPLETE') fail(`${label} outcome witness refers to an invalid checkpoint`);
      if (stable(outcome.actualEvents) !== stable(checkpoint.actualEvents) || stable(outcome.lateEvents) !== stable(checkpoint.lateEvents) || outcome.closedAtMs !== checkpoint.closedAtMs || outcome.observationWatermarkMs !== checkpoint.observationWatermarkMs) fail(`${label} outcome witness conflicts with collector outcome`);
      exactKeys(outcome.eventReferences, ['actualEvents', 'lateEvents'], `${label} outcome eventReferences`);
      for (const field of ['actualEvents', 'lateEvents']) {
        if (!Array.isArray(outcome.eventReferences[field]) || outcome.eventReferences[field].length !== checkpoint[field].length) fail(`${label} outcome eventReferences do not cover ${field}`);
        for (const [eventIndex, eventReference] of outcome.eventReferences[field].entries()) {
          reference(eventReference, `${label} outcome eventReferences.${field}[${eventIndex}]`, 'event', 96);
          const expectedReference = matchOutcomeEvent(checkpoint[field][eventIndex], site.observationLedger, usedLedgerEvents, `${label} outcome ${field}[${eventIndex}]`);
          if (eventReference !== expectedReference) fail(`${label} signed outcome event reference does not match the observation ledger`);
        }
      }
    }
    const witnessSigners = signedIndependent({ siteId: site.siteId, chunkReference: chunk.chunkReference, outcomes: chunk.outcomes }, chunk.signatures, keys, ['WITNESS'], outcomeForbiddenReferences, amendment.outcomeWitnesses.requiredIndependentSignaturesPerOutcomeChunk, `${label} outcome witness chunk`);
    if (!chunk.outcomes.every((outcome) => stable(outcome.witnessIdentities.map((entry) => entry.keyReference).sort()) === stable([...witnessSigners].sort()))) fail(`${label} signed witness identities do not match the payload`);
  }
  let witnessCursor = 0;
  const witnessedCheckpoints = [];
  for (const checkpoint of site.checkpoints) {
    if (checkpoint.status !== 'COMPLETE') {
      if (checkpoint.outcomeWitnessChunkReference !== null) fail(`${label} non-complete checkpoint has a witnessed outcome`);
      continue;
    }
    while (witnessCursor < site.outcomeWitnessChunks.length && site.outcomeWitnessChunks[witnessCursor].endSequence < checkpoint.sequence) witnessCursor += 1;
    const chunk = site.outcomeWitnessChunks[witnessCursor];
    if (!chunk || checkpoint.sequence < chunk.startSequence || checkpoint.outcomeWitnessChunkReference !== chunk.chunkReference || !chunk.outcomes.some((outcome) => outcome.checkpointId === checkpoint.checkpointId)) fail(`${label} COMPLETE checkpoint lacks independent outcome witnesses`);
    witnessedCheckpoints.push(checkpoint);
  }

  const siteCollectorSignature = verifyCanonical(site.collectorSignature, collectorPayload(site), keys);
  if (siteCollectorSignature.role !== 'COLLECTOR' || siteCollectorSignature.identityReference !== site.collectorReference) fail(`${label} site collector envelope signature is invalid`);

  const universe = [...site.scopeUniverse.commonCore, ...site.scopeUniverse.extras].sort();
  const witnessedCheckpointIds = new Set(site.outcomeWitnessChunks.flatMap((chunk) => chunk.outcomes.map((outcome) => outcome.checkpointId)));
  const forecasts = replayForecasts({ checkpoints: site.checkpoints, observationLedger: site.observationLedger, universe, calibrationRule: amendment.forecastBinding, witnessedCheckpointIds });
  for (const checkpoint of site.checkpoints) {
    if (site.observationLedger.some((observation) => observation.stableAtMs <= checkpoint.atMs && observation.observedAtMs > checkpoint.horizonEndMs)) fail(`${label} forecast input contains a future-horizon observation`);
    const expected = forecasts.get(checkpoint.checkpointId);
    if (stable(checkpoint.production) !== stable(expected.production) || stable(checkpoint.candidate) !== stable(expected.candidate)) fail(`${label} forecast model/version/calibration replay mismatch at ${checkpoint.sequence}`);
  }
  if (exposureAssignment({ studyId: evidence.study.studyId, assignmentSeed: evidence.study.assignmentSeed, siteId: site.siteId, workflowClass: site.workflowClass }) !== site.exposureArm) fail(`${label} exposure assignment replay mismatch`);

  const telemetry = site.operationalTelemetry;
  exactKeys(telemetry, ['heartbeatRecords', 'progressRecords', 'technicalPauses'], `${label}.operationalTelemetry`);
  for (const [recordKind, records] of [['heartbeatRecords', telemetry.heartbeatRecords], ['progressRecords', telemetry.progressRecords]]) {
    if (!Array.isArray(records) || records.length < site.checkpoints.length || records.length > 100_000) fail(`${label}.operationalTelemetry.${recordKind} is invalid`);
    let previousAtMs = site.collectionSummary.startedAtMs - 1;
    let previousWatermarkMs = -1;
    for (const [recordIndex, record] of records.entries()) {
      exactKeys(record, recordKind === 'heartbeatRecords' ? ['atMs'] : ['atMs', 'watermarkMs'], `${label}.operationalTelemetry.${recordKind}[${recordIndex}]`);
      integer(record.atMs, `${label}.operationalTelemetry.${recordKind}.atMs`);
      if (record.atMs <= previousAtMs || record.atMs < site.collectionSummary.startedAtMs || record.atMs > site.collectionSummary.finalizedAtMs) fail(`${label}.operationalTelemetry.${recordKind} is not monotonic and bounded`);
      previousAtMs = record.atMs;
      if (recordKind === 'progressRecords') {
        integer(record.watermarkMs, `${label}.operationalTelemetry.${recordKind}.watermarkMs`);
        if (record.watermarkMs < previousWatermarkMs || record.watermarkMs > record.atMs) fail(`${label}.operationalTelemetry progress watermark is not monotonic and causal`);
        previousWatermarkMs = record.watermarkMs;
      }
    }
  }
  if (!Array.isArray(telemetry.technicalPauses) || telemetry.technicalPauses.length > 1024) fail(`${label}.operationalTelemetry.technicalPauses is invalid`);
  const auditExclusions = [collector, site.custody.custodianReference, ...witnessIdentityReferences, ...witnessKeyReferences];
  let previousPauseEndMs = site.calendarPeriod.startMs;
  for (const [pauseIndex, pause] of telemetry.technicalPauses.entries()) {
    exactKeys(pause, ['pauseId', 'startMs', 'endMs', 'reasonCode', 'restartApprovedAtMs', 'restartApprovalReference', 'evidenceSha256', 'signatures'], `${label}.operationalTelemetry.technicalPauses[${pauseIndex}]`);
    reference(pause.pauseId, `${label} technical pauseId`, 'ref');
    integer(pause.startMs, `${label} technical pause.startMs`);
    integer(pause.endMs, `${label} technical pause.endMs`);
    code(pause.reasonCode, `${label} technical pause.reasonCode`);
    if (!['HEARTBEAT_OR_WATERMARK_FAILURE', 'ROLLING_DELIVERY_RATE_BELOW_MINIMUM', 'ROLLING_DOWNTIME_RATE_EXCEEDED', 'STOP_RULE_CONSECUTIVE_UNRECONCILED_EXCEEDED'].includes(pause.reasonCode)) fail(`${label} technical pause reason is invalid`);
    integer(pause.restartApprovedAtMs, `${label} technical pause.restartApprovedAtMs`);
    reference(pause.restartApprovalReference, `${label} technical pause.restartApprovalReference`, 'ref');
    hash(pause.evidenceSha256, `${label} technical pause.evidenceSha256`);
    if (pause.startMs < previousPauseEndMs || pause.endMs <= pause.startMs || pause.restartApprovedAtMs <= pause.endMs || pause.restartApprovedAtMs > site.collectionSummary.finalizedAtMs) fail(`${label} technical pause intervals or restart ordering are invalid`);
    previousPauseEndMs = pause.endMs;
    if (!intervalCovered(site.downtimeIntervals.map((interval) => [interval.startMs, interval.endMs]), pause.startMs, pause.endMs)) fail(`${label} technical pause lacks downtime accounting`);
    if (site.checkpoints.some((checkpoint) => checkpoint.status === 'COMPLETE' && intersects(checkpoint.atMs, Math.max(checkpoint.horizonEndMs, checkpoint.closedAtMs, checkpoint.observationWatermarkMs), pause.startMs, pause.endMs))) fail(`${label} COMPLETE horizon overlaps a technical pause`);
    signedIndependent(withoutSignatures(pause), pause.signatures, keys, ['AUDITOR'], [...auditExclusions, ...site.safetyIncidents.map((incident) => incident.reviewerReference)], 2, `${label} technical pause restart`);
  }
  const technicalGates = evaluateRollingTechnicalGates({
    checkpoints: site.checkpoints, downtimeIntervals: site.downtimeIntervals, operationalTelemetry: telemetry,
    startMs: site.checkpoints[0].atMs, endMs: site.collectionSummary.finalizedAtMs,
    limits: { ...amendment.pilotToMainGates, ...amendment.pilotToMainGates.rollingTechnicalGates },
    reorderGraceMs: site.clockHandshake.observationReorderGraceMs, uncertaintyMs: site.clockHandshake.uncertaintyMs,
  });
  if (technicalGates.firstStopRequiredAtMs !== null) {
    if (!telemetry.technicalPauses.some((pause) => pause.startMs <= technicalGates.firstStopRequiredAtMs && pause.endMs >= technicalGates.firstStopRequiredAtMs && pause.restartApprovedAtMs > technicalGates.firstStopRequiredAtMs)) fail(`${label} rolling technical breach lacks a documented pause covering ${technicalGates.firstStopRequiredAtMs}: ${technicalGates.failures.join(',')}`);
    for (const checkpoint of site.checkpoints) {
      if (checkpoint.atMs < technicalGates.firstStopRequiredAtMs || checkpoint.status !== 'COMPLETE') continue;
      if (!telemetry.technicalPauses.some((pause) => pause.startMs <= technicalGates.firstStopRequiredAtMs && pause.endMs >= technicalGates.firstStopRequiredAtMs && pause.restartApprovedAtMs > technicalGates.firstStopRequiredAtMs && pause.restartApprovedAtMs < checkpoint.atMs && pause.endMs <= checkpoint.atMs)) fail(`${label} COMPLETE horizon lacks signed restart strictly after a rolling technical breach`);
    }
  }

  const custody = site.custodyManifest;
  exactKeys(custody, ['manifest', 'custodianSignature', 'auditSignatures'], `${label}.custodyManifest`);
  exactKeys(custody.manifest, ['siteId', 'sequence', 'createdAtMs', 'appendOnly', 'checkpointSetSha256', 'chainTipSha256', 'observationLedgerSha256', 'operationalTelemetrySha256', 'downtimeIntervalsSha256', 'chunks'], `${label}.custodyManifest.manifest`);
  if (custody.manifest.siteId !== site.siteId || custody.manifest.sequence !== 1 || !custody.manifest.appendOnly || custody.manifest.createdAtMs < site.collectionSummary.finalizedAtMs) fail(`${label} custody manifest is invalid`);
  if (custody.manifest.checkpointSetSha256 !== baseResult.checkpointSetSha256 || custody.manifest.chainTipSha256 !== baseResult.chainTipSha256 || custody.manifest.observationLedgerSha256 !== sha256(stable(site.observationLedger)) || custody.manifest.operationalTelemetrySha256 !== sha256(stable(site.operationalTelemetry)) || custody.manifest.downtimeIntervalsSha256 !== sha256(stable(site.downtimeIntervals))) fail(`${label} custody manifest content mismatch`);
  let nextSequence = 0;
  for (const chunk of custody.manifest.chunks) {
    exactKeys(chunk, ['startSequence', 'endSequence', 'recordCount', 'sha256'], `${label}.custody chunk`);
    integer(chunk.startSequence, `${label}.custody chunk.startSequence`);
    integer(chunk.endSequence, `${label}.custody chunk.endSequence`);
    integer(chunk.recordCount, `${label}.custody chunk.recordCount`, 1);
    if (chunk.startSequence !== nextSequence || chunk.endSequence < chunk.startSequence || chunk.recordCount !== chunk.endSequence - chunk.startSequence + 1 || chunk.endSequence >= site.checkpoints.length) fail(`${label} custody chunk ranges are not contiguous append-only ranges`);
    if (sha256(stable(site.checkpoints.slice(chunk.startSequence, chunk.endSequence + 1))) !== chunk.sha256) fail(`${label} custody chunk hash mismatch`);
    nextSequence = chunk.endSequence + 1;
  }
  if (nextSequence !== site.checkpoints.length) fail(`${label} custody chunks do not cover the checkpoint ledger`);
  verifyCanonical(custody.custodianSignature, custody.manifest, keys);
  const custodianKey = keys.find((key) => key.keyReference === custody.custodianSignature.keyReference);
  if (custodianKey.role !== 'CUSTODIAN' || custodianKey.identityReference !== site.custody.custodianReference || custodianKey.identityReference === collector) fail(`${label} custody signer is not the independent custodian`);
  const independentAuditExclusions = auditExclusions;
  signedIndependent(custody.manifest, custody.auditSignatures, keys, ['AUDITOR'], independentAuditExclusions, 2, `${label} independent custody audit`);

  exactKeys(site.controlAttestation, ['containmentTestSha256', 'killSwitchTestSha256', 'preTraversalFilteringConfirmed', 'symlinksSkipped', 'signatures'], `${label}.controlAttestation`);
  if (site.controlAttestation.containmentTestSha256 !== site.controls.containmentTestSha256 || site.controlAttestation.killSwitchTestSha256 !== site.controls.killSwitchTestSha256 || site.controlAttestation.preTraversalFilteringConfirmed !== site.controls.preTraversalFilteringConfirmed || site.controlAttestation.symlinksSkipped !== site.controls.symlinksSkipped) fail(`${label} control attestation conflicts with declared controls`);
  signedIndependent(withoutSignatures(site.controlAttestation), site.controlAttestation.signatures, keys, ['AUDITOR'], [collector, site.custody.custodianReference, ...site.outcomeWitnessChunks.flatMap((chunk) => chunk.signatures.map((signature) => signature.keyReference))], 2, `${label} independent control audit`);
  if (!Array.isArray(site.incidentAttestations) || site.incidentAttestations.length !== site.safetyIncidents.length) fail(`${label} every incident requires independent resolution and restart attestations`);
  for (const [index, attestation] of site.incidentAttestations.entries()) {
    exactKeys(attestation, ['incidentId', 'resolutionSha256', 'restartApprovalReference', 'restartEvidenceSha256', 'signatures'], `${label}.incidentAttestations[${index}]`);
    const incident = site.safetyIncidents[index];
    if (attestation.incidentId !== incident.incidentId || attestation.resolutionSha256 !== incident.resolutionSha256 || attestation.restartApprovalReference !== incident.restartApprovalReference || attestation.restartEvidenceSha256 !== incident.restartEvidenceSha256) fail(`${label} incident attestation conflicts with incident record`);
    signedIndependent(withoutSignatures(attestation), attestation.signatures, keys, ['AUDITOR'], [collector, site.custody.custodianReference, incident.reviewerReference, ...site.outcomeWitnessChunks.flatMap((chunk) => chunk.signatures.map((signature) => signature.keyReference))], 2, `${label} independent incident audit`);
  }

  const dueAtMs = site.collectionSummary.finalizedAtMs + site.consent.retentionDays * 86_400_000;
  exactKeys(site.retentionReceipt, ['siteId', 'dueAtMs', 'disposedAtMs', 'status', 'recordSha256', 'signatures'], `${label}.retentionReceipt`);
  if (site.retentionReceipt.siteId !== site.siteId || site.retentionReceipt.dueAtMs !== dueAtMs || site.retentionReceipt.disposedAtMs < site.collectionSummary.finalizedAtMs || site.retentionReceipt.disposedAtMs > dueAtMs || !['DELETED', 'APPROVED_AGGREGATE_RETAINED'].includes(site.retentionReceipt.status)) fail(`${label} retention receipt violates bounded retention`);
  hash(site.retentionReceipt.recordSha256, `${label}.retentionReceipt.recordSha256`);
  signedIndependent(withoutSignatures(site.retentionReceipt), site.retentionReceipt.signatures, keys, ['AUDITOR'], independentAuditExclusions, 2, `${label} retention audit`);

  const commonCore = site.scopeUniverse.commonCore;
  const metrics = {
    commonCore: { production: { ...baseResult.metrics.commonCore.production }, candidate: { ...baseResult.metrics.commonCore.candidate } },
    fullUniverse: { production: { ...baseResult.metrics.fullUniverse.production }, candidate: { ...baseResult.metrics.fullUniverse.candidate } },
  };
  for (const [universeName, scopes] of [['commonCore', commonCore], ['fullUniverse', universe]]) {
    for (const arm of ['production', 'candidate']) {
      const pairs = witnessedCheckpoints.flatMap((checkpoint) => scopes.map((scope) => ({ probability: checkpoint[arm].probabilities[scope], outcome: checkpoint.actualEvents.some((event) => event.scope === scope) ? 1 : 0 })));
      metrics[universeName][arm].calibration = calibrationInterceptSlope(pairs);
    }
  }
  const eligibleOpportunityCheckpoints = witnessedCheckpoints.filter((checkpoint) => checkpoint.actualEvents.some((event) => universe.includes(event.scope)));
  const proactiveLatencies = site.exposureArm === 'PROACTIVE' ? witnessedCheckpoints.flatMap((checkpoint) => checkpoint.production.alerts
    .filter((scope) => universe.includes(scope) && checkpoint.actualEvents.some((event) => event.scope === scope))
    .map((scope) => checkpoint.actualEvents.find((event) => event.scope === scope).observedAtMs - checkpoint.atMs)) : [];
  const onDemandLatencies = site.exposureArm === 'ON_DEMAND' ? eligibleOpportunityCheckpoints.map(() => 0) : [];
  const latencyValues = [...proactiveLatencies, ...onDemandLatencies];
  const { failures: rollingFailures, firstStopRequiredAtMs, minimumRollingDeliveryRate, maximumRollingDowntimeRate: maximumRolling24hDowntimeRate, maximumConsecutiveUnreconciled: consecutiveUnreconciled } = technicalGates;
  const gateFailures = [...rollingFailures];
  if (baseResult.missingOutcomeRate > amendment.pilotToMainGates.maximumMissingOutcomeRatePerSite) gateFailures.push('MISSING_OUTCOME_RATE_EXCEEDED');
  if (baseResult.downtimeRate > amendment.pilotToMainGates.maximumDowntimeRatePerSite) gateFailures.push('DOWNTIME_RATE_EXCEEDED');
  if ((baseResult.collection.deliveryRate ?? 0) < amendment.pilotToMainGates.minimumDeliveryRatePerSite) gateFailures.push('DELIVERY_RATE_BELOW_MINIMUM');
  if (site.safetyIncidents.some((incident) => incident.pausedAtMs - incident.atMs > amendment.pilotToMainGates.maximumPauseDelayMs)) gateFailures.push('INCIDENT_PAUSE_DELAY_EXCEEDED');
  return {
    ...baseResult,
    exposureArm: site.exposureArm,
    deploymentLatencyMs: { mean: latencyValues.length ? latencyValues.reduce((sum, value) => sum + value, 0) / latencyValues.length : null, count: latencyValues.length, method: site.exposureArm === 'PROACTIVE' ? 'FIRST_WITNESSED_EVENT_MINUS_FORECAST' : 'ON_DEMAND_ZERO_RETROSPECTIVE_LATENCY' },
    eligibleProactiveAlertOpportunities: site.exposureArm === 'PROACTIVE' ? eligibleOpportunityCheckpoints.length : 0,
    proactiveShadowAlertCount: site.exposureArm === 'PROACTIVE' ? metrics.fullUniverse.production.alertCount : 0,
    onDemandDetectionCount: onDemandLatencies.length,
    maximumRolling24hDowntimeRate,
    actualInterruptionCount: 0,
    interruptionBenefitEstimable: false,
    consecutiveUnreconciledMaximum: consecutiveUnreconciled,
    minimumRollingDeliveryRate,
    firstRollingStopRequiredAtMs: firstStopRequiredAtMs,
    rollingTechnicalGateEvaluations: technicalGates.checkpointGateEvaluations,
    witnessedOutcomeCount: witnessedCheckpoints.length,
    forecastReplayMatched: true,
    calibrationReplayMatched: true,
    consentAndRetentionVerified: true,
    custodyAndIndependentAuditVerified: true,
    metrics,
    gateFailures,
  };
}

function validateCohort(cohort, sites, independenceReviewerReference, label) {
  exactKeys(cohort, ['screenedSiteCount', 'consentedSiteCount', 'startedSiteCount', 'completedSiteCount', 'withdrawnSiteCount', 'excludedSiteCount', 'records'], label);
  for (const key of ['screenedSiteCount', 'consentedSiteCount', 'startedSiteCount', 'completedSiteCount', 'withdrawnSiteCount', 'excludedSiteCount']) integer(cohort[key], `${label}.${key}`);
  if (!Array.isArray(cohort.records) || cohort.records.length > 10_000) fail(`${label}.records is invalid`);
  const counts = { screened: sites.length, consented: sites.length, started: sites.length, completed: sites.length, withdrawn: 0, excluded: 0 };
  const granularTokens = new Set([independenceReviewerReference]);
  for (const site of sites) {
    for (const value of [site.siteId, site.consentReference, site.collectorReference, site.independenceClass, site.workflowClass, site.custody.custodianReference, site.custody.anchorReference, site.scopeUniverseFreeze.commitmentReference, site.controls.containmentReviewerReference, site.controls.killSwitchReviewerReference, site.controls.retentionApprovalReference, site.disposition.reviewerReference]) granularTokens.add(value);
    for (const incident of site.safetyIncidents) for (const value of [incident.incidentId, incident.reviewerReference, incident.restartApprovalReference]) granularTokens.add(value);
    for (const checkpoint of site.checkpoints) granularTokens.add(checkpoint.checkpointId);
  }
  let quarantinedDeliveryCount = 0;
  for (const [index, record] of cohort.records.entries()) {
    const recordLabel = `${label}.records[${index}]`;
    exactKeys(record, ['status', 'count', 'atMs', 'reasonCode', 'reviewerReference', 'quarantinedDeliveryCount', 'approvalReference'], recordLabel);
    if (!['SCREENED_OUT_AGGREGATE_ONLY', 'CONSENTED_NOT_STARTED_AGGREGATE_ONLY', 'WITHDRAWN_AGGREGATE_ONLY', 'EXCLUDED_BEFORE_START_AGGREGATE_ONLY', 'EXCLUDED_AFTER_START_AGGREGATE_ONLY'].includes(record.status)) fail(`${recordLabel}.status is invalid`);
    integer(record.count, `${recordLabel}.count`, 1);
    integer(record.atMs, `${recordLabel}.atMs`);
    code(record.reasonCode, `${recordLabel}.reasonCode`, 80);
    reference(record.reviewerReference, `${recordLabel}.reviewerReference`, 'ref');
    integer(record.quarantinedDeliveryCount, `${recordLabel}.quarantinedDeliveryCount`);
    if (granularTokens.has(record.reviewerReference) || (record.approvalReference !== null && granularTokens.has(record.approvalReference))) fail(`${recordLabel} aggregate-only reference reuses a granular site identity token`);
    if (record.status === 'SCREENED_OUT_AGGREGATE_ONLY') {
      if (record.reasonCode !== 'INELIGIBLE_AGGREGATE_ONLY' || record.quarantinedDeliveryCount !== 0 || record.approvalReference !== null) fail(`${recordLabel} has invalid screened-out disposition data`);
      counts.excluded = checkedAdd(counts.excluded, record.count, `${label} excluded count`);
    } else if (record.status === 'CONSENTED_NOT_STARTED_AGGREGATE_ONLY') {
      if (!['CONSENT_NOT_OBTAINED', 'CONSENT_WITHDRAWN_BEFORE_START'].includes(record.reasonCode) || record.quarantinedDeliveryCount !== 0 || record.approvalReference !== null) fail(`${recordLabel} has invalid not-started disposition data`);
      if (record.reasonCode === 'CONSENT_WITHDRAWN_BEFORE_START') {
        counts.consented = checkedAdd(counts.consented, record.count, `${label} consented count`);
        counts.withdrawn = checkedAdd(counts.withdrawn, record.count, `${label} withdrawn count`);
      }
    } else if (record.status === 'WITHDRAWN_AGGREGATE_ONLY') {
      if (record.reasonCode !== 'STUDY_WITHDRAWN') fail(`${recordLabel} has an invalid withdrawal reason`);
      reference(record.approvalReference, `${recordLabel}.approvalReference`, 'ref');
      if (record.reviewerReference === record.approvalReference) fail(`${recordLabel} aggregate-only approval is not independently reviewed`);
      counts.consented = checkedAdd(counts.consented, record.count, `${label} consented count`);
      counts.started = checkedAdd(counts.started, record.count, `${label} started count`);
      counts.withdrawn = checkedAdd(counts.withdrawn, record.count, `${label} withdrawn count`);
      quarantinedDeliveryCount = checkedAdd(quarantinedDeliveryCount, record.quarantinedDeliveryCount, `${label} quarantined delivery count`);
    } else {
      if (!['PRIVACY_OR_CONTAINMENT_EXCLUSION', 'TECHNICAL_EXCLUSION'].includes(record.reasonCode)) fail(`${recordLabel} has an invalid exclusion reason`);
      reference(record.approvalReference, `${recordLabel}.approvalReference`, 'ref');
      if (record.reviewerReference === record.approvalReference) fail(`${recordLabel} aggregate-only approval is not independently reviewed`);
      counts.consented = checkedAdd(counts.consented, record.count, `${label} consented count`);
      counts.excluded = checkedAdd(counts.excluded, record.count, `${label} excluded count`);
      if (record.status === 'EXCLUDED_AFTER_START_AGGREGATE_ONLY') {
        counts.started = checkedAdd(counts.started, record.count, `${label} started count`);
        quarantinedDeliveryCount = checkedAdd(quarantinedDeliveryCount, record.quarantinedDeliveryCount, `${label} quarantined delivery count`);
      } else if (record.quarantinedDeliveryCount !== 0) fail(`${recordLabel} cannot quarantine deliveries before start`);
    }
    counts.screened = checkedAdd(counts.screened, record.count, `${label} screened count`);
  }
  if (cohort.screenedSiteCount !== counts.screened || cohort.consentedSiteCount !== counts.consented || cohort.startedSiteCount !== counts.started || cohort.completedSiteCount !== counts.completed || cohort.withdrawnSiteCount !== counts.withdrawn || cohort.excludedSiteCount !== counts.excluded) fail(`${label} summary counts do not reconcile with aggregate-only records and scored sites`);
  if (counts.completed !== sites.length) fail(`${label} completed count does not reconcile with scored sites`);
  return { ...counts, aggregateOnlyRecordCount: cohort.records.length, quarantinedDeliveryCount };
}

function externalAnchorSignature(payload, signature, publicKeyHex) {
  if (!signature || signature.algorithm !== 'ED25519' || !/^[a-f0-9]{128}$/.test(signature.signatureHex ?? '')) fail('Invalid external trust-anchor signature');
  if (!crypto.verify(null, Buffer.from(stable(payload)), keyObject(publicKeyHex), Buffer.from(signature.signatureHex, 'hex'))) fail('External trust-anchor signature mismatch');
}

function replayReadinessEvidence(evidence, protocol, protocolSha256, candidateSha256, options) {
  const amendment = protocol.readinessAmendment;
  exactKeys(evidence, ['schemaVersion', 'phase', 'protocolSha256', 'candidateSha256', 'commonCoreScopes', 'claim', 'independenceAudit', 'cohort', 'sites', 'authorization', 'study', 'keyRegistry', 'keyGovernance', 'assignmentManifest', 'mainProtocolLock', 'withdrawalAudits', 'collectorSignature'], 'evidence');
  if (evidence.schemaVersion !== '1.4.0-independent-natural-shadow-evidence') fail('Unsupported readiness evidence schema');
  if (evidence.phase !== 'PILOT' || evidence.claim !== 'PILOT_VARIANCE_AND_FEASIBILITY_ONLY_NO_EFFICACY_CLAIM') fail('Readiness evidence must remain a non-efficacy pilot');
  if (evidence.protocolSha256 !== protocolSha256 || evidence.candidateSha256 !== candidateSha256) fail('Readiness evidence frozen hash mismatch');
  exactKeys(evidence.authorization, ['mode', 'syntheticOnly', 'deploymentAuthorized', 'recruitmentAuthorized', 'realUserDataCollectionAuthorized'], 'evidence.authorization');
  if (evidence.authorization.mode !== 'SYNTHETIC_ONLY' || !evidence.authorization.syntheticOnly || evidence.authorization.deploymentAuthorized || evidence.authorization.recruitmentAuthorized || evidence.authorization.realUserDataCollectionAuthorized) fail('NO_DEPLOYMENT_RECRUITMENT_CONSENT_OR_DATA_COLLECTION_AUTHORIZED: only synthetic evidence is accepted');
  stringArray(evidence.commonCoreScopes, 'evidence.commonCoreScopes', { min: 1, sorted: true, scope: true });
  if (evidence.commonCoreScopes.some((scope) => isExcludedScope(scope, protocol))) fail('Readiness common core contains an excluded scope');
  exactKeys(evidence.study, ['studyId', 'assignmentSeed', 'frozenAtMs', 'protocolSha256', 'allocationManifestSha256', 'codeManifest'], 'evidence.study');
  reference(evidence.study.studyId, 'evidence.study.studyId', 'study');
  integer(evidence.study.assignmentSeed, 'evidence.study.assignmentSeed');
  integer(evidence.study.frozenAtMs, 'evidence.study.frozenAtMs');
  if (evidence.study.protocolSha256 !== protocolSha256) fail('Study protocol hash mismatch');
  exactKeys(evidence.study.codeManifest, ['replayModuleSha256', 'cryptoModuleSha256', 'collectorSha256'], 'evidence.study.codeManifest');
  if (evidence.study.codeManifest.replayModuleSha256 !== fileSha256(path.join(benchmarkRoot, 'independent-natural-shadow-replay.mjs')) || evidence.study.codeManifest.cryptoModuleSha256 !== fileSha256(path.join(benchmarkRoot, 'independent-natural-shadow-crypto.mjs'))) fail('Frozen replay implementation hash mismatch');
  const collectorPath = path.join(path.dirname(benchmarkRoot), '..', 'scripts', 'collect-independent-natural-shadow.mjs');
  if (evidence.study.codeManifest.collectorSha256 !== fileSha256(collectorPath)) fail('Frozen collector implementation hash mismatch');
  if (!Array.isArray(evidence.keyRegistry) || evidence.keyRegistry.length < 8 || evidence.keyRegistry.length > 64) fail('Readiness key registry is invalid');
  const keyReferences = new Set();
  const roles = new Set(['COLLECTOR', 'WITNESS', 'CUSTODIAN', 'AUDITOR', 'CONSENT_OFFICER', 'STUDY_CHAIR']);
  for (const key of evidence.keyRegistry) {
    exactKeys(key, ['keyReference', 'identityReference', 'role', 'publicKeyHex', 'synthetic'], 'keyRegistry entry');
    reference(key.keyReference, 'keyRegistry.keyReference', 'key');
    reference(key.identityReference, 'keyRegistry.identityReference', 'ref');
    if (keyReferences.has(key.keyReference)) fail('Duplicate key reference');
    keyReferences.add(key.keyReference);
    if (!roles.has(key.role) || !/^[a-f0-9]{64}$/.test(key.publicKeyHex) || key.synthetic !== true) fail('Only explicitly synthetic public signing keys are accepted');
    keyObject(key.publicKeyHex);
  }
  exactKeys(evidence.keyGovernance, ['keyReferences', 'frozenAtMs', 'signatures', 'externalTrustAnchorSignature'], 'evidence.keyGovernance');
  stringArray(evidence.keyGovernance.keyReferences, 'evidence.keyGovernance.keyReferences', { sorted: true });
  if (stable(evidence.keyGovernance.keyReferences) !== stable([...keyReferences].sort())) fail('Key governance does not cover the exact registry');
  integer(evidence.keyGovernance.frozenAtMs, 'evidence.keyGovernance.frozenAtMs');
  if (evidence.keyGovernance.frozenAtMs > evidence.study.frozenAtMs) fail('Key governance postdates study freeze');
  signedIndependent(withoutSignatures(evidence.keyGovernance), evidence.keyGovernance.signatures, evidence.keyRegistry, ['AUDITOR'], [], 2, 'key governance');
  if (options.trustAnchorPublicKeyHex !== undefined || options.trustAnchorPublicKeyPath !== undefined) {
    let anchor = options.trustAnchorPublicKeyHex;
    if (options.trustAnchorPublicKeyPath !== undefined) {
      const bytes = fs.readFileSync(path.resolve(options.trustAnchorPublicKeyPath));
      if (bytes.includes(Buffer.from('PRIVATE KEY'))) fail('Trust anchor must be public, never a private key');
      anchor = crypto.createPublicKey(bytes).export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
    }
    externalAnchorSignature(withoutSignatures(evidence.keyGovernance), evidence.keyGovernance.externalTrustAnchorSignature, anchor);
  } else if (evidence.keyGovernance.externalTrustAnchorSignature !== null) fail('External trust-anchor signature lacks an explicitly supplied public anchor');

  exactKeys(evidence.assignmentManifest, ['studyId', 'assignmentSeed', 'frozenAtMs', 'entries', 'signatures'], 'evidence.assignmentManifest');
  if (evidence.assignmentManifest.studyId !== evidence.study.studyId || evidence.assignmentManifest.assignmentSeed !== evidence.study.assignmentSeed || evidence.assignmentManifest.frozenAtMs > evidence.study.frozenAtMs) fail('Assignment manifest is not frozen before the study');
  if (!Array.isArray(evidence.assignmentManifest.entries) || evidence.assignmentManifest.entries.length !== evidence.sites.length) fail('Assignment manifest site coverage mismatch');
  for (const entry of evidence.assignmentManifest.entries) {
    exactKeys(entry, ['siteId', 'workflowClass', 'arm'], 'assignment entry');
    if (!['PROACTIVE', 'ON_DEMAND'].includes(entry.arm)) fail('Invalid exposure arm');
    const site = evidence.sites.find((candidate) => candidate.siteId === entry.siteId);
    if (!site || site.workflowClass !== entry.workflowClass || site.exposureArm !== entry.arm) fail('Assignment manifest conflicts with site assignment');
    if (exposureAssignment({ studyId: evidence.study.studyId, assignmentSeed: evidence.study.assignmentSeed, siteId: entry.siteId, workflowClass: entry.workflowClass }) !== entry.arm) fail('Deterministic exposure assignment mismatch');
  }
  if (sha256(stable(withoutSignatures(evidence.assignmentManifest))) !== evidence.study.allocationManifestSha256) fail('Allocation manifest hash mismatch');
  signedIndependent(withoutSignatures(evidence.assignmentManifest), evidence.assignmentManifest.signatures, evidence.keyRegistry, ['STUDY_CHAIR', 'AUDITOR'], [], 2, 'allocation freeze');
  if (new Set(evidence.assignmentManifest.entries.map((entry) => entry.arm)).size !== 2) fail('Two-arm collector must include both exposure arms');

  exactKeys(evidence.mainProtocolLock, ['status', 'protocolSha256', 'codeManifestSha256', 'mainAmendmentReference', 'outcomesUnblinded', 'signature'], 'evidence.mainProtocolLock');
  if (evidence.mainProtocolLock.status !== 'LOCKED_NOT_AUTHORIZED' || evidence.mainProtocolLock.protocolSha256 !== protocolSha256 || evidence.mainProtocolLock.codeManifestSha256 !== sha256(stable(evidence.study.codeManifest)) || evidence.mainProtocolLock.mainAmendmentReference !== null || evidence.mainProtocolLock.outcomesUnblinded !== false) fail('Main protocol must remain locked and unauthorized');
  const chair = verifyCanonical(evidence.mainProtocolLock.signature, withoutSignatures(evidence.mainProtocolLock), evidence.keyRegistry);
  if (chair.role !== 'STUDY_CHAIR') fail('Main protocol lock lacks an independent study-chair signature');

  exactKeys(evidence.independenceAudit, ['reviewerReference', 'passed', 'sharedUsers', 'sharedOutcomeSources'], 'evidence.independenceAudit');
  reference(evidence.independenceAudit.reviewerReference, 'evidence.independenceAudit.reviewerReference', 'ref');
  if (!evidence.independenceAudit.passed || evidence.independenceAudit.sharedUsers || evidence.independenceAudit.sharedOutcomeSources) fail('Readiness independence audit failed');
  if (!Array.isArray(evidence.sites) || evidence.sites.length !== protocol.design.pilot.independentSites) fail('Readiness pilot must contain exactly four sites');
  if (evidence.sites.some((site) => evidence.study.frozenAtMs >= site.checkpoints[0].atMs || evidence.assignmentManifest.frozenAtMs >= site.checkpoints[0].atMs)) fail('Study and assignment freezes must precede all forecasts');
  const siteResults = evidence.sites.map((site, index) => {
    const base = validateSite(site, protocol, evidence.commonCoreScopes, `evidence.sites[${index}]`, true);
    const result = validateReadinessSite(site, base, protocol, evidence, evidence.keyRegistry, `evidence.sites[${index}]`);
    if (evidence.independenceAudit.reviewerReference === site.collectorReference || evidence.independenceAudit.reviewerReference === site.custody.custodianReference) fail('Independence reviewer is not independent');
    return result;
  });
  const siteIds = new Set();
  const consentReferences = new Set();
  const independenceClasses = new Set();
  const workflowClasses = new Set();
  const rootFingerprints = new Set();
  const eventReferences = new Set();
  const observationWindows = [];
  const calendarWindows = [];
  for (const site of evidence.sites) {
    if (siteIds.has(site.siteId) || consentReferences.has(site.consentReference) || independenceClasses.has(site.independenceClass) || workflowClasses.has(site.workflowClass) || rootFingerprints.has(site.rootFingerprint)) fail('Readiness sites are not independent users, workflows, or roots');
    siteIds.add(site.siteId); consentReferences.add(site.consentReference); independenceClasses.add(site.independenceClass); workflowClasses.add(site.workflowClass); rootFingerprints.add(site.rootFingerprint);
    if (site.collectionSummary.startedAtMs < site.calendarPeriod.startMs || site.collectionSummary.finalizedAtMs > site.calendarPeriod.endMs) fail('Collection lifecycle is outside its declared calendar period');
    const firstObservation = Math.min(...site.observationLedger.map((observation) => observation.observedAtMs));
    const lastObservation = Math.max(...site.observationLedger.map((observation) => observation.observedAtMs));
    const window = [firstObservation, Math.max(firstObservation + 1, lastObservation)];
    if (observationWindows.some((other) => intersects(...window, ...other))) fail('Semantic observation windows overlap across sites');
    if (calendarWindows.some((other) => intersects(site.calendarPeriod.startMs, site.calendarPeriod.endMs, ...other))) fail('Semantic calendar periods overlap across sites');
    observationWindows.push(window); calendarWindows.push([site.calendarPeriod.startMs, site.calendarPeriod.endMs]);
    for (const operator of site.forecastProvenance.modelOperatorReferences) {
      if (!evidence.keyRegistry.some((key) => key.identityReference === operator)) fail('Model operator identity is not registered');
    }
    for (const observation of site.observationLedger) {
      if (eventReferences.has(observation.eventReference)) fail('Observation event reference reused across sites');
      eventReferences.add(observation.eventReference);
    }
  }
  const cohortCounts = validateCohort(evidence.cohort, evidence.sites, evidence.independenceAudit.reviewerReference, 'evidence.cohort');
  if (!Array.isArray(evidence.withdrawalAudits)) fail('Withdrawal audits must be an array');
  const withdrawalRecords = evidence.cohort.records.map((record, index) => ({ record, index })).filter(({ record }) => record.status === 'WITHDRAWN_AGGREGATE_ONLY' || record.reasonCode === 'CONSENT_WITHDRAWN_BEFORE_START');
  if (evidence.withdrawalAudits.length !== withdrawalRecords.length) fail('Every aggregate withdrawal requires an enforceable signed audit');
  for (const [auditIndex, audit] of evidence.withdrawalAudits.entries()) {
    exactKeys(audit, ['recordIndex', 'withdrawnAtMs', 'quarantinedDeliveryCount', 'postWithdrawalCollectionCount', 'disposedAtMs', 'recordSha256', 'signatures'], `withdrawalAudits[${auditIndex}]`);
    integer(audit.recordIndex, `withdrawalAudits[${auditIndex}].recordIndex`);
    const withdrawal = withdrawalRecords[auditIndex];
    if (!withdrawal || withdrawal.index !== audit.recordIndex || audit.withdrawnAtMs !== withdrawal.record.atMs || audit.quarantinedDeliveryCount !== withdrawal.record.quarantinedDeliveryCount || audit.postWithdrawalCollectionCount !== 0 || audit.disposedAtMs < audit.withdrawnAtMs) fail('Withdrawal was not stopped, quarantined, and disposed without completion relabeling');
    hash(audit.recordSha256, `withdrawalAudits[${auditIndex}].recordSha256`);
    if (audit.recordSha256 !== sha256(stable(withdrawal.record))) fail('Withdrawal audit does not commit to the exact aggregate withdrawal record');
    signedIndependent(withoutSignatures(audit), audit.signatures, evidence.keyRegistry, ['AUDITOR'], [], 2, 'withdrawal enforcement audit');
  }
  const collectorSignature = verifyCanonical(evidence.collectorSignature, withoutSignatures(evidence), evidence.keyRegistry);
  if (collectorSignature.role !== 'COLLECTOR') fail('Collector envelope signature is invalid');

  const siteDeltas = siteResults.map((site) => site.pairedBrierDelta);
  const analysisComplete = siteDeltas.every(Number.isFinite);
  const completeCaseMean = mean(siteDeltas);
  const uncertainty = analysisComplete ? pairedUncertainty(siteDeltas) : pairedUncertainty([]);
  const gateFailures = [...new Set(siteResults.flatMap((site) => site.gateFailures))];
  const technicalPilotGatePassed = gateFailures.length === 0;
  const planning = amendment.pilotToMainGates.sampleSizePlanning;
  const zAlpha = 1.959963984540054;
  const zPower = 0.8416212335729143;
  const requiredMainSites = uncertainty.siteDifferenceVariance === null ? null : Math.max(4, Math.ceil(((zAlpha + zPower) ** 2 * uncertainty.siteDifferenceVariance * planning.designEffect) / (planning.minimumDetectableBrierDifference ** 2) / (1 - planning.attritionAllowance)));
  const workflowClassCount = new Set(evidence.sites.map((site) => site.workflowClass)).size;
  const periodCount = new Set(evidence.sites.map((site) => `${site.calendarPeriod.startMs}:${site.calendarPeriod.endMs}`)).size;
  return {
    schemaVersion: '1.4.0-independent-natural-shadow-replay-report',
    status: 'PASS',
    phase: 'PILOT',
    evidenceClass: 'SYNTHETIC_SIGNED_TWO_ARM_TECHNICAL_PILOT_NOT_DEPLOYMENT_OR_HUMAN_EVIDENCE',
    authorization: evidence.authorization,
    protocolSha256,
    candidateCodeSha256: candidateSha256,
    evidenceSha256: sha256(stable(evidence)),
    siteCount: siteResults.length,
    scoredSiteCount: analysisComplete ? siteDeltas.length : 0,
    checkpointCounts: {
      total: safeSum(siteResults.map((site) => site.counts.total), 'checkpoint total'),
      completed: safeSum(siteResults.map((site) => site.counts.completed), 'completed checkpoint total'),
      censored: safeSum(siteResults.map((site) => site.counts.censored), 'censored checkpoint total'),
      unreconciled: safeSum(siteResults.map((site) => site.counts.unreconciled), 'unreconciled checkpoint total'),
    },
    cohortCounts,
    exposureArmSiteCounts: Object.fromEntries(['PROACTIVE', 'ON_DEMAND'].map((arm) => [arm, siteResults.filter((site) => site.exposureArm === arm).length])),
    exposureLatencyAnalysis: Object.fromEntries(['PROACTIVE', 'ON_DEMAND'].map((arm) => {
      const sitesInArm = siteResults.filter((site) => site.exposureArm === arm);
      const values = sitesInArm.map((site) => site.deploymentLatencyMs.mean).filter(Number.isFinite);
      return [arm, {
        siteCount: values.length, meanSiteDeploymentLatencyMs: mean(values), siteValues: values,
        eligibleAlertOpportunities: safeSum(sitesInArm.map((site) => site.eligibleProactiveAlertOpportunities), 'arm opportunities'),
        siteFalseAlertsPerForecastExposureHour: sitesInArm.map((site) => site.metrics.fullUniverse.production.falseAlertsPerHour),
        siteFalseAlertsPerCompleteScoredHour: sitesInArm.map((site) => site.metrics.fullUniverse.production.falseAlertsPerScoredHour),
      }];
    })),
    crossArmPairedComparisonIdentified: false,
    crossArmComparisonLimit: 'One exposure arm per site identifies site-level arm-conditional latency, false-alert, and opportunity summaries only; paired cross-arm effects are not identified.',
    interruptionAnalysis: { actualInterruptionCount: 0, eligibleProactiveAlertOpportunities: safeSum(siteResults.map((site) => site.eligibleProactiveAlertOpportunities), 'proactive opportunities'), proactiveShadowAlertCount: safeSum(siteResults.map((site) => site.proactiveShadowAlertCount), 'proactive shadow alerts'), interruptionBenefitEstimable: false },
    primaryEstimand: protocol.analysis.primaryEstimand,
    metricDefinitions: amendment.metricDefinitions,
    analysisComplete,
    meanSiteCommonCorePairedBrierDelta: analysisComplete ? completeCaseMean : null,
    meanSiteFullUniversePairedBrierDelta: analysisComplete ? mean(siteResults.map((site) => site.fullUniversePairedBrierDelta)) : null,
    conservativeSensitivity: { rule: 'Missing site pairs receive worst permissible +1; no outcome imputed as success', meanSiteCommonCorePairedBrierDelta: analysisComplete ? completeCaseMean : (siteDeltas.filter(Number.isFinite).reduce((sum, value) => sum + value, 0) + siteResults.length - siteDeltas.filter(Number.isFinite).length) / siteResults.length },
    uncertainty,
    siteResults,
    integrityChecks: {
      protocolHashPinned: true,
      codeHashesMatched: true,
      collectorEnvelopeVerified: true,
      keyGovernanceVerified: true,
      externalTrustAnchorVerified: options.trustAnchorPublicKeyHex !== undefined || options.trustAnchorPublicKeyPath !== undefined,
      outcomeWitnessSignaturesVerified: true,
      outcomeConflictsRejected: true,
      forecastModelsReplayed: true,
      forecastInputTimingReplayed: true,
      calibrationGammaFitReplayed: true,
      consentRecordsVerified: true,
      retentionReceiptsVerified: true,
      withdrawalEnforcementVerified: true,
      custodyChunkHashesReplayed: true,
      independentCustodyAuditSignaturesVerified: true,
      assignmentReplayed: true,
      siteLevelAggregationRecomputed: true,
      naturalDeploymentEstablished: false,
    },
    technicalPilotGatePassed,
    technicalPilotGateScope: technicalPilotGatePassed ? 'SYNTHETIC_TECHNICAL_READINESS_ONLY' : 'FAILED',
    technicalPilotGateFailures: gateFailures,
    pilotToMainTransition: {
      authorized: false,
      status: technicalPilotGatePassed ? 'BLOCKED_SEPARATE_AUTHORIZED_FROZEN_AMENDMENT_REQUIRED' : 'FAIL_CLOSED_NO_MAIN',
      requiredMainSites,
      planning,
      workflowClassCount,
      periodCount,
      workflowGatePassed: workflowClassCount >= 4,
      periodGatePassed: periodCount >= 2,
      mainProtocolLocked: true,
      mainProtocolChangeAfterOutcomeUnblindingProhibited: true,
    },
    completionAudit: { objective: '世界上最好的主动智能', status: 'NOT_ACHIEVED', worldBestEstablished: false, naturalDeploymentEstablished: false, humanTrustEstablished: false, independentSuperiorityEstablished: false },
    replayLimits: [
      'Synthetic signatures demonstrate verifier mechanics only; they do not prove independent natural-world custody.',
      'No deployment, recruitment, real-user data collection, intervention, human trust, efficacy, superiority, or world-best claim is established.',
      'Main collection remains blocked by the frozen authorization guard and requires a separately authorized amendment and external trust anchor.',
    ],
  };
}

export function replayIndependentNaturalShadow(evidence, options = {}) {
  object(options, 'options');
  for (const key of Object.keys(options)) {
    if (!['protocolPath', 'trustAnchorPublicKeyHex', 'trustAnchorPublicKeyPath'].includes(key)) fail(`options contains unsupported key ${key}`);
  }
  const protocolPath = path.resolve(options.protocolPath ?? canonicalProtocolPath);
  const protocolBytes = Buffer.from(readBoundedUtf8File(protocolPath, 1024 * 1024, 'Protocol'), 'utf8');
  const protocolSha256 = sha256(protocolBytes);
  if (protocolSha256 !== canonicalProtocolSha256) fail('Unsupported frozen protocol hash');
  const protocol = strictJson(protocolBytes.toString('utf8'));
  if (protocol.schemaVersion !== '1.0.0-independent-natural-shadow-deployment-protocol' || protocol.status !== 'PROTOCOL_ONLY_NOT_EXECUTED' || protocol.authorizationStatus !== 'NO_DEPLOYMENT_RECRUITMENT_CONSENT_OR_DATA_COLLECTION_AUTHORIZED' || protocol.completionAudit.status !== 'NOT_ACHIEVED' || protocol.completionAudit.worldBestEstablished !== false) fail('Unsupported frozen protocol or authorization guard');
  const candidateSha256 = protocol.design.forecastArms.find((arm) => arm.id === 'frozen-candidate').candidateSha256;
  if (fileSha256(canonicalCandidatePath) !== candidateSha256) fail('Frozen candidate code hash mismatch');
  rejectForbiddenData(evidence);
  if (evidence?.schemaVersion === '1.4.0-independent-natural-shadow-evidence') return replayReadinessEvidence(evidence, protocol, protocolSha256, candidateSha256, options);
  exactKeys(evidence, ['schemaVersion', 'phase', 'protocolSha256', 'candidateSha256', 'commonCoreScopes', 'claim', 'independenceAudit', 'cohort', 'sites'], 'evidence');
  if (evidence.schemaVersion !== '1.3.0-independent-natural-shadow-evidence') fail('Unsupported evidence schema');
  if (evidence.phase === 'MAIN') fail('MAIN study requires a separately frozen amendment and is not accepted by this pilot verifier');
  if (evidence.phase !== 'PILOT') fail('Evidence phase must be PILOT');
  if (evidence.protocolSha256 !== protocolSha256) fail('Evidence protocol hash mismatch');
  if (evidence.candidateSha256 !== candidateSha256) fail('Evidence candidate hash mismatch');
  stringArray(evidence.commonCoreScopes, 'evidence.commonCoreScopes', { min: 1, sorted: true, scope: true });
  if (evidence.commonCoreScopes.some((scope) => isExcludedScope(scope, protocol))) fail('evidence.commonCoreScopes contains a privacy-excluded scope');
  if (evidence.claim !== 'PILOT_VARIANCE_AND_FEASIBILITY_ONLY_NO_EFFICACY_CLAIM') fail('Pilot evidence makes an efficacy or superiority claim');
  exactKeys(evidence.independenceAudit, ['reviewerReference', 'passed', 'sharedUsers', 'sharedOutcomeSources'], 'evidence.independenceAudit');
  reference(evidence.independenceAudit.reviewerReference, 'evidence.independenceAudit.reviewerReference', 'ref');
  boolean(evidence.independenceAudit.passed, 'evidence.independenceAudit.passed');
  boolean(evidence.independenceAudit.sharedUsers, 'evidence.independenceAudit.sharedUsers');
  boolean(evidence.independenceAudit.sharedOutcomeSources, 'evidence.independenceAudit.sharedOutcomeSources');
  if (!evidence.independenceAudit.passed || evidence.independenceAudit.sharedUsers || evidence.independenceAudit.sharedOutcomeSources) fail('Site independence audit failed');
  if (!Array.isArray(evidence.sites) || evidence.sites.length !== protocol.design.pilot.independentSites) fail('Pilot must contain exactly four independent sites');
  const siteIds = new Set();
  const consentReferences = new Set();
  const independenceClasses = new Set();
  const rootFingerprints = new Set();
  const checkpointIds = new Set();
  const siteResults = evidence.sites.map((site, index) => {
    const result = validateSite(site, protocol, evidence.commonCoreScopes, `evidence.sites[${index}]`);
    if (siteIds.has(site.siteId)) fail('Duplicate siteId');
    if (consentReferences.has(site.consentReference)) fail('Duplicate consentReference');
    if (independenceClasses.has(site.independenceClass)) fail('Pilot sites are not independent users or organizations');
    if (rootFingerprints.has(site.rootFingerprint)) fail('Pilot sites share a root fingerprint');
    if (site.forecastProvenance.candidateSha256 !== candidateSha256) fail(`Site ${site.siteId} candidate hash mismatch`);
    for (const checkpoint of site.checkpoints) {
      if (checkpointIds.has(checkpoint.checkpointId)) fail('Duplicate checkpointId across sites');
      checkpointIds.add(checkpoint.checkpointId);
    }
    siteIds.add(site.siteId);
    consentReferences.add(site.consentReference);
    independenceClasses.add(site.independenceClass);
    rootFingerprints.add(site.rootFingerprint);
    return result;
  });
  if (evidence.sites.some((site) => evidence.independenceAudit.reviewerReference === site.collectorReference || evidence.independenceAudit.reviewerReference === site.custody.custodianReference)) fail('Independence reviewer must be separate from collectors and custodians');
  const cohortCounts = validateCohort(evidence.cohort, evidence.sites, evidence.independenceAudit.reviewerReference, 'evidence.cohort');
  const siteDeltas = siteResults.map((site) => site.pairedBrierDelta).filter((value) => Number.isFinite(value));
  const fullUniverseSiteDeltas = siteResults.map((site) => site.fullUniversePairedBrierDelta).filter((value) => Number.isFinite(value));
  const analysisComplete = siteDeltas.length === siteResults.length;
  const completeCaseMean = mean(siteDeltas);
  const uncertainty = analysisComplete ? pairedUncertainty(siteDeltas) : pairedUncertainty([]);
  const conservativeMean = analysisComplete ? completeCaseMean : (siteDeltas.reduce((sum, value) => sum + value, 0) + siteResults.length - siteDeltas.length) / siteResults.length;
  return {
    schemaVersion: '1.3.0-independent-natural-shadow-replay-report',
    status: 'PASS',
    evidenceClass: 'STRUCTURAL_METRIC_AND_HASH_CHAIN_REPLAY_NOT_EXTERNAL_CUSTODY_OR_DEPLOYMENT_PROOF',
    phase: 'PILOT',
    claim: evidence.claim,
    protocolSha256,
    candidateCodeSha256: candidateSha256,
    evidenceSha256: sha256(stable(evidence)),
    siteCount: siteResults.length,
    scoredSiteCount: siteDeltas.length,
    missingSitePairCount: siteResults.length - siteDeltas.length,
    checkpointCounts: {
      total: safeSum(siteResults.map((site) => site.counts.total), 'checkpoint total'),
      completed: safeSum(siteResults.map((site) => site.counts.completed), 'completed checkpoint total'),
      censored: safeSum(siteResults.map((site) => site.counts.censored), 'censored checkpoint total'),
      unreconciled: safeSum(siteResults.map((site) => site.counts.unreconciled), 'unreconciled checkpoint total'),
    },
    cohortCounts,
    operationalTotals: {
      censoringReasonCounts: Object.fromEntries(['END_OF_RUN', 'DOWNTIME', 'OBSERVER_FAILURE', 'TECHNICAL_FAILURE'].map((reason) => [reason, safeSum(siteResults.map((site) => site.censoringReasonCounts[reason]), `${reason} checkpoint total`)])),
      expectedEventCount: safeSum(siteResults.map((site) => site.collection.expectedEventCount), 'operational expected event total'),
      deliveredEventCount: safeSum(siteResults.map((site) => site.collection.deliveredEventCount), 'operational delivered event total'),
      reconciledEventCount: safeSum(siteResults.map((site) => site.collection.reconciledEventCount), 'operational reconciled event total'),
      missingDeliveryCount: safeSum(siteResults.map((site) => site.collection.missingDeliveryCount), 'operational missing delivery total'),
      quarantinedDeliveryCount: checkedAdd(safeSum(siteResults.map((site) => site.collection.quarantinedDeliveryCount), 'operational quarantined delivery total'), cohortCounts.quarantinedDeliveryCount, 'operational plus cohort quarantined delivery total'),
      incidentCount: safeSum(siteResults.map((site) => site.incidentCount), 'incident total'),
    },
    primaryEstimand: protocol.analysis.primaryEstimand,
    protocolWordingConflict: {
      designPrimaryEndpoint: protocol.design.primaryEndpoint,
      analysisPrimaryEstimand: protocol.analysis.primaryEstimand,
      replayConvention: 'REPLAY_USES_ANALYSIS_PRIMARY_ESTIMAND_COMMON_CORE_AND_REPORTS_FULL_UNIVERSE_SEPARATELY',
      protocolAmendmentAuthorized: false,
    },
    aggregation: 'Compute each site mean first, then average site-level paired candidate-minus-production Brier differences; checkpoints are never pooled as independent replicates.',
    analysisComplete,
    analysisStatus: analysisComplete ? 'COMPLETE_FOUR_SITE_PAIRED_ANALYSIS' : 'INCOMPLETE_NO_UNQUALIFIED_PRIMARY_ESTIMATE',
    meanSiteCommonCorePairedBrierDelta: analysisComplete ? completeCaseMean : null,
    completeCaseMeanSiteCommonCorePairedBrierDelta: completeCaseMean,
    meanSiteFullUniversePairedBrierDelta: analysisComplete ? mean(fullUniverseSiteDeltas) : null,
    completeCaseMeanSiteFullUniversePairedBrierDelta: mean(fullUniverseSiteDeltas),
    conservativeSensitivity: {
      status: analysisComplete ? 'NOT_REQUIRED_ALL_SITE_PAIRS_PRESENT' : 'REQUIRED_MISSING_SITE_PAIRS',
      rule: 'Assign each missing site the worst permissible paired Brier difference of +1; no outcome is imputed as success.',
      meanSiteCommonCorePairedBrierDelta: conservativeMean,
    },
    uncertainty,
    siteResults,
    integrityChecks: {
      protocolHashPinned: true,
      candidateCodeHashMatched: true,
      checkpointHashChainsReplayed: true,
      scopeUniverseMetricsRecomputed: true,
      siteLevelAggregationRecomputed: true,
      externalSignaturesVerified: false,
      externalCustodyIndependenceVerified: false,
      consentRecordsVerified: false,
      forecastModelsReplayed: false,
      calibrationGammaFitReplayed: false,
      controlArtifactsExternallyVerified: false,
      incidentResolutionsExternallyVerified: false,
      incidentPausesCoveredByDowntime: true,
      naturalDeploymentEstablished: false,
    },
    technicalPilotGatePassed: false,
    replayLimits: [
      'This replay verifies evidence structure, declared custody anchors, checkpoint hash chains, forecast-transform invariants, outcome timing, scope-universe metrics, and site-level aggregation.',
      'It does not execute a live model, recollect filesystem observations, refit gamma, verify consent records, verify external digital signatures, or authorize deployment.',
      'Declared containment, symlink-skipping, kill-switch, retention, reviewer, collector, custodian, and incident-resolution artifacts are structural attestations, not externally verified facts.',
      'Pilot results estimate variance and feasibility only; no efficacy, human-trust, natural-deployment superiority, or world-best claim is permitted.',
      'Calibration intercept and slope remain unestimated in this pilot replay.',
    ],
    completionAudit: {
      objective: '世界上最好的主动智能',
      status: 'NOT_ACHIEVED',
      worldBestEstablished: false,
      naturalDeploymentEstablished: false,
      humanTrustEstablished: false,
      independentSuperiorityEstablished: false,
    },
  };
}

function optionsFrom(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 2) {
    if (!args[index]?.startsWith('--') || args[index + 1] === undefined) fail('Expected --key value pairs');
    const key = args[index].slice(2);
    if (!['evidence', 'protocol', 'trust-anchor-public-key-path'].includes(key) || Object.hasOwn(options, key)) fail(`Unsupported or duplicate option: ${key}`);
    options[key === 'trust-anchor-public-key-path' ? 'trustAnchorPublicKeyPath' : key] = args[index + 1];
  }
  return options;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const options = optionsFrom(process.argv.slice(2));
  if (!options.evidence) fail('--evidence is required');
  const evidencePath = path.resolve(options.evidence);
  const raw = readBoundedUtf8File(evidencePath, 64 * 1024 * 1024, 'Evidence');
  const report = replayIndependentNaturalShadow(strictJson(raw), { protocolPath: options.protocol, trustAnchorPublicKeyPath: options.trustAnchorPublicKeyPath });
  console.log(JSON.stringify(report, null, 2));
}
