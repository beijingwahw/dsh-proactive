import type { Intention, JsonObject, Observation, ObservationAssessment } from '../prospective-memory.js';
import type { Signal, SignalBatch } from '../sentinel.js';

export interface ProspectiveObservationMemory {
  observe(observation: Observation, tenantId?: string): ObservationAssessment[];
  expireSweep?(support: Observation, at?: number, tenantId?: string): Intention[];
}

export interface ProspectiveObservationConfig {
  /** Maximum signals assessed from one delivered batch. Defaults to 64. */
  maxPerBatch?: number;
  /** Maximum candidate details retained in a batch result. Defaults to 100. */
  maxCandidateDetails?: number;
  /** Suppress action candidates from stale, speculative, not-ready, or overflowed signals. Defaults to true. */
  suppressInactiveSignals?: boolean;
  /** Minimum signal-time milliseconds between emitted candidates for one intention. Defaults to 0. */
  candidateCooldownMs?: number;
  /** Expire due pending intentions after recording batch observations. Defaults to false. */
  autoExpire?: boolean;
  /** Maximum emitted action candidates per delivered batch. Defaults to 16. */
  maxCandidatesPerBatch?: number;
  /** Maximum emitted action candidates per tenant per delivered batch. Defaults to 8. */
  maxCandidatesPerTenant?: number;
}

export interface ProspectiveObservationCandidate {
  signalId: string;
  intentionId: string;
  reason: string;
}

export interface ProspectiveObservationBatchResult {
  signalsSeen: number;
  assessed: number;
  skipped: number;
  rejected: number;
  recorded: number;
  supportAssessments: number;
  matchedActCandidates: number;
  inactiveSuppressedCandidates: number;
  cooldownSuppressedCandidates: number;
  budgetSuppressedCandidates: number;
  suppressedCandidates: number;
  actCandidates: number;
  emittedIntentionIds: string[];
  emittedSignalIds: string[];
  expiredIntentions: number;
  expiryFailures: number;
  candidates: ProspectiveObservationCandidate[];
  candidateDetailsTruncated: number;
}

export interface ProspectiveObservationStats {
  batches: number;
  signalsSeen: number;
  assessed: number;
  skipped: number;
  rejected: number;
  recorded: number;
  supportAssessments: number;
  matchedActCandidates: number;
  inactiveSuppressedCandidates: number;
  cooldownSuppressedCandidates: number;
  budgetSuppressedCandidates: number;
  suppressedCandidates: number;
  actCandidates: number;
  expiredIntentions: number;
  expiryFailures: number;
}

/** Convert a Sentinel signal into the declarative observation shape without mutating it. */
export function observationFromSignal(signal: Signal): Observation {
  return {
    id: signal.id,
    source: signal.source,
    type: signal.type,
    ...(signal.tenantId === undefined ? {} : { tenantId: signal.tenantId }),
    payload: signal.payload as unknown as JsonObject,
    receivedAt: signal.receivedAt,
  };
}

/**
 * Read-only bridge from delivered Sentinel batches to prospective memory.
 * It records observations and reports action candidates but never reserves or issues tools.
 */
export class ProspectiveObservationBridge {
  private readonly maxPerBatch: number;
  private readonly maxCandidateDetails: number;
  private readonly suppressInactiveSignals: boolean;
  private readonly candidateCooldownMs: number;
  private readonly autoExpire: boolean;
  private readonly maxCandidatesPerBatch: number;
  private readonly maxCandidatesPerTenant: number;
  private readonly lastCandidateAt = new Map<string, number>();
  private readonly counters: ProspectiveObservationStats = {
    batches: 0,
    signalsSeen: 0,
    assessed: 0,
    skipped: 0,
    rejected: 0,
    recorded: 0,
    supportAssessments: 0,
    matchedActCandidates: 0,
    inactiveSuppressedCandidates: 0,
    cooldownSuppressedCandidates: 0,
    budgetSuppressedCandidates: 0,
    suppressedCandidates: 0,
    actCandidates: 0,
    expiredIntentions: 0,
    expiryFailures: 0,
  };

  constructor(
    private readonly memory: ProspectiveObservationMemory,
    config: ProspectiveObservationConfig = {},
  ) {
    this.maxPerBatch = positiveInteger(config.maxPerBatch ?? 64, 'maxPerBatch');
    this.maxCandidateDetails = positiveInteger(config.maxCandidateDetails ?? 100, 'maxCandidateDetails');
    this.suppressInactiveSignals = config.suppressInactiveSignals ?? true;
    this.candidateCooldownMs = nonNegativeInteger(config.candidateCooldownMs ?? 0, 'candidateCooldownMs');
    this.autoExpire = config.autoExpire ?? false;
    this.maxCandidatesPerBatch = positiveInteger(config.maxCandidatesPerBatch ?? 16, 'maxCandidatesPerBatch');
    this.maxCandidatesPerTenant = positiveInteger(config.maxCandidatesPerTenant ?? 8, 'maxCandidatesPerTenant');
  }

  observeBatch(batch: SignalBatch): ProspectiveObservationBatchResult {
    this.counters.batches += 1;
    this.counters.signalsSeen += batch.signals.length;
    const selected = batch.signals.slice(0, this.maxPerBatch);
    const result: ProspectiveObservationBatchResult = {
      signalsSeen: batch.signals.length,
      assessed: 0,
      skipped: batch.signals.length - selected.length,
      rejected: 0,
      recorded: 0,
      supportAssessments: 0,
      matchedActCandidates: 0,
      inactiveSuppressedCandidates: 0,
      cooldownSuppressedCandidates: 0,
      budgetSuppressedCandidates: 0,
      suppressedCandidates: 0,
      actCandidates: 0,
      emittedIntentionIds: [],
      emittedSignalIds: [],
      expiredIntentions: 0,
      expiryFailures: 0,
      candidates: [],
      candidateDetailsTruncated: 0,
    };
    this.counters.skipped += result.skipped;
    const latestObservations = new Map<string | undefined, Observation>();
    const eligibleCandidates: Array<{
      signal: Signal;
      assessment: Extract<ObservationAssessment, { kind: 'act' }>;
      urgency: number;
      sequence: number;
    }> = [];
    let candidateSequence = 0;

    for (const signal of selected) {
      try {
        const observation = observationFromSignal(signal);
        const assessments = this.memory.observe(observation, signal.tenantId);
        result.assessed += 1;
        this.counters.assessed += 1;
        const rejected = assessments.some((entry) => entry.kind === 'wait' && entry.evidence === undefined);
        if (rejected) {
          result.rejected += 1;
          this.counters.rejected += 1;
          continue;
        }
        result.recorded += 1;
        this.counters.recorded += 1;
        latestObservations.set(signal.tenantId, observation);
        for (const assessment of assessments) {
          if (assessment.kind === 'observe') {
            result.supportAssessments += 1;
            this.counters.supportAssessments += 1;
          } else if (assessment.kind === 'act') {
            result.matchedActCandidates += 1;
            this.counters.matchedActCandidates += 1;
            if (this.suppressInactiveSignals && isInactiveSignal(signal)) {
              result.inactiveSuppressedCandidates += 1;
              result.suppressedCandidates += 1;
              this.counters.inactiveSuppressedCandidates += 1;
              this.counters.suppressedCandidates += 1;
              continue;
            }
            eligibleCandidates.push({ signal, assessment, urgency: candidateUrgency(signal), sequence: candidateSequence++ });
          }
        }
      } catch {
        result.rejected += 1;
        this.counters.rejected += 1;
      }
    }

    eligibleCandidates.sort((left, right) =>
      right.urgency - left.urgency
      || left.signal.receivedAt - right.signal.receivedAt
      || left.sequence - right.sequence);
    const tenantCandidateCounts = new Map<string | undefined, number>();
    for (const candidate of eligibleCandidates) {
      const { signal, assessment } = candidate;
      const lastCandidateAt = this.lastCandidateAt.get(assessment.intentionId);
      const elapsed = lastCandidateAt === undefined ? Number.POSITIVE_INFINITY : signal.receivedAt - lastCandidateAt;
      if (this.candidateCooldownMs > 0 && elapsed >= 0 && elapsed < this.candidateCooldownMs) {
        result.cooldownSuppressedCandidates += 1;
        result.suppressedCandidates += 1;
        this.counters.cooldownSuppressedCandidates += 1;
        this.counters.suppressedCandidates += 1;
        continue;
      }
      const tenantCount = tenantCandidateCounts.get(signal.tenantId) ?? 0;
      if (result.actCandidates >= this.maxCandidatesPerBatch || tenantCount >= this.maxCandidatesPerTenant) {
        result.budgetSuppressedCandidates += 1;
        result.suppressedCandidates += 1;
        this.counters.budgetSuppressedCandidates += 1;
        this.counters.suppressedCandidates += 1;
        continue;
      }
      if (this.candidateCooldownMs > 0) this.lastCandidateAt.set(assessment.intentionId, signal.receivedAt);
      tenantCandidateCounts.set(signal.tenantId, tenantCount + 1);
      result.actCandidates += 1;
      this.counters.actCandidates += 1;
      result.emittedIntentionIds.push(assessment.intentionId);
      result.emittedSignalIds.push(signal.id);
      if (result.candidates.length < this.maxCandidateDetails) {
        result.candidates.push({
          signalId: signal.id,
          intentionId: assessment.intentionId,
          reason: assessment.reason,
        });
      } else {
        result.candidateDetailsTruncated += 1;
      }
    }
    if (this.autoExpire && this.memory.expireSweep) {
      for (const [tenantId, observation] of latestObservations) {
        try {
          const expired = this.memory.expireSweep(observation, observation.receivedAt, tenantId);
          result.expiredIntentions += expired.length;
          this.counters.expiredIntentions += expired.length;
        } catch {
          result.expiryFailures += 1;
          this.counters.expiryFailures += 1;
        }
      }
    }
    return result;
  }

  stats(): ProspectiveObservationStats {
    return { ...this.counters };
  }
}

function candidateUrgency(signal: Signal): number {
  return Number.isFinite(signal.urgency) ? Math.max(0, Math.min(1, signal.urgency!)) : 0.5;
}

function isInactiveSignal(signal: Signal): boolean {
  const payload = signal.payload;
  return signal.overflowed === true
    || payload?.stale === true
    || payload?.speculative === true
    || payload?.ready === false;
}

function positiveInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`${name} must be a positive safe integer`);
  return value;
}

function nonNegativeInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${name} must be a nonnegative safe integer`);
  return value;
}
