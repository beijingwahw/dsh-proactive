import type { FileTrajectoryJournal } from './file-trajectory-journal.js';
import {
  FileTrajectoryPolicyConsumer,
  requireTrajectorySync,
  type FileTrajectoryPolicyConsumeResult,
  type FileTrajectoryPolicyConsumerSnapshot,
  type FileTrajectoryPolicyFeed,
  type FileTrajectoryGoalVerifier,
} from './file-trajectory-policy-consumer.js';

/** A JSON checkpoint owned by a trajectory learner. The learner state is
 * deliberately opaque to the bridge, so domain code can keep its own model
 * without weakening the receipt and cursor guarantees. */
export interface FileTrajectoryLearningBridgeSnapshot<T = unknown> {
  version: 1;
  consumer: FileTrajectoryPolicyConsumerSnapshot;
  state: T;
  applied: Array<{ sourceEventId: string; revision: number; evidenceDigest: string }>;
}

export interface FileTrajectoryLearningBridgeResult<T = unknown> extends FileTrajectoryPolicyConsumeResult {
  state: T;
}

export type FileTrajectoryFeedReducer<T> = (state: T, feed: FileTrajectoryPolicyFeed) => T;

class LearningConsumer extends FileTrajectoryPolicyConsumer {
  override restore(_snapshot: FileTrajectoryPolicyConsumerSnapshot): void {
    throw new Error('restore the combined trajectory learning checkpoint');
  }

  restoreCheckpoint(snapshot: FileTrajectoryPolicyConsumerSnapshot): void {
    super.restore(snapshot);
  }
}

/**
 * Transactional learning adapter for the durable trajectory consumer.
 *
 * A reducer receives only host-verified goal feeds. The proposed learner state,
 * consumer cursor and applied-feed index are sent to one persistence callback
 * before either in-memory cursor or learner state changes. A failed write
 * therefore replays the same page and cannot lose a verified result or apply
 * one twice after restart.
 */
export class FileTrajectoryPolicyLearningBridge<T = unknown> {
  private readonly managedConsumer: LearningConsumer;
  get consumer(): FileTrajectoryPolicyConsumer { return this.managedConsumer; }
  private state: T;
  private applied = new Map<string, { revision: number; evidenceDigest: string }>();
  private pending?: { state: T; applied: Map<string, { revision: number; evidenceDigest: string }> };
  private readonly reduce: FileTrajectoryFeedReducer<T>;
  private readonly revise?: FileTrajectoryFeedReducer<T>;

  constructor(options: {
    tenantId: string;
    initialState: T;
    verifyGoal: FileTrajectoryGoalVerifier;
    /** Opt in only if the reducer understands both labels and can replace revisions. */
    includeVerifiedFailures?: boolean;
    /** Applied once per business event, on its first verified goal. */
    reduce: FileTrajectoryFeedReducer<T>;
    /** Optional replacement of metadata for an already counted goal. */
    revise?: FileTrajectoryFeedReducer<T>;
    snapshot?: FileTrajectoryLearningBridgeSnapshot<T>;
    persist?: (snapshot: FileTrajectoryLearningBridgeSnapshot<T>) => void;
  }) {
    if (typeof options.reduce !== 'function' || (options.revise !== undefined && typeof options.revise !== 'function'))
      throw new Error('trajectory learning bridge requires reducer');
    this.reduce = options.reduce;
    if (options.includeVerifiedFailures && !options.revise)
      throw new Error('binary trajectory learning requires a replacement reducer');
    this.revise = options.revise;
    const persist = options.persist;
    this.state = structuredClone(options.initialState);
    this.managedConsumer = new LearningConsumer({
      tenantId: options.tenantId,
      verifyGoal: options.verifyGoal,
      includeVerifiedFailures: options.includeVerifiedFailures,
      persist: snapshot => {
        const pending = this.pending;
        if (!pending) throw new Error('trajectory learning bridge missing transaction');
        requireTrajectorySync(persist?.({
          version: 1,
          consumer: snapshot,
          state: structuredClone(pending.state),
          applied: [...pending.applied.entries()].map(([sourceEventId, value]) => ({ sourceEventId, ...value })),
        }), 'learning persistence');
        this.state = pending.state;
        this.applied = pending.applied;
      },
    });
    if (options.snapshot) this.restore(options.snapshot);
  }

  snapshot(): FileTrajectoryLearningBridgeSnapshot<T> {
    return {
      version: 1,
      consumer: this.consumer.snapshot(),
      state: structuredClone(this.state),
      applied: [...this.applied.entries()].map(([sourceEventId, value]) => ({ sourceEventId, ...value })),
    };
  }

  restore(snapshot: FileTrajectoryLearningBridgeSnapshot<T>): void {
    if (!snapshot || snapshot.version !== 1) throw new Error('trajectory learning bridge snapshot version mismatch');
    if (!Array.isArray(snapshot.applied) || snapshot.applied.length > 100_000
      || !Array.isArray(snapshot.consumer?.delivered) || snapshot.consumer.delivered.length !== snapshot.applied.length)
      throw new Error('trajectory learning bridge applied index invalid');
    const applied = new Map<string, { revision: number; evidenceDigest: string }>();
    for (const row of snapshot.applied) {
      if (typeof row?.sourceEventId !== 'string' || !Number.isSafeInteger(row.revision) || row.revision < 0
        || typeof row.evidenceDigest !== 'string' || !/^[a-f0-9]{64}$/.test(row.evidenceDigest) || applied.has(row.sourceEventId)) {
        throw new Error('trajectory learning bridge applied index conflict');
      }
      applied.set(row.sourceEventId, { revision: row.revision, evidenceDigest: row.evidenceDigest });
    }
    for (const row of snapshot.consumer.delivered) {
      if (applied.get(row.sourceEventId)?.revision !== row.revision) throw new Error('trajectory learning bridge delivery mismatch');
    }
    const state = structuredClone(snapshot.state);
    this.managedConsumer.restoreCheckpoint(snapshot.consumer);
    this.state = state;
    this.applied = applied;
  }

  get currentState(): T { return structuredClone(this.state); }

  consume(journal: FileTrajectoryJournal, limit = 256): FileTrajectoryLearningBridgeResult<T> {
    if (this.pending) throw new Error('trajectory learning bridge transaction in progress');
    let proposedState = structuredClone(this.state);
    const proposedApplied = new Map(this.applied);
    try {
      const result = this.consumer.consume(journal, limit, {
        beforeCommit: (_snapshot, feeds) => {
          for (const feed of feeds) {
            const prior = proposedApplied.get(feed.sourceEventId);
            const reduce = prior ? this.revise : this.reduce;
            const { sourceEventId, revision, evidenceDigest } = feed;
            if (reduce) proposedState = requireTrajectorySync(reduce(proposedState, structuredClone(feed)), 'learning reducer');
            // Revisions still advance the audit index, even for additive
            // learners that have no metadata to replace.
            proposedApplied.set(sourceEventId, { revision, evidenceDigest });
          }
          this.pending = { state: structuredClone(proposedState), applied: proposedApplied };
        },
      });
      return { ...result, state: this.currentState };
    } finally {
      this.pending = undefined;
    }
  }
}

