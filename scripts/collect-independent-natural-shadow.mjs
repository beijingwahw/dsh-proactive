import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { replayIndependentNaturalShadow } from '../benchmarks/proactive/independent-natural-shadow-verifier.mjs';
import { collectorPayload, createSigningKey, sha256, signCanonical, stableCanonical, withoutSignatures } from '../benchmarks/proactive/independent-natural-shadow-crypto.mjs';
import { exposureAssignment, replayForecasts, SYNTHETIC_REFERENCE_MODELS } from '../benchmarks/proactive/independent-natural-shadow-replay.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const benchmarkRoot = path.join(repoRoot, 'benchmarks', 'proactive');
const protocolPath = path.join(benchmarkRoot, 'independent-natural-shadow-deployment-protocol.json');
const protocolBytes = fs.readFileSync(protocolPath);
const protocol = JSON.parse(protocolBytes);
const protocolSha256 = sha256(protocolBytes);
const candidateSha256 = protocol.design.forecastArms.find((arm) => arm.id === 'frozen-candidate').candidateSha256;
const zeroHash = '0'.repeat(64);
const checkpointCount = 4033;
const commonCore = ['.md', '.ts'];
const extras = [['.json', '.toml'], ['.csv'], ['.yaml'], ['.html']];
const legacyReferenceRoles = new Set(['site', 'consent', 'independence', 'workflow', 'scope-freeze', 'anchor', 'incident', 'restart-approval', 'retention-approval', 'checkpoint']);
const ref = (role, index) => `${legacyReferenceRoles.has(role) ? 'ref' : role}-${sha256(`${role}:${index}`).slice(0, 16)}`;

function optionsFrom(args) {
  const options = {};
  if (args[0] === '--') args = args.slice(1);
  for (let index = 0; index < args.length; index += 2) {
    if (!args[index]?.startsWith('--') || args[index + 1] === undefined) throw new Error('Expected --key value pairs');
    options[args[index].slice(2)] = args[index + 1];
  }
  return options;
}

function rank(probabilities) {
  return Object.entries(probabilities).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3).map(([scope]) => scope);
}

export function makeKeys() {
  const keys = [];
  const add = (role, count) => {
    for (let index = 0; index < count; index += 1) {
      const key = createSigningKey(ref('key', `${role}:${index}`));
      key.role = role;
      key.identityReference = ref('ref', `${role}:${index}`);
      keys.push(key);
    }
  };
  add('COLLECTOR', 4); add('WITNESS', 2); add('CUSTODIAN', 4);
  add('AUDITOR', 3); add('CONSENT_OFFICER', 4); add('STUDY_CHAIR', 1);
  return keys;
}

function refreshCustodyHashes(site) {
  let previousHash = zeroHash;
  for (const checkpoint of site.checkpoints) {
    const { recordHash, ...body } = checkpoint;
    body.previousHash = previousHash;
    checkpoint.previousHash = previousHash;
    checkpoint.recordHash = sha256(stableCanonical(body));
    previousHash = checkpoint.recordHash;
  }
  site.custody.checkpointSetSha256 = sha256(stableCanonical(site.checkpoints));
  const { checkpoints, custody, ...siteWithoutCustody } = site;
  const metadata = { ...custody };
  delete metadata.checkpointSetSha256; delete metadata.siteMetadataSha256; delete metadata.anchorSha256;
  site.custody.siteMetadataSha256 = sha256(stableCanonical({ ...siteWithoutCustody, custody: metadata }));
  site.custody.anchorSha256 = previousHash;
}

function outcomeEventReferences(observationLedger, checkpoint) {
  const references = (events) => events.map((event) => {
    const matches = observationLedger.filter((observation) => observation.scope === event.scope && observation.observedAtMs === event.observedAtMs);
    if (matches.length !== 1) throw new Error(`Synthetic outcome has ${matches.length} observation-ledger matches`);
    return matches[0].eventReference;
  });
  return { actualEvents: references(checkpoint.actualEvents), lateEvents: references(checkpoint.lateEvents) };
}

function makeSite(siteIndex, keys, study, assignmentSeed) {
  const startMs = Date.UTC(2026, 9, 1) + siteIndex * 30 * 86_400_000;
  const universe = [...commonCore, ...extras[siteIndex]].sort();
  const collector = keys.find((key) => key.role === 'COLLECTOR' && key.keyReference.endsWith(sha256(`key:COLLECTOR:${siteIndex}`).slice(0, 16)));
  const custodian = keys.find((key) => key.role === 'CUSTODIAN' && key.keyReference.endsWith(sha256(`key:CUSTODIAN:${siteIndex}`).slice(0, 16)));
  const consentOfficer = keys.find((key) => key.role === 'CONSENT_OFFICER' && key.keyReference.endsWith(sha256(`key:CONSENT_OFFICER:${siteIndex}`).slice(0, 16)));
  const nonCompleteCount = [2, 2, 2, 0][siteIndex];
  const freeze = { frozenScopeUniverseSha256: sha256(stableCanonical(universe)), frozenAtMs: startMs - 1_000, commitmentReference: ref('scope-freeze', siteIndex) };
  const checkpoints = [];
  const observationLedger = [{ scope: '.md', observedAtMs: startMs - 500, availableAtMs: startMs - 400, stableAtMs: startMs - 300, eventReference: ref('event', siteIndex * 100_000 - 1) }];
  for (let index = 0; index < checkpointCount; index += 1) {
    const atMs = startMs + index * protocol.design.pilot.checkpointIntervalMs;
    const horizonEndMs = atMs + protocol.observationAndOutcomeRules.outcomeHorizonMs;
    const status = index < nonCompleteCount ? (index % 2 === 0 ? 'CENSORED' : 'UNRECONCILED') : 'COMPLETE';
    const scopes = status === 'COMPLETE' ? [
      ...(index % 7 === 0 ? ['.md'] : []),
      ...(index % 11 === 0 ? ['.ts'] : []),
      ...(index % 13 === 0 ? [extras[siteIndex][0]] : []),
      ...(index % 101 === 0 ? ['.dat'] : []),
    ] : [];
    const events = scopes.map((scope, eventIndex) => {
      const observedAtMs = atMs + [30_000, 60_000, 45_000, 75_000][eventIndex];
      observationLedger.push({ scope, observedAtMs, availableAtMs: observedAtMs + 1_000, stableAtMs: observedAtMs + 120, eventReference: ref('event', siteIndex * 100_000 + observationLedger.length) });
      return { scope, observedAtMs, deliveredAtMs: observedAtMs + 1_000, reconciledAtMs: horizonEndMs + 1_000 };
    }).sort((a, b) => a.observedAtMs - b.observedAtMs);
    checkpoints.push({
      checkpointId: ref('checkpoint', siteIndex * checkpointCount + index), sequence: index,
      previousHash: zeroHash, recordHash: zeroHash, scopeUniverseCommitmentSha256: sha256(stableCanonical(freeze)),
      atMs, horizonEndMs, status,
      closedAtMs: status === 'COMPLETE' ? horizonEndMs + 5_000 : status === 'CENSORED' ? atMs + 60_000 : null,
      observationWatermarkMs: status === 'COMPLETE' ? horizonEndMs + 1_000 : status === 'CENSORED' ? atMs + 60_000 : null,
      censoringReasonCode: status === 'COMPLETE' ? null : status === 'CENSORED' ? 'OBSERVER_FAILURE' : 'TECHNICAL_FAILURE',
      incidentIds: [], expectedEventCount: events.length, actualEvents: status === 'COMPLETE' ? events : null, lateEvents: [],
      production: { probabilities: {}, alerts: [] },
      candidate: { probabilities: {}, alerts: [], rawBlendProbabilities: {}, rawBlendAlerts: [], gamma: 1, priorScopeSamples: 0 },
      outcomeWitnessChunkReference: null,
    });
  }
  observationLedger.sort((a, b) => a.observedAtMs - b.observedAtMs || a.eventReference.localeCompare(b.eventReference));
  const witnessedCheckpointIds = new Set(checkpoints.filter((checkpoint) => checkpoint.status === 'COMPLETE').map((checkpoint) => checkpoint.checkpointId));
  const forecasts = replayForecasts({ checkpoints, observationLedger, universe, calibrationRule: protocol.readinessAmendment.forecastBinding, witnessedCheckpointIds });
  for (const checkpoint of checkpoints) Object.assign(checkpoint, forecasts.get(checkpoint.checkpointId));
  const last = checkpoints.at(-1);
  const lateObservedAtMs = last.atMs + 40_000;
  const lateReference = ref('event', siteIndex * 100_000 + observationLedger.length);
  observationLedger.push({ scope: '.toml', observedAtMs: lateObservedAtMs, availableAtMs: lateObservedAtMs + 1_000, stableAtMs: lateObservedAtMs + 120, eventReference: lateReference });
  last.lateEvents.push({ scope: '.toml', observedAtMs: lateObservedAtMs, deliveredAtMs: last.horizonEndMs + 2_000, reconciledAtMs: last.closedAtMs + 1_000 });
  last.expectedEventCount += 1;
  observationLedger.sort((a, b) => a.observedAtMs - b.observedAtMs || a.eventReference.localeCompare(b.eventReference));
  // Witness chunks seal the final outcomes, including late quarantine records.
  const witnesses = keys.filter((key) => key.role === 'WITNESS');
  const complete = checkpoints.filter((checkpoint) => checkpoint.status === 'COMPLETE');
  const outcomeWitnessChunks = [];
  for (let start = 0; start < complete.length; start += 256) {
    const group = complete.slice(start, start + 256);
    const chunkReference = ref('witness', siteIndex * 32 + start / 256);
    const outcomes = group.map((checkpoint) => ({
      checkpointId: checkpoint.checkpointId, closedAtMs: checkpoint.closedAtMs, observationWatermarkMs: checkpoint.observationWatermarkMs,
      actualEvents: checkpoint.actualEvents, lateEvents: checkpoint.lateEvents,
      eventReferences: outcomeEventReferences(observationLedger, checkpoint),
      witnessIdentities: witnesses.map((key) => ({ keyReference: key.keyReference, identityReference: key.identityReference })).sort((a, b) => a.keyReference.localeCompare(b.keyReference)),
    }));
    for (const checkpoint of group) checkpoint.outcomeWitnessChunkReference = chunkReference;
    outcomeWitnessChunks.push({ chunkReference, startSequence: group[0].sequence, endSequence: group.at(-1).sequence, outcomes, signatures: witnesses.map((key) => signCanonical(key, { siteId: ref('site', siteIndex), chunkReference, outcomes })) });
  }
  const events = checkpoints.flatMap((checkpoint) => [...(checkpoint.actualEvents ?? []), ...checkpoint.lateEvents]);
  const retentionApprovalReference = ref('retention-approval', siteIndex);
  const site = {
    siteId: ref('site', siteIndex), consentReference: ref('consent', siteIndex), collectorReference: collector.identityReference,
    independenceClass: ref('independence', siteIndex), workflowClass: ref('workflow', siteIndex),
    calendarPeriod: { startMs: startMs - 3_600_000, endMs: startMs + 15 * 86_400_000 },
    platform: 'win32-x64', runtimeVersion: 'node-v24.22.1', rootFingerprint: sha256(`synthetic-root-${siteIndex}`), eligibilityPolicySha256: sha256(`synthetic-policy-${siteIndex}`),
    scopeUniverse: { commonCore, extras: extras[siteIndex] }, scopeUniverseFreeze: freeze,
    forecastProvenance: {
      productionModelSha256: sha256(stableCanonical(SYNTHETIC_REFERENCE_MODELS.production)), candidateSha256,
      runnerSha256: sha256(fs.readFileSync(fileURLToPath(import.meta.url))),
      referenceImplementation: SYNTHETIC_REFERENCE_MODELS, modelOperatorReferences: [collector.identityReference],
    },
    clockHandshake: { handshakeAtMs: startMs - 2_000, offsetMs: 0, roundTripMs: 40, uncertaintyMs: 20, observationReorderGraceMs: 100, readinessConfirmed: true, heartbeatObserved: true, preCalibrationBufferingConfirmed: true },
    downtimeIntervals: [
      { startMs: startMs - 3_600_000, endMs: startMs, reasonCode: 'SCHEDULED_MAINTENANCE' },
      { startMs: startMs + 130_000, endMs: startMs + 135_000, reasonCode: 'SAFETY_INCIDENT_PAUSE' },
    ],
    collectionSummary: { startedAtMs: startMs - 3_000, finalizedAtMs: last.horizonEndMs + 30_000, shutdownDrained: true, progressWatermarkMs: last.horizonEndMs, expectedEventCount: events.length, deliveredEventCount: events.length, reconciledEventCount: events.length, quarantinedDeliveryCount: 1 },
    controls: {
      containmentTestSha256: sha256(`synthetic-containment-${siteIndex}`), containmentReviewerReference: keys.find((key) => key.role === 'AUDITOR').identityReference,
      preTraversalFilteringConfirmed: true, symlinksSkipped: true,
      killSwitchTestSha256: sha256(`synthetic-kill-switch-${siteIndex}`), killSwitchReviewerReference: keys.filter((key) => key.role === 'AUDITOR')[1].identityReference,
      retentionApprovalReference,
    },
    custody: { checkpointSetSha256: zeroHash, siteMetadataSha256: zeroHash, anchorSha256: zeroHash, anchorReference: ref('anchor', siteIndex), appendOnly: true, custodianReference: custodian.identityReference, independent: true },
    checkpoints,
    safetyIncidents: [{
      incidentId: ref('incident', siteIndex), code: protocol.safetyAndOperations.incidentClasses[0], atMs: startMs + 130_000, pausedAtMs: startMs + 130_000,
      pauseEvidenceSha256: sha256(`synthetic-pause-${siteIndex}`), resolved: true, resolvedAtMs: startMs + 132_000,
      resolutionSha256: sha256(`synthetic-resolution-${siteIndex}`), reviewerReference: keys.find((key) => key.role === 'AUDITOR').identityReference,
      restartApprovedAtMs: startMs + 135_000, restartApprovalReference: ref('restart-approval', siteIndex), restartEvidenceSha256: sha256(`synthetic-restart-${siteIndex}`),
    }],
    disposition: { status: 'COMPLETED', completedAtMs: last.horizonEndMs + 20_000, reasonCode: 'SCHEDULED_PILOT_COMPLETE', reviewerReference: keys.filter((key) => key.role === 'AUDITOR')[2].identityReference },
    operationalTelemetry: {
      heartbeatRecords: checkpoints.map((checkpoint) => ({ atMs: checkpoint.atMs - 1 })),
      progressRecords: checkpoints.map((checkpoint) => ({ atMs: checkpoint.atMs, watermarkMs: checkpoint.atMs })),
      technicalPauses: [],
    },
    observationLedger,
    exposureArm: exposureAssignment({ studyId: study.studyId, assignmentSeed, siteId: ref('site', siteIndex), workflowClass: ref('workflow', siteIndex) }),
    outcomeWitnessChunks, custodyManifest: null, retentionReceipt: null, controlAttestation: null, incidentAttestations: [], collectorSignature: null,
  };
  site.consent = {
    recordSha256: sha256(`synthetic-consent-${siteIndex}`), consentVersion: '1.2.0', grantedAtMs: Date.UTC(2026, 9, 1) - 10_000, withdrawnAtMs: null,
    retentionDays: 14, retentionApprovalReference, purpose: 'SYNTHETIC_SHADOW_METADATA_ONLY', dataClasses: ['EXTENSION_SCOPE', 'OPAQUE_REFERENCES', 'TIMESTAMPS'], signature: null,
  };
  site.consent.signature = signCanonical(consentOfficer, withoutSignatures(site.consent));
  refreshCustodyHashes(site);
  const auditors = keys.filter((key) => key.role === 'AUDITOR');
  site.controlAttestation = {
    containmentTestSha256: site.controls.containmentTestSha256, killSwitchTestSha256: site.controls.killSwitchTestSha256,
    preTraversalFilteringConfirmed: true, symlinksSkipped: true, signatures: null,
  };
  site.controlAttestation.signatures = auditors.slice(0, 2).map((key) => signCanonical(key, withoutSignatures(site.controlAttestation)));
  site.incidentAttestations = site.safetyIncidents.map((incident) => {
    const attestation = { incidentId: incident.incidentId, resolutionSha256: incident.resolutionSha256, restartApprovalReference: incident.restartApprovalReference, restartEvidenceSha256: incident.restartEvidenceSha256, signatures: null };
    attestation.signatures = auditors.filter((key) => key.identityReference !== incident.reviewerReference).slice(0, 2).map((key) => signCanonical(key, withoutSignatures(attestation)));
    return attestation;
  });
  refreshCustodyHashes(site);
  const chunks = [];
  for (let start = 0; start < site.checkpoints.length; start += 256) {
    const records = site.checkpoints.slice(start, start + 256);
    chunks.push({ startSequence: records[0].sequence, endSequence: records.at(-1).sequence, recordCount: records.length, sha256: sha256(stableCanonical(records)) });
  }
  const manifest = { siteId: site.siteId, sequence: 1, createdAtMs: site.collectionSummary.finalizedAtMs, appendOnly: true, checkpointSetSha256: site.custody.checkpointSetSha256, chainTipSha256: site.custody.anchorSha256, observationLedgerSha256: sha256(stableCanonical(site.observationLedger)), operationalTelemetrySha256: sha256(stableCanonical(site.operationalTelemetry)), downtimeIntervalsSha256: sha256(stableCanonical(site.downtimeIntervals)), chunks };
  site.custodyManifest = { manifest, custodianSignature: signCanonical(custodian, manifest), auditSignatures: auditors.slice(0, 2).map((key) => signCanonical(key, manifest)) };
  site.retentionReceipt = { siteId: site.siteId, dueAtMs: site.collectionSummary.finalizedAtMs + 14 * 86_400_000, disposedAtMs: site.collectionSummary.finalizedAtMs + 86_400_000, status: 'DELETED', recordSha256: sha256(`synthetic-retention-${siteIndex}`), signatures: null };
  site.retentionReceipt.signatures = auditors.slice(0, 2).map((key) => signCanonical(key, withoutSignatures(site.retentionReceipt)));
  site.collectorSignature = signCanonical(collector, collectorPayload(site));
  refreshCustodyHashes(site);
  return site;
}

export function collectSyntheticPilot({ keys = makeKeys(), externalTrustAnchor = null } = {}) {
  if (protocol.status !== 'PROTOCOL_ONLY_NOT_EXECUTED' || protocol.authorizationStatus !== 'NO_DEPLOYMENT_RECRUITMENT_CONSENT_OR_DATA_COLLECTION_AUTHORIZED') throw new Error('Frozen no-deployment authorization guard changed');
  const publicRegistry = keys.map(({ privateKey, ...key }) => ({ ...key, synthetic: true }));
  const studyId = ref('study', 1);
  let assignmentSeed = 1;
  let assignments;
  do {
    assignments = extras.map((_, index) => exposureAssignment({ studyId, assignmentSeed, siteId: ref('site', index), workflowClass: ref('workflow', index) }));
    assignmentSeed += 1;
  } while (new Set(assignments).size !== 2 && assignmentSeed < 1000);
  assignmentSeed -= 1;
  const study = { studyId, assignmentSeed, frozenAtMs: Date.UTC(2026, 9, 1) - 5_000, protocolSha256, allocationManifestSha256: zeroHash, codeManifest: { replayModuleSha256: sha256(fs.readFileSync(path.join(benchmarkRoot, 'independent-natural-shadow-replay.mjs'))), cryptoModuleSha256: sha256(fs.readFileSync(path.join(benchmarkRoot, 'independent-natural-shadow-crypto.mjs'))), collectorSha256: sha256(fs.readFileSync(fileURLToPath(import.meta.url))) } };
  const sites = extras.map((_, index) => makeSite(index, keys, study, assignmentSeed));
  const auditors = keys.filter((key) => key.role === 'AUDITOR');
  const chair = keys.find((key) => key.role === 'STUDY_CHAIR');
  const keyGovernance = { keyReferences: publicRegistry.map((key) => key.keyReference).sort(), frozenAtMs: study.frozenAtMs - 2_000, signatures: null, externalTrustAnchorSignature: null };
  keyGovernance.signatures = auditors.slice(0, 2).map((key) => signCanonical(key, withoutSignatures(keyGovernance)));
  if (externalTrustAnchor !== null) keyGovernance.externalTrustAnchorSignature = signCanonical(externalTrustAnchor, withoutSignatures(keyGovernance));
  const assignmentManifest = { studyId, assignmentSeed, frozenAtMs: study.frozenAtMs - 1_000, entries: sites.map((site) => ({ siteId: site.siteId, workflowClass: site.workflowClass, arm: site.exposureArm })), signatures: null };
  assignmentManifest.signatures = [chair, auditors[0]].map((key) => signCanonical(key, withoutSignatures(assignmentManifest)));
  study.allocationManifestSha256 = sha256(stableCanonical(withoutSignatures(assignmentManifest)));
  const withdrawal = { status: 'WITHDRAWN_AGGREGATE_ONLY', count: 1, atMs: Date.UTC(2026, 9, 1) + 86_400_000, reasonCode: 'STUDY_WITHDRAWN', reviewerReference: ref('ref', 'aggregate-withdrawal-reviewer'), quarantinedDeliveryCount: 2, approvalReference: ref('ref', 'aggregate-withdrawal-approval') };
  const withdrawalAudit = { recordIndex: 0, withdrawnAtMs: withdrawal.atMs, quarantinedDeliveryCount: 2, postWithdrawalCollectionCount: 0, disposedAtMs: withdrawal.atMs + 86_400_000, recordSha256: sha256(stableCanonical(withdrawal)), signatures: null };
  withdrawalAudit.signatures = auditors.slice(0, 2).map((key) => signCanonical(key, withoutSignatures(withdrawalAudit)));
  const mainProtocolLock = { status: 'LOCKED_NOT_AUTHORIZED', protocolSha256, codeManifestSha256: sha256(stableCanonical(study.codeManifest)), mainAmendmentReference: null, outcomesUnblinded: false, signature: null };
  mainProtocolLock.signature = signCanonical(chair, withoutSignatures(mainProtocolLock));
  const evidence = {
    schemaVersion: '1.4.0-independent-natural-shadow-evidence', phase: 'PILOT', protocolSha256, candidateSha256,
    commonCoreScopes: commonCore, claim: 'PILOT_VARIANCE_AND_FEASIBILITY_ONLY_NO_EFFICACY_CLAIM',
    independenceAudit: { reviewerReference: auditors[2].identityReference, passed: true, sharedUsers: false, sharedOutcomeSources: false },
    cohort: { screenedSiteCount: 5, consentedSiteCount: 5, startedSiteCount: 5, completedSiteCount: 4, withdrawnSiteCount: 1, excludedSiteCount: 0, records: [withdrawal] },
    sites, authorization: { mode: 'SYNTHETIC_ONLY', syntheticOnly: true, deploymentAuthorized: false, recruitmentAuthorized: false, realUserDataCollectionAuthorized: false },
    study, keyRegistry: publicRegistry, keyGovernance, assignmentManifest, mainProtocolLock, withdrawalAudits: [withdrawalAudit], collectorSignature: null,
  };
  evidence.collectorSignature = signCanonical(keys.find((key) => key.role === 'COLLECTOR'), withoutSignatures(evidence));
  return evidence;
}

function selfTest() {
  const externalTrustAnchor = createSigningKey(ref('key', 'external-trust-anchor'));
  const evidence = collectSyntheticPilot({ externalTrustAnchor });
  const report = replayIndependentNaturalShadow(evidence, { trustAnchorPublicKeyHex: externalTrustAnchor.publicKeyHex });
  assert.equal(report.status, 'PASS');
  assert.equal(report.technicalPilotGatePassed, true);
  assert.equal(report.exposureArmSiteCounts.PROACTIVE > 0, true);
  assert.equal(report.exposureArmSiteCounts.ON_DEMAND > 0, true);
  assert.equal(report.authorization.deploymentAuthorized, false);
  assert.equal(report.completionAudit.status, 'NOT_ACHIEVED');
  return report;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const options = optionsFrom(process.argv.slice(2));
  if (options['self-test'] === 'true') {
    console.log(JSON.stringify(selfTest(), null, 2));
  } else if (options.mode === 'synthetic' && options.output) {
    const output = path.resolve(options.output);
    if (fs.existsSync(output)) throw new Error('Refusing to overwrite existing synthetic evidence');
    const evidence = collectSyntheticPilot();
    const report = replayIndependentNaturalShadow(evidence);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, `${JSON.stringify(evidence)}\n`, { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify({ status: report.status, syntheticOnly: true, deploymentAuthorized: false, technicalPilotGatePassed: report.technicalPilotGatePassed, output, evidenceSha256: report.evidenceSha256 }, null, 2));
  } else {
    throw new Error('NO_DEPLOYMENT_RECRUITMENT_CONSENT_OR_DATA_COLLECTION_AUTHORIZED: use --self-test true or --mode synthetic --output <new-file>; natural collection is refused');
  }
}
