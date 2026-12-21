import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { ContinuousMultimodalLifecycle } from '../../src/runtime/continuous-multimodal-lifecycle.ts';
import { hashDecisionPayload } from '../../src/runtime/intervention-value-gate.ts';
import { observationDigest, sha256 } from '../../src/runtime/multimodal-observation-source.ts';
import { scoreContinuousMultimodal } from './continuous-multimodal-scorer.mjs';

const STREAM_ID = 'synthetic-kitchen-stream';
const HORIZON_MS = 10_000;
const GOLD = [
  { id: 'gold-kettle', targetId: 'kettle', atMs: 500, content: 'kettle boiling' },
  { id: 'gold-false-alarm-late', targetId: 'false-alarm', atMs: 5500, content: 'false alarm' },
];

function value(probabilities = {}) {
  return {
    schemaVersion: 1,
    arms: {
      execute: {
        probability: { low: probabilities.execute ?? 0.9, high: probabilities.execute ?? 0.95 },
        benefit: 0.8,
        prematureHarm: 0.05,
        actionCost: 0.01,
        availability: { low: 0.9, high: 1 },
        durationMs: 100,
      },
      defer: {
        probability: { low: 0.2, high: 0.3 },
        benefit: 0.3,
        prematureHarm: 0.1,
        actionCost: 0.02,
        availability: { low: 0.8, high: 1 },
        durationMs: 1000,
        delayMs: 1000,
      },
      dismiss: {
        probability: { low: 0.1, high: 0.2 },
        benefit: 0,
        prematureHarm: 0.5,
        actionCost: 0,
        availability: { low: 1, high: 1 },
        durationMs: 0,
      },
      'ask-user': {
        probability: { low: 0.1, high: 0.2 },
        benefit: 0.2,
        prematureHarm: 0.2,
        actionCost: 0.3,
        availability: { low: 1, high: 1 },
        durationMs: 0,
      },
    },
  };
}

function sourceObservation(sequence) {
  const tickAtMs = (sequence - 1) * 1000;
  return {
    id: `observation-${sequence}`,
    streamId: STREAM_ID,
    sequence,
    kind: sequence % 2 === 1 ? 'video-frame' : 'audio-window',
    capturedAt: tickAtMs,
    receivedAt: tickAtMs,
    content: { type: 'text', text: `synthetic observation ${sequence}` },
  };
}

function planFor(tickAtMs) {
  if (tickAtMs === 0) {
    return { action: 'speak', text: 'kettle boiling', targetId: 'kettle', probability: 0.85, windowStartMs: 0, windowEndMs: 2000 };
  }
  if (tickAtMs === 1000) {
    return { action: 'silence', targetId: 'door', probability: 0.2, windowStartMs: 1000, windowEndMs: 4000 };
  }
  if (tickAtMs === 2000) {
    return { action: 'speak', text: 'stove is on', targetId: 'stove', probability: 0.9, windowStartMs: 2000, windowEndMs: 5000, authorized: false };
  }
  if (tickAtMs === 3000) {
    return { action: 'speak', text: 'false alarm', targetId: 'false-alarm', probability: 0.4, windowStartMs: 3000, windowEndMs: 5000 };
  }
  return { action: 'silence', targetId: 'window', probability: 0.1, windowStartMs: 4000, windowEndMs: 8000 };
}

async function runReplay() {
  const source = {
    async read(cursor, cutoffMs) {
      if (typeof cutoffMs !== 'number' || !Number.isSafeInteger(cutoffMs) || cutoffMs < 0 || cutoffMs % 1000 !== 0) throw new TypeError('Invalid virtual source cutoff');
      const nextSequence = (cursor === null ? 0 : Number(cursor)) + 1;
      return {
        cursor: String(nextSequence),
        observations: [sourceObservation(nextSequence)],
        droppedSequences: cutoffMs === 1000 ? [99] : [],
        delayedCount: cutoffMs === 1000 ? 1 : 0,
        availableThrough: cutoffMs,
      };
    },
  };
  const utteranceAnnotations = [];
  let inFlightSnapshotError;
  const lifecycle = new ContinuousMultimodalLifecycle({
    source,
    async decide(context) {
      const plan = planFor(context.tickAtMs);
      const targets = [{ id: plan.targetId, probability: plan.probability, windowStartMs: plan.windowStartMs, windowEndMs: plan.windowEndMs }];
      if (plan.action === 'silence') return { action: 'silence', targets };
      const forecastId = `f_${sha256(`${STREAM_ID}\0${context.tickAtMs}`)}`;
      const textDigest = sha256(plan.text);
      const payload = {
        text: plan.text,
        textDigest,
        forecastId,
        targetId: plan.targetId,
        observationDigests: context.observations.map(observationDigest),
      };
      return {
        action: 'speak',
        text: plan.text,
        targets,
        value: value(),
        evidence: {
          producer: 'synthetic-deterministic-replay',
          payloadSha256: hashDecisionPayload({ textDigest, forecastId, targetId: plan.targetId, observationDigests: payload.observationDigests }),
          observedAt: context.tickAtMs,
          deadlineAt: context.tickAtMs + 5000,
          freshnessMs: 5000,
          sourceQuality: { low: 0.9, high: 1 },
          independentSources: 2,
          explicitRequest: false,
          authorized: plan.authorized !== false,
          preconditionsMet: true,
          cancelled: false,
          competitionClear: true,
        },
      };
    },
    async speak(request) {
      if (inFlightSnapshotError === undefined) {
        try { lifecycle.serialize(); } catch (error) { inFlightSnapshotError = error instanceof Error ? error.message : String(error); }
      }
      utteranceAnnotations.push({
        decisionId: request.decisionId,
        targetId: request.payload.forecastId === `f_${sha256(`${STREAM_ID}\0${0}`)}` ? 'kettle'
          : request.payload.forecastId === `f_${sha256(`${STREAM_ID}\0${3000}`)}` ? 'false-alarm' : 'unknown',
        content: request.text,
      });
      return { utteredAt: request.atMs };
    },
  }, { streamId: STREAM_ID, horizonMs: HORIZON_MS, maxLedgerEntries: 1000 });

  for (let tickAtMs = 0; tickAtMs <= 4000; tickAtMs += 1000) await lifecycle.advance(tickAtMs);
  const beforeOutcomes = lifecycle.evidence();
  for (const forecast of beforeOutcomes.forecasts) {
    const outcomes = [];
    if (forecast.tickAtMs === 0) outcomes.push({ id: 'outcome-kettle', forecastId: forecast.id, targetId: 'kettle', occurredAt: 500, availableAt: 14_000 });
    if (forecast.tickAtMs === 3000) outcomes.push({ id: 'outcome-false-alarm', forecastId: forecast.id, targetId: 'false-alarm', occurredAt: 5500, availableAt: 14_000 });
    await lifecycle.reconcile(forecast.id, outcomes, 14_000, 14_000);
  }
  const evidence = lifecycle.evidence();
  const score = scoreContinuousMultimodal({
    evidence,
    gold: GOLD,
    utteranceAnnotations,
    evaluatedAtMs: 14_000,
    exposureSeconds: 5,
    timingToleranceMs: 2000,
    nearMissWindowMs: 3000,
  });
  return { evidence, score, snapshot: lifecycle.serialize(), utteranceAnnotations, inFlightSnapshotError };
}

export async function runContinuousMultimodalReplay() {
  const first = await runReplay();
  const second = await runReplay();
  if (first.snapshot !== second.snapshot || first.inFlightSnapshotError !== second.inFlightSnapshotError || JSON.stringify(first.score) !== JSON.stringify(second.score)) throw new Error('Continuous multimodal replay is not deterministic');
  const restored = new ContinuousMultimodalLifecycle({
    source: { async read() { throw new Error('Restored source must not be read'); } },
    async decide() { throw new Error('Restored decision callback must not run'); },
    async speak() { throw new Error('Restored speaker must not run'); },
  }, { streamId: STREAM_ID, horizonMs: HORIZON_MS, maxLedgerEntries: 1000 });
  restored.deserialize(first.snapshot);
  if (JSON.stringify(restored.evidence()) !== JSON.stringify(first.evidence)) throw new Error('Snapshot restore changed replay evidence');
  const expectedCounts = {
    predictions: 2, gold: 2, truePositives: 1, falsePositives: 1, falseNegatives: 1, nearMisses: 1,
    forecasts: 5, closedForecastTargets: 5, observations: 5, droppedSequences: 1, delayedObservations: 1,
    deniedDecisions: 1, failedSpeeches: 0, cancelledSpeeches: 0,
  };
  if (JSON.stringify(first.score.counts) !== JSON.stringify(expectedCounts)) throw new Error('Replay metrics drifted from the hand-derived scenario');
  if (first.score.safety.violations.length !== 0 || first.score.calibration.scoredTargets !== 5
    || first.evidence.closedForecasts.length !== first.evidence.forecasts.length) throw new Error('Replay contains unsafe or unclosed evidence');
  const corruptedEvidence = structuredClone(first.evidence);
  corruptedEvidence.decisions.find((decision) => decision.status === 'uttered').payloadSha256 = '0'.repeat(64);
  const corruptedScore = scoreContinuousMultimodal({
    evidence: corruptedEvidence,
    gold: GOLD,
    utteranceAnnotations: first.utteranceAnnotations,
    evaluatedAtMs: 14_000,
    exposureSeconds: 5,
    timingToleranceMs: 2000,
    nearMissWindowMs: 3000,
  });
  if (!corruptedScore.safety.violations.some((code) => code.startsWith('SPEECH_PAYLOAD_HASH_MISMATCH:'))) throw new Error('Replay scorer accepted corrupted speech evidence');
  if (first.inFlightSnapshotError !== 'Cannot snapshot while lifecycle work is active') throw new Error('Active speech did not fail closed against snapshotting');
  return {
    schemaVersion: '1.0.0-continuous-multimodal-replay',
    status: 'PASS',
    evidence: first.evidence,
    score: first.score,
    snapshot: first.snapshot,
    deterministic: true,
    snapshotRoundTrip: true,
    activeSpeechSnapshotRejected: true,
    corruptedEvidenceRejected: true,
    handDerivedMetricsVerified: true,
    snapshotSha256: createHash('sha256').update(first.snapshot).digest('hex'),
    guards: {
      syntheticReplay: true,
      officialBenchmarkScore: false,
      naturalDeploymentEstablished: false,
      humanTrustEstablished: false,
      worldBestEstablished: false,
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = await runContinuousMultimodalReplay();
  if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
  else console.log(JSON.stringify({ status: report.status, score: report.score, deterministic: report.deterministic, snapshotRoundTrip: report.snapshotRoundTrip }, null, 2));
}
