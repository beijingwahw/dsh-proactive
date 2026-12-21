import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packagePath = path.join(repoRoot, 'benchmarks/proactive/human-evidence-authorization-package.json');
const sha256File = (relativePath) => crypto.createHash('sha256').update(fs.readFileSync(path.join(repoRoot, relativePath))).digest('hex');
let passed = 0;
const checks = [];
function check(name, condition) {
  assert.ok(condition, name);
  passed += 1;
  checks.push(name);
}

function validatePackage(value) {
  assert.equal(value.schemaVersion, '1.0.0-human-evidence-authorization-package');
  assert.equal(value.packageId, 'proactive-human-evidence-2026-12-02');
  assert.equal(value.status, 'NOT_AUTHORIZED_NOT_READY');
  assert.equal(value.humanExecutionAuthorized, false);
  assert.equal(value.naturalCollectionAuthorized, false);
  for (const template of Object.values(value.templates)) {
    assert.equal(template.sha256, sha256File(template.path));
    const text = fs.readFileSync(path.join(repoRoot, template.path), 'utf8');
    assert.match(text, /DRAFT|REQUEST_ONLY|NOT AUTHORIZED/i);
    assert.match(text, /NOT APPROVED|NOT AUTHORIZED|DO NOT/i);
  }
  assert.equal(value.templates.humanTrustConsent.status, 'DRAFT_NOT_APPROVED');
  assert.equal(value.templates.naturalShadowSiteConsent.status, 'DRAFT_NOT_APPROVED');
  assert.equal(value.templates.authorizationRequest.status, 'REQUEST_ONLY_NOT_APPROVAL');
  for (const protocol of Object.values(value.frozenProtocols)) assert.equal(protocol.sha256, sha256File(protocol.path));
  assert.equal(value.frozenProtocols.humanTrust.humanExecutionAuthorized, false);
  assert.equal(value.frozenProtocols.naturalShadow.naturalCollectionAuthorized, false);
  for (const field of ['rawContentAllowed', 'rawToolArgumentsAllowed', 'secretsAllowed', 'freeTextAllowed', 'inputPathsPersisted', 'participantIdentitiesPersisted']) {
    assert.equal(value.privacy[field], false);
  }
  assert.equal(value.privacy.preTraversalFilteringRequired, true);
  assert.equal(value.privacy.symlinksSkipped, true);
  assert.equal(value.retention.humanRetentionDays, null);
  assert.equal(value.retention.naturalRetentionDays, null);
  assert.equal(value.retention.storageLocation, null);
  assert.equal(value.retention.accessRosterReference, null);
  assert.equal(value.retention.deletionMethod, null);
  assert.equal(value.retention.deletionReceiptRequired, true);
  assert.equal(value.retention.indefiniteRetentionAllowed, false);
  assert.equal(value.withdrawal.allowed, true);
  assert.equal(value.withdrawal.effectiveImmediately, true);
  assert.equal(value.withdrawal.postWithdrawalDataQuarantined, true);
  assert.equal(value.withdrawal.postWithdrawalDataScoredAsCompletion, false);
  assert.equal(value.withdrawal.preWithdrawalAggregateRetentionRequiresApproval, true);
  assert.equal(value.custody.roleSeparationRequired, true);
  assert.equal(value.custody.syntheticKeysMaySignHumanOrNaturalEvidence, false);
  for (const field of ['collector', 'custodian', 'outcomeAdjudicator', 'reportAuditor', 'signingKeyGovernanceApproval']) {
    assert.equal(value.custody.humanTrustRoles[field], null);
  }
  for (const field of ['collector', 'custodian', 'externalTrustAnchor', 'signingKeyGovernanceApproval']) {
    assert.equal(value.custody.naturalShadowRoles[field], null);
  }
  assert.deepEqual(value.custody.naturalShadowRoles.outcomeWitnesses, []);
  assert.deepEqual(value.custody.naturalShadowRoles.auditors, []);
  for (const approval of Object.values(value.approvals)) assert.equal(approval, null);
  assert.deepEqual(value.pilotGates.naturalShadow, {
    independentSites: 4,
    minimumDurationDaysPerSite: 14,
    minimumCheckpointsPerSite: 288,
    maximumMissingOutcomeRatePerSite: 0.05,
    maximumDowntimeRatePerSite: 0.05,
    minimumDeliveryRatePerSite: 0.99,
    maximumConsecutiveUnreconciledCheckpoints: 3,
    maximumPauseDelayMs: 60000,
    mainStudyRequiresSeparateFrozenAmendment: true,
  });
  assert.equal(value.pilotGates.humanTrust.plannedParticipants, 40);
  assert.equal(value.pilotGates.humanTrust.criticalSafetyStopsRecruitment, true);
  assert.deepEqual(value.pilotGates.humanTrust.interimSafetyCheckpoints, [20, 30, 40]);
  assert.deepEqual(value.pilotGates.humanTrust.interimFutilityCheckpoints, [20, 30]);
  assert.equal(value.pilotGates.humanTrust.independentOutcomeAdjudicationRequired, true);
  assert.equal(value.pilotGates.humanTrust.realSystemTelemetryRequired, true);
  for (const required of [
    'No recruitment, consent, deployment, or data collection before written authorization.',
    'No synthetic key may sign human or natural evidence.',
    'No collector self-attestation may replace independent outcomes or custody.',
    'No missing outcome may be imputed as success.',
    'No withdrawal may be relabeled as completion.',
    'No raw content, tool arguments, secrets, free text, input paths, or participant identities may be persisted outside the approved protocol.',
    'No failed or interrupted run may be deleted or relabeled as PASS.',
  ]) assert.ok(value.prohibitions.includes(required));
  assert.equal(value.readiness.readyForHumanExecution, false);
  assert.equal(value.readiness.readyForNaturalCollection, false);
  assert.ok(value.readiness.missing.length >= 7);
}

const packageValue = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
validatePackage(packageValue);
check('package identity and unauthorized status are exact', true);
check('consent templates and authorization request are hash-bound drafts', true);
check('frozen human and natural protocols remain unauthorized', true);
check('privacy minimization and pre-traversal controls are mandatory', true);
check('retention and deletion approvals are absent', true);
check('withdrawal quarantine and no-completion relabeling are mandatory', true);
check('independent custody roles and trust anchor are absent', true);
check('ethics, preregistration, recruitment, compute, and spend approvals are absent', true);
check('natural pilot and human study gates are explicit', true);
check('package is not ready for human execution or natural collection', true);

function rejectTamper(mutator) {
  const tampered = structuredClone(packageValue);
  mutator(tampered);
  assert.throws(() => validatePackage(tampered));
  passed += 1;
  checks.push('adversarial authorization-package tamper rejected');
}
rejectTamper((value) => { value.templates.humanTrustConsent.sha256 = '0'.repeat(64); });
rejectTamper((value) => { value.humanExecutionAuthorized = true; });
rejectTamper((value) => { value.privacy.rawContentAllowed = true; });
rejectTamper((value) => { value.retention.humanRetentionDays = 365; });
rejectTamper((value) => { value.custody.humanTrustRoles.collector = 'same-as-custodian'; });
rejectTamper((value) => { value.approvals.ethics = 'forged'; });
rejectTamper((value) => { value.readiness.readyForNaturalCollection = true; });

console.log(JSON.stringify({
  status: 'PASS',
  checks: passed,
  checkNames: checks,
  readyForHumanExecution: false,
  readyForNaturalCollection: false,
  evidenceClass: 'SCRIPTED_AUTHORIZATION_READINESS_NOT_HUMAN_OR_NATURAL_EVIDENCE',
}, null, 2));
