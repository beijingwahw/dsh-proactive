import { fileDigest, type FileChangeRecord } from './file-change-contract.js';
import { FILE_TASK_DISCOUNTS } from './file-task-discounts.js';
import { trackingBelief, type FileTaskMemorySnapshot, type TrackingArm } from './file-task-memory.js';

export type ReviewedRead = 'expire-read.v1' | 'validate-read.v1' | 'audited-read.v1';
export function reviewsRead(rule: unknown): rule is ReviewedRead {
  return rule === 'expire-read.v1' || rule === 'validate-read.v1' || rule === 'audited-read.v1';
}

/** Shared by the live posterior and counterfactual purchase planner. */
export function readInfluence(rule: ReviewedRead, expired: boolean, defeated: boolean,
    full: number, shadow: number, suppresses: boolean): ReadReview['reason'] {
  if (rule !== 'expire-read.v1' && defeated) return 'contradicted';
  if (expired) return 'expired';
  if (rule === 'audited-read.v1' && suppresses && full <= shadow) return 'preserve-exposure';
  return 'use';
}

export interface ReadReview {
  version: ReviewedRead;
  source: string;
  scope: string;
  age: number;
  shadow: TrackingArm;
  fullP: number;
  shadowP: number;
  followUps: string[];
  fullLikelihood: number;
  shadowLikelihood: number;
  defeatAt: number | null;
  fullPreferred: string;
  shadowPreferred: string;
  reason: 'use' | 'expired' | 'contradicted' | 'preserve-exposure';
}

/** A paired filter for a single, additional observation. This is not a
 * simulation of actions we might have taken. Both filters receive exactly
 * the same subsequent action feedback. The factual learner and audit log
 * keep every label, even when the controller uses the omission forecast.
 *
 * The previous receipt is the checkpoint. The host verifies that receipt
 * by replay before calling this function during recovery. */
export function reviewRead(rule: ReviewedRead, previous: FileChangeRecord | undefined,
    memory: FileTaskMemorySnapshot, fullPreferred: string,
    preferredWithout: (scope: string, conditional: number) => string): ReadReview | undefined {
  if (!previous || previous.task.phase !== 'eval') return;
  if (memory.version !== 'tracking-task-evidence.v1') throw Error('review requires tracking evidence');
  const { decision, observation, verdict, task, information } = previous;
  const prior = previous.priorDecision ?? decision;
  const last = prior.context.readReview as ReadReview | undefined;
  let source: string, scope: string, shadow: TrackingArm;
  const age = (last?.age ?? 0) + 1;
  let fullLikelihood = last?.fullLikelihood ?? 1;
  let shadowLikelihood = last?.shadowLikelihood ?? 1;
  let defeatAt = last?.defeatAt ?? null;
  const followUps = last ? [...last.followUps] : [];
  if (last) {
    ({ source, scope, shadow } = last);
    if (previous.applied && verdict?.conditionalEligible && decision.chosenModel === scope) {
      const hit = verdict.goalAchieved;
      if (typeof hit !== 'boolean') throw Error('missing review verdict');
      if (last.age <= 4) {
        // The two predictions are frozen before this action. A missing
        // label advances time without contributing a likelihood factor.
        fullLikelihood *= hit ? last.fullP : 1 - last.fullP;
        shadowLikelihood *= hit ? last.shadowP : 1 - last.shadowP;
        followUps.push(decision.id);
        if (defeatAt === null && fullLikelihood < shadowLikelihood) defeatAt = last.age;
      }
      shadow = trackingBelief.condition(shadow, hit);
    }
  } else {
    const read = information?.observation;
    if (!previous.applied || !read || !observation || read.scope === decision.chosenModel ||
        read.at > task.deadlineAt || observation.at > task.deadlineAt ||
        read.bytes !== observation.files[read.scope] ||
        fileDigest(read.bytes) === fileDigest(previous.baseline[read.scope])) return;
    const before = prior.context.conditionalEvidence as FileTaskMemorySnapshot;
    if (before.version !== memory.version) throw Error('missing original read forecast');
    source = information.decision.id;
    scope = read.scope;
    shadow = before.arms[scope];
  }
  shadow = trackingBelief.project(shadow, FILE_TASK_DISCOUNTS[memory.halfLifeTasks - 1]);
  const fullP = trackingBelief.probability(memory.arms[scope]);
  const shadowP = trackingBelief.probability(shadow);
  const shadowPreferred = preferredWithout(scope, shadowP);
  // An uncorroborated label may open an opportunity to inspect its
  // scope through action feedback, but cannot close one in the audit arm.
  const suppresses = shadowPreferred === scope && fullPreferred !== scope;
  const reason = readInfluence(rule, age > 4, defeatAt !== null, fullLikelihood, shadowLikelihood, suppresses);
  return { version: rule, source, scope, age, shadow, fullP, shadowP, followUps,
    fullLikelihood, shadowLikelihood, defeatAt, fullPreferred, shadowPreferred, reason };
}
