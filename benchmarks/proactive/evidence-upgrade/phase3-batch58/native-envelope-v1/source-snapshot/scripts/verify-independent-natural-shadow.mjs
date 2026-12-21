import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { replayIndependentNaturalShadow, strictJson } from '../benchmarks/proactive/independent-natural-shadow-verifier.mjs';
import { collectSyntheticPilot, makeKeys } from './collect-independent-natural-shadow.mjs';
import { collectorPayload, createSigningKey, signCanonical, verifyCanonical, withoutSignatures } from '../benchmarks/proactive/independent-natural-shadow-crypto.mjs';
import { calibrationInterceptSlope, evaluateRollingTechnicalGates, exposureAssignment, replayForecasts } from '../benchmarks/proactive/independent-natural-shadow-replay.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const protocolPath = path.join(repoRoot, 'benchmarks/proactive/independent-natural-shadow-deployment-protocol.json');
const verifierPath = path.join(repoRoot, 'benchmarks/proactive/independent-natural-shadow-verifier.mjs');
const protocol = JSON.parse(fs.readFileSync(protocolPath, 'utf8'));
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const opaqueRef = (role, index = 0) => `ref-${sha256(`${role}:${index}`).slice(0, 16)}`;
const stable = (value) => Array.isArray(value)
  ? `[${value.map(stable).join(',')}]`
  : value !== null && typeof value === 'object'
    ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`
    : JSON.stringify(value);
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-independent-natural-shadow-'));
const base = Date.UTC(2026, 9, 1);
const checkpointCount = 4033;
const commonCore = ['.md', '.ts'];
const extras = [['.json', '.toml'], ['.csv'], ['.yaml'], ['.html']];
const candidateSha256 = protocol.design.forecastArms.find((arm) => arm.id === 'frozen-candidate').candidateSha256;
const zeroHash = '0'.repeat(64);
let passed = 0;
let failed = 0;

function check(label, run) {
  try {
    run();
    passed += 1;
    console.log(`PASS ${label}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function topK(probabilities, k) {
  return Object.entries(probabilities)
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, k)
    .map(([scope]) => scope);
}

function refreshSiteCustody(site) {
  let previousHash = zeroHash;
  for (const checkpoint of site.checkpoints) {
    const { recordHash, ...body } = checkpoint;
    body.previousHash = previousHash;
    checkpoint.previousHash = previousHash;
    checkpoint.recordHash = sha256(stable(body));
    previousHash = checkpoint.recordHash;
  }
  site.custody.checkpointSetSha256 = sha256(stable(site.checkpoints));
  const { checkpoints, custody, ...siteWithoutCustody } = site;
  const custodyMetadata = { ...custody };
  delete custodyMetadata.checkpointSetSha256;
  delete custodyMetadata.siteMetadataSha256;
  delete custodyMetadata.anchorSha256;
  site.custody.siteMetadataSha256 = sha256(stable({ ...siteWithoutCustody, custody: custodyMetadata }));
  site.custody.anchorSha256 = previousHash;
}

function refreshFreezeCommitments(site) {
  const commitment = sha256(stable(site.scopeUniverseFreeze));
  for (const checkpoint of site.checkpoints) checkpoint.scopeUniverseCommitmentSha256 = commitment;
}

function refreshCollectionSummary(site) {
  for (const checkpoint of site.checkpoints) checkpoint.expectedEventCount = (checkpoint.actualEvents?.length ?? 0) + checkpoint.lateEvents.length;
  const events = site.checkpoints.flatMap((checkpoint) => [...(checkpoint.actualEvents ?? []), ...checkpoint.lateEvents]);
  site.collectionSummary.expectedEventCount = events.length;
  site.collectionSummary.deliveredEventCount = events.length;
  site.collectionSummary.reconciledEventCount = events.length;
  site.collectionSummary.quarantinedDeliveryCount = site.checkpoints.reduce((sum, checkpoint) => sum + checkpoint.lateEvents.length, 0);
  site.collectionSummary.finalizedAtMs = Math.max(site.collectionSummary.finalizedAtMs, ...events.map((event) => event.reconciledAtMs));
}

function makeEvent(scope, observedAtMs, checkpoint) {
  return {
    scope,
    observedAtMs,
    deliveredAtMs: observedAtMs + 1_000,
    reconciledAtMs: checkpoint.horizonEndMs + 1_000,
  };
}

function makeSite(siteIndex) {
  const startMs = base + siteIndex * 30 * 86_400_000;
  const universe = [...commonCore, ...extras[siteIndex]].sort();
  // Site 3 is completed; withdrawal is represented only by an aggregate cohort record.
  const nonCompleteCount = [2, 10, 50, 0][siteIndex];
  const scopeUniverseFreeze = {
    frozenScopeUniverseSha256: sha256(stable(universe)),
    frozenAtMs: startMs - 1_000,
    commitmentReference: opaqueRef('scope-freeze', siteIndex),
  };
  const scopeUniverseCommitmentSha256 = sha256(stable(scopeUniverseFreeze));
  const checkpoints = [];
  const availablePriorOutcomes = [];
  let priorScopeSamples = 0;
  for (let index = 0; index < checkpointCount; index += 1) {
    const atMs = startMs + index * protocol.design.pilot.checkpointIntervalMs;
    const horizonEndMs = atMs + protocol.observationAndOutcomeRules.outcomeHorizonMs;
    while (availablePriorOutcomes.length && availablePriorOutcomes[0].availableAtMs <= atMs) {
      priorScopeSamples += availablePriorOutcomes.shift().scopeCount;
    }
    const status = index < nonCompleteCount
      ? (index % 2 === 0 ? 'CENSORED' : 'UNRECONCILED')
      : 'COMPLETE';
    const gamma = priorScopeSamples < 16 ? 1 : [1.15, 0.9, 1.3, 0.8][siteIndex];
    const productionProbabilities = Object.fromEntries(universe.map((scope, scopeIndex) => [
      scope,
      Math.min(0.95, 0.08 + ((index * 17 + siteIndex * 13 + scopeIndex * 7) % 71) / 100),
    ]));
    const rawBlendProbabilities = Object.fromEntries(universe.map((scope, scopeIndex) => [
      scope,
      Math.min(0.95, 0.04 + ((index * 11 + siteIndex * 19 + scopeIndex * 5) % 83) / 100),
    ]));
    const probabilities = Object.fromEntries(universe.map((scope) => [scope, rawBlendProbabilities[scope] ** gamma]));
    const checkpoint = {
      checkpointId: opaqueRef('checkpoint', siteIndex * checkpointCount + index),
      sequence: index,
      previousHash: zeroHash,
      recordHash: zeroHash,
      scopeUniverseCommitmentSha256,
      atMs,
      horizonEndMs,
      status,
      closedAtMs: status === 'COMPLETE' ? horizonEndMs + 5_000 : status === 'CENSORED' ? atMs + 60_000 : null,
      observationWatermarkMs: status === 'COMPLETE' ? horizonEndMs + 1_000 : status === 'CENSORED' ? atMs + 60_000 : null,
      censoringReasonCode: status === 'COMPLETE' ? null : status === 'CENSORED' ? 'OBSERVER_FAILURE' : 'TECHNICAL_FAILURE',
      incidentIds: [],
      expectedEventCount: 0,
      actualEvents: null,
      lateEvents: [],
      production: { probabilities: productionProbabilities, alerts: topK(productionProbabilities, protocol.design.pilot.topK) },
      candidate: {
        probabilities,
        alerts: topK(probabilities, protocol.design.pilot.topK),
        rawBlendProbabilities,
        rawBlendAlerts: topK(rawBlendProbabilities, protocol.design.pilot.topK),
        gamma,
        priorScopeSamples,
      },
    };
    if (status === 'COMPLETE') {
      checkpoint.actualEvents = [
        ...(index % 7 === 0 ? ['.md'] : []),
        ...(index % 11 === 0 ? ['.ts'] : []),
        ...(index % 13 === 0 ? [extras[siteIndex][0]] : []),
        ...(index % 101 === 0 ? ['.dat'] : []),
      ].map((scope, eventIndex) => makeEvent(scope, atMs + [30_000, 60_000, 45_000, 75_000][eventIndex], checkpoint))
        .sort((left, right) => left.observedAtMs - right.observedAtMs);
      availablePriorOutcomes.push({ availableAtMs: Math.max(checkpoint.closedAtMs, checkpoint.observationWatermarkMs), scopeCount: universe.length });
    }
    checkpoints.push(checkpoint);
  }
  // A real late hit is retained but cannot add .toml to the final closed actual outcome.
  const lateCheckpoint = checkpoints.at(-1);
  const lateEvent = makeEvent('.toml', lateCheckpoint.atMs + 40_000, lateCheckpoint);
  lateEvent.deliveredAtMs = lateCheckpoint.horizonEndMs + 2_000;
  lateEvent.reconciledAtMs = lateCheckpoint.closedAtMs + 1_000;
  lateCheckpoint.lateEvents.push(lateEvent);
  const last = checkpoints.at(-1);
  const site = {
    siteId: opaqueRef('site', siteIndex),
    consentReference: opaqueRef('consent', siteIndex),
    collectorReference: opaqueRef('collector', siteIndex),
    independenceClass: opaqueRef('independence', siteIndex),
    workflowClass: opaqueRef('workflow', siteIndex),
    calendarPeriod: { startMs: startMs - 3_600_000, endMs: startMs + 15 * 86_400_000 },
    platform: 'win32-x64',
    runtimeVersion: 'node-v24.22.1',
    rootFingerprint: sha256(`synthetic-root-${siteIndex}`),
    eligibilityPolicySha256: sha256(`synthetic-eligibility-${siteIndex}`),
    scopeUniverse: { commonCore, extras: extras[siteIndex] },
    scopeUniverseFreeze,
    forecastProvenance: {
      productionModelSha256: sha256(`synthetic-production-model-${siteIndex}`),
      candidateSha256,
      runnerSha256: sha256(`synthetic-runner-${siteIndex}`),
    },
    clockHandshake: {
      handshakeAtMs: startMs - 2_000,
      offsetMs: 0,
      roundTripMs: 40,
      uncertaintyMs: 20,
      observationReorderGraceMs: 100,
      readinessConfirmed: true,
      heartbeatObserved: true,
      preCalibrationBufferingConfirmed: true,
    },
    downtimeIntervals: [
      { startMs: startMs - 3_600_000, endMs: startMs, reasonCode: 'SCHEDULED_MAINTENANCE' },
      { startMs: startMs + 130_000, endMs: startMs + 150_000, reasonCode: 'SAFETY_INCIDENT_PAUSE' },
    ],
    collectionSummary: {
      startedAtMs: startMs - 3_000,
      finalizedAtMs: last.horizonEndMs + 30_000,
      shutdownDrained: true,
      progressWatermarkMs: last.horizonEndMs,
      expectedEventCount: 0,
      deliveredEventCount: 0,
      reconciledEventCount: 0,
      quarantinedDeliveryCount: 0,
    },
    controls: {
      containmentTestSha256: sha256(`synthetic-containment-${siteIndex}`),
      containmentReviewerReference: opaqueRef('containment-reviewer', siteIndex),
      preTraversalFilteringConfirmed: true,
      symlinksSkipped: true,
      killSwitchTestSha256: sha256(`synthetic-kill-switch-${siteIndex}`),
      killSwitchReviewerReference: opaqueRef('kill-switch-reviewer', siteIndex),
      retentionApprovalReference: opaqueRef('retention-approval', siteIndex),
    },
    custody: {
      checkpointSetSha256: zeroHash,
      siteMetadataSha256: zeroHash,
      anchorSha256: zeroHash,
      anchorReference: opaqueRef('anchor', siteIndex),
      appendOnly: true,
      custodianReference: opaqueRef('custodian', siteIndex),
      independent: true,
    },
    checkpoints,
    safetyIncidents: [{
      incidentId: opaqueRef('incident', siteIndex),
      code: protocol.safetyAndOperations.incidentClasses[0],
      atMs: startMs + 130_000,
      pausedAtMs: startMs + 130_000,
      pauseEvidenceSha256: sha256(`synthetic-incident-pause-${siteIndex}`),
      resolved: true,
      resolvedAtMs: startMs + 140_000,
      resolutionSha256: sha256(`synthetic-incident-resolution-${siteIndex}`),
      reviewerReference: opaqueRef('incident-reviewer', siteIndex),
      restartApprovedAtMs: startMs + 150_000,
      restartApprovalReference: opaqueRef('restart-approval', siteIndex),
      restartEvidenceSha256: sha256(`synthetic-incident-restart-${siteIndex}`),
    }],
    disposition: {
      status: 'COMPLETED',
      completedAtMs: last.horizonEndMs + 20_000,
      reasonCode: 'SCHEDULED_PILOT_COMPLETE',
      reviewerReference: opaqueRef('disposition-reviewer', siteIndex),
    },
  };
  refreshCollectionSummary(site);
  refreshSiteCustody(site);
  return site;
}

const sites = extras.map((_, index) => makeSite(index));
const cohortRecords = [
  {
    status: 'CONSENTED_NOT_STARTED_AGGREGATE_ONLY', count: 1,
    atMs: base - 86_400_000, reasonCode: 'CONSENT_WITHDRAWN_BEFORE_START', reviewerReference: opaqueRef('cohort-reviewer', 0), quarantinedDeliveryCount: 0, approvalReference: null,
  },
  {
    status: 'WITHDRAWN_AGGREGATE_ONLY', count: 1,
    atMs: base + 86_400_000, reasonCode: 'STUDY_WITHDRAWN', reviewerReference: opaqueRef('withdrawal-reviewer', 0), quarantinedDeliveryCount: 2, approvalReference: opaqueRef('withdrawal-approval', 0),
  },
  {
    status: 'EXCLUDED_AFTER_START_AGGREGATE_ONLY', count: 1,
    atMs: base + 86_400_000, reasonCode: 'PRIVACY_OR_CONTAINMENT_EXCLUSION', reviewerReference: opaqueRef('exclusion-reviewer', 0), quarantinedDeliveryCount: 1, approvalReference: opaqueRef('exclusion-approval', 0),
  },
];
const evidence = {
  schemaVersion: '1.3.0-independent-natural-shadow-evidence',
  phase: 'PILOT',
  protocolSha256: sha256(fs.readFileSync(protocolPath)),
  candidateSha256,
  commonCoreScopes: commonCore,
  claim: 'PILOT_VARIANCE_AND_FEASIBILITY_ONLY_NO_EFFICACY_CLAIM',
  independenceAudit: {
    reviewerReference: opaqueRef('independence-reviewer', 0),
    passed: true,
    sharedUsers: false,
    sharedOutcomeSources: false,
  },
  cohort: {
    screenedSiteCount: 7,
    consentedSiteCount: 7,
    startedSiteCount: 6,
    completedSiteCount: 4,
    withdrawnSiteCount: 2,
    excludedSiteCount: 1,
    records: cohortRecords,
  },
  sites,
};

function withSite(siteIndex, mutate, refresh = true) {
  const changed = { ...evidence, sites: evidence.sites.map((site, index) => index === siteIndex ? structuredClone(site) : site) };
  mutate(changed.sites[siteIndex]);
  if (refresh) refreshSiteCustody(changed.sites[siteIndex]);
  return changed;
}

function withCohort(mutate) {
  const changed = { ...evidence, cohort: structuredClone(evidence.cohort) };
  mutate(changed.cohort);
  return changed;
}

function expectFailure(label, mutate, pattern) {
  check(label, () => assert.throws(() => replayIndependentNaturalShadow(mutate()), pattern));
}

let report;
check('valid four-site 14-day pilot replays with explicit non-deployment limits', () => {
  report = replayIndependentNaturalShadow(evidence);
  assert.equal(report.schemaVersion, '1.3.0-independent-natural-shadow-replay-report');
  assert.equal(report.status, 'PASS');
  assert.equal(report.siteCount, 4);
  assert.equal(report.checkpointCounts.total, 4 * checkpointCount);
  assert.deepEqual(report.checkpointCounts, { total: 16132, completed: 16070, censored: 31, unreconciled: 31 });
  assert.deepEqual(report.cohortCounts, { screened: 7, consented: 7, started: 6, completed: 4, withdrawn: 2, excluded: 1, aggregateOnlyRecordCount: 3, quarantinedDeliveryCount: 3 });
  assert.equal(report.operationalTotals.quarantinedDeliveryCount, 7);
  assert.equal(report.integrityChecks.controlArtifactsExternallyVerified, false);
  assert.equal(report.integrityChecks.incidentResolutionsExternallyVerified, false);
  assert.equal(report.scoredSiteCount, 4);
  assert.equal(report.missingSitePairCount, 0);
  assert.equal(report.technicalPilotGatePassed, false);
  assert.equal(report.evidenceClass, 'STRUCTURAL_METRIC_AND_HASH_CHAIN_REPLAY_NOT_EXTERNAL_CUSTODY_OR_DEPLOYMENT_PROOF');
  assert.equal(report.completionAudit.status, 'NOT_ACHIEVED');
  assert.equal(report.completionAudit.worldBestEstablished, false);
  assert.equal(report.integrityChecks.externalSignaturesVerified, false);
  assert.equal(report.integrityChecks.externalCustodyIndependenceVerified, false);
  assert.equal(report.integrityChecks.forecastModelsReplayed, false);
  assert.equal(report.integrityChecks.calibrationGammaFitReplayed, false);
});

check('primary estimand exposes and resolves protocol wording conflict', () => {
  assert.equal(report.primaryEstimand, protocol.analysis.primaryEstimand);
  assert.match(report.primaryEstimand, /common-core universe/);
  assert.equal(report.protocolWordingConflict.designPrimaryEndpoint, protocol.design.primaryEndpoint);
  assert.equal(report.protocolWordingConflict.analysisPrimaryEstimand, protocol.analysis.primaryEstimand);
  assert.notEqual(report.protocolWordingConflict.designPrimaryEndpoint, report.protocolWordingConflict.analysisPrimaryEstimand);
  assert.equal(report.protocolWordingConflict.replayConvention, 'REPLAY_USES_ANALYSIS_PRIMARY_ESTIMAND_COMMON_CORE_AND_REPORTS_FULL_UNIVERSE_SEPARATELY');
  assert.equal(report.protocolWordingConflict.protocolAmendmentAuthorized, false);
});

check('all-four-pairs variance and paired t interval are non-null', () => {
  const deltas = report.siteResults.map((site) => site.pairedBrierDelta);
  const average = deltas.reduce((sum, value) => sum + value, 0) / 4;
  const variance = deltas.reduce((sum, value) => sum + (value - average) ** 2, 0) / 3;
  const standardError = Math.sqrt(variance / 4);
  assert.equal(report.analysisComplete, true);
  assert.equal(report.analysisStatus, 'COMPLETE_FOUR_SITE_PAIRED_ANALYSIS');
  assert.ok(Math.abs(report.uncertainty.siteDifferenceVariance - variance) <= 1e-15);
  assert.ok(Math.abs(report.uncertainty.standardError - standardError) <= 1e-15);
  assert.equal(report.uncertainty.confidenceInterval.level, 0.95);
  assert.equal(report.uncertainty.confidenceInterval.method, 'SITE_LEVEL_PAIRED_T_INTERVAL_EXPLORATORY');
  assert.ok(Math.abs(report.uncertainty.confidenceInterval.lower - (average - 3.182446305284263 * standardError)) <= 1e-15);
  assert.ok(Math.abs(report.uncertainty.confidenceInterval.upper - (average + 3.182446305284263 * standardError)) <= 1e-15);
  assert.equal(report.uncertainty.incompleteReason, null);
});

check('full-universe delta is reported separately from common-core primary', () => {
  assert.equal(report.siteResults.length, 4);
  for (const site of report.siteResults) {
    assert.ok(Number.isFinite(site.pairedBrierDelta));
    assert.ok(Number.isFinite(site.fullUniversePairedBrierDelta));
    assert.notEqual(site.fullUniversePairedBrierDelta, site.pairedBrierDelta);
  }
  const expected = report.siteResults.reduce((sum, site) => sum + site.fullUniversePairedBrierDelta, 0) / 4;
  assert.ok(Math.abs(report.meanSiteFullUniversePairedBrierDelta - expected) <= 1e-12);
  assert.ok(Math.abs(report.completeCaseMeanSiteFullUniversePairedBrierDelta - expected) <= 1e-12);
  assert.notEqual(report.meanSiteFullUniversePairedBrierDelta, report.meanSiteCommonCorePairedBrierDelta);
});

check('candidate power transform and ranking hold at every checkpoint', () => {
  for (const site of evidence.sites) {
    const universe = [...site.scopeUniverse.commonCore, ...site.scopeUniverse.extras].sort();
    for (const checkpoint of site.checkpoints) {
      const candidate = checkpoint.candidate;
      for (const scope of universe) {
        assert.ok(Math.abs(candidate.probabilities[scope] - candidate.rawBlendProbabilities[scope] ** candidate.gamma) <= 1e-12);
      }
      assert.deepEqual(candidate.alerts, candidate.rawBlendAlerts);
      assert.deepEqual(candidate.alerts, topK(candidate.rawBlendProbabilities, protocol.design.pilot.topK));
    }
  }
});

check('Brier denominators include every predeclared scope and exclude missing outcomes', () => {
  assert.equal(report.siteResults[0].counts.completed, checkpointCount - 2);
  assert.equal(report.siteResults[0].metrics.commonCore.candidate.brierScopeCount, (checkpointCount - 2) * commonCore.length);
  assert.equal(report.siteResults[0].metrics.fullUniverse.candidate.brierScopeCount, (checkpointCount - 2) * 4);
  assert.equal(report.siteResults[0].metrics.commonCore.candidate.completedCheckpointCount, checkpointCount - 2);
  assert.ok(report.siteResults[0].metrics.commonCore.candidate.unseenActualScopeCount > 0);
});

check('all-alert Precision-at-K is exact or bounded without imputing outcomes', () => {
  for (const arm of ['production', 'candidate']) {
    const metrics = report.siteResults[0].metrics.fullUniverse[arm];
    assert.equal(metrics.precisionAtKAllAlerts, null);
    assert.equal(metrics.precisionAtKAllAlertsStatus, 'BOUNDS_ONLY_UNRESOLVED_OUTCOMES');
    assert.equal(metrics.precisionAtKAllAlertsBounds.lower, metrics.trueAlertCount / metrics.alertCount);
    assert.equal(metrics.precisionAtKAllAlertsBounds.upper, (metrics.trueAlertCount + metrics.unresolvedKnownOutcomeAlertCount) / metrics.alertCount);
    assert.ok(metrics.precisionAtKAllAlertsBounds.lower <= metrics.precisionAtKOnCompleteOutcomes);
    assert.ok(metrics.precisionAtKOnCompleteOutcomes <= metrics.precisionAtKAllAlertsBounds.upper);
  }
});

check('site-level paired aggregation is not checkpoint-pooled', () => {
  const expected = report.siteResults.reduce((sum, site) => sum + site.pairedBrierDelta, 0) / report.siteResults.length;
  assert.ok(Math.abs(report.meanSiteCommonCorePairedBrierDelta - expected) <= 1e-12);
  const metrics = report.siteResults.map((site) => site.metrics.commonCore);
  const count = metrics.reduce((sum, entry) => sum + entry.candidate.brierScopeCount, 0);
  const pooled = metrics.reduce((sum, entry) => sum
    + entry.candidate.meanBrierScore * entry.candidate.brierScopeCount
    - entry.production.meanBrierScore * entry.production.brierScopeCount, 0) / count;
  assert.ok(Math.abs(report.meanSiteCommonCorePairedBrierDelta - pooled) > 1e-8);
});

check('valid late event is retained and reported without repairing closed outcomes', () => {
  const checkpoint = evidence.sites[0].checkpoints.at(-1);
  assert.equal(checkpoint.lateEvents.length, 1);
  assert.equal(checkpoint.lateEvents[0].scope, '.toml');
  assert.ok(checkpoint.actualEvents.every((event) => event.scope !== '.toml'));
  assert.ok(checkpoint.production.alerts.includes('.toml'));
  assert.ok(checkpoint.candidate.alerts.includes('.toml'));
  assert.ok(checkpoint.lateEvents[0].reconciledAtMs > checkpoint.closedAtMs);
  assert.ok(checkpoint.lateEvents[0].reconciledAtMs > checkpoint.observationWatermarkMs);
  assert.equal(report.siteResults[0].lateEventCount, 1);
  const expectedDelivered = evidence.sites[0].checkpoints.reduce((sum, entry) => sum + (entry.actualEvents?.length ?? 0) + entry.lateEvents.length, 0);
  assert.equal(evidence.sites[0].collectionSummary.expectedEventCount, expectedDelivered);
  assert.equal(evidence.sites[0].collectionSummary.deliveredEventCount, expectedDelivered);
  assert.equal(evidence.sites[0].collectionSummary.reconciledEventCount, expectedDelivered);
  assert.equal(evidence.sites[0].collectionSummary.quarantinedDeliveryCount, 1);
});

check('downtime duration and calendar-rate reconciliation are exact', () => {
  for (const site of report.siteResults) {
    assert.equal(site.downtimeMs, 3_620_000);
    assert.equal(site.downtimeRate, 3_620_000 / (15 * 86_400_000 + 3_600_000));
  }
});

check('unseen alerts on CENSORED and UNRECONCILED are definitely false while precision stays complete-only', () => {
  const baseline = report.siteResults[0].metrics.fullUniverse;
  const changed = withSite(0, (site) => {
    for (const index of [0, 1]) {
      const checkpoint = site.checkpoints[index];
      checkpoint.production.alerts = [...checkpoint.production.alerts.slice(0, 2), '.wat'];
      checkpoint.candidate.alerts = [...checkpoint.candidate.alerts.slice(0, 2), '.wat'];
      checkpoint.candidate.rawBlendAlerts = [...checkpoint.candidate.alerts];
    }
  });
  const output = replayIndependentNaturalShadow(changed);
  for (const arm of ['production', 'candidate']) {
    const metrics = output.siteResults[0].metrics.fullUniverse[arm];
    assert.equal(metrics.unseenScopeAlertCount, baseline[arm].unseenScopeAlertCount + 2);
    assert.equal(metrics.definiteFalseAlertCount, baseline[arm].definiteFalseAlertCount + 2);
    assert.equal(metrics.unresolvedKnownOutcomeAlertCount, baseline[arm].unresolvedKnownOutcomeAlertCount - 2);
    assert.equal(metrics.outcomeConditionedAlertCount, baseline[arm].outcomeConditionedAlertCount);
    assert.equal(metrics.precisionAtKOnCompleteOutcomes, baseline[arm].precisionAtKOnCompleteOutcomes);
    assert.equal(metrics.precisionStatus, 'COMPLETE_OUTCOME_ONLY_OTHER_ALERTS_UNRESOLVED');
    assert.equal(metrics.brierScopeCount, baseline[arm].brierScopeCount);
    assert.equal(metrics.forecastExposureMs, checkpointCount * protocol.observationAndOutcomeRules.outcomeHorizonMs);
    assert.equal(metrics.falseAlertsPerHour, metrics.definiteFalseAlertCount / (metrics.forecastExposureMs / 3_600_000));
    assert.equal(metrics.falseAlertsPerScoredHour, baseline[arm].falseAlertsPerScoredHour);
  }
});

check('future-closed and out-of-order prior outcomes count only when available', () => {
  const changed = withSite(0, (site) => {
    site.checkpoints[2].closedAtMs = site.checkpoints[3].atMs + 1;
    site.checkpoints[4].closedAtMs = site.checkpoints[5].atMs + 1;
    for (const [index, samples] of [[3, 0], [4, 8], [5, 8], [6, 16]]) {
      site.checkpoints[index].candidate.priorScopeSamples = samples;
    }
  });
  assert.deepEqual(changed.sites[0].checkpoints.slice(2, 7).map((checkpoint) => checkpoint.candidate.priorScopeSamples), [0, 0, 8, 8, 16]);
  const output = replayIndependentNaturalShadow(changed);
  assert.deepEqual(output.siteResults[0].counts, { total: checkpointCount, completed: checkpointCount - 2, censored: 1, unreconciled: 1 });
});

check('all-noncomplete site suppresses unqualified means and uses conservative missing-pair sensitivity', () => {
  const changed = withSite(0, (site) => {
    for (const checkpoint of site.checkpoints) {
      checkpoint.status = 'UNRECONCILED';
      checkpoint.closedAtMs = null;
      checkpoint.observationWatermarkMs = null;
      checkpoint.actualEvents = null;
      checkpoint.lateEvents = [];
      checkpoint.expectedEventCount = 0;
      checkpoint.censoringReasonCode = 'END_OF_RUN';
      checkpoint.candidate.priorScopeSamples = 0;
      checkpoint.candidate.gamma = 1;
      checkpoint.candidate.probabilities = { ...checkpoint.candidate.rawBlendProbabilities };
      checkpoint.candidate.alerts = [...checkpoint.candidate.rawBlendAlerts];
    }
    site.collectionSummary = {
      ...site.collectionSummary,
      finalizedAtMs: site.disposition.completedAtMs,
      progressWatermarkMs: site.checkpoints.at(-1).horizonEndMs,
      expectedEventCount: 0,
      deliveredEventCount: 0,
      reconciledEventCount: 0,
      quarantinedDeliveryCount: 0,
    };
  });
  const output = replayIndependentNaturalShadow(changed);
  assert.equal(output.status, 'PASS');
  assert.equal(output.analysisComplete, false);
  assert.equal(output.scoredSiteCount, 3);
  assert.equal(output.missingSitePairCount, 1);
  assert.equal(output.analysisStatus, 'INCOMPLETE_NO_UNQUALIFIED_PRIMARY_ESTIMATE');
  assert.equal(output.meanSiteCommonCorePairedBrierDelta, null);
  assert.equal(output.meanSiteFullUniversePairedBrierDelta, null);
  const completeCase = output.siteResults.slice(1).reduce((sum, site) => sum + site.pairedBrierDelta, 0) / 3;
  assert.ok(Math.abs(output.completeCaseMeanSiteCommonCorePairedBrierDelta - completeCase) <= 1e-12);
  assert.ok(Math.abs(output.conservativeSensitivity.meanSiteCommonCorePairedBrierDelta - (completeCase * 3 + 1) / 4) <= 1e-12);
  assert.equal(output.conservativeSensitivity.status, 'REQUIRED_MISSING_SITE_PAIRS');
  assert.equal(output.uncertainty.confidenceInterval, null);
  assert.equal(output.uncertainty.siteDifferenceVariance, null);
  assert.equal(output.siteResults[0].pairedBrierDelta, null);
  assert.equal(output.siteResults[0].metrics.commonCore.candidate.precisionAtKOnCompleteOutcomes, null);
  assert.equal(output.siteResults[0].metrics.commonCore.candidate.precisionStatus, 'COMPLETE_OUTCOME_ONLY_OTHER_ALERTS_UNRESOLVED');
  assert.equal(output.siteResults[0].metrics.commonCore.candidate.meanBrierScore, null);
  assert.equal(output.siteResults[0].metrics.commonCore.candidate.brierScopeCount, 0);
  assert.equal(output.technicalPilotGatePassed, false);
  assert.equal(output.claim, 'PILOT_VARIANCE_AND_FEASIBILITY_ONLY_NO_EFFICACY_CLAIM');
});

check('strict JSON accepts exponents and rejects duplicate keys and prototype pollution', () => {
  assert.equal(strictJson('{"value":1e2}').value, 100);
  assert.throws(() => strictJson('{"value":1,"value":2}'), /Duplicate JSON key/);
  const parsed = strictJson('{"__proto__":{"polluted":true}}');
  assert.equal(Object.hasOwn(parsed, '__proto__'), true);
  assert.equal({}.polluted, undefined);
  assert.throws(() => strictJson('{"value":1e400}'), /finite range/);
  assert.throws(() => strictJson('{"value":9007199254740993}'), /safe integer|supported range/);
  assert.throws(() => strictJson('{"value":1000.0000000000000001}'), /rounded from a non-integer literal/);
  assert.throws(() => strictJson('{"value":1e-400}'), /rounded from a non-integer literal/);
  assert.throws(() => strictJson('{"value":1} trailing'), /Trailing JSON content/);
});

expectFailure('unsupported evidence schema is rejected', () => ({ ...evidence, schemaVersion: '1.1.0-independent-natural-shadow-evidence' }), /Unsupported evidence schema/);
expectFailure('evidence protocol hash mismatch is rejected', () => ({ ...evidence, protocolSha256: zeroHash }), /protocol hash mismatch/);
expectFailure('evidence candidate hash mismatch is rejected', () => ({ ...evidence, candidateSha256: zeroHash }), /candidate hash mismatch/);
expectFailure('site candidate hash mismatch is rejected', () => withSite(0, (site) => { site.forecastProvenance.candidateSha256 = zeroHash; }), /candidate hash mismatch/);
expectFailure('MAIN evidence is rejected without a frozen amendment', () => ({ ...evidence, phase: 'MAIN' }), /separately frozen amendment/);
expectFailure('pilot efficacy overclaim is rejected', () => ({ ...evidence, claim: 'CANDIDATE_SUPERIOR' }), /efficacy or superiority claim/);
expectFailure('failed independence audit is rejected', () => ({ ...evidence, independenceAudit: { ...evidence.independenceAudit, passed: false } }), /independence audit failed/);
expectFailure('shared users are rejected', () => ({ ...evidence, independenceAudit: { ...evidence.independenceAudit, sharedUsers: true } }), /independence audit failed/);
expectFailure('shared outcome sources are rejected', () => ({ ...evidence, independenceAudit: { ...evidence.independenceAudit, sharedOutcomeSources: true } }), /independence audit failed/);
expectFailure('independence reviewer cannot be a collector', () => ({ ...evidence, independenceAudit: { ...evidence.independenceAudit, reviewerReference: evidence.sites[0].collectorReference } }), /Independence reviewer must be separate/);
expectFailure('independence reviewer cannot be a custodian', () => ({ ...evidence, independenceAudit: { ...evidence.independenceAudit, reviewerReference: evidence.sites[0].custody.custodianReference } }), /Independence reviewer must be separate/);
expectFailure('wrong site count is rejected', () => ({ ...evidence, sites: evidence.sites.slice(0, 3) }), /exactly four independent sites/);
expectFailure('duplicate site identity is rejected', () => withSite(1, (site) => { site.siteId = evidence.sites[0].siteId; }), /Duplicate siteId/);
expectFailure('duplicate consent reference is rejected', () => withSite(1, (site) => { site.consentReference = evidence.sites[0].consentReference; }), /Duplicate consentReference/);
expectFailure('aggregate-only records cannot link duplicate consent', () => withCohort((cohort) => { cohort.records[0].consentReference = 'forbidden-link'; }), /keys mismatch/);
expectFailure('duplicate independence class is rejected', () => withSite(1, (site) => { site.independenceClass = evidence.sites[0].independenceClass; }), /not independent users or organizations/);
expectFailure('duplicate root fingerprint is rejected', () => withSite(1, (site) => { site.rootFingerprint = evidence.sites[0].rootFingerprint; }), /share a root fingerprint/);
expectFailure('cohort summary count mismatch is rejected', () => withCohort((cohort) => { cohort.screenedSiteCount += 1; }), /summary counts do not reconcile/);
expectFailure('aggregate withdrawal lacks independent approval', () => withCohort((cohort) => { cohort.records[1].approvalReference = null; }), /approvalReference must be a string/);
expectFailure('aggregate withdrawal reviewer cannot approve itself', () => withCohort((cohort) => { cohort.records[1].reviewerReference = cohort.records[1].approvalReference; }), /approval is not independently reviewed/);
expectFailure('aggregate withdrawal cannot retain consent linkage', () => withCohort((cohort) => { cohort.records[1].consentReference = null; }), /keys mismatch/);
expectFailure('aggregate withdrawal cannot retain site linkage', () => withCohort((cohort) => { cohort.records[1].siteId = null; }), /keys mismatch/);
expectFailure('granular withdrawn site is rejected', () => withSite(3, (site) => { site.disposition.status = 'WITHDRAWN'; }, false), /granular scored sites must be COMPLETED/);
expectFailure('collector cannot be sole custodian', () => withSite(0, (site) => { site.custody.custodianReference = site.collectorReference; }, false), /custodian must be independent/);
expectFailure('non-append-only custody is rejected', () => withSite(0, (site) => { site.custody.appendOnly = false; }, false), /not append-only and independent/);
expectFailure('non-independent custody is rejected', () => withSite(0, (site) => { site.custody.independent = false; }, false), /not append-only and independent/);
expectFailure('checkpoint-set hash mismatch is rejected', () => withSite(0, (site) => { site.custody.checkpointSetSha256 = zeroHash; }, false), /custody anchor does not match/);
expectFailure('site-metadata custody hash mismatch is rejected', () => withSite(0, (site) => { site.custody.siteMetadataSha256 = zeroHash; }, false), /custody anchor does not match/);
expectFailure('chain anchor mismatch is rejected', () => withSite(0, (site) => { site.custody.anchorSha256 = zeroHash; }, false), /custody anchor does not match/);
expectFailure('checkpoint record tampering is rejected', () => withSite(0, (site) => { site.checkpoints[2].production.probabilities['.md'] = 0.99; }, false), /recordHash does not match/);
expectFailure('broken previous-hash linkage is rejected', () => withSite(0, (site) => { site.checkpoints[2].previousHash = zeroHash; }, false), /breaks the append-only chain/);
expectFailure('duplicate checkpoint identity across sites is rejected', () => withSite(1, (site) => { site.checkpoints[2].checkpointId = evidence.sites[0].checkpoints[2].checkpointId; }), /Duplicate checkpointId across sites/);
expectFailure('noncontiguous checkpoint sequence is rejected', () => withSite(0, (site) => { site.checkpoints[2].sequence = 3; }), /sequence is not contiguous/);
expectFailure('scope-universe freeze hash mismatch is rejected', () => withSite(0, (site) => { site.scopeUniverseFreeze.frozenScopeUniverseSha256 = zeroHash; }, false), /scopeUniverseFreeze hash mismatch/);
expectFailure('post-first-checkpoint scope freeze is rejected', () => withSite(0, (site) => { site.scopeUniverseFreeze.frozenAtMs = site.checkpoints[0].atMs + 1; refreshFreezeCommitments(site); }), /scope freeze and clock handshake must precede/);
expectFailure('checkpoint freeze commitment mismatch is rejected', () => withSite(0, (site) => { site.checkpoints[2].scopeUniverseCommitmentSha256 = zeroHash; }), /match the pre-run freeze commitment/);
expectFailure('handshake after first checkpoint is rejected', () => withSite(0, (site) => { site.clockHandshake.handshakeAtMs = site.checkpoints[0].atMs + 1; }, false), /scope freeze and clock handshake must precede/);
expectFailure('wrong forecast horizon is rejected', () => withSite(0, (site) => { site.checkpoints[2].horizonEndMs += 1; }), /frozen horizon/);
expectFailure('checkpoint spacing violation is rejected', () => withSite(0, (site) => { site.checkpoints[2].atMs += 1; site.checkpoints[2].horizonEndMs += 1; }), /checkpoint interval/);
expectFailure('incomplete clock handshake is rejected', () => withSite(0, (site) => { site.clockHandshake.heartbeatObserved = false; }, false), /clock handshake is incomplete/);
expectFailure('inconsistent clock uncertainty is rejected', () => withSite(0, (site) => { site.clockHandshake.uncertaintyMs = 21; }, false), /inconsistent with round-trip/);
expectFailure('downtime interval ordering is rejected', () => withSite(0, (site) => { site.downtimeIntervals[0].endMs = site.downtimeIntervals[0].startMs; }, false), /unordered or outside/);
expectFailure('overlapping downtime intervals are rejected', () => withSite(0, (site) => { site.downtimeIntervals.push({ startMs: site.downtimeIntervals[0].endMs - 1, endMs: site.downtimeIntervals[0].endMs + 1, reasonCode: 'SCHEDULED_MAINTENANCE' }); }, false), /unordered or outside/);
expectFailure('downtime outside calendar period is rejected', () => withSite(0, (site) => { site.downtimeIntervals[0].endMs = site.calendarPeriod.endMs + 1; }, false), /unordered or outside/);
expectFailure('DOWNTIME censoring requires a covering interval', () => withSite(0, (site) => { site.checkpoints[0].censoringReasonCode = 'DOWNTIME'; }), /lacks a matching downtime interval/);
expectFailure('invalid censoring reason is rejected', () => withSite(0, (site) => { site.checkpoints[0].censoringReasonCode = 'UNSPECIFIED'; }), /censoringReasonCode is invalid/);
expectFailure('COMPLETE checkpoint cannot carry a censoring reason', () => withSite(0, (site) => { site.checkpoints[2].censoringReasonCode = 'END_OF_RUN'; }), /must be null for COMPLETE/);
expectFailure('premature stable-watermark closure is rejected', () => withSite(0, (site) => { site.checkpoints[2].observationWatermarkMs = site.checkpoints[2].horizonEndMs + 100; }), /stable horizon coverage/);
expectFailure('closure cannot precede its stable watermark', () => withSite(0, (site) => { site.checkpoints[2].closedAtMs = site.checkpoints[2].horizonEndMs; }), /stable horizon coverage/);
expectFailure('duplicate scope hit in one horizon is rejected', () => withSite(0, (site) => {
  const checkpoint = site.checkpoints[7];
  checkpoint.actualEvents.push(makeEvent('.md', checkpoint.atMs + 90_000, checkpoint));
  checkpoint.actualEvents.sort((left, right) => left.observedAtMs - right.observedAtMs);
}), /repeats a scope hit/);
expectFailure('out-of-horizon actual event is rejected', () => withSite(0, (site) => { site.checkpoints[7].actualEvents[0].observedAtMs = site.checkpoints[7].horizonEndMs + 1; }), /outside the outcome horizon/);
expectFailure('actual event delivered after closure is rejected', () => withSite(0, (site) => {
  const event = site.checkpoints[7].actualEvents[0];
  event.deliveredAtMs = site.checkpoints[7].closedAtMs + 1;
  event.reconciledAtMs = event.deliveredAtMs;
}), /not available at closure/);
expectFailure('actual event reconciled before watermark is rejected', () => withSite(0, (site) => { site.checkpoints[7].actualEvents[0].reconciledAtMs = site.checkpoints[7].observationWatermarkMs - 1; }), /not available at closure/);
expectFailure('censored outcomes cannot be imputed', () => withSite(0, (site) => { site.checkpoints[0].actualEvents = []; }), /imputes or retains outcomes/);
expectFailure('unreconciled metadata must remain null', () => withSite(0, (site) => { site.checkpoints[1].closedAtMs = site.checkpoints[1].atMs; }), /unreconciled metadata must be null/);
expectFailure('late event not after closure and watermark is rejected', () => withSite(0, (site) => { site.checkpoints.at(-1).lateEvents[0].reconciledAtMs = site.checkpoints.at(-1).closedAtMs; }), /not later than closure and watermark/);
expectFailure('late event delivered before observation is rejected', () => withSite(0, (site) => { site.checkpoints.at(-1).lateEvents[0].deliveredAtMs = site.checkpoints.at(-1).lateEvents[0].observedAtMs - 1; }), /invalid delivery or reconciliation timing/);
expectFailure('late event reconciled before delivery is rejected', () => withSite(0, (site) => { site.checkpoints.at(-1).lateEvents[0].reconciledAtMs = site.checkpoints.at(-1).lateEvents[0].deliveredAtMs - 1; }), /invalid delivery or reconciliation timing/);
expectFailure('late event outside outcome horizon is rejected', () => withSite(0, (site) => { site.checkpoints.at(-1).lateEvents[0].observedAtMs = site.checkpoints.at(-1).atMs; }), /outside the outcome horizon/);
expectFailure('late event cannot share an actual scope', () => withSite(0, (site) => {
  const checkpoint = site.checkpoints.at(-1);
  checkpoint.actualEvents.push(makeEvent('.toml', checkpoint.atMs + 40_000, checkpoint));
  checkpoint.actualEvents.sort((left, right) => left.observedAtMs - right.observedAtMs);
}), /retroactively repaired by a late event/);
expectFailure('duplicate late scope is rejected', () => withSite(0, (site) => { site.checkpoints.at(-1).lateEvents.push({ ...site.checkpoints.at(-1).lateEvents[0] }); }), /repeats a scope/);
expectFailure('late event requires closed watermark metadata', () => withSite(0, (site) => { site.checkpoints[1].lateEvents.push(makeEvent('.md', site.checkpoints[1].atMs + 30_000, site.checkpoints[1])); }), /not later than closure and watermark/);
expectFailure('collection expected event count cannot be below delivered evidence', () => withSite(0, (site) => { site.collectionSummary.expectedEventCount -= 1; }, false), /event counts are not nested/);
expectFailure('collection delivered event count mismatch reaches exact reconciliation validation', () => withSite(0, (site) => { site.collectionSummary.deliveredEventCount -= 1; site.collectionSummary.reconciledEventCount -= 1; }, false), /event counts do not reconcile/);
expectFailure('collection reconciled event count mismatch reaches exact reconciliation validation', () => withSite(0, (site) => { site.collectionSummary.reconciledEventCount -= 1; }, false), /event counts do not reconcile/);
expectFailure('collection finalization before late reconciliation is rejected', () => withSite(0, (site) => {
  site.disposition.completedAtMs = site.checkpoints.at(-1).closedAtMs;
  site.collectionSummary.finalizedAtMs = site.checkpoints.at(-1).closedAtMs;
}, false), /disposition completion timing is inconsistent/);
expectFailure('collection watermark before final horizon is rejected', () => withSite(0, (site) => { site.collectionSummary.progressWatermarkMs = site.checkpoints.at(-1).horizonEndMs - 1; }, false), /collectionSummary is incomplete/);
expectFailure('undrained collection shutdown is rejected', () => withSite(0, (site) => { site.collectionSummary.shutdownDrained = false; }, false), /collectionSummary is incomplete/);
expectFailure('incident reviewer cannot be collector', () => withSite(0, (site) => { site.safetyIncidents[0].reviewerReference = site.collectorReference; }, false), /lacks an independent reviewer/);
expectFailure('incident reviewer cannot be custodian', () => withSite(0, (site) => { site.safetyIncidents[0].reviewerReference = site.custody.custodianReference; }, false), /lacks an independent reviewer/);
expectFailure('incident resolution cannot precede incident', () => withSite(0, (site) => { site.safetyIncidents[0].resolvedAtMs = site.safetyIncidents[0].atMs - 1; }, false), /invalid timing/);
expectFailure('incident resolution outside calendar is rejected', () => withSite(0, (site) => { site.safetyIncidents[0].resolvedAtMs = site.calendarPeriod.endMs + 1; }, false), /invalid timing/);
expectFailure('unresolved safety incident is rejected', () => withSite(0, (site) => { site.safetyIncidents[0].resolved = false; }, false), /unresolved/);
expectFailure('disposition reviewer cannot be collector', () => withSite(0, (site) => { site.disposition.reviewerReference = site.collectorReference; }, false), /disposition lacks an independent reviewer/);
expectFailure('disposition reviewer cannot be custodian', () => withSite(0, (site) => { site.disposition.reviewerReference = site.custody.custodianReference; }, false), /disposition lacks an independent reviewer/);
expectFailure('disposition completion after finalization is rejected', () => withSite(0, (site) => { site.disposition.completedAtMs = site.collectionSummary.finalizedAtMs + 1; }, false), /disposition completion timing is inconsistent/);
expectFailure('disposition completion before final horizon is rejected', () => withSite(0, (site) => { site.disposition.completedAtMs = site.checkpoints.at(-1).horizonEndMs - 1; }, false), /disposition completion timing is inconsistent/);
expectFailure('unsafe freeze timestamp is rejected', () => withSite(0, (site) => { site.scopeUniverseFreeze.frozenAtMs = Number.MAX_SAFE_INTEGER + 1; }, false), /frozenAtMs must be a safe integer/);
expectFailure('unsafe handshake timestamp is rejected', () => withSite(0, (site) => { site.clockHandshake.handshakeAtMs = Number.MAX_SAFE_INTEGER + 1; }, false), /handshakeAtMs must be a safe integer/);
expectFailure('unsafe checkpoint timestamp is rejected', () => withSite(0, (site) => { site.checkpoints[2].atMs = Number.MAX_SAFE_INTEGER + 1; }), /atMs must be a safe integer/);
expectFailure('unsafe event observation timestamp is rejected', () => withSite(0, (site) => { site.checkpoints[7].actualEvents[0].observedAtMs = Number.MAX_SAFE_INTEGER + 1; }), /observedAtMs must be a safe integer/);
expectFailure('unsafe event delivery timestamp is rejected', () => withSite(0, (site) => { site.checkpoints[7].actualEvents[0].deliveredAtMs = Number.MAX_SAFE_INTEGER + 1; }), /deliveredAtMs must be a safe integer/);
expectFailure('unsafe event reconciliation timestamp is rejected', () => withSite(0, (site) => { site.checkpoints[7].actualEvents[0].reconciledAtMs = Number.MAX_SAFE_INTEGER + 1; }), /reconciledAtMs must be a safe integer/);
expectFailure('unsafe closure timestamp is rejected', () => withSite(0, (site) => { site.checkpoints[2].closedAtMs = Number.MAX_SAFE_INTEGER + 1; }), /closedAtMs must be a safe integer/);
expectFailure('candidate cannot change raw blend alert scopes or ordering', () => withSite(0, (site) => {
  const alerts = site.checkpoints[2].candidate.alerts;
  site.checkpoints[2].candidate.alerts = [alerts[1], alerts[0], alerts[2]];
}), /changed the raw blend alert ordering or scopes/);
expectFailure('raw blend alerts must be top-K by raw probability', () => withSite(0, (site) => {
  const checkpoint = site.checkpoints[2];
  const ranked = Object.entries(checkpoint.candidate.rawBlendProbabilities)
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .map(([scope]) => scope);
  checkpoint.candidate.rawBlendAlerts = [ranked[3], ranked[1], ranked[2]];
  checkpoint.candidate.alerts = [...checkpoint.candidate.rawBlendAlerts];
}), /rawBlendAlerts is not a top-K selection/);
expectFailure('missing probability scope is rejected', () => withSite(0, (site) => { delete site.checkpoints[2].production.probabilities['.md']; }), /cover exactly the predeclared scope universe/);
expectFailure('malformed candidate probabilities fail validation cleanly', () => withSite(0, (site) => { site.checkpoints[2].candidate.probabilities = null; }), /candidate.probabilities must be an object/);
expectFailure('extra probability scope is rejected', () => withSite(0, (site) => { site.checkpoints[2].production.probabilities['.wat'] = 0.1; }), /cover exactly the predeclared scope universe/);
expectFailure('out-of-range probability is rejected', () => withSite(0, (site) => { site.checkpoints[2].production.probabilities['.md'] = 1.01; }), /finite and within/);
expectFailure('non-top-K alert selection is rejected', () => withSite(0, (site) => {
  const checkpoint = site.checkpoints[2];
  const ranked = Object.entries(checkpoint.production.probabilities)
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .map(([scope]) => scope);
  checkpoint.production.alerts = [ranked[3], ranked[1], ranked[2]];
}), /top-K selection/);
expectFailure('duplicate alerts are rejected', () => withSite(0, (site) => { site.checkpoints[2].production.alerts[1] = site.checkpoints[2].production.alerts[0]; }), /contains duplicates/);
expectFailure('privacy-excluded alert scope is rejected', () => withSite(0, (site) => { site.checkpoints[2].production.alerts[2] = '.log'; }), /privacy-excluded scope/);
expectFailure('privacy-excluded universe scope is rejected', () => withSite(0, (site) => { site.scopeUniverse.extras = ['.log']; }), /privacy-excluded scope/);
expectFailure('gamma cannot adapt before 16 samples', () => withSite(0, (site) => { site.checkpoints[0].candidate.gamma = 1.1; }), /before 16 prior scope samples/);
expectFailure('gamma below frozen bound is rejected', () => withSite(0, (site) => { site.checkpoints[2].candidate.gamma = 0.2; }), /finite and within/);
expectFailure('gamma above frozen bound is rejected', () => withSite(0, (site) => { site.checkpoints[2].candidate.gamma = 4.1; }), /finite and within/);
expectFailure('power-transform mismatch is rejected', () => withSite(0, (site) => { site.checkpoints[2].candidate.probabilities['.md'] += 0.001; }), /does not match the frozen power transform/);
expectFailure('prior-scope sample count cannot be forged', () => withSite(0, (site) => { site.checkpoints[6].candidate.priorScopeSamples += 1; }), /temporally available prior scope samples/);
expectFailure('prior-scope sample count cannot move backwards', () => withSite(0, (site) => { site.checkpoints[4].candidate.priorScopeSamples = site.checkpoints[3].candidate.priorScopeSamples - 1; }), /temporally available prior scope samples/);
expectFailure('raw content fields are rejected', () => ({ ...evidence, rawContent: 'private' }), /forbidden field/);
expectFailure('persisted filesystem paths are rejected', () => withSite(0, (site) => { site.custody.anchorReference = 'C:\\private\\anchor'; }, false), /path, URI, or identity-like text/);
expectFailure('unknown evidence fields are rejected', () => ({ ...evidence, note: 'unexpected' }), /keys mismatch/);
expectFailure('short pilot duration is rejected', () => withSite(0, (site) => {
  site.checkpoints = site.checkpoints.slice(0, 288);
  const eventCount = site.checkpoints.reduce((sum, checkpoint) => sum + (checkpoint.actualEvents?.length ?? 0) + checkpoint.lateEvents.length, 0);
  site.collectionSummary.expectedEventCount = eventCount;
  site.collectionSummary.deliveredEventCount = eventCount;
  site.collectionSummary.reconciledEventCount = eventCount;
  site.collectionSummary.quarantinedDeliveryCount = 0;
  site.collectionSummary.finalizedAtMs = site.checkpoints.at(-1).horizonEndMs + 30_000;
  site.collectionSummary.progressWatermarkMs = site.checkpoints.at(-1).horizonEndMs;
  site.disposition.completedAtMs = site.checkpoints.at(-1).horizonEndMs + 20_000;
}), /minimum duration/);

check('operational censoring, delivery, reconciliation, and quarantine totals reconcile', () => {
  for (const site of report.siteResults) {
    const reasonTotal = Object.values(site.censoringReasonCounts).reduce((sum, value) => sum + value, 0);
    assert.equal(reasonTotal, site.counts.censored + site.counts.unreconciled);
    assert.equal(site.collection.deliveryRate, site.collection.expectedEventCount ? site.collection.deliveredEventCount / site.collection.expectedEventCount : null);
    assert.equal(site.collection.reconciliationRate, site.collection.deliveredEventCount ? site.collection.reconciledEventCount / site.collection.deliveredEventCount : null);
    assert.equal(site.controlsDeclared, true);
  }
  const reasons = report.operationalTotals.censoringReasonCounts;
  assert.equal(Object.values(reasons).reduce((sum, value) => sum + value, 0), report.checkpointCounts.censored + report.checkpointCounts.unreconciled);
  assert.equal(report.operationalTotals.missingDeliveryCount, 0);
  assert.equal(report.operationalTotals.incidentCount, 4);
});

expectFailure('COMPLETE checkpoint overlapping downtime is rejected', () => withSite(3, (site) => {
  site.downtimeIntervals[0].startMs = site.checkpoints[0].atMs;
  site.downtimeIntervals[0].endMs = site.checkpoints[0].horizonEndMs;
}), /COMPLETE but overlaps downtime/);
expectFailure('COMPLETE checkpoint overlapping an incident is rejected', () => withSite(3, (site) => {
  site.safetyIncidents[0].atMs = site.checkpoints[0].atMs + 1_000;
  site.safetyIncidents[0].pausedAtMs = site.checkpoints[0].atMs + 1_000;
  site.safetyIncidents[0].resolvedAtMs = site.checkpoints[0].atMs + 2_000;
  site.safetyIncidents[0].restartApprovedAtMs = site.checkpoints[0].atMs + 3_000;
  site.downtimeIntervals[1] = { startMs: site.checkpoints[0].atMs + 1_000, endMs: site.checkpoints[0].atMs + 3_000, reasonCode: 'SAFETY_INCIDENT_PAUSE' };
}), /COMPLETE but overlaps a safety incident/);
expectFailure('incident-overlapping censored checkpoint requires technical censoring', () => withSite(0, (site) => {
  site.safetyIncidents[0].atMs = site.checkpoints[0].atMs + 1_000;
  site.safetyIncidents[0].pausedAtMs = site.checkpoints[0].atMs + 1_000;
  site.safetyIncidents[0].resolvedAtMs = site.checkpoints[0].atMs + 2_000;
  site.safetyIncidents[0].restartApprovedAtMs = site.checkpoints[0].atMs + 3_000;
  site.checkpoints[0].incidentIds = [site.safetyIncidents[0].incidentId];
  site.downtimeIntervals[1] = { startMs: site.checkpoints[0].atMs + 1_000, endMs: site.checkpoints[0].atMs + 3_000, reasonCode: 'SAFETY_INCIDENT_PAUSE' };
}), /without technical censoring/);
expectFailure('incident linkage must match actual checkpoint overlap', () => withSite(0, (site) => {
  site.checkpoints[0].incidentIds = [site.safetyIncidents[0].incidentId];
}), /incidentIds do not match overlapping safety incidents/);
expectFailure('unknown incident linkage is rejected', () => withSite(0, (site) => {
  site.checkpoints[0].incidentIds = [opaqueRef('unknown-incident')];
}), /unknown incident/);
expectFailure('incident resolution requires a SHA-256 artifact', () => withSite(0, (site) => { site.safetyIncidents[0].resolutionSha256 = 'not-a-hash'; }, false), /resolutionSha256 must be a SHA-256/);
expectFailure('final disposition cannot precede checkpoint closure', () => withSite(0, (site) => {
  site.disposition.completedAtMs = site.checkpoints.at(-1).closedAtMs - 1;
}), /disposition completion timing is inconsistent/);
expectFailure('pre-traversal containment attestation cannot be disabled', () => withSite(0, (site) => { site.controls.preTraversalFilteringConfirmed = false; }), /containment requirements are incomplete/);
expectFailure('symlink skipping attestation cannot be disabled', () => withSite(0, (site) => { site.controls.symlinksSkipped = false; }), /containment requirements are incomplete/);
expectFailure('containment reviewer cannot be collector', () => withSite(0, (site) => { site.controls.containmentReviewerReference = site.collectorReference; }), /containmentReviewerReference is not independent/);
expectFailure('kill-switch reviewer cannot be custodian', () => withSite(0, (site) => { site.controls.killSwitchReviewerReference = site.custody.custodianReference; }), /killSwitchReviewerReference is not independent/);
expectFailure('quarantine count must reconcile with retained late events', () => withSite(0, (site) => { site.collectionSummary.quarantinedDeliveryCount = 0; }, false), /event counts do not reconcile/);
expectFailure('reference fields reject identity text', () => withSite(0, (site) => { site.custody.anchorReference = 'Alice Smith'; }, false), /opaque token/);
expectFailure('reference fields reject relative paths', () => withSite(0, (site) => { site.custody.anchorReference = '../anchor'; }, false), /path, URI, or identity-like text/);
expectFailure('reference fields reject UNC paths', () => withSite(0, (site) => { site.custody.anchorReference = '\\\\server\\share'; }, false), /path, URI, or identity-like text/);
expectFailure('reference fields reject file URIs', () => withSite(0, (site) => { site.custody.anchorReference = 'file:anchor'; }, false), /path, URI, or identity-like text/);
expectFailure('reference fields reject email identities', () => withSite(0, (site) => { site.custody.anchorReference = 'person@example.test'; }, false), /path, URI, or identity-like text/);
expectFailure('aggregate lifecycle reason codes are enumerated', () => withCohort((cohort) => { cohort.records[1].reasonCode = 'OTHER_FREE_TEXT'; }), /invalid withdrawal reason/);
expectFailure('excluded-before-start records cannot quarantine deliveries', () => withCohort((cohort) => {
  cohort.records[2].status = 'EXCLUDED_BEFORE_START_AGGREGATE_ONLY';
  cohort.records[2].quarantinedDeliveryCount = 1;
}), /cannot quarantine deliveries before start/);

expectFailure('terminal withdrawal is forbidden inside a granular scored site', () => withSite(0, (site) => { site.checkpoints[0].censoringReasonCode = 'WITHDRAWAL'; }), /terminal|withdrawal|WITHDRAWAL/);
expectFailure('end-of-run censoring must be a terminal suffix', () => withSite(0, (site) => { site.checkpoints[0].censoringReasonCode = 'END_OF_RUN'; }), /terminal suffix|END_OF_RUN/);
expectFailure('missing deliveries require checkpoint-level unreconciled attribution', () => withSite(0, (site) => {
  site.checkpoints[0].expectedEventCount = (site.checkpoints[0].expectedEventCount ?? 0) + 1_000;
  site.collectionSummary.expectedEventCount += 1_000;
}), /checkpoint-level|missing deliveries|unreconciled evidence/);
expectFailure('incident pause and restart evidence is mandatory', () => {
  const changed = structuredClone(evidence);
  delete changed.sites[0].safetyIncidents[0].pauseEvidenceSha256;
  return changed;
}, /pause|restart|keys mismatch/);
expectFailure('complete scoring cannot resume before incident restart approval', () => withSite(3, (site) => {
  site.safetyIncidents[0].restartApprovedAtMs = site.checkpoints[1].atMs + 1;
  site.downtimeIntervals[1].endMs = site.safetyIncidents[0].restartApprovedAtMs;
}), /restart approval|paused|safety incident/);
expectFailure('unreconciled downtime requires a matching interval', () => withSite(0, (site) => { site.checkpoints[1].censoringReasonCode = 'DOWNTIME'; }), /lacks a matching downtime interval/);
expectFailure('custodian reference is bound by the site metadata commitment', () => withSite(0, (site) => { site.custody.custodianReference = opaqueRef('replacement-custodian'); }, false), /custody anchor does not match/);
expectFailure('anchor reference is bound by the site metadata commitment', () => withSite(0, (site) => { site.custody.anchorReference = opaqueRef('replacement-anchor'); }, false), /custody anchor does not match/);
expectFailure('progress watermark cannot exceed finalization', () => withSite(0, (site) => { site.collectionSummary.progressWatermarkMs = site.collectionSummary.finalizedAtMs + 1; }), /progress watermark|collectionSummary is incomplete/);
expectFailure('disposition must complete after late reconciliation', () => withSite(0, (site) => {
  site.disposition.completedAtMs = site.checkpoints.at(-1).closedAtMs;
  site.collectionSummary.finalizedAtMs = site.checkpoints.at(-1).closedAtMs;
}, false), /disposition completion timing|late reconciliation/);
expectFailure('aggregate-only approval cannot reuse a granular consent token', () => withCohort((cohort) => { cohort.records[1].approvalReference = evidence.sites[0].consentReference; }), /aggregate-only|granular|reserved/);
expectFailure('aggregate-only approval cannot reuse an independence class token', () => withCohort((cohort) => { cohort.records[1].approvalReference = evidence.sites[0].independenceClass; }), /aggregate-only|granular|reserved/);
expectFailure('aggregate-only approval cannot reuse a workflow class token', () => withCohort((cohort) => { cohort.records[1].approvalReference = evidence.sites[0].workflowClass; }), /aggregate-only|granular|reserved/);
expectFailure('aggregate-only approval cannot reuse the independence reviewer token', () => withCohort((cohort) => { cohort.records[1].approvalReference = evidence.independenceAudit.reviewerReference; }), /aggregate-only|granular|reserved/);
expectFailure('aggregate-only reviewer cannot reuse the independence reviewer token', () => withCohort((cohort) => { cohort.records[1].reviewerReference = evidence.independenceAudit.reviewerReference; }), /aggregate-only|granular|reserved/);
expectFailure('aggregate-only reviewer cannot reuse an independence class token', () => withCohort((cohort) => { cohort.records[1].reviewerReference = evidence.sites[0].independenceClass; }), /aggregate-only|granular|reserved/);
expectFailure('aggregate-only reviewer cannot reuse a workflow class token', () => withCohort((cohort) => { cohort.records[1].reviewerReference = evidence.sites[0].workflowClass; }), /aggregate-only|granular|reserved/);
expectFailure('technical metadata rejects plaintext platform identities', () => withSite(0, (site) => { site.platform = 'Alice-Smith'; }), /enumerated operating-system platform/);
expectFailure('technical metadata rejects digit-bearing lowercase platform identities', () => withSite(0, (site) => { site.platform = 'alice1'; }), /enumerated operating-system platform/);
expectFailure('technical metadata rejects plaintext runtime identities', () => withSite(0, (site) => { site.runtimeVersion = 'alice.smith'; }), /supported runtime vendor/);
expectFailure('technical metadata rejects digit-bearing lowercase runtime identities', () => withSite(0, (site) => { site.runtimeVersion = 'alice2'; }), /supported runtime vendor/);
expectFailure('technical metadata rejects identity-bearing runtime vendor prefixes', () => withSite(0, (site) => { site.runtimeVersion = 'alice2-v24.22.1'; }), /supported runtime vendor/);
expectFailure('downtime metadata rejects plaintext identities', () => withSite(0, (site) => { site.downtimeIntervals[1].reasonCode = 'Alice-Smith'; }, false), /enumerated downtime reason/);
expectFailure('downtime metadata rejects uppercase digit-bearing identities', () => withSite(0, (site) => { site.downtimeIntervals[1].reasonCode = 'ALICE3'; }, false), /enumerated downtime reason/);
expectFailure('downtime metadata rejects lowercase names', () => withSite(0, (site) => { site.downtimeIntervals[1].reasonCode = 'alice.smith'; }, false), /enumerated downtime reason/);
check('valid technical metadata values remain accepted', () => {
  const changed = withSite(0, (site) => {
    site.platform = 'linux-arm64';
    site.runtimeVersion = 'node-v22.11.0';
    site.downtimeIntervals[0].reasonCode = 'OBSERVER_FAILURE';
  });
  assert.equal(replayIndependentNaturalShadow(changed).status, 'PASS');
});
for (const architecture of ['arm', 'ia32', 'loong64', 'mips', 'mipsel', 'ppc64', 'riscv64', 's390x']) {
  check(`Node architecture ${architecture} remains accepted`, () => {
    const changed = withSite(0, (site) => { site.platform = `linux-${architecture}`; });
    assert.equal(replayIndependentNaturalShadow(changed).status, 'PASS');
  });
}
expectFailure('completed site cannot be labeled withdrawn by disposition reason', () => withSite(0, (site) => { site.disposition.reasonCode = 'STUDY_WITHDRAWN'; }, false), /reasonCode indicates withdrawal/);
expectFailure('cross-site cohort count overflow is rejected exactly', () => withCohort((cohort) => { cohort.records[1].count = Number.MAX_SAFE_INTEGER; }), /safe integer range/);
expectFailure('environment-file scope is excluded from common core', () => ({ ...evidence, commonCoreScopes: ['.env', '.md'] }), /privacy-excluded scope/);
expectFailure('environment-file scope is excluded from site universe', () => withSite(0, (site) => { site.scopeUniverse.extras = ['.env']; }), /privacy-excluded scope/);
expectFailure('environment-file scope is excluded from actual outcomes', () => withSite(0, (site) => {
  const checkpoint = site.checkpoints[7];
  checkpoint.actualEvents.push(makeEvent('.env', checkpoint.atMs + 90_000, checkpoint));
  checkpoint.actualEvents.sort((left, right) => left.observedAtMs - right.observedAtMs);
}), /privacy-excluded/);
expectFailure('environment-file scope is excluded from unseen alerts', () => withSite(0, (site) => { site.checkpoints[0].production.alerts[2] = '.env'; }), /privacy-excluded scope/);
expectFailure('incident pause requires complete downtime coverage', () => withSite(0, (site) => { site.downtimeIntervals.pop(); }, false), /pause through restart is not covered/);
expectFailure('incident pause rejects partial downtime coverage', () => withSite(0, (site) => { site.downtimeIntervals[1].endMs = site.safetyIncidents[0].restartApprovedAtMs - 1; }, false), /pause through restart is not covered/);
expectFailure('incident restart evidence is independently mandatory', () => {
  const changed = structuredClone(evidence);
  delete changed.sites[0].safetyIncidents[0].restartEvidenceSha256;
  return changed;
}, /restartEvidenceSha256|keys mismatch/);
expectFailure('incident restart evidence must be a SHA-256 digest', () => withSite(0, (site) => { site.safetyIncidents[0].restartEvidenceSha256 = 'not-a-hash'; }, false), /restartEvidenceSha256 must be a SHA-256/);
expectFailure('lack of consent cannot increment the consented-site count', () => withCohort((cohort) => { cohort.records[0].reasonCode = 'CONSENT_NOT_OBTAINED'; }), /summary counts do not reconcile|consent/);
expectFailure('opaque references reject SSN-like identity tokens', () => withSite(0, (site) => { site.custody.anchorReference = '123-45-6789'; }, false), /opaque token|identity/);
check('identity-bearing references reject plaintext names and national identifiers', () => {
  for (const identity of ['Alice-Smith', 'alice.smith', 'AB123456789']) {
    for (const field of ['siteId', 'consentReference', 'collectorReference', 'independenceClass', 'workflowClass']) {
      assert.throws(() => replayIndependentNaturalShadow(withSite(0, (site) => { site[field] = identity; }, false)), /opaque token/);
    }
  }
  assert.throws(() => replayIndependentNaturalShadow({ ...evidence, independenceAudit: { ...evidence.independenceAudit, reviewerReference: 'Alice-Smith' } }), /opaque token/);
});
expectFailure('scope freeze must strictly precede the first checkpoint', () => withSite(0, (site) => { site.scopeUniverseFreeze.frozenAtMs = site.checkpoints[0].atMs; refreshFreezeCommitments(site); }), /must precede/);

check('protocol semantics and hash verification use the same bytes', () => {
  const canonicalBytes = fs.readFileSync(protocolPath);
  const altered = structuredClone(protocol);
  altered.analysis.primaryEstimand = 'ALTERED_SEMANTICS_FROM_FIRST_READ';
  const changedProtocolPath = path.join(tempRoot, 'raced-protocol.json');
  fs.writeFileSync(changedProtocolPath, canonicalBytes);
  const originalOpenSync = fs.openSync;
  const originalReadSync = fs.readSync;
  let racedDescriptor = null;
  let replaced = false;
  fs.openSync = function openSync(file, ...args) {
    const descriptor = originalOpenSync.call(this, file, ...args);
    if (path.resolve(String(file)) === changedProtocolPath) racedDescriptor = descriptor;
    return descriptor;
  };
  fs.readSync = function readSync(descriptor, buffer, ...args) {
    if (descriptor === racedDescriptor && !replaced) {
      replaced = true;
      const bytes = Buffer.from(JSON.stringify(altered));
      bytes.copy(buffer);
      return bytes.length;
    }
    return originalReadSync.call(this, descriptor, buffer, ...args);
  };
  try {
    assert.throws(() => replayIndependentNaturalShadow(evidence, { protocolPath: changedProtocolPath }), /Unsupported frozen protocol hash|same bytes/);
  } finally {
    fs.openSync = originalOpenSync;
    fs.readSync = originalReadSync;
  }
});

check('modified protocol file is rejected even when supplied explicitly', () => {
  const changedProtocolPath = path.join(tempRoot, 'modified-protocol.json');
  fs.writeFileSync(changedProtocolPath, `${JSON.stringify(protocol, null, 2)}\n`);
  assert.throws(() => replayIndependentNaturalShadow(evidence, { protocolPath: changedProtocolPath }), /Unsupported frozen protocol hash/);
});

check('protocol override is bounded before hashing and parsing', () => {
  const oversizedProtocolPath = path.join(tempRoot, 'oversized-protocol.json');
  fs.writeFileSync(oversizedProtocolPath, Buffer.alloc(1024 * 1024 + 1, 0x20));
  assert.throws(() => replayIndependentNaturalShadow(evidence, { protocolPath: oversizedProtocolPath }), /Protocol exceeds size limit/);
});

check('CLI replays valid evidence and rejects invalid evidence', () => {
  const evidencePath = path.join(tempRoot, 'pilot-evidence.json');
  fs.writeFileSync(evidencePath, JSON.stringify(evidence));
  const valid = spawnSync(process.execPath, [verifierPath, '--evidence', evidencePath], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });
  assert.equal(valid.status, 0, valid.stderr);
  const output = JSON.parse(valid.stdout);
  assert.equal(output.status, 'PASS');
  assert.equal(output.siteCount, 4);
  const invalidPath = path.join(tempRoot, 'invalid-evidence.json');
  fs.writeFileSync(invalidPath, JSON.stringify({ ...evidence, phase: 'MAIN' }));
  const invalid = spawnSync(process.execPath, [verifierPath, '--evidence', invalidPath], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 30_000,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
  });
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /separately frozen amendment/);
});

function runCliWithReadRace(evidencePath, replacementPath, raceBody) {
  const hookPath = path.join(tempRoot, `read-race-${passed}-${failed}.mjs`);
  fs.writeFileSync(hookPath, `
import fs from 'node:fs';
import path from 'node:path';
const target = ${JSON.stringify(evidencePath)};
const replacement = ${JSON.stringify(replacementPath)};
const originalOpenSync = fs.openSync;
const originalFstatSync = fs.fstatSync;
fs.openSync = function openSync(file, ...args) {
  const descriptor = originalOpenSync.call(this, file, ...args);
  if (path.resolve(String(file)) === target) {
    let raced = false;
    fs.fstatSync = function fstatSync(fd) {
      const stat = originalFstatSync.call(this, fd);
      if (fd === descriptor && !raced) { raced = true; ${raceBody} }
      return stat;
    };
  }
  return descriptor;
};
`);
  return spawnSync(process.execPath, ['--import', pathToFileURL(hookPath).href, verifierPath, '--evidence', evidencePath], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });
}

check('CLI descriptor read is stable across pathname replacement', () => {
  const evidencePath = path.join(tempRoot, 'replacement-race.json');
  const replacementPath = path.join(tempRoot, 'replacement-race-invalid.json');
  fs.writeFileSync(evidencePath, JSON.stringify(evidence));
  fs.writeFileSync(replacementPath, JSON.stringify({ ...evidence, phase: 'MAIN' }));
  const output = runCliWithReadRace(evidencePath, replacementPath, 'fs.unlinkSync(target); fs.renameSync(replacement, target);');
  assert.equal(output.status, 0, output.stderr);
  assert.equal(JSON.parse(output.stdout).status, 'PASS');
});

check('CLI bounded descriptor read rejects growth after fstat', () => {
  const evidencePath = path.join(tempRoot, 'growth-race.json');
  const replacementPath = path.join(tempRoot, 'growth-race-unused.json');
  fs.writeFileSync(evidencePath, JSON.stringify(evidence));
  const output = runCliWithReadRace(evidencePath, replacementPath, 'fs.truncateSync(target, 64 * 1024 * 1024 + 1);');
  assert.notEqual(output.status, 0);
  assert.match(output.stderr, /Evidence exceeds size limit/);
});

// Schema 1.4 signed synthetic readiness coverage. Private keys here are generated
// in-memory for test fixtures only; no natural collection or deployment is enabled.
const readinessKeys = makeKeys();
const readinessAnchor = createSigningKey(opaqueRef('key', 'readiness-external-anchor'));
const readinessEvidence = collectSyntheticPilot({ keys: readinessKeys, externalTrustAnchor: readinessAnchor });
const readinessOptions = { trustAnchorPublicKeyHex: readinessAnchor.publicKeyHex };
const readinessRef = (role, index = 0) => opaqueRef(role, index);

function signReadinessOutcomes(site) {
  const witnesses = readinessKeys.filter((key) => key.role === 'WITNESS');
  for (const chunk of site.outcomeWitnessChunks) {
    chunk.signatures = witnesses.map((key) => signCanonical(key, { siteId: site.siteId, chunkReference: chunk.chunkReference, outcomes: chunk.outcomes }));
  }
}

function sealReadinessSite(site, { attestations = true, preserveCustodyAudit = false } = {}) {
  refreshSiteCustody(site);
  const auditors = readinessKeys.filter((key) => key.role === 'AUDITOR');
  const manifest = site.custodyManifest.manifest;
  manifest.checkpointSetSha256 = site.custody.checkpointSetSha256;
  manifest.chainTipSha256 = site.custody.anchorSha256;
  manifest.observationLedgerSha256 = sha256(stable(site.observationLedger));
  manifest.operationalTelemetrySha256 = sha256(stable(site.operationalTelemetry));
  manifest.downtimeIntervalsSha256 = sha256(stable(site.downtimeIntervals));
  manifest.chunks = [];
  for (let start = 0; start < site.checkpoints.length; start += 256) {
    const records = site.checkpoints.slice(start, start + 256);
    manifest.chunks.push({ startSequence: records[0].sequence, endSequence: records.at(-1).sequence, recordCount: records.length, sha256: sha256(stable(records)) });
  }
  const custodian = readinessKeys.find((key) => key.identityReference === site.custody.custodianReference);
  site.custodyManifest.custodianSignature = signCanonical(custodian, manifest);
  if (attestations || !preserveCustodyAudit) site.custodyManifest.auditSignatures = auditors.slice(0, 2).map((key) => signCanonical(key, manifest));
  if (attestations) {
    site.controlAttestation.signatures = auditors.slice(0, 2).map((key) => signCanonical(key, withoutSignatures(site.controlAttestation)));
    for (const [index, attestation] of site.incidentAttestations.entries()) {
      attestation.signatures = auditors.filter((key) => key.identityReference !== site.safetyIncidents[index].reviewerReference).slice(0, 2).map((key) => signCanonical(key, withoutSignatures(attestation)));
    }
    site.retentionReceipt.signatures = auditors.slice(0, 2).map((key) => signCanonical(key, withoutSignatures(site.retentionReceipt)));
  }
  const collector = readinessKeys.find((key) => key.identityReference === site.collectorReference);
  const { checkpoints, custody, ...metadata } = site;
  const custodyMetadata = { ...custody };
  delete custodyMetadata.checkpointSetSha256; delete custodyMetadata.siteMetadataSha256; delete custodyMetadata.anchorSha256;
  site.collectorSignature = signCanonical(collector, collectorPayload(site));
  site.custody.siteMetadataSha256 = sha256(stable({ ...metadata, collectorSignature: site.collectorSignature, custody: custodyMetadata }));
}

function resignReadinessMetadata(changed, site) {
  refreshSiteCustody(site);
  const collector = readinessKeys.find((key) => key.identityReference === site.collectorReference);
  site.collectorSignature = signCanonical(collector, collectorPayload(site));
  const { checkpoints, custody, ...metadata } = site;
  const custodyMetadata = { ...custody };
  delete custodyMetadata.checkpointSetSha256; delete custodyMetadata.siteMetadataSha256; delete custodyMetadata.anchorSha256;
  site.custody.siteMetadataSha256 = sha256(stable({ ...metadata, collectorSignature: site.collectorSignature, custody: custodyMetadata }));
  changed.collectorSignature = signCanonical(readinessKeys.find((key) => key.role === 'COLLECTOR'), withoutSignatures(changed));
}

function changedReadiness(mutate, options = {}) {
  const changed = structuredClone(readinessEvidence);
  mutate(changed, changed.sites[0]);
  if (options.seal !== false) {
    for (const site of changed.sites) sealReadinessSite(site, options);
    changed.collectorSignature = signCanonical(readinessKeys.find((key) => key.role === 'COLLECTOR'), withoutSignatures(changed));
  }
  return changed;
}

function expectReadinessFailure(label, mutate, pattern, options) {
  check(label, () => {
    const changed = changedReadiness(mutate, options);
    verifyCanonical(changed.collectorSignature, withoutSignatures(changed), readinessKeys);
    assert.throws(() => replayIndependentNaturalShadow(changed, readinessOptions), pattern);
  });
}

let readinessReport;
check('schema 1.4 signed synthetic pilot passes with explicit non-deployment limits', () => {
  readinessReport = replayIndependentNaturalShadow(readinessEvidence, readinessOptions);
  assert.equal(readinessReport.status, 'PASS');
  assert.equal(readinessReport.technicalPilotGatePassed, true);
  assert.equal(readinessReport.integrityChecks.externalTrustAnchorVerified, true);
  assert.equal(readinessReport.integrityChecks.outcomeWitnessSignaturesVerified, true);
  assert.equal(readinessReport.integrityChecks.independentCustodyAuditSignaturesVerified, true);
  assert.equal(readinessReport.crossArmPairedComparisonIdentified, false);
  assert.equal(readinessReport.completionAudit.naturalDeploymentEstablished, false);
  assert.equal(readinessReport.siteResults.every((site) => site.incidentAttestationSignatureCount === 2), true);
  for (const site of readinessReport.siteResults) {
    assert.ok(site.minimumRollingDeliveryRate >= 0.99);
    assert.ok(site.maximumRolling24hDowntimeRate <= 0.05);
    assert.equal(site.rollingTechnicalGateEvaluations.length, site.counts.total);
    if (site.exposureArm === 'ON_DEMAND') {
      assert.equal(site.eligibleProactiveAlertOpportunities, 0);
      assert.equal(site.deploymentLatencyMs.mean, 0);
    }
  }
});

check('schema 1.4 external trust anchor is mandatory when signed and CLI forwards it', () => {
  assert.throws(() => replayIndependentNaturalShadow(readinessEvidence), /lacks an explicitly supplied public anchor/);
  assert.throws(() => replayIndependentNaturalShadow(readinessEvidence, { trustAnchorPublicKeyHex: createSigningKey(readinessRef('key', 'wrong-anchor')).publicKeyHex }), /trust-anchor signature mismatch/);
  const evidencePath = path.join(tempRoot, 'readiness-evidence.json');
  const anchorPath = path.join(tempRoot, 'readiness-anchor.pem');
  fs.writeFileSync(evidencePath, JSON.stringify(readinessEvidence));
  fs.writeFileSync(anchorPath, crypto.createPublicKey(readinessAnchor.privateKey).export({ format: 'pem', type: 'spki' }));
  const output = spawnSync(process.execPath, [verifierPath, '--evidence', evidencePath, '--trust-anchor-public-key-path', anchorPath], { cwd: repoRoot, encoding: 'utf8', timeout: 120_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
  assert.equal(output.status, 0, output.stderr);
  assert.equal(JSON.parse(output.stdout).integrityChecks.externalTrustAnchorVerified, true);
});

expectReadinessFailure('incident attestations reject three signatures instead of silently trimming', (changed) => {
  changed.sites[0].incidentAttestations[0].signatures.push(signCanonical(readinessKeys.filter((key) => key.role === 'AUDITOR')[2], withoutSignatures(changed.sites[0].incidentAttestations[0])));
}, /requires 2 signatures/, { attestations: false });
expectReadinessFailure('outcome payload must bind witness identities', (changed, site) => {
  delete site.outcomeWitnessChunks[0].outcomes[0].witnessIdentities;
  signReadinessOutcomes(site);
}, /outcome keys mismatch|witness identities are missing/);
expectReadinessFailure('outcome witness cannot be a declared model operator', (changed, site) => {
  site.forecastProvenance.modelOperatorReferences.push(site.outcomeWitnessChunks[0].outcomes[0].witnessIdentities[0].identityReference);
}, /model operator or incident reviewer/);
expectReadinessFailure('outcome witness cannot be an incident reviewer', (changed, site) => {
  site.safetyIncidents[0].reviewerReference = site.outcomeWitnessChunks[0].outcomes[0].witnessIdentities[0].identityReference;
}, /model operator or incident reviewer/);
expectReadinessFailure('custody auditor cannot reuse an outcome witness signer', (changed, site) => {
  site.custodyManifest.auditSignatures = site.outcomeWitnessChunks[0].signatures.map((signature) => signCanonical(readinessKeys.find((key) => key.keyReference === signature.keyReference), site.custodyManifest.manifest));
}, /unauthorized signer role|not independent/, { attestations: false, preserveCustodyAudit: true });
expectReadinessFailure('consent must precede collection start and first observation', (changed, site) => {
  site.consent.grantedAtMs = site.collectionSummary.startedAtMs + 1;
  const officer = readinessKeys.find((key) => key.role === 'CONSENT_OFFICER' && key.identityReference !== site.collectorReference);
  site.consent.signature = signCanonical(officer, withoutSignatures(site.consent));
}, /every collection prerequisite/);
expectReadinessFailure('synthetic reference-model provenance cannot claim production import', (changed, site) => {
  site.forecastProvenance.referenceImplementation.importsRecordedProductionModel = true;
}, /reference-model provenance mismatch/);
expectReadinessFailure('workflow classes must be semantically distinct, not merely distinct tokens', (changed) => {
  changed.sites[1].workflowClass = changed.sites[0].workflowClass;
  changed.sites[1].exposureArm = exposureAssignment({ studyId: changed.study.studyId, assignmentSeed: changed.study.assignmentSeed, siteId: changed.sites[1].siteId, workflowClass: changed.sites[1].workflowClass });
  changed.assignmentManifest.entries[1].workflowClass = changed.sites[0].workflowClass;
  changed.assignmentManifest.entries[1].arm = changed.sites[1].exposureArm;
  changed.study.allocationManifestSha256 = sha256(stable(withoutSignatures(changed.assignmentManifest)));
  changed.assignmentManifest.signatures = [readinessKeys.find((key) => key.role === 'STUDY_CHAIR'), readinessKeys.find((key) => key.role === 'AUDITOR')].map((key) => signCanonical(key, withoutSignatures(changed.assignmentManifest)));
}, /not independent users, workflows, or roots/);
expectReadinessFailure('calendar and observation windows must be semantically non-overlapping', (changed) => {
  const site = changed.sites[1];
  const shift = changed.sites[0].calendarPeriod.startMs - site.calendarPeriod.startMs;
  const shiftTimes = (value) => {
    if (Array.isArray(value)) return value.map(shiftTimes);
    if (value === null || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, /(?:atMs|AtMs|startMs|endMs|StartMs|EndMs|watermarkMs|WatermarkMs)$/.test(key) && Number.isSafeInteger(entry) ? entry + shift : shiftTimes(entry)]));
  };
  Object.assign(site, shiftTimes(site));
  const commitment = sha256(stable(site.scopeUniverseFreeze));
  for (const checkpoint of site.checkpoints) checkpoint.scopeUniverseCommitmentSha256 = commitment;
  signReadinessOutcomes(site);
  const officer = readinessKeys.find((key) => key.keyReference === site.consent.signature.keyReference);
  site.consent.signature = signCanonical(officer, withoutSignatures(site.consent));
}, /Semantic (?:calendar periods|observation windows) overlap/);
expectReadinessFailure('missing heartbeat evidence fails closed and cannot leave horizons COMPLETE', (changed, site) => {
  site.operationalTelemetry.heartbeatRecords[100].atMs = site.checkpoints[100].atMs - 6_000;
}, /rolling technical breach lacks a documented pause/);
expectReadinessFailure('60000ms reorder grace is accepted by the limit and enforced at closure', (changed, site) => {
  site.clockHandshake.observationReorderGraceMs = 60_000;
}, /stable horizon coverage/);

check('causal replay handles reorder, late availability, instability, and future leakage', () => {
  const checkpoints = [1000, 2000, 6000].map((atMs, sequence) => ({ checkpointId: `cp-${sequence}`, atMs, status: 'CENSORED', closedAtMs: null, observationWatermarkMs: null, actualEvents: null }));
  const ledger = [
    { scope: '.md', observedAtMs: 500, availableAtMs: 1500, stableAtMs: 1500, eventReference: 'late-available' },
    { scope: '.ts', observedAtMs: 100, availableAtMs: 5000, stableAtMs: 500, eventReference: 'unavailable' },
    { scope: '.json', observedAtMs: 100, availableAtMs: 100, stableAtMs: 5000, eventReference: 'unstable' },
    { scope: '.yaml', observedAtMs: 3000, availableAtMs: 3000, stableAtMs: 3000, eventReference: 'future' },
  ];
  const run = (observations) => replayForecasts({ checkpoints, observationLedger: observations, universe: ['.md', '.ts', '.json', '.yaml'] });
  const forward = run(ledger);
  assert.deepEqual([...forward.values()].map((entry) => entry.production.probabilities), [...run([...ledger].reverse()).values()].map((entry) => entry.production.probabilities));
  assert.equal(forward.get('cp-0').production.probabilities['.md'], 0.01);
  assert.ok(forward.get('cp-1').production.probabilities['.md'] > 0.01);
  assert.equal(forward.get('cp-1').production.probabilities['.ts'], 0.01);
  assert.equal(forward.get('cp-1').production.probabilities['.json'], 0.01);
  assert.equal(forward.get('cp-1').production.probabilities['.yaml'], 0.01);
  for (const scope of ['.ts', '.json', '.yaml']) assert.ok(forward.get('cp-2').production.probabilities[scope] > 0.01);
});

check('calibration uses only witnessed COMPLETE outcomes strictly before forecast', () => {
  const checkpoints = [0, 1000, 1500, 2000].map((atMs, sequence) => ({ checkpointId: `cal-${sequence}`, atMs, status: 'COMPLETE', closedAtMs: sequence < 2 ? 1500 : 2500, observationWatermarkMs: sequence < 2 ? 1500 : 2500, actualEvents: [{ scope: '.md' }] }));
  const ledger = [{ scope: '.md', observedAtMs: 500, availableAtMs: 600, stableAtMs: 700, eventReference: 'cal-event' }];
  const run = (witnessedCheckpointIds) => replayForecasts({ checkpoints, observationLedger: ledger, universe: ['.md'], witnessedCheckpointIds });
  assert.equal(run(new Set()).get('cal-3').candidate.priorScopeSamples, 0);
  assert.equal(run(new Set(['cal-0'])).get('cal-2').candidate.priorScopeSamples, 0, 'closure equality is not strictly prior');
  assert.equal(run(new Set(['cal-0'])).get('cal-3').candidate.priorScopeSamples, 1);
});

function rollingFixture(count, expected = 1) {
  const checkpoints = Array.from({ length: count }, (_, sequence) => {
    const atMs = sequence * 300_000;
    return { checkpointId: `roll-${sequence}`, atMs, status: 'COMPLETE', expectedEventCount: expected, actualEvents: expected ? [{}] : [], lateEvents: [] };
  });
  return {
    checkpoints, downtimeIntervals: [], startMs: 0, endMs: count * 300_000,
    operationalTelemetry: { heartbeatRecords: checkpoints.map((checkpoint) => ({ atMs: checkpoint.atMs - 1 })), progressRecords: checkpoints.map((checkpoint) => ({ atMs: checkpoint.atMs, watermarkMs: checkpoint.atMs })) },
    limits: { ...protocol.readinessAmendment.pilotToMainGates, ...protocol.readinessAmendment.pilotToMainGates.rollingTechnicalGates }, reorderGraceMs: 100, uncertaintyMs: 20,
  };
}

check('latest-100 delivery gate catches misses spanning disjoint 100-checkpoint blocks', () => {
  const fixture = rollingFixture(150);
  fixture.checkpoints[99].actualEvents = [];
  fixture.checkpoints[100].actualEvents = [];
  const result = evaluateRollingTechnicalGates(fixture);
  assert.ok(result.minimumRollingDeliveryRate <= 0.98);
  assert.ok(result.failures.includes('ROLLING_DELIVERY_RATE_BELOW_MINIMUM'));
});

check('rolling 24-hour downtime gate catches a short burst hidden by total-period rate', () => {
  const fixture = rollingFixture(500, 0);
  fixture.downtimeIntervals = [{ startMs: 90_000_000, endMs: 95_000_000 }];
  const result = evaluateRollingTechnicalGates(fixture);
  assert.ok(result.maximumRollingDowntimeRate > 0.05);
  assert.ok(result.failures.includes('ROLLING_DOWNTIME_RATE_EXCEEDED'));
});

check('heartbeat and watermark failures are rolling technical stop conditions', () => {
  const fixture = rollingFixture(150, 0);
  fixture.operationalTelemetry.progressRecords[75].watermarkMs = 0;
  const result = evaluateRollingTechnicalGates(fixture);
  assert.ok(result.failures.includes('HEARTBEAT_OR_WATERMARK_FAILURE'));
  assert.ok(result.checkpointGateEvaluations.slice(75).some((entry) => !entry.watermarkHealthy));
});

check('custody manifest independently binds operational telemetry and downtime intervals', () => {
  const mutations = [
    (site) => { site.operationalTelemetry.heartbeatRecords[0].atMs += 1; },
    (site) => { site.downtimeIntervals[1].reasonCode = 'TECHNICAL_FAILURE'; },
  ];
  for (const mutate of mutations) {
    const changed = changedReadiness(() => {});
    const site = changed.sites[0];
    mutate(site);
    resignReadinessMetadata(changed, site);
    assert.throws(() => replayIndependentNaturalShadow(changed, readinessOptions), /custody manifest content mismatch/);
  }
});

check('signed outcome witnesses bind every actual and late event reference', () => {
  const changed = changedReadiness((changed, site) => {
    const outcome = site.outcomeWitnessChunks.flatMap((chunk) => chunk.outcomes).find((entry) => entry.actualEvents.length > 0);
    outcome.eventReferences.actualEvents[0] = site.observationLedger.find((entry) => entry.eventReference !== outcome.eventReferences.actualEvents[0]).eventReference;
    signReadinessOutcomes(site);
  });
  assert.throws(() => replayIndependentNaturalShadow(changed, readinessOptions), /signed outcome event reference does not match/);
});

check('ambiguous observation-ledger matches are rejected even when one reference is unused', () => {
  const changed = changedReadiness((changed, site) => {
    const outcome = site.outcomeWitnessChunks.flatMap((chunk) => chunk.outcomes).find((entry) => entry.actualEvents.length > 0);
    const event = outcome.actualEvents[0];
    site.observationLedger.push({ ...site.observationLedger.find((entry) => entry.scope === event.scope && entry.observedAtMs === event.observedAtMs), eventReference: `event-${sha256('ambiguous-duplicate').slice(0, 16)}` });
  });
  assert.throws(() => replayIndependentNaturalShadow(changed, readinessOptions), /ambiguous observation-ledger match/);
});

check('a stale technical pause cannot satisfy a later rolling-gate breach', () => {
  const changed = changedReadiness((changed, site) => {
    site.operationalTelemetry.heartbeatRecords[100].atMs = site.checkpoints[100].atMs - 6_000;
    const startMs = Math.max(site.checkpoints[50].horizonEndMs, site.checkpoints[50].closedAtMs, site.checkpoints[50].observationWatermarkMs) + 1_000;
    const endMs = startMs + 1_000;
    const restartApprovedAtMs = endMs + 1_000;
    site.downtimeIntervals.push({ startMs, endMs, reasonCode: 'TECHNICAL_FAILURE' });
    site.downtimeIntervals.sort((left, right) => left.startMs - right.startMs);
    const pause = {
      pauseId: readinessRef('ref', 'stale-technical-pause'), startMs, endMs,
      reasonCode: 'HEARTBEAT_OR_WATERMARK_FAILURE', restartApprovedAtMs,
      restartApprovalReference: readinessRef('ref', 'stale-technical-restart'),
      evidenceSha256: sha256('stale-technical-pause'), signatures: null,
    };
    const auditors = readinessKeys.filter((key) => key.role === 'AUDITOR' && key.identityReference !== site.safetyIncidents[0].reviewerReference).slice(0, 2);
    pause.signatures = auditors.map((key) => signCanonical(key, withoutSignatures(pause)));
    site.operationalTelemetry.technicalPauses.push(pause);
  });
  assert.throws(() => replayIndependentNaturalShadow(changed, readinessOptions), /pause covering/);
});

check('separated logistic calibration is null rather than a ridge-fabricated estimate', () => {
  const separated = [
    ...Array.from({ length: 20 }, () => ({ probability: 0.1, outcome: 0 })),
    ...Array.from({ length: 20 }, () => ({ probability: 0.9, outcome: 1 })),
  ];
  const fit = calibrationInterceptSlope(separated);
  assert.equal(fit.status, 'NOT_ESTIMABLE_SEPARATION');
  assert.equal(fit.intercept, null);
  assert.equal(fit.slope, null);
  const finite = calibrationInterceptSlope(Array.from({ length: 40 }, (_, index) => ({ probability: index % 2 === 0 ? 0.2 : 0.8, outcome: index % 4 < 2 ? 0 : 1 })));
  assert.equal(finite.status, 'ESTIMATED_UNPENALIZED_LOGIT_NEWTON');
});

check('exposure latency and opportunity denominators include the full scope universe', () => {
  for (const [index, site] of readinessEvidence.sites.entries()) {
    const result = readinessReport.siteResults[index];
    const universe = [...site.scopeUniverse.commonCore, ...site.scopeUniverse.extras];
    const completed = site.checkpoints.filter((checkpoint) => checkpoint.status === 'COMPLETE');
    const opportunities = completed.filter((checkpoint) => checkpoint.actualEvents.some((event) => universe.includes(event.scope))).length;
    if (site.exposureArm === 'PROACTIVE') {
      const trueAlerts = completed.flatMap((checkpoint) => checkpoint.production.alerts.filter((scope) => universe.includes(scope) && checkpoint.actualEvents.some((event) => event.scope === scope)));
      assert.equal(result.eligibleProactiveAlertOpportunities, opportunities);
      assert.equal(result.deploymentLatencyMs.count, trueAlerts.length);
    } else {
      assert.equal(result.eligibleProactiveAlertOpportunities, 0);
      assert.equal(result.onDemandDetectionCount, opportunities);
      assert.equal(result.deploymentLatencyMs.count, opportunities);
    }
  }
});

console.log(JSON.stringify({ status: failed === 0 ? 'PASS' : 'FAIL', passed, failed, total: passed + failed, evidenceClass: 'SYNTHETIC_INTEGRITY_TEST_NOT_NATURAL_DEPLOYMENT_OR_WORLD_BEST_PROOF' }, null, 2));
fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
process.exitCode = failed === 0 ? 0 : 1;
