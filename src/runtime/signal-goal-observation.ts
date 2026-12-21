import {randomUUID} from 'node:crypto';
import {acceptsFileConfiguration, fileDigest, FILE_CHANGE_CONTRACT} from './file-change-contract.js';

/** Identity and information available before dispatch. The host binds an
 * independent measurement procedure and its baseline at this point. */
export interface SignalGoalDecision {
  readonly id: string;
  readonly tenantId: string | null;
  readonly signalId: string;
  readonly signalType: string;
  readonly genomeId: string;
  readonly payloadDigest: string;
  readonly decidedAt: number;
  readonly deadline: number | null;
  /** Serialized at decision time, including any original action-value intervals. */
  readonly originalAssessment: string;
  readonly behaviorProbability: null;
  readonly goalId: string | null;
  readonly subtaskId: string | null;
}

export interface SignalGoalObserver {
  readonly metric: 'changed-valid-config.v1';
  readonly sourceId: string;
  /** Host retains both evidence references in the tenant's store. Read only. */
  read(planId: string | null): {
    decisionId: string;
    planId: string | null;
    sourceId: string;
    evidenceId: string;
    bytes: Uint8Array;
  } | null;
}

export type BindSignalGoal = (decision: SignalGoalDecision) => SignalGoalObserver | null;

export interface SignalGoalObservation {
  version: 'signal-goal-observation.v1';
  decision: SignalGoalDecision;
  planId: string;
  metric: SignalGoalObserver['metric'];
  sourceId: string;
  baseline: SampleReference;
  current: SampleReference;
  observedAt: number;
  achieved: boolean;
}

interface SampleReference {
  evidenceId: string;
  sha256: string;
  byteLength: number;
  at: number;
}

const validId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\x00-\x1f]/u.test(value);

/** Only installed host code can supply this port. A plan's return value and
 * model-generated text never enter the measurement. A broken or late observer
 * leaves the goal unresolved even if the tool finished successfully. */
export function bindSignalGoalObservation(
  capture: () => Omit<SignalGoalDecision, 'id'>,
  bind: BindSignalGoal,
  currentIdentity: () => Pick<SignalGoalDecision, 'signalId' | 'tenantId' | 'signalType' | 'deadline' | 'payloadDigest'>,
  now: () => number = Date.now,
): () => ((planId: string) => SignalGoalObservation | null) | null {
  const absent = () => null;
  try {
    const decision = Object.freeze({...capture(), id: randomUUID()});
    if (!Number.isSafeInteger(decision.decidedAt) || decision.decidedAt < 0 ||
        (decision.deadline !== null && !Number.isSafeInteger(decision.deadline))) return absent;
    const observer = bind(decision);
    if (!observer || observer.metric !== 'changed-valid-config.v1' || !validId(observer.sourceId)) return absent;
    const {metric, sourceId} = observer;
    const read = observer.read.bind(observer);
    const sample = (planId: string | null) => {
      const current = currentIdentity();
      if (current.signalId !== decision.signalId || current.tenantId !== decision.tenantId ||
          current.signalType !== decision.signalType || current.payloadDigest !== decision.payloadDigest ||
          current.deadline !== decision.deadline) return null;
      const raw = read(planId);
      const at = now();
      if (!raw || raw.decisionId !== decision.id || raw.planId !== planId || raw.sourceId !== sourceId ||
          !validId(raw.evidenceId) || !(raw.bytes instanceof Uint8Array) || raw.bytes.byteLength > FILE_CHANGE_CONTRACT.maxFileBytes ||
          !Number.isSafeInteger(at) || at < decision.decidedAt || (decision.deadline !== null && at > decision.deadline)) return null;
      const bytes = Buffer.from(raw.bytes).toString('base64');
      const reference = {evidenceId: raw.evidenceId, sha256: fileDigest(bytes), byteLength: raw.bytes.byteLength, at};
      return {bytes, reference};
    };
    let started = false;
    return () => {
      if (started) return null;
      started = true;
      try {
        const baseline = sample(null)?.reference;
        if (!baseline) return null;
        let consumed = false;
        return planId => {
          if (consumed || !validId(planId)) return null;
          consumed = true;
          try {
            const result = sample(planId);
            if (!result || result.reference.at < baseline.at ||
                (result.reference.evidenceId === baseline.evidenceId && result.reference.sha256 !== baseline.sha256)) return null;
            const achieved = result.reference.sha256 !== baseline.sha256 && acceptsFileConfiguration(result.bytes);
            const observedAt = now();
            if (!Number.isSafeInteger(observedAt) || observedAt < result.reference.at ||
                (decision.deadline !== null && observedAt > decision.deadline)) return null;
            return {version: 'signal-goal-observation.v1', decision, planId, metric, sourceId, baseline,
              current: result.reference, observedAt, achieved};
          } catch { return null; }
        };
      } catch { return null; }
    };
  } catch { return absent; }
}
