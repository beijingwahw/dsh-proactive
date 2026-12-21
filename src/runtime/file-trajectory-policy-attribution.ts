import type { FileTrajectoryJournal } from './file-trajectory-journal.js';
import {
  FileTrajectoryPolicyLearningBridge,
  type FileTrajectoryLearningBridgeSnapshot,
} from './file-trajectory-policy-learning-bridge.js';
import type {
  FileTrajectoryGoalVerifier,
  FileTrajectoryPolicyConsumeResult,
  FileTrajectoryPolicyFeed,
} from './file-trajectory-policy-consumer.js';

export interface FileTrajectoryAttributedEvent {
  revision: number;
  goalAchieved?: boolean;
  actualPolicyVersion: string;
  taskId: string;
  decisionId: string;
  operationId: string;
  attemptIds: string[];
  evidenceId: string;
  evidenceDigest: string;
}

export interface FileTrajectoryPolicyAttributionState {
  version: 1;
  /** One current verified fact per business event. A later journal revision
   * replaces this entry instead of adding a second outcome. */
  byEvent: Record<string, FileTrajectoryAttributedEvent>;
}

export type FileTrajectoryPolicyAttributionSnapshot =
  FileTrajectoryLearningBridgeSnapshot<FileTrajectoryPolicyAttributionState>;

export interface FileTrajectoryPolicySummary {
  policyVersion: string;
  samples: number;
  verifiedGoalCount: number;
  taskIds: string[];
  decisionIds: string[];
  operationIds: string[];
  attemptCount: number;
  evidenceDigests: string[];
}

export interface FileTrajectoryPolicyAttributionResult
  extends FileTrajectoryPolicyConsumeResult {
  state: FileTrajectoryPolicyAttributionState;
  summaries: FileTrajectoryPolicySummary[];
}

const text = (value: unknown, label: string, max = 512): string => {
  if (typeof value !== 'string' || value.length === 0 || value.length > max || /[\0-\r]/.test(value)) {
    throw new Error(`trajectory attribution invalid ${label}`);
  }
  return value;
};
const hash = (value: unknown, label: string): string => {
  const result = text(value, label, 64);
  if (!/^[a-f0-9]{64}$/.test(result)) throw new Error(`trajectory attribution invalid ${label}`);
  return result;
};

function validateAttribution(snapshot: FileTrajectoryPolicyAttributionSnapshot): void {
  const value = snapshot?.state;
  if (!value || value.version !== 1 || !value.byEvent || typeof value.byEvent !== 'object'
    || (Object.getPrototypeOf(value.byEvent) !== Object.prototype && Object.getPrototypeOf(value.byEvent) !== null)
    || !Array.isArray(snapshot.applied) || snapshot.applied.length > 100_000
    || Object.keys(value.byEvent).length !== snapshot.applied.length) {
    throw new Error('trajectory attribution invalid state');
  }
  const executions = new Map(snapshot.consumer?.executions?.map(row => [row.sourceEventId, row] as const));
  const verdicts = new Map(snapshot.consumer?.delivered?.map(row => [row.sourceEventId, row.goalAchieved] as const));
  for (const { sourceEventId, revision, evidenceDigest } of snapshot.applied) {
    text(sourceEventId, 'source event id');
    const event = value.byEvent[sourceEventId];
    const execution = executions.get(sourceEventId);
    if (!Object.hasOwn(value.byEvent, sourceEventId) || !event
      || event.revision !== revision || event.evidenceDigest !== evidenceDigest
      || event.goalAchieved !== verdicts.get(sourceEventId)
      || !Array.isArray(event.attemptIds) || !event.attemptIds.length || event.attemptIds.length > 4096
      || new Set(event.attemptIds).size !== event.attemptIds.length
      || (execution && (execution.taskId !== event.taskId || execution.operationId !== event.operationId
        || execution.decisionId !== event.decisionId || execution.actualPolicyVersion !== event.actualPolicyVersion
        || execution.firstAttemptId !== event.attemptIds[0]))) {
      throw new Error('trajectory attribution invalid event');
    }
    text(event.actualPolicyVersion, 'actual policy version');
    text(event.taskId, 'task id'); text(event.decisionId, 'decision id'); text(event.operationId, 'operation id');
    text(event.evidenceId, 'evidence id'); hash(event.evidenceDigest, 'evidence digest');
    for (const attemptId of event.attemptIds) text(attemptId, 'attempt id');
  }
}

function reduceVerified(
  state: FileTrajectoryPolicyAttributionState,
  feed: FileTrajectoryPolicyFeed,
): FileTrajectoryPolicyAttributionState {
  const event: FileTrajectoryAttributedEvent = {
    revision: feed.revision,
    ...(feed.goalAchieved === undefined ? {} : { goalAchieved: feed.goalAchieved }),
    actualPolicyVersion: feed.actualPolicyVersion,
    taskId: feed.taskId,
    decisionId: feed.decisionId,
    operationId: feed.operationId,
    attemptIds: [...feed.attemptIds],
    evidenceId: feed.evidenceId,
    evidenceDigest: feed.evidenceDigest,
  };
  // The bridge owns this page-local draft. Define a data property even for
  // caller-supplied event ids such as "__proto__".
  Object.defineProperty(state.byEvent, feed.sourceEventId, {
    value: event, enumerable: true, writable: true, configurable: true,
  });
  return state;
}

class AttributionBridge extends FileTrajectoryPolicyLearningBridge<FileTrajectoryPolicyAttributionState> {
  override restore(snapshot: FileTrajectoryPolicyAttributionSnapshot): void {
    validateAttribution(snapshot);
    super.restore(snapshot);
  }
}

function summarize(state: FileTrajectoryPolicyAttributionState): FileTrajectoryPolicySummary[] {
  const grouped = new Map<string, FileTrajectoryAttributedEvent[]>();
  for (const event of Object.values(state.byEvent)) {
    const list = grouped.get(event.actualPolicyVersion) ?? [];
    list.push(event);
    grouped.set(event.actualPolicyVersion, list);
  }
  return [...grouped.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([policyVersion, events]) => ({
    policyVersion,
    samples: events.length,
    verifiedGoalCount: events.filter(event => event.goalAchieved !== false).length,
    taskIds: events.map(event => event.taskId).sort(),
    decisionIds: events.map(event => event.decisionId).sort(),
    operationIds: events.map(event => event.operationId).sort(),
    attemptCount: events.reduce((sum, event) => sum + event.attemptIds.length, 0),
    evidenceDigests: events.map(event => event.evidenceDigest).sort(),
  }));
}

/**
 * Concrete file-domain consumer that attributes independently verified goals
 * to the policy version on the frozen execution receipt. It is deliberately
 * a learning ledger, not a deployment trigger. Late revisions replace the
 * prior event fact, so policy counts cannot be inflated by duplicate results.
 */
export class FileTrajectoryPolicyAttribution {
  readonly bridge: FileTrajectoryPolicyLearningBridge<FileTrajectoryPolicyAttributionState>;

  constructor(options: {
    tenantId: string;
    verifyGoal: FileTrajectoryGoalVerifier;
    includeVerifiedFailures?: boolean;
    snapshot?: FileTrajectoryPolicyAttributionSnapshot;
    persist?: (snapshot: FileTrajectoryPolicyAttributionSnapshot) => void;
  }) {
    const persist = options.persist;
    this.bridge = new AttributionBridge({
      tenantId: options.tenantId,
      initialState: { version: 1, byEvent: {} },
      verifyGoal: options.verifyGoal,
      includeVerifiedFailures: options.includeVerifiedFailures,
      reduce: reduceVerified,
      revise: reduceVerified,
      snapshot: options.snapshot,
      persist: snapshot => {
        validateAttribution(snapshot);
        return persist?.(snapshot);
      },
    });
  }

  snapshot(): FileTrajectoryPolicyAttributionSnapshot {
    return this.bridge.snapshot();
  }

  restore(snapshot: FileTrajectoryPolicyAttributionSnapshot): void {
    this.bridge.restore(snapshot);
  }

  get state(): FileTrajectoryPolicyAttributionState {
    return this.bridge.currentState;
  }

  summaries(): FileTrajectoryPolicySummary[] {
    return summarize(this.state);
  }

  consume(journal: FileTrajectoryJournal, limit = 256): FileTrajectoryPolicyAttributionResult {
    const result = this.bridge.consume(journal, limit);
    return { ...result, summaries: summarize(result.state) };
  }
}

