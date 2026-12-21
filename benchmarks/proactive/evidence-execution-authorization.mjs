export const EVIDENCE_TRACKS = ['human-trust', 'natural-shadow', 'external-sota'];

export class EvidenceAuthorizationError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'EvidenceAuthorizationError';
    this.code = code;
    this.details = details;
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonEmpty = (value) => typeof value === 'string' && value.trim().length >= 4;
const sha256 = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

function containsSecret(value) {
  if (Array.isArray(value)) return value.some(containsSecret);
  if (!isRecord(value)) return false;
  for (const [key, entry] of Object.entries(value)) {
    if (/^(?:api[_-]?key|apiKey|authorization|password|secret|token|credential)$/i.test(key) && entry !== null && entry !== undefined && entry !== '') return true;
    if (typeof entry === 'string' && (/\bBearer\s+[A-Za-z0-9._-]+/i.test(entry) || /\bsk-[A-Za-z0-9_-]{8,}\b/.test(entry))) return true;
    if (containsSecret(entry)) return true;
  }
  return false;
}

function uniqueRoles(values, label, reasons) {
  const seen = new Set();
  for (const value of values) {
    if (!nonEmpty(value)) {
      reasons.push(`${label} contains a missing role reference`);
      continue;
    }
    if (seen.has(value)) reasons.push(`${label} reuses role identity ${value}`);
    seen.add(value);
  }
  return seen;
}

function validateRetention(retention, reasons) {
  if (!isRecord(retention)) {
    reasons.push('retention plan is missing');
    return;
  }
  if (!Number.isSafeInteger(retention.days) || retention.days < 1 || retention.days > 365) reasons.push('retention days must be an integer in [1,365]');
  for (const field of ['storageLocation', 'accessRoster', 'deletionMethod']) {
    if (!nonEmpty(retention[field])) reasons.push(`retention ${field} is missing`);
  }
  if (retention.deletionReceiptRequired !== true) reasons.push('retention deletion receipt is not required');
  if (retention.indefiniteRetentionAllowed !== false) reasons.push('indefinite retention is not forbidden');
}

function validateRunner(runner, label, reasons) {
  if (!isRecord(runner) || !nonEmpty(runner.path) || !sha256(runner.sha256)) reasons.push(`${label} runner path or hash is missing`);
}

function validateHumanTrack(track, reasons) {
  const approvals = track.approvals;
  if (!isRecord(approvals)) reasons.push('human approvals are missing');
  else for (const field of ['ethics', 'preregistration', 'consentVersion', 'recruitment', 'adverseEventPathway']) {
    if (!nonEmpty(approvals[field])) reasons.push(`human approval ${field} is missing`);
  }
  const custody = track.custody;
  if (!isRecord(custody)) reasons.push('human custody is missing');
  else {
    const roles = uniqueRoles([custody.collector, custody.custodian, custody.outcomeAdjudicator, custody.reportAuditor], 'human custody', reasons);
    if (!nonEmpty(custody.signingKeyGovernance)) reasons.push('human signing-key governance is missing');
    if (custody.syntheticKeysAllowed !== false) reasons.push('synthetic keys may sign human evidence');
    if (roles.size !== 4) reasons.push('human custody requires four distinct roles');
  }
  if (!isRecord(track.design) || !Number.isSafeInteger(track.design.plannedParticipants) || track.design.plannedParticipants < 1) {
    reasons.push('human planned participant count is invalid');
  }
}

function validateNaturalTrack(track, reasons) {
  const approvals = track.approvals;
  if (!isRecord(approvals)) reasons.push('natural approvals are missing');
  else for (const field of ['siteConsentVersion', 'naturalPilot', 'compute', 'spend']) {
    if (!nonEmpty(approvals[field])) reasons.push(`natural approval ${field} is missing`);
  }
  const custody = track.custody;
  if (!isRecord(custody)) reasons.push('natural custody is missing');
  else {
    const fixed = [custody.collector, custody.custodian, custody.externalTrustAnchor];
    const fixedRoles = uniqueRoles(fixed, 'natural fixed custody', reasons);
    const witnesses = uniqueRoles(Array.isArray(custody.outcomeWitnesses) ? custody.outcomeWitnesses : [], 'natural outcome witnesses', reasons);
    const auditors = uniqueRoles(Array.isArray(custody.auditors) ? custody.auditors : [], 'natural auditors', reasons);
    if (witnesses.size < 2) reasons.push('natural study requires at least two outcome witnesses');
    if (auditors.size < 2) reasons.push('natural study requires at least two auditors');
    for (const role of witnesses) if (fixedRoles.has(role)) reasons.push('natural outcome witness overlaps a fixed custody role');
    for (const role of auditors) if (fixedRoles.has(role) || witnesses.has(role)) reasons.push('natural auditor overlaps another custody role');
    if (!nonEmpty(custody.signingKeyGovernance)) reasons.push('natural signing-key governance is missing');
    if (custody.syntheticKeysAllowed !== false) reasons.push('synthetic keys may sign natural evidence');
  }
  if (!isRecord(track.design) || !Number.isSafeInteger(track.design.independentSites) || track.design.independentSites < 4) {
    reasons.push('natural study requires at least four independent sites');
  }
}

function validateExternalTrack(track, reasons) {
  const approvals = track.approvals;
  if (!isRecord(approvals)) reasons.push('external approvals are missing');
  else for (const field of ['candidate', 'baseline', 'compute', 'spend']) {
    if (!nonEmpty(approvals[field])) reasons.push(`external approval ${field} is missing`);
  }
  for (const role of ['candidate', 'baseline']) {
    const agent = track[role];
    if (!isRecord(agent)) {
      reasons.push(`external ${role} is missing`);
      continue;
    }
    for (const field of ['name', 'modelId', 'modelRevision', 'codeCommit', 'datasetRevision']) {
      if (!nonEmpty(agent[field])) reasons.push(`external ${role} ${field} is missing`);
    }
  }
  if (track.candidate?.name !== undefined && track.candidate.name === track.baseline?.name) reasons.push('external candidate and baseline names collide');
  if (!sha256(track.scenarioInventorySha256)) reasons.push('external scenario inventory hash is missing');
  if (!sha256(track.evidenceRulesSha256)) reasons.push('external evidence rules hash is missing');
}

export function evaluateEvidenceAuthorization(packageJson, trackName) {
  const reasons = [];
  const checks = [];
  if (!isRecord(packageJson)) return { track: trackName, authorized: false, reasons: ['package is not an object'], checks };
  if (packageJson.schemaVersion !== '1.0.0-evidence-execution-authorization-package') reasons.push('unsupported package schema');
  if (packageJson.objective !== '世界上最好的主动智能') reasons.push('objective mismatch');
  if (!EVIDENCE_TRACKS.includes(trackName)) reasons.push('unsupported evidence track');
  if (containsSecret(packageJson)) reasons.push('package contains a secret or credential field');
  const track = isRecord(packageJson.tracks) ? packageJson.tracks[trackName] : undefined;
  if (!isRecord(track)) {
    reasons.push('track configuration is missing');
    return { track: trackName, authorized: false, reasons, checks };
  }
  if (packageJson.status !== 'AUTHORIZED_READY') reasons.push('package status is not AUTHORIZED_READY');
  if (track.authorized !== true) reasons.push('track is not explicitly authorized');
  if (!isRecord(track.readiness) || track.readiness.ready !== true) reasons.push('track readiness is not true');
  if (!isRecord(packageJson.common) || packageJson.common.noFallback !== true || packageJson.common.rawOutputRequired !== true || packageJson.common.latencyRequired !== true) {
    reasons.push('common no-fallback, raw-output, or latency requirements are missing');
  }
  validateRunner(track.runner, trackName, reasons);
  validateRetention(track.retention, reasons);
  if (trackName === 'human-trust') validateHumanTrack(track, reasons);
  if (trackName === 'natural-shadow') validateNaturalTrack(track, reasons);
  if (trackName === 'external-sota') validateExternalTrack(track, reasons);
  checks.push(
    'package-identity',
    'track-authorized',
    'readiness',
    'no-secret-fields',
    'runner-binding',
    'retention-and-deletion',
    'no-fallback-raw-output-latency',
    trackName === 'human-trust' ? 'human-consent-ethics-custody' : trackName === 'natural-shadow' ? 'natural-consent-witness-custody' : 'external-model-data-code-bindings',
  );
  return { track: trackName, authorized: reasons.length === 0, reasons, checks };
}

export function assertEvidenceExecutionAuthorized(packageJson, trackName) {
  const result = evaluateEvidenceAuthorization(packageJson, trackName);
  if (!result.authorized) throw new EvidenceAuthorizationError('EVIDENCE_EXECUTION_NOT_AUTHORIZED', `Evidence execution is not authorized for ${trackName}`, { track: trackName, reasons: result.reasons });
  return result;
}
