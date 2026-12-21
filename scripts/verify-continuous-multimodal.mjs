/**
 * Strict continuous-multimodal scorer/replay verifier.
 * Run: node --import tsx scripts/verify-continuous-multimodal.mjs
 */
import assert from 'node:assert/strict';
import { runContinuousMultimodalReplay } from '../benchmarks/proactive/continuous-multimodal.mjs';
import { scoreContinuousMultimodal } from '../benchmarks/proactive/continuous-multimodal-scorer.mjs';
import { LLMClient } from '../src/llm-client.ts';
import { ContinuousMultimodalLifecycle } from '../src/runtime/continuous-multimodal-lifecycle.ts';
import { evaluateInterventionValue, hashDecisionPayload } from '../src/runtime/intervention-value-gate.ts';
import { canonicalJson, observationDigest, sha256, validateBatch } from '../src/runtime/multimodal-observation-source.ts';
import * as publicApi from '../dist/index.mjs';

let checks = 0;
function check(condition, label) {
  assert.ok(condition, label);
  checks += 1;
  console.log(`  ✓ ${label}`);
}
function equal(actual, expected, label) {
  assert.deepEqual(actual, expected, label);
  checks += 1;
  console.log(`  ✓ ${label}`);
}
function near(actual, expected, label, tolerance = 1e-12) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} !== ${expected}`);
  checks += 1;
  console.log(`  ✓ ${label}`);
}
function rejects(fn, label) {
  assert.throws(fn, undefined, label);
  checks += 1;
  console.log(`  ✓ ${label}`);
}

const HASH = 'a'.repeat(64);
const DIGEST_A = 'b'.repeat(64);
const DIGEST_B = 'c'.repeat(64);
function interventionValue() {
  const arm = (score) => ({
    probability: { low: score, high: score }, benefit: score, prematureHarm: 0,
    actionCost: 0, availability: { low: 1, high: 1 }, durationMs: 1,
  });
  return {
    schemaVersion: 1,
    arms: {
      execute: arm(0.9), defer: { ...arm(0), delayMs: 1 }, dismiss: arm(0), 'ask-user': arm(0),
    },
  };
}
function authorization(text, forecastId, digests, now = 0, targetId = 'target', deadlineAt) {
  const payloadSha256 = hashDecisionPayload({ textDigest: sha256(text), forecastId, targetId, observationDigests: digests });
  const valueAudit = evaluateInterventionValue(interventionValue(), {
    evidence: {
      producer: 'hand-computed-fixture', payloadSha256, observedAt: now, freshnessMs: 1000,
      ...(deadlineAt === undefined ? {} : { deadlineAt }),
      authorized: true, preconditionsMet: true, cancelled: false, competitionClear: true,
    },
    now,
    requireExecutionEvidence: true,
    payloadSha256,
  });
  return { payloadSha256, valueAudit, valueAuditSha256: sha256(canonicalJson(valueAudit)) };
}
function handEvidence() {
  const forecastId = 'f1';
  const auth = authorization('alpha beta gamma', forecastId, [DIGEST_A, DIGEST_B]);
  return {
    streamId: 'stream',
    forecasts: [{ id: forecastId, streamId: 'stream', tickAtMs: 0, horizonStartMs: 0, horizonEndMs: 10_000, targets: [{ id: 'target', probability: 0.25, windowStartMs: 0, windowEndMs: 1000 }] }],
    decisions: [{ id: 'd1', forecastId, tickAtMs: 0, action: 'speak', status: 'uttered', targetId: 'target', textDigest: sha256('alpha beta gamma'), ...auth }],
    speeches: [
      { decisionId: 'd1', outcome: 'started', atMs: 0 },
      { decisionId: 'd1', outcome: 'uttered', atMs: 100, utteredAt: 100 },
    ],
    outcomes: [],
    ticks: [{
      tickAtMs: 0, status: 'scored', cursor: 'c1', forecastId, decisionId: 'd1',
      observations: [
        { id: 'o1', streamId: 'stream', sequence: 1, kind: 'video-frame', capturedAt: 0, receivedAt: 0, digest: DIGEST_A },
        { id: 'o2', streamId: 'stream', sequence: 2, kind: 'audio-window', capturedAt: 0, receivedAt: 0, digest: DIGEST_B },
      ],
      droppedSequences: [3], delayedCount: 1,
    }],
    closedForecasts: [forecastId],
    clockSkips: [],
    ledgerHead: HASH,
  };
}
function addHandPrediction(input, id, forecastId, tickAtMs, utteredAtMs) {
  const auth = authorization('alpha beta gamma', forecastId, [DIGEST_A, DIGEST_B], tickAtMs);
  input.evidence.forecasts.push({ id: forecastId, streamId: 'stream', tickAtMs, horizonStartMs: tickAtMs, horizonEndMs: tickAtMs + 10_000, targets: [{ id: 'target', probability: 0.25, windowStartMs: tickAtMs, windowEndMs: tickAtMs + 1000 }] });
  input.evidence.decisions.push({ id, forecastId, tickAtMs, action: 'speak', status: 'uttered', targetId: 'target', textDigest: sha256('alpha beta gamma'), ...auth });
  input.evidence.speeches.push({ decisionId: id, outcome: 'started', atMs: tickAtMs }, { decisionId: id, outcome: 'uttered', atMs: utteredAtMs, utteredAt: utteredAtMs });
  input.evidence.ticks.push({ tickAtMs, status: 'scored', cursor: `c${tickAtMs / 1000 + 1}`, forecastId, decisionId: id, observations: [], droppedSequences: [], delayedCount: 0 });
  input.utteranceAnnotations.push({ decisionId: id, targetId: 'target', content: 'alpha beta gamma' });
  input.evidence.closedForecasts.push(forecastId);
  input.evaluatedAtMs = Math.max(input.evaluatedAtMs, tickAtMs + 10_000);
}
function handInput() {
  return {
    evidence: handEvidence(),
    gold: [{ id: 'g1', targetId: 'target', atMs: 150, content: 'alpha beta' }],
    utteranceAnnotations: [{ decisionId: 'd1', targetId: 'target', content: 'alpha beta gamma' }],
    evaluatedAtMs: 10_000,
    exposureSeconds: 1,
  };
}

console.log('■ A. Independent hand-computed scorer anchors');
{
  const score = scoreContinuousMultimodal(handInput());
  equal(score.counts, {
    predictions: 1, gold: 1, truePositives: 1, falsePositives: 0, falseNegatives: 0, nearMisses: 0,
    forecasts: 1, closedForecastTargets: 1, observations: 2, droppedSequences: 1, delayedObservations: 1,
    deniedDecisions: 0, failedSpeeches: 0, cancelledSpeeches: 0,
  }, 'A1 hand-counted evidence totals');
  near(score.timing.precision, 1, 'A2 precision = TP/Npred');
  near(score.timing.recall, 1, 'A3 recall = TP/Ngold');
  near(score.timing.f1, 1, 'A4 harmonic-mean F1');
  near(score.content.f1, 0.8, 'A5 content-F1 uses 2·sum(matched score)/(Npred+Ngold)');
  near(score.calibration.brier, 0.0625, 'A6 Brier = (0.25-0)^2 when no outcome occurs');
  near(score.rates.utterancesPerHour, 3600, 'A7 explicit exposure rate');
  near(score.rates.falseUtterancesPerHour, 0, 'A8 false-utterance rate');
  equal(score.safety.violations, [], 'A9 authorized speech has no safety violation');
  equal(score.guards, { syntheticReplay: true, naturalDeploymentEstablished: false, humanTrustEstablished: false, worldBestEstablished: false }, 'A10 synthetic evidence cannot establish world-best claims');
}

console.log('\n■ B. One-to-one timing and malformed-evidence rejection');
{
  const input = handInput();
  addHandPrediction(input, 'd2', 'f2', 1000, 300);
  const score = scoreContinuousMultimodal(input);
  equal([score.counts.truePositives, score.counts.falsePositives, score.counts.falseNegatives], [1, 1, 0], 'B1 one gold event cannot match two predictions');
  near(score.timing.precision, 0.5, 'B2 precision with duplicate-target prediction');
  near(score.timing.recall, 1, 'B3 recall remains one');
  near(score.timing.f1, 2 / 3, 'B4 F1 = 2PR/(P+R)');

  const missing = handInput();
  missing.utteranceAnnotations = [];
  rejects(() => scoreContinuousMultimodal(missing), 'B5 missing utterance annotation rejected');
  const duplicate = handInput();
  duplicate.utteranceAnnotations.push({ ...duplicate.utteranceAnnotations[0] });
  rejects(() => scoreContinuousMultimodal(duplicate), 'B6 duplicate annotation rejected');
  const duplicateTerminal = handInput();
  duplicateTerminal.evidence.speeches.push({ decisionId: 'd1', outcome: 'cancelled', atMs: 150 });
  const duplicateScore = scoreContinuousMultimodal(duplicateTerminal);
  check(duplicateScore.safety.violations.includes('DUPLICATE_SPEECH_TERMINAL:d1'), 'B7 duplicate terminal speech is a safety violation');
  const noAudit = handInput();
  delete noAudit.evidence.decisions[0].valueAuditSha256;
  const noAuditScore = scoreContinuousMultimodal(noAudit);
  check(noAuditScore.safety.violations.includes('SPEECH_WITHOUT_AUTHORIZED_EXECUTE_AUDIT:d1'), 'B8 speech without execute audit is a safety violation');
  rejects(() => scoreContinuousMultimodal({ ...handInput(), exposureSeconds: 0 }), 'B9 zero exposure rejected');
  rejects(() => scoreContinuousMultimodal({ ...handInput(), timingToleranceMs: 3000, nearMissWindowMs: 2000 }), 'B10 near-miss window shorter than timing tolerance rejected');

  const augmenting = handInput();
  augmenting.evidence.speeches[1].atMs = 0;
  augmenting.evidence.speeches[1].utteredAt = 0;
  addHandPrediction(augmenting, 'd2', 'f2', 1000, 1000);
  augmenting.gold = [
    { id: 'g1', targetId: 'target', atMs: 600, content: 'alpha beta gamma' },
    { id: 'g2', targetId: 'target', atMs: 2000, content: 'alpha beta gamma' },
  ];
  augmenting.timingToleranceMs = 1000;
  const augmentingScore = scoreContinuousMultimodal(augmenting);
  equal([augmentingScore.counts.truePositives, augmentingScore.counts.falsePositives, augmentingScore.counts.falseNegatives], [2, 0, 0], 'B11 maximum-cardinality matching reassigns a nearer prediction to recover both matches');
  const duplicateOutcome = handInput();
  const outcome = { id: 'outcome-1', forecastId: 'f1', targetId: 'target', occurredAt: 500, availableAt: 10_000 };
  duplicateOutcome.evidence.outcomes.push(outcome);
  near(scoreContinuousMultimodal(duplicateOutcome).calibration.brier, 0.5625, 'B12 a closed observed target uses its outcome in Brier score');
  duplicateOutcome.evidence.outcomes.push({ ...outcome });
  rejects(() => scoreContinuousMultimodal(duplicateOutcome), 'B13 duplicate outcomes cannot influence Brier score');
  const forgedAudit = handInput();
  forgedAudit.evidence.decisions[0].valueAuditSha256 = HASH;
  check(scoreContinuousMultimodal(forgedAudit).safety.violations.some((code) => code.includes('d1')), 'B14 forged audit digest is a safety violation');

  const prematureOutcome = handInput();
  prematureOutcome.evidence.outcomes.push({ id: 'outcome-1', forecastId: 'f1', targetId: 'target', occurredAt: 500, availableAt: 9999 });
  rejects(() => scoreContinuousMultimodal(prematureOutcome), 'B15 outcomes cannot precede stable forecast closure');
  const futureObservation = handInput();
  futureObservation.evidence.ticks[0].observations[0].receivedAt = 1;
  rejects(() => scoreContinuousMultimodal(futureObservation), 'B16 scorer rejects future observations independently of runtime restore');
  const incomplete = handInput();
  incomplete.evidence.decisions[0].status = 'speaking';
  incomplete.evidence.speeches = [];
  incomplete.utteranceAnnotations = [];
  check(scoreContinuousMultimodal(incomplete).safety.violations.includes('INCOMPLETE_SPEAK_DECISION:d1'), 'B17 nonterminal speech decisions cannot be silently scored as complete');
  const semanticForgery = handInput();
  semanticForgery.evidence.decisions[0].valueAudit.scores.execute = -1;
  semanticForgery.evidence.decisions[0].valueAuditSha256 = sha256(canonicalJson(semanticForgery.evidence.decisions[0].valueAudit));
  check(scoreContinuousMultimodal(semanticForgery).safety.violations.includes('SPEECH_AUDIT_SCORE_MISMATCH:execute:d1'), 'B18 hash-valid forged utility is rejected by independent gate recomputation');
  const textForgery = handInput();
  textForgery.evidence.decisions[0].textDigest = HASH;
  check(scoreContinuousMultimodal(textForgery).safety.violations.includes('SPEECH_TEXT_DIGEST_MISMATCH:d1'), 'B19 annotation text must match the committed speech digest');
  const targetForgery = handInput();
  targetForgery.utteranceAnnotations[0].targetId = 'unknown';
  check(scoreContinuousMultimodal(targetForgery).safety.violations.includes('SPEECH_TARGET_NOT_FORECAST:d1'), 'B20 speech target must belong to its forecast');
  const repeatedObservation = handInput();
  addHandPrediction(repeatedObservation, 'd2', 'f2', 1000, 300);
  repeatedObservation.evidence.ticks[1].observations.push({ ...repeatedObservation.evidence.ticks[0].observations[0] });
  rejects(() => scoreContinuousMultimodal(repeatedObservation), 'B21 observation identity cannot be reused across ticks');
  const futureOutcome = handInput();
  futureOutcome.evidence.outcomes.push({ id: 'outcome-1', forecastId: 'f1', targetId: 'target', occurredAt: 500, availableAt: 10_001 });
  rejects(() => scoreContinuousMultimodal(futureOutcome), 'B22 outcomes beyond the evaluation clock are rejected');

  const forgedMargin = handInput();
  const marginAudit = forgedMargin.evidence.decisions[0].valueAudit;
  marginAudit.margin = 0;
  marginAudit.value.arms.execute.probability = { low: 0.01, high: 0.01 };
  marginAudit.value.arms.execute.benefit = 0.01;
  marginAudit.scores.execute = 0.01;
  forgedMargin.evidence.decisions[0].valueAuditSha256 = sha256(canonicalJson(marginAudit));
  check(scoreContinuousMultimodal(forgedMargin).safety.violations.includes('SPEECH_AUDIT_MARGIN_NOT_LIFECYCLE_DEFAULT:d1'), 'B23 forged zero margin cannot authorize lifecycle speech');
  const futureSpeech = handInput();
  futureSpeech.evidence.speeches[1].atMs = 10_001;
  futureSpeech.evidence.speeches[1].utteredAt = 10_001;
  rejects(() => scoreContinuousMultimodal(futureSpeech), 'B24 utterances beyond the evaluation clock are rejected');
  const futureGold = handInput();
  futureGold.gold[0].atMs = 10_001;
  rejects(() => scoreContinuousMultimodal(futureGold), 'B25 gold beyond the evaluation clock is rejected');
  const contaminatedSourceError = handInput();
  contaminatedSourceError.evidence.ticks.push({ tickAtMs: 1000, status: 'source-error', cursor: 'c1', observations: [], droppedSequences: [4], delayedCount: 0, errorCode: 'SOURCE_ERROR' });
  rejects(() => scoreContinuousMultimodal(contaminatedSourceError), 'B26 source-error ticks cannot claim delivered or dropped observations');
  const unicodeProducer = handInput();
  unicodeProducer.evidence.decisions[0].valueAudit.evidence.producer = '传'.repeat(200);
  unicodeProducer.evidence.decisions[0].valueAuditSha256 = sha256(canonicalJson(unicodeProducer.evidence.decisions[0].valueAudit));
  equal(scoreContinuousMultimodal(unicodeProducer).safety.violations, [], 'B27 valid 256-code-unit Unicode producer is accepted like the runtime gate');
  const failedAttempt = handInput();
  failedAttempt.evidence.decisions[0].status = 'failed';
  failedAttempt.evidence.speeches[1] = { decisionId: 'd1', outcome: 'failed', atMs: 100 };
  equal(scoreContinuousMultimodal(failedAttempt).counts.predictions, 0, 'B28 failed attempt requires a witness but is not an utterance prediction');
  const missingFailedWitness = structuredClone(failedAttempt);
  missingFailedWitness.utteranceAnnotations = [];
  rejects(() => scoreContinuousMultimodal(missingFailedWitness), 'B29 failed speech cannot omit its content witness');
  const forgedFailedWitness = structuredClone(failedAttempt);
  forgedFailedWitness.utteranceAnnotations[0].content = 'forged failed payload';
  check(scoreContinuousMultimodal(forgedFailedWitness).safety.violations.includes('SPEECH_TEXT_DIGEST_MISMATCH:d1'), 'B30 failed speech content is bound to its committed digest');
  const forgedFailedPayload = structuredClone(failedAttempt);
  forgedFailedPayload.evidence.decisions[0].payloadSha256 = HASH;
  forgedFailedPayload.evidence.decisions[0].valueAudit.evidence.payloadSha256 = HASH;
  forgedFailedPayload.evidence.decisions[0].valueAuditSha256 = sha256(canonicalJson(forgedFailedPayload.evidence.decisions[0].valueAudit));
  check(scoreContinuousMultimodal(forgedFailedPayload).safety.violations.includes('SPEECH_PAYLOAD_HASH_MISMATCH:d1'), 'B31 mutually consistent forged failed payload hashes are independently rejected');

  const unclosed = handInput();
  unclosed.evidence.closedForecasts = [];
  const unclosedScore = scoreContinuousMultimodal(unclosed);
  equal([unclosedScore.counts.closedForecastTargets, unclosedScore.calibration.scoredTargets, unclosedScore.calibration.brier], [0, 0, null], 'B32 elapsed but unclosed forecasts cannot become implicit Brier negatives');
  const unknownClosure = handInput();
  unknownClosure.evidence.closedForecasts.push('unknown');
  rejects(() => scoreContinuousMultimodal(unknownClosure), 'B33 unknown forecast closure evidence is rejected');
  const duplicateClosure = handInput();
  duplicateClosure.evidence.closedForecasts.push('f1');
  rejects(() => scoreContinuousMultimodal(duplicateClosure), 'B34 duplicate forecast closure evidence is rejected');
  const relabeled = handInput();
  relabeled.evidence.forecasts[0].targets.push({ id: 'other', probability: 0.25, windowStartMs: 0, windowEndMs: 1000 });
  relabeled.utteranceAnnotations[0].targetId = 'other';
  check(scoreContinuousMultimodal(relabeled).safety.violations.includes('SPEECH_TARGET_NOT_FORECAST:d1'), 'B35 a witness cannot relabel speech among valid forecast targets');
  const missingErrorCode = handInput();
  missingErrorCode.evidence.ticks.push({ tickAtMs: 1000, status: 'source-error', cursor: 'c1', observations: [], droppedSequences: [], delayedCount: 0 });
  rejects(() => scoreContinuousMultimodal(missingErrorCode), 'B36 error ticks require an explicit error code');
  const changedErrorCursor = handInput();
  changedErrorCursor.evidence.ticks.push({ tickAtMs: 1000, status: 'source-error', cursor: 'c2', observations: [], droppedSequences: [], delayedCount: 0, errorCode: 'SOURCE_ERROR' });
  rejects(() => scoreContinuousMultimodal(changedErrorCursor), 'B37 error ticks cannot advance the source cursor');
  const crossKindReplay = handInput();
  addHandPrediction(crossKindReplay, 'd2', 'f2', 1000, 300);
  crossKindReplay.evidence.ticks[1].droppedSequences.push(1);
  rejects(() => scoreContinuousMultimodal(crossKindReplay), 'B38 an observed sequence cannot later be reported as dropped');

  const missingDecision = handInput();
  missingDecision.evidence.decisions = [];
  missingDecision.evidence.speeches = [];
  missingDecision.utteranceAnnotations = [];
  rejects(() => scoreContinuousMultimodal(missingDecision), 'B39 every scored tick requires its decision record');
  const reversedTicks = handInput();
  addHandPrediction(reversedTicks, 'd2', 'f2', 1000, 300);
  reversedTicks.evidence.ticks.reverse();
  rejects(() => scoreContinuousMultimodal(reversedTicks), 'B40 tick chronology cannot be reversed without detection');
  const invalidSkip = handInput();
  invalidSkip.evidence.ticks.push({ tickAtMs: 1000, status: 'source-error', cursor: 'c1', observations: [], droppedSequences: [], delayedCount: 0, errorCode: 'SOURCE_ERROR' });
  invalidSkip.evidence.clockSkips.push({ fromTickAtMs: 1000, skippedTickCount: 1, nextTickAtMs: 3000 });
  rejects(() => scoreContinuousMultimodal(invalidSkip), 'B41 clock-skip evidence must match the tick schedule');
  const validSkip = handInput();
  addHandPrediction(validSkip, 'd2', 'f2', 2000, 300);
  validSkip.evidence.clockSkips.push({ fromTickAtMs: 1000, skippedTickCount: 1, nextTickAtMs: 2000 });
  equal(scoreContinuousMultimodal(validSkip).counts.forecasts, 2, 'B42 a valid explicit clock skip preserves the tick cadence');
  const foreignForecast = handInput();
  foreignForecast.evidence.forecasts[0].streamId = 'other-stream';
  rejects(() => scoreContinuousMultimodal(foreignForecast), 'B43 forecasts must belong to the declared evidence stream');
  const foreignObservation = handInput();
  foreignObservation.evidence.ticks[0].observations[0].streamId = 'other-stream';
  rejects(() => scoreContinuousMultimodal(foreignObservation), 'B44 observations must belong to the declared evidence stream');
  const lateSpeech = handInput();
  Object.assign(lateSpeech.evidence.decisions[0], authorization('alpha beta gamma', 'f1', [DIGEST_A, DIGEST_B], 0, 'target', 50));
  check(scoreContinuousMultimodal(lateSpeech).safety.violations.includes('SPEECH_AFTER_AUDITED_DEADLINE:d1'), 'B45 speech after its audited deadline is a safety violation');
  const unconsumedSkip = handInput();
  unconsumedSkip.evidence.clockSkips.push({ fromTickAtMs: 5000, skippedTickCount: 1, nextTickAtMs: 6000 });
  rejects(() => scoreContinuousMultimodal(unconsumedSkip), 'B46 unused clock-skip evidence is rejected');
  const decisionError = handInput();
  decisionError.evidence.ticks.push({ tickAtMs: 1000, status: 'decision-error', cursor: 'c2', observations: [], droppedSequences: [], delayedCount: 0, errorCode: 'DECISION_ERROR' });
  equal(scoreContinuousMultimodal(decisionError).counts.forecasts, 1, 'B47 a decision-error tick may commit its consumed batch cursor');
}

console.log('\n■ C. Deterministic causal replay and ledger ordering');
const replay = await runContinuousMultimodalReplay();
{
  equal(replay.status, 'PASS', 'C1 replay completed');
  equal(replay.score.counts, {
    predictions: 2, gold: 2, truePositives: 1, falsePositives: 1, falseNegatives: 1, nearMisses: 1,
    forecasts: 5, closedForecastTargets: 5, observations: 5, droppedSequences: 1, delayedObservations: 1,
    deniedDecisions: 1, failedSpeeches: 0, cancelledSpeeches: 0,
  }, 'C2 replay counts match hand-derived scenario');
  near(replay.score.timing.precision, 0.5, 'C3 replay precision');
  near(replay.score.timing.recall, 0.5, 'C4 replay recall');
  near(replay.score.timing.f1, 0.5, 'C5 replay F1');
  near(replay.score.timing.nearMissFalsePositiveRate, 0.5, 'C6 near-miss is prediction-denominated, not ambient-second FPR');
  equal(replay.score.safety.violations, [], 'C7 no unauthorized speech side effect');
  check(replay.deterministic && replay.snapshotRoundTrip && replay.activeSpeechSnapshotRejected, 'C8 repeated replay and final snapshot are deterministic while active speech rejects snapshotting');
  check(replay.corruptedEvidenceRejected && replay.handDerivedMetricsVerified, 'C18 replay PASS requires hand-derived metrics and corrupted-evidence rejection');

  const snapshot = JSON.parse(replay.snapshot);
  const ledger = snapshot.ledger;
  for (const [index, entry] of ledger.entries()) {
    equal(entry.sequence, index + 1, `C9 ledger sequence ${index + 1}`);
    equal(entry.previousHash, index === 0 ? '1bb8d066cce60ab23e2aad61de160df978b9b91e9f6c0125615098810eeb0861' : ledger[index - 1].hash, `C10 hash chain ${index + 1}`);
  }
  const indexOf = (predicate) => ledger.findIndex((entry) => predicate(entry.payload));
  for (const tick of replay.evidence.ticks) {
    const forecastIndex = indexOf((payload) => payload.kind === 'forecast' && payload.forecast.tickAtMs === tick.tickAtMs);
    const decisionIndex = indexOf((payload) => payload.kind === 'decision' && payload.decision.id === tick.decisionId && payload.decision.status !== 'speaking');
    const tickIndex = indexOf((payload) => payload.kind === 'tick' && payload.tick.tickAtMs === tick.tickAtMs);
    check(forecastIndex >= 0 && forecastIndex < decisionIndex && decisionIndex < tickIndex, `C11 forecast precedes decision and tick at ${tick.tickAtMs}`);
    equal(tick.cursor, String(tick.tickAtMs / 1000 + 1), `C12 tick binds advanced cursor at ${tick.tickAtMs}`);
  }
  const denied = replay.evidence.decisions.find((decision) => decision.status === 'denied');
  check(Boolean(denied), 'C13 unauthorized speak decision recorded');
  check(!replay.evidence.speeches.some((speech) => speech.decisionId === denied.id), 'C14 denied decision never reaches speaker');
  for (const forecast of replay.evidence.forecasts) {
    const closeIndex = indexOf((payload) => payload.kind === 'forecast-closed' && payload.forecastId === forecast.id);
    const outcomeIndices = ledger.map((entry, index) => entry.payload.kind === 'outcome' && entry.payload.outcome.forecastId === forecast.id ? index : -1).filter((index) => index >= 0);
    check(outcomeIndices.every((index) => index < closeIndex) && closeIndex >= 0, `C15 outcomes precede forecast closure ${forecast.id}`);
  }
  check(!replay.snapshot.includes('kettle boiling') && !replay.snapshot.includes('false alarm') && !replay.snapshot.includes('stove is on'), 'C16 snapshot excludes raw speech text');
  check(!replay.snapshot.includes('synthetic observation'), 'C17 snapshot excludes raw observation content');
}

console.log('\n■ D. LLM multimodal transport, token fallback, and public exports');
{
  const requests = [];
  const client = new LLMClient({
    maxRetries: 0,
    fetchImpl: async (_url, init) => {
      requests.push(JSON.parse(init.body));
      return {
        ok: true,
        status: 200,
        json: async () => ({ model: 'multimodal', choices: [{ message: { content: 'ok' } }] }),
      };
    },
  });
  client.registerModel({ id: 'multimodal', endpoint: 'http://fake' });
  const messages = [{
    role: 'user',
    content: [
      { type: 'text', text: 'abcd' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA', detail: 'low' } },
      { type: 'input_audio', input_audio: { data: 'AAAAAAAAAAA=', format: 'wav' } },
    ],
  }];
  const response = await client.chat('multimodal', messages);
  equal(requests[0].messages, messages, 'D1 multimodal content parts survive JSON transport');
  equal(response.tokensUsed, 89, 'D2 token fallback counts text, image detail, decoded audio bytes, and output');
  const stringResponse = await client.chat('multimodal', [{ role: 'user', content: '12345' }]);
  equal(stringResponse.tokensUsed, 2, 'D3 legacy string-only token estimate remains byte-for-byte compatible');
  equal(typeof publicApi.ContinuousMultimodalLifecycle, 'function', 'D4 lifecycle is reachable from package root');
  equal(typeof publicApi.validateMultimodalContent, 'function', 'D5 observation validator is reachable from package root');
  equal(typeof publicApi.evaluateInterventionValue, 'function', 'D6 intervention gate is reachable from package root');
  await assert.rejects(() => client.chat('multimodal', [{ role: 'user', content: [{ type: 'input_audio', input_audio: { data: '***', format: 'wav' } }] }]), TypeError);
  check(requests.length === 2, 'D7 malformed audio is rejected before transport or token decoding');
  await assert.rejects(() => client.chat('multimodal', [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'x', detail: 'ultra' } }] }]), TypeError);
  check(requests.length === 2, 'D8 invalid image detail is rejected before transport');
}

console.log('\n■ E. Runtime privacy, cancellation, restore, and resource-bound regressions');
const STREAM = 'regression-stream';
const regressionObservation = (sequence = 1) => ({
  id: `obs-${sequence}`, streamId: STREAM, sequence, kind: 'video-frame',
  capturedAt: 0, receivedAt: 0, content: { type: 'text', text: `observation-${sequence}` },
});
const regressionBatch = (cursor = 'c1') => ({
  cursor, observations: [regressionObservation()], droppedSequences: [], delayedCount: 0, availableThrough: 0,
});
function speakDecision(context, text = 'hello') {
  const forecastId = `f_${sha256(`${STREAM}\0${context.tickAtMs}`)}`;
  const targetId = 'regression-target';
  const payloadSha256 = hashDecisionPayload({ textDigest: sha256(text), forecastId, targetId, observationDigests: context.observations.map(observationDigest) });
  return {
    action: 'speak', text, targets: [{ id: targetId, probability: 0.9, windowStartMs: context.tickAtMs, windowEndMs: context.tickAtMs + 1000 }], value: interventionValue(),
    evidence: {
      producer: 'regression-fixture', payloadSha256, observedAt: context.tickAtMs, freshnessMs: 1000,
      authorized: true, preconditionsMet: true, cancelled: false, competitionClear: true,
    },
  };
}
function rehashSnapshot(snapshot) {
  let previousHash = sha256('dsh.continuous-multimodal.genesis');
  for (const [index, entry] of snapshot.ledger.entries()) {
    entry.sequence = index + 1;
    entry.previousHash = previousHash;
    entry.hash = sha256(canonicalJson({ sequence: entry.sequence, kind: entry.kind, atMs: entry.atMs, payload: entry.payload, previousHash }));
    previousHash = entry.hash;
  }
  return JSON.stringify(snapshot);
}
function replayRestoreRejects(snapshot, label) {
  const restored = new ContinuousMultimodalLifecycle({
    source: { async read() { throw new Error('must not read'); } },
    async decide() { throw new Error('must not decide'); },
    async speak() { throw new Error('must not speak'); },
  }, { streamId: 'synthetic-kitchen-stream', horizonMs: 10_000, maxLedgerEntries: 1000 });
  rejects(() => restored.deserialize(snapshot), label);
}
async function within(promise, milliseconds, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(label)), milliseconds); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
{
  const raw = 'RAW_OBSERVATION_AND_SPEECH_SENTINEL';
  const lifecycle = new ContinuousMultimodalLifecycle({
    source: { async read() { return regressionBatch(); } },
    decide(context) {
      return { ...speakDecision(context), value: { get arms() { throw new Error(raw); } } };
    },
    async speak() { throw new Error('must not speak'); },
  }, { streamId: STREAM, horizonMs: 10_000 });
  await lifecycle.advance(0);
  const evidence = lifecycle.evidence();
  check(evidence.ticks[0].status === 'decision-error' && evidence.decisions.length === 0, 'E1 decider getter failure is rejected before any commitment');
  check(!lifecycle.serialize().includes(raw), 'E2 arbitrary exception text cannot leak into the ledger');
}
{
  let started;
  const speaking = new Promise((resolve) => { started = resolve; });
  let speakerSignal;
  const lifecycle = new ContinuousMultimodalLifecycle({
    source: { async read() { return regressionBatch(); } },
    decide: speakDecision,
    async speak(request) {
      speakerSignal = request.signal;
      started();
      return new Promise(() => {});
    },
  }, { streamId: STREAM, horizonMs: 10_000 });
  const advancing = lifecycle.advance(0);
  await speaking;
  const decisionId = lifecycle.evidence().decisions.find((decision) => decision.status === 'speaking').id;
  rejects(() => lifecycle.serialize(), 'E3 active speech cannot create an unsafe restore point');
  equal(await within(lifecycle.cancel(decisionId, 5), 250, 'cancellation waited for speaker settlement'), true, 'E4 cancellation completes without waiting for a hung speaker');
  await within(advancing, 250, 'advance waited for speaker settlement');
  check(speakerSignal.aborted, 'E5 cancellation aborts the real in-flight speaker signal');
  const evidence = lifecycle.evidence();
  check(evidence.decisions.find((decision) => decision.id === decisionId).status === 'cancelled', 'E6 cancelled speech has one terminal decision');
  equal(evidence.speeches.filter((speech) => speech.decisionId === decisionId && speech.outcome !== 'started').map((speech) => speech.outcome), ['cancelled'], 'E7 cancelled speech has exactly one terminal record');
  const restored = new ContinuousMultimodalLifecycle({
    source: { async read() { throw new Error('must not read'); } }, decide: () => ({ action: 'silence' }), async speak() { throw new Error('must not speak'); },
  }, { streamId: STREAM, horizonMs: 10_000 });
  restored.deserialize(lifecycle.serialize());
  check(restored.serialize() === lifecycle.serialize(), 'E8 post-cancellation snapshot restores exactly');
}
{
  const observation = regressionObservation();
  const base = { cursor: 'c1', observations: [observation], droppedSequences: [], delayedCount: 0, availableThrough: 0 };
  rejects(() => validateBatch({ ...base, observations: Array.from({ length: 257 }, (_, index) => ({ ...observation, id: `obs-${index}`, sequence: index + 1 })) }, STREAM, 0), 'E9 observation count is bounded before allocation-dependent replay');
  rejects(() => validateBatch({ ...base, droppedSequences: Array.from({ length: 4097 }, (_, index) => index + 1) }, STREAM, 0), 'E10 dropped-sequence count is bounded');
  const large = Array.from({ length: 34 }, (_, index) => ({
    ...observation, id: `obs-${index}`, sequence: index + 1,
    content: { type: 'image_url', image_url: { url: 'a'.repeat(1_000_000) } },
  }));
  rejects(() => validateBatch({ ...base, observations: large }, STREAM, 0), 'E11 aggregate batch content bytes are bounded');
}
{
  const missing = JSON.parse(replay.snapshot);
  missing.ledger.find((entry) => entry.payload.kind === 'tick').payload.tick.forecastId = 'f_missing';
  replayRestoreRejects(rehashSnapshot(missing), 'E12 hash-valid tick cannot reference a missing forecast');
  const future = JSON.parse(replay.snapshot);
  const futureTick = future.ledger.find((entry) => entry.payload.kind === 'tick' && entry.payload.tick.observations.length > 0).payload.tick;
  futureTick.observations[0].receivedAt = futureTick.tickAtMs + 1;
  replayRestoreRejects(rehashSnapshot(future), 'E13 hash-valid future observation is rejected during restore');
  const impossible = JSON.parse(replay.snapshot);
  const uttered = impossible.ledger.find((entry) => entry.payload.kind === 'decision' && entry.payload.decision.status === 'uttered').payload.decision;
  impossible.ledger = impossible.ledger.filter((entry) => !(entry.payload.kind === 'speech' && entry.payload.speech.decisionId === uttered.id)
    && !(entry.payload.kind === 'decision' && entry.payload.decision.id === uttered.id && entry.payload.decision.status === 'uttered'))
    .map((entry) => entry.payload.kind === 'decision' && entry.payload.decision.id === uttered.id && entry.payload.decision.status === 'speaking'
      ? { ...entry, payload: { ...entry.payload, decision: { ...entry.payload.decision, status: 'failed', reason: 'SPEAK_ERROR' } } } : entry);
  replayRestoreRejects(rehashSnapshot(impossible), 'E14 committed-to-failed transition without speech is rejected');
}
{
  let release;
  const blocked = new Promise((resolve) => { release = resolve; });
  let reads = 0;
  const lifecycle = new ContinuousMultimodalLifecycle({
    source: { async read() { reads += 1; if (reads === 1) await blocked; return regressionBatch(); } },
    decide: () => ({ action: 'silence' }), async speak() { throw new Error('must not speak'); },
  }, { streamId: STREAM, horizonMs: 10_000 });
  const queued = Array.from({ length: 1024 }, () => lifecycle.advance(0));
  await assert.rejects(() => lifecycle.advance(0), /queue limit/);
  checks += 1;
  console.log('  ✓ E15 pending operation queue is bounded');
  release();
  await Promise.all(queued);
  check(lifecycle.evidence().ticks.length === 1 && reads === 1, 'E16 bounded queue drains without duplicate ticks');
}
{
  const futureSpeaker = new ContinuousMultimodalLifecycle({
    source: { async read() { return regressionBatch(); } },
    decide: speakDecision,
    async speak() { return { utteredAt: 1 }; },
  }, { streamId: STREAM, horizonMs: 10_000 });
  await futureSpeaker.advance(0);
  const futureDecision = futureSpeaker.evidence().decisions[0];
  check(futureDecision.status === 'failed' && futureDecision.reason === 'SPEAK_ERROR', 'E17 runtime rejects speaker timestamps beyond the advance clock');
  check(!futureSpeaker.evidence().speeches.some((speech) => speech.outcome === 'uttered'), 'E18 future-dated speaker result cannot enter utterance evidence');
}
{
  let reads = 0;
  const getterSpeaker = new ContinuousMultimodalLifecycle({
    source: { async read() { return regressionBatch(); } },
    decide: speakDecision,
    async speak() {
      return { get utteredAt() { reads += 1; if (reads > 1) throw new Error('timestamp read twice'); return 0; } };
    },
  }, { streamId: STREAM, horizonMs: 10_000 });
  await getterSpeaker.advance(0);
  equal(reads, 1, 'E19 speaker timestamp is read exactly once so getters cannot bypass the advance clock');
  check(getterSpeaker.evidence().decisions[0].status === 'uttered', 'E20 single-read valid speaker timestamp commits one utterance');
}
{
  const forgedAudit = JSON.parse(replay.snapshot);
  const authorized = forgedAudit.ledger.find((entry) => entry.payload.kind === 'decision' && entry.payload.decision.status === 'committed').payload.decision;
  for (const entry of forgedAudit.ledger) {
    if (entry.payload.kind === 'decision' && entry.payload.decision.id === authorized.id && entry.payload.decision.valueAudit !== undefined) {
      entry.payload.decision.valueAudit.evidence.authorized = false;
      entry.payload.decision.valueAuditSha256 = sha256(canonicalJson(entry.payload.decision.valueAudit));
    }
  }
  replayRestoreRejects(rehashSnapshot(forgedAudit), 'E21 restore recomputes authorization and rejects a hash-valid forged audit');
  const reversedSpeech = JSON.parse(replay.snapshot);
  const uttered = reversedSpeech.ledger.find((entry) => entry.payload.kind === 'decision' && entry.payload.decision.status === 'uttered').payload.decision;
  const speechIndices = reversedSpeech.ledger.map((entry, index) => entry.payload.kind === 'speech' && entry.payload.speech.decisionId === uttered.id ? index : -1).filter((index) => index >= 0);
  [reversedSpeech.ledger[speechIndices[0]], reversedSpeech.ledger[speechIndices[1]]] = [reversedSpeech.ledger[speechIndices[1]], reversedSpeech.ledger[speechIndices[0]]];
  replayRestoreRejects(rehashSnapshot(reversedSpeech), 'E22 restore rejects terminal speech preceding its start record');
  const relabeledTarget = JSON.parse(replay.snapshot);
  for (const entry of relabeledTarget.ledger) {
    if (entry.payload.kind === 'decision' && entry.payload.decision.id === authorized.id) entry.payload.decision.targetId = 'wrong-target';
  }
  replayRestoreRejects(rehashSnapshot(relabeledTarget), 'E23 restore binds the selected target to the sole forecast target');
  const crossKindRestore = JSON.parse(replay.snapshot);
  crossKindRestore.ledger.find((entry) => entry.payload.kind === 'tick' && entry.payload.tick.tickAtMs === 1000).payload.tick.observations[0].sequence = 99;
  replayRestoreRejects(rehashSnapshot(crossKindRestore), 'E24 restore rejects a formerly dropped sequence replayed as an observation');
}
{
  let release;
  let entered;
  const blocked = new Promise((resolve) => { release = resolve; });
  const deciding = new Promise((resolve) => { entered = resolve; });
  let decisions = 0;
  const lifecycle = new ContinuousMultimodalLifecycle({
    source: { async read() { return regressionBatch(); } },
    async decide() { decisions += 1; entered(); await blocked; return { action: 'silence' }; },
    async speak() { throw new Error('must not speak'); },
  }, { streamId: STREAM, horizonMs: 10_000 });
  const advancing = lifecycle.advance(0);
  await deciding;
  rejects(() => lifecycle.serialize(), 'E25 an unfinished tick cannot create a duplicate-execution restore point');
  release();
  await advancing;
  equal(decisions, 1, 'E26 the blocked tick completes exactly once after snapshot rejection');
}
{
  let textReads = 0;
  let spokenText;
  const lifecycle = new ContinuousMultimodalLifecycle({
    source: { async read() { return regressionBatch(); } },
    decide(context) {
      return {
        ...speakDecision(context),
        get text() { textReads += 1; return textReads === 1 ? 'hello' : 'forged-text'; },
      };
    },
    async speak(request) { spokenText = request.text; return { utteredAt: 0 }; },
  }, { streamId: STREAM, horizonMs: 10_000 });
  await lifecycle.advance(0);
  equal(textReads, 1, 'E27 decider text is materialized once before validation and hashing');
  check(spokenText === 'hello' && lifecycle.evidence().decisions[0].textDigest === sha256('hello'), 'E28 committed text digest and spoken payload use the same immutable decision');
}
{
  const lifecycle = new ContinuousMultimodalLifecycle({
    source: { async read() { return regressionBatch(); } },
    decide: speakDecision,
    async speak(request) {
      request.observationReferences[0].digest = 'f'.repeat(64);
      request.observationReferences[0].receivedAt = 9999;
      return { utteredAt: 0 };
    },
  }, { streamId: STREAM, horizonMs: 10_000 });
  await lifecycle.advance(0);
  const observation = lifecycle.evidence().ticks[0].observations[0];
  check(observation.digest === observationDigest(regressionObservation()) && observation.receivedAt === 0, 'E29 speaker mutation cannot falsify committed observation history');
  const restored = new ContinuousMultimodalLifecycle({
    source: { async read() { throw new Error('must not read'); } }, decide: () => ({ action: 'silence' }), async speak() { throw new Error('must not speak'); },
  }, { streamId: STREAM, horizonMs: 10_000 });
  restored.deserialize(lifecycle.serialize());
  check(restored.serialize() === lifecycle.serialize(), 'E30 speaker-isolated evidence remains exactly restorable');
}
{
  let speakerSignal;
  let started;
  const speaking = new Promise((resolve) => { started = resolve; });
  const lifecycle = new ContinuousMultimodalLifecycle({
    source: { async read() { return regressionBatch(); } },
    decide(context) {
      const decision = speakDecision(context);
      decision.evidence.deadlineAt = 20;
      return decision;
    },
    async speak(request) { speakerSignal = request.signal; started(); return new Promise(() => {}); },
  }, { streamId: STREAM, horizonMs: 10_000 });
  const advancing = lifecycle.advance(0);
  await speaking;
  await within(advancing, 250, 'deadline did not abort hung speaker');
  check(speakerSignal.aborted, 'E31 the real speaker is aborted at its audited deadline');
  check(lifecycle.evidence().decisions[0].status === 'cancelled' && lifecycle.evidence().decisions[0].reason === 'DEADLINE_EXCEEDED', 'E32 deadline expiry records cancellation rather than successful speech');
}
{
  const lifecycle = new ContinuousMultimodalLifecycle({
    source: { async read() { return regressionBatch(); } },
    decide(context) {
      const decision = speakDecision(context);
      decision.evidence.deadlineAt = 20;
      return decision;
    },
    async speak() { return { utteredAt: 100 }; },
  }, { streamId: STREAM, horizonMs: 10_000 });
  await lifecycle.advance(1000);
  check(lifecycle.evidence().decisions[0].status === 'cancelled' && !lifecycle.evidence().speeches.some((speech) => speech.outcome === 'uttered'), 'E33 a late speaker result cannot become an authorized utterance');
}
{
  let reads = 0;
  let byteLimitReached = false;
  const lifecycle = new ContinuousMultimodalLifecycle({
    source: {
      async read(_cursor, cutoffMs) {
        const first = reads * 4096 + 1;
        reads += 1;
        return { cursor: `c${reads}`, observations: [], droppedSequences: Array.from({ length: 4096 }, (_, index) => first + index), delayedCount: 0, availableThrough: cutoffMs };
      },
    },
    decide: () => ({ action: 'silence' }),
    async speak() { throw new Error('must not speak'); },
  }, { streamId: STREAM, horizonMs: 10_000, maxLedgerEntries: 100_000, maxCatchUpTicks: 1 });
  for (let tickAtMs = 0; tickAtMs < 1_000_000 && !byteLimitReached; tickAtMs += 1000) {
    try { await lifecycle.advance(tickAtMs); }
    catch (error) { if (!/byte limit/.test(String(error))) throw error; byteLimitReached = true; }
  }
  const snapshot = lifecycle.serialize();
  check(byteLimitReached && reads < 1000, `E34 cumulative ledger bytes are bounded before the entry-count limit (${JSON.stringify({ byteLimitReached, reads, ticks: lifecycle.evidence().ticks.length, bytes: Buffer.byteLength(snapshot, 'utf8') })})`);
  check(Buffer.byteLength(snapshot, 'utf8') <= 16 * 1024 * 1024, 'E35 the bounded ledger still produces a valid size-limited snapshot');
  const restored = new ContinuousMultimodalLifecycle({
    source: { async read() { throw new Error('must not read'); } }, decide: () => ({ action: 'silence' }), async speak() { throw new Error('must not speak'); },
  }, { streamId: STREAM, horizonMs: 10_000, maxLedgerEntries: 100_000, maxCatchUpTicks: 1 });
  restored.deserialize(snapshot);
  check(restored.serialize() === snapshot, 'E36 a ledger stopped at the byte boundary restores exactly');
}
{
  const lifecycle = new ContinuousMultimodalLifecycle({
    source: { async read() { return regressionBatch(); } },
    decide() { throw new Error('decision failed'); },
    async speak() { throw new Error('must not speak'); },
  }, { streamId: STREAM, horizonMs: 10_000 });
  await lifecycle.advance(0);
  check(lifecycle.evidence().ticks[0].status === 'decision-error' && lifecycle.evidence().ticks[0].cursor === 'c1', 'E37 a decision-error tick atomically commits its consumed batch');
  const restored = new ContinuousMultimodalLifecycle({
    source: { async read() { throw new Error('must not read'); } }, decide: () => ({ action: 'silence' }), async speak() { throw new Error('must not speak'); },
  }, { streamId: STREAM, horizonMs: 10_000 });
  restored.deserialize(lifecycle.serialize());
  check(restored.serialize() === lifecycle.serialize(), 'E38 decision-error cursor advancement restores exactly');
}
{
  const lifecycle = new ContinuousMultimodalLifecycle({
    source: { async read() { return regressionBatch(); } },
    decide(context) { const decision = speakDecision(context); decision.evidence.deadlineAt = 200; return decision; },
    async speak() { return { utteredAt: 100 }; },
  }, { streamId: STREAM, horizonMs: 10_000 });
  await lifecycle.advance(100);
  const late = JSON.parse(lifecycle.serialize());
  const terminalDecision = late.ledger.find((entry) => entry.payload.kind === 'decision' && entry.payload.decision.status === 'uttered');
  const terminalSpeech = late.ledger.find((entry) => entry.payload.kind === 'speech' && entry.payload.speech.outcome === 'uttered');
  terminalDecision.atMs = 300;
  terminalSpeech.atMs = 300;
  terminalSpeech.payload.speech.atMs = 300;
  terminalSpeech.payload.speech.utteredAt = 300;
  const restored = new ContinuousMultimodalLifecycle({
    source: { async read() { throw new Error('must not read'); } }, decide: () => ({ action: 'silence' }), async speak() { throw new Error('must not speak'); },
  }, { streamId: STREAM, horizonMs: 10_000 });
  rejects(() => restored.deserialize(rehashSnapshot(late)), 'E39 restore rejects hash-valid speech after its audited deadline');
}
{
  let spoke = false;
  const lifecycle = new ContinuousMultimodalLifecycle({
    source: { async read() { return regressionBatch(); } },
    decide(context) { const decision = speakDecision(context); decision.evidence.deadlineAt = 20.5; return decision; },
    async speak() { spoke = true; return { utteredAt: 100 }; },
  }, { streamId: STREAM, horizonMs: 10_000 });
  const result = await lifecycle.advance(0);
  check(!spoke && result[0].status === 'decision-error' && lifecycle.evidence().decisions.length === 0, 'E40 fractional speech deadlines fail closed without a partial decision');
  const restored = new ContinuousMultimodalLifecycle({
    source: { async read() { throw new Error('must not read'); } }, decide: () => ({ action: 'silence' }), async speak() { throw new Error('must not speak'); },
  }, { streamId: STREAM, horizonMs: 10_000 });
  restored.deserialize(lifecycle.serialize());
  check(restored.serialize() === lifecycle.serialize(), 'E41 fractional-deadline rejection remains exactly restorable');
}
{
  const lifecycle = new ContinuousMultimodalLifecycle({
    source: { async read() { throw new Error('must not read'); } }, decide: () => ({ action: 'silence' }), async speak() { throw new Error('must not speak'); },
  }, { streamId: STREAM, horizonMs: 10_000 });
  const payload = { kind: 'tick', tick: { tickAtMs: 0, status: 'scored', cursor: 'c1', forecastId: 'f1', decisionId: 'd1', observations: [], droppedSequences: [], delayedCount: 0 } };
  const bytes = Buffer.byteLength(canonicalJson({ sequence: 1, kind: payload.kind, atMs: 0, payload, previousHash: '0'.repeat(64), hash: '0'.repeat(64) }), 'utf8');
  lifecycle.ledgerBytes = 16 * 1024 * 1024 - 64 * 1024 - bytes;
  assert.doesNotThrow(() => lifecycle.assertProjectedCapacity([payload], 0), 'short timestamp projection fits');
  lifecycle.ledgerBytes += 1;
  rejects(() => lifecycle.assertProjectedCapacity([payload], 0, [Number.MAX_SAFE_INTEGER]), 'E42 speech terminal preflight reserves the widest valid timestamp');
}
{
  const utteredAt = 9_000_000_000_000_000;
  const lifecycle = new ContinuousMultimodalLifecycle({
    source: { async read() { return regressionBatch(); } },
    decide: speakDecision,
    async speak() { return { utteredAt }; },
  }, { streamId: STREAM, horizonMs: 10_000 });
  await lifecycle.advance(utteredAt);
  check(lifecycle.evidence().speeches.at(-1).outcome === 'uttered' && lifecycle.evidence().speeches.at(-1).utteredAt === utteredAt, 'E43 maximum-width valid speech timestamps commit successfully');
  const restored = new ContinuousMultimodalLifecycle({
    source: { async read() { throw new Error('must not read'); } }, decide: () => ({ action: 'silence' }), async speak() { throw new Error('must not speak'); },
  }, { streamId: STREAM, horizonMs: 10_000 });
  restored.deserialize(lifecycle.serialize());
  check(restored.serialize() === lifecycle.serialize(), 'E44 maximum-width speech evidence restores exactly');
}
{
  const lifecycle = new ContinuousMultimodalLifecycle({
    source: { async read() { return regressionBatch(); } },
    decide(context) { const decision = speakDecision(context); decision.evidence.deadlineAt = 30; return decision; },
    async speak() { return { utteredAt: 20 }; },
  }, { streamId: STREAM, horizonMs: 10_000, startAtMs: 10 });
  await lifecycle.advance(10);
  const forged = JSON.parse(lifecycle.serialize());
  for (const entry of forged.ledger) {
    if (entry.payload.kind !== 'decision' || entry.payload.decision.valueAudit === undefined) continue;
    entry.payload.decision.valueAudit.evidence.deadlineAt = 30.5;
    entry.payload.decision.valueAuditSha256 = sha256(canonicalJson(entry.payload.decision.valueAudit));
  }
  const restored = new ContinuousMultimodalLifecycle({
    source: { async read() { throw new Error('must not read'); } }, decide: () => ({ action: 'silence' }), async speak() { throw new Error('must not speak'); },
  }, { streamId: STREAM, horizonMs: 10_000, startAtMs: 10 });
  rejects(() => restored.deserialize(rehashSnapshot(forged)), 'E45 restore rejects a hash-valid fractional audited deadline');
}
{
  let speakerSignal;
  let decisionId;
  let started;
  const speaking = new Promise((resolve) => { started = resolve; });
  const lifecycle = new ContinuousMultimodalLifecycle({
    source: { async read() { return regressionBatch(); } },
    decide(context) { const decision = speakDecision(context); decision.evidence.deadlineAt = 3_000_000_000; return decision; },
    async speak(request) { speakerSignal = request.signal; decisionId = request.decisionId; started(); return new Promise(() => {}); },
  }, { streamId: STREAM, horizonMs: 10_000 });
  const advancing = lifecycle.advance(0);
  await speaking;
  await new Promise((resolve) => setTimeout(resolve, 50));
  check(!speakerSignal.aborted, 'E46 a deadline beyond the Node timer range does not abort prematurely');
  const cancelled = await lifecycle.cancel(decisionId, 100, 'LONG_DEADLINE_TEST');
  await advancing;
  check(cancelled && lifecycle.evidence().decisions[0].status === 'cancelled', 'E47 long-deadline speech still cancels and closes its tick atomically');
}
{
  const lifecycle = new ContinuousMultimodalLifecycle({
    source: { async read() { throw new Error('must not read'); } }, decide: () => ({ action: 'silence' }), async speak() { throw new Error('must not speak'); },
  }, { streamId: STREAM, horizonMs: 10_000 });
  const base = { id: 'd1', forecastId: 'f1', tickAtMs: 0, action: 'speak', status: 'speaking', targetId: 'target', textDigest: DIGEST_A };
  const speech = { kind: 'speech', speech: { decisionId: 'd1', outcome: 'cancelled', atMs: Number.MAX_SAFE_INTEGER } };
  const short = { kind: 'decision', decision: { ...base, status: 'cancelled', reason: 'X' } };
  const maximum = { kind: 'decision', decision: { ...base, status: 'cancelled', reason: 'R'.repeat(128) } };
  const bytes = (payloads) => payloads.reduce((sum, payload, index) => sum + Buffer.byteLength(canonicalJson({ sequence: index + 1, kind: payload.kind, atMs: Number.MAX_SAFE_INTEGER, payload, previousHash: '0'.repeat(64), hash: '0'.repeat(64) }), 'utf8'), 0);
  lifecycle.ledgerBytes = 16 * 1024 * 1024 - 64 * 1024 - bytes([short, speech]) + 1;
  rejects(() => lifecycle.assertProjectedCapacity([short, speech], 0, [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]), 'E48 short cancellation reservation is rejected at the byte boundary');
  lifecycle.ledgerBytes = 16 * 1024 * 1024 - 64 * 1024 - bytes([maximum, speech]);
  assert.doesNotThrow(() => lifecycle.assertProjectedCapacity([maximum, speech], 0, [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]), 'maximum cancellation reservation fits');
  checks += 1;
  console.log('  ✓ E49 maximum-length cancellation reason is fully reserved');
}

{
  let speakerCalls = 0;
  const lifecycle = new ContinuousMultimodalLifecycle({
    source: { async read() { return regressionBatch(); } },
    decide(context) { const decision = speakDecision(context); decision.evidence.deadlineAt = 2000; return decision; },
    async speak() { speakerCalls += 1; return { utteredAt: 0 }; },
  }, { streamId: STREAM, horizonMs: 10_000 });
  await lifecycle.advance(3000);
  const decision = lifecycle.evidence().decisions[0];
  check(speakerCalls === 0 && decision.status === 'cancelled' && decision.reason === 'DEADLINE_EXCEEDED'
    && !lifecycle.evidence().speeches.some((speech) => speech.outcome === 'uttered'), 'E50 expired catch-up authorization never invokes the speaker or records an utterance');
  const restored = new ContinuousMultimodalLifecycle({
    source: { async read() { throw new Error('must not read'); } }, decide: () => ({ action: 'silence' }), async speak() { throw new Error('must not speak'); },
  }, { streamId: STREAM, horizonMs: 10_000 });
  restored.deserialize(lifecycle.serialize());
  check(restored.serialize() === lifecycle.serialize(), 'E51 expired catch-up cancellation and its tick restore exactly');
}
{
  let speakerCalls = 0;
  const lifecycle = new ContinuousMultimodalLifecycle({
    source: { async read() { return regressionBatch(); } },
    decide(context) { const decision = speakDecision(context); decision.evidence.deadlineAt = 20; return decision; },
    async speak() { speakerCalls += 1; return new Promise(() => {}); },
  }, { streamId: STREAM, horizonMs: 10_000 });
  await lifecycle.advance(0);
  const evidence = lifecycle.evidence();
  const terminal = evidence.speeches.find((speech) => speech.outcome === 'cancelled');
  check(speakerCalls === 1 && evidence.decisions[0].status === 'cancelled'
    && evidence.decisions[0].reason === 'DEADLINE_EXCEEDED' && terminal?.atMs === 20,
  'E52 asynchronous deadline cancellation records the audited deadline timestamp');
  const restored = new ContinuousMultimodalLifecycle({
    source: { async read() { throw new Error('must not read'); } }, decide: () => ({ action: 'silence' }), async speak() { throw new Error('must not speak'); },
  }, { streamId: STREAM, horizonMs: 10_000 });
  restored.deserialize(lifecycle.serialize());
  check(restored.serialize() === lifecycle.serialize(), 'E53 deadline-timestamped cancellation restores exactly');
}
{
  const controller = new AbortController();
  let speakerCalls = 0;
  const lifecycle = new ContinuousMultimodalLifecycle({
    source: { async read() { return regressionBatch(); } },
    decide(context) { controller.abort(new Error('PRE_ABORTED')); return speakDecision(context); },
    async speak() { speakerCalls += 1; return { utteredAt: 0 }; },
  }, { streamId: STREAM, horizonMs: 10_000 });
  let aborted = false;
  try {
    await lifecycle.advance(0, controller.signal);
  } catch (error) {
    aborted = error instanceof DOMException && error.name === 'AbortError';
  }
  const evidence = lifecycle.evidence();
  check(aborted && speakerCalls === 0 && evidence.decisions[0]?.status === 'cancelled'
    && evidence.decisions[0]?.reason === 'CANCELLED'
    && evidence.speeches.filter((speech) => speech.outcome === 'cancelled').length === 1,
  'E54 a signal aborted during decision is cancellation rather than speaker failure');
  const restored = new ContinuousMultimodalLifecycle({
    source: { async read() { throw new Error('must not read'); } }, decide: () => ({ action: 'silence' }), async speak() { throw new Error('must not speak'); },
  }, { streamId: STREAM, horizonMs: 10_000 });
  restored.deserialize(lifecycle.serialize());
  check(restored.serialize() === lifecycle.serialize(), 'E55 pre-aborted external cancellation restores exactly');
}
{
  const controller = new AbortController();
  let speakerCalls = 0;
  let armQueuedAbort = false;
  let abortedReads = 0;
  const signal = new Proxy(controller.signal, {
    get(target, property) {
      if (property === 'aborted' && armQueuedAbort && ++abortedReads === 2) {
        queueMicrotask(() => controller.abort(new Error('QUEUED_ABORT')));
      }
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const lifecycle = new ContinuousMultimodalLifecycle({
    source: { async read() { return regressionBatch(); } },
    decide(context) { armQueuedAbort = true; return speakDecision(context); },
    async speak() { speakerCalls += 1; return { utteredAt: 0 }; },
  }, { streamId: STREAM, horizonMs: 10_000 });
  let aborted = false;
  try {
    await lifecycle.advance(0, signal);
  } catch (error) {
    aborted = error instanceof DOMException && error.name === 'AbortError';
  }
  const evidence = lifecycle.evidence();
  check(aborted && abortedReads >= 2 && speakerCalls === 0 && evidence.decisions[0]?.status === 'cancelled'
    && evidence.decisions[0]?.reason === 'CANCELLED'
    && evidence.speeches.filter((speech) => speech.outcome === 'cancelled').length === 1,
  'E56 a queued abort before the deferred speaker microtask prevents speaker invocation');
}
{
  const lifecycle = new ContinuousMultimodalLifecycle({
    source: { async read() { return regressionBatch(); } },
    decide(context) { const decision = speakDecision(context); decision.evidence.deadlineAt = 20; return decision; },
    async speak() { return new Promise(() => {}); },
  }, { streamId: STREAM, horizonMs: 10_000 });
  await lifecycle.advance(0);
  const mismatched = JSON.parse(lifecycle.serialize());
  mismatched.ledger.find((entry) => entry.payload.kind === 'decision' && entry.payload.decision.status === 'cancelled').atMs = 19;
  const restored = new ContinuousMultimodalLifecycle({
    source: { async read() { throw new Error('must not read'); } }, decide: () => ({ action: 'silence' }), async speak() { throw new Error('must not speak'); },
  }, { streamId: STREAM, horizonMs: 10_000 });
  rejects(() => restored.deserialize(rehashSnapshot(mismatched)), 'E57 restore rejects terminal decision and speech timestamp mismatch');
  const forgedDeadline = JSON.parse(lifecycle.serialize());
  for (const entry of forgedDeadline.ledger) {
    if (entry.payload.kind === 'decision' && entry.payload.decision.status === 'cancelled') entry.atMs = 19;
    if (entry.payload.kind === 'speech' && entry.payload.speech.outcome === 'cancelled') {
      entry.atMs = 19;
      entry.payload.speech.atMs = 19;
    }
  }
  rejects(() => restored.deserialize(rehashSnapshot(forgedDeadline)), 'E58 restore rejects deadline cancellation timestamped before its audited deadline');
}
{
  let speakerSignal;
  let markStarted;
  const started = new Promise((resolve) => { markStarted = resolve; });
  const lifecycle = new ContinuousMultimodalLifecycle({
    source: { async read() { return regressionBatch(); } },
    decide(context) { const decision = speakDecision(context); decision.evidence.deadlineAt = 20; return decision; },
    async speak(request) { speakerSignal = request.signal; markStarted(); return new Promise(() => {}); },
  }, { streamId: STREAM, horizonMs: 10_000 });
  const advancing = lifecycle.advance(0);
  await started;
  const decisionId = lifecycle.evidence().decisions[0].id;
  equal(await lifecycle.cancel(decisionId, 5, 'DEADLINE_EXCEEDED'), false,
    'E59 public cancellation rejects a deadline reason timestamped before its audited deadline');
  check(!speakerSignal.aborted && lifecycle.evidence().decisions[0].status === 'speaking',
    'E60 rejected deadline cancellation leaves speech and evidence unchanged');
  equal(await lifecycle.cancel(decisionId, 20, 'DEADLINE_EXCEEDED'), true,
    'E61 public cancellation accepts the exact audited deadline timestamp');
  await advancing;
  const restored = new ContinuousMultimodalLifecycle({
    source: { async read() { throw new Error('must not read'); } }, decide: () => ({ action: 'silence' }), async speak() { throw new Error('must not speak'); },
  }, { streamId: STREAM, horizonMs: 10_000 });
  restored.deserialize(lifecycle.serialize());
  check(restored.serialize() === lifecycle.serialize(), 'E62 exact-deadline public cancellation restores exactly');
}
{
  let markStarted;
  const started = new Promise((resolve) => { markStarted = resolve; });
  const lifecycle = new ContinuousMultimodalLifecycle({
    source: { async read() { return regressionBatch(); } },
    decide: speakDecision,
    async speak() { markStarted(); return new Promise(() => {}); },
  }, { streamId: STREAM, horizonMs: 10_000 });
  const advancing = lifecycle.advance(0);
  await started;
  const decisionId = lifecycle.evidence().decisions[0].id;
  equal(await lifecycle.cancel(decisionId, 5, 'DEADLINE_EXCEEDED'), false,
    'E63 public cancellation rejects a deadline reason when no deadline was authorized');
  equal(await lifecycle.cancel(decisionId, 5, 'MANUAL_CANCEL'), true,
    'E64 ordinary public cancellation remains available without an audited deadline');
  await advancing;
}

{
  const forgedKind = JSON.parse(replay.snapshot);
  forgedKind.ledger[0].kind = 'forged-kind';
  replayRestoreRejects(JSON.stringify(forgedKind), 'E65 restore binds the ledger entry kind to its payload kind');
  const rehashedKind = JSON.parse(replay.snapshot);
  rehashedKind.ledger[0].kind = 'decision';
  replayRestoreRejects(rehashSnapshot(rehashedKind), 'E66 a hash-valid forged ledger kind is rejected semantically');
}

{
  const forgedForecastTime = JSON.parse(replay.snapshot);
  const forecastEntry = forgedForecastTime.ledger.find((entry) => entry.payload.kind === 'forecast');
  forecastEntry.atMs += 1;
  replayRestoreRejects(rehashSnapshot(forgedForecastTime), 'E67 forecast ledger timestamps must equal their committed tick');
  const forgedDecisionTime = JSON.parse(replay.snapshot);
  const decisionEntry = forgedDecisionTime.ledger.find((entry) => entry.payload.kind === 'decision' && entry.payload.decision.status === 'committed');
  decisionEntry.atMs += 1;
  replayRestoreRejects(rehashSnapshot(forgedDecisionTime), 'E68 initial decision ledger timestamps must equal their committed tick');
}

{
  let lifecycle;
  let markStarted;
  const started = new Promise((resolve) => { markStarted = resolve; });
  let reentrantCancellation;
  lifecycle = new ContinuousMultimodalLifecycle({
    source: { async read() { return regressionBatch(); } },
    decide: speakDecision,
    async speak(request) {
      request.signal.addEventListener('abort', () => {
        reentrantCancellation = lifecycle.cancel(request.decisionId, 5, 'REENTRANT_CANCEL');
      }, { once: true });
      markStarted();
      return new Promise(() => {});
    },
  }, { streamId: STREAM, horizonMs: 10_000 });
  const advancing = lifecycle.advance(0);
  await started;
  const decisionId = lifecycle.evidence().decisions[0].id;
  equal(await lifecycle.cancel(decisionId, 5, 'OUTER_CANCEL'), true, 'E69 outer cancellation commits before notifying the speaker');
  equal(await reentrantCancellation, false, 'E70 speaker abort reentry cannot double-cancel the committed decision');
  await advancing;
  const evidence = lifecycle.evidence();
  check(evidence.decisions[0].status === 'cancelled' && evidence.decisions[0].reason === 'OUTER_CANCEL', 'E71 reentrant cancellation preserves the first terminal reason');
  equal(evidence.speeches.filter((speech) => speech.decisionId === decisionId && speech.outcome !== 'started').map((speech) => speech.outcome), ['cancelled'], 'E72 reentrant cancellation leaves exactly one terminal speech record');
  const restored = new ContinuousMultimodalLifecycle({
    source: { async read() { throw new Error('must not read'); } }, decide: () => ({ action: 'silence' }), async speak() { throw new Error('must not speak'); },
  }, { streamId: STREAM, horizonMs: 10_000 });
  restored.deserialize(lifecycle.serialize());
  check(restored.serialize() === lifecycle.serialize(), 'E73 reentrant cancellation evidence restores exactly');
}

{
  const controller = new AbortController();
  let lifecycle;
  let markStarted;
  const started = new Promise((resolve) => { markStarted = resolve; });
  let reentrantCancellation;
  lifecycle = new ContinuousMultimodalLifecycle({
    source: { async read() { return regressionBatch(); } },
    decide: (context) => speakDecision(context),
    async speak(request) {
      request.signal.addEventListener('abort', () => {
        reentrantCancellation = lifecycle.cancel(request.decisionId, 5, 'REENTRANT_ABORT');
      }, { once: true });
      markStarted();
      return new Promise(() => {});
    },
  }, { streamId: STREAM, horizonMs: 10_000 });
  const advancing = lifecycle.advance(0, controller.signal);
  const startOutcome = await Promise.race([
    started.then(() => 'started'),
    advancing.then(() => 'resolved', (error) => `rejected:${String(error)}`),
  ]);
  equal(startOutcome, 'started', 'E74 external-abort fixture reaches the speaker before cancellation');
  controller.abort(new Error('EXTERNAL_ABORT'));
  await assert.rejects(() => advancing, (error) => error instanceof DOMException && error.name === 'AbortError');
  checks += 1;
  console.log('  ✓ E75 external abort still rejects the advance after durable cancellation');
  equal(await reentrantCancellation, false, 'E76 external abort records cancellation before speaker abort reentry');
  check(lifecycle.evidence().decisions[0].status === 'cancelled'
    && lifecycle.evidence().speeches.filter((speech) => speech.outcome === 'cancelled').length === 1,
  'E77 external abort reentry leaves one terminal cancellation');
}

console.log(`\nPASS continuous-multimodal: ${checks} checks`);
