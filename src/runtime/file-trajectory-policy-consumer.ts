import { fileTrajectoryDigest, type FileTrajectoryJournal, type FileTrajectoryJournalRecord } from './file-trajectory-journal.js';

export interface FileTrajectoryGoalVerification {
  /** A host-side independent verifier must return true only after recomputing
   * the raw goal and checking its provenance. Agent-supplied booleans are not
   * accepted by this consumer. */
  independentConfirmation: true;
  /** Required for both labels in binary mode. Older verifiers only attest success. */
  goalAchieved?: boolean;
  evidenceId: string;
  evidenceDigest: string;
  source: string;
}

export type FileTrajectoryGoalVerifier = (record: FileTrajectoryJournalRecord) => FileTrajectoryGoalVerification | null;

export interface FileTrajectoryPolicyFeed {
  version: 'file-trajectory-policy-feed.v1';
  tenantId: string;
  sourceEventId: string;
  revision: number;
  sequence: number;
  eventHash: string;
  taskId: string;
  decisionId: string;
  operationId: string;
  attemptIds: string[];
  /** The policy version actually present on the frozen execution receipt. */
  actualPolicyVersion: string;
  evidenceId: string;
  evidenceDigest: string;
  verifierSource: string;
  outcome: 'goal-verified';
  /** Absent only for legacy positive-only consumers. */
  goalAchieved?: boolean;
}

export interface FileTrajectoryPolicyConsumerSnapshot {
  version: 1;
  /** A positive-only cursor cannot subsequently stand for all verified trials. */
  includeVerifiedFailures?: true;
  tenantId: string;
  cursor: number;
  /** Absent on legacy v1 checkpoints. */
  cursorHash?: string;
  executions?: ExecutionBinding[];
  delivered: Array<{ sourceEventId: string; revision: number; eventHash: string; goalAchieved?: boolean }>;
}

interface ExecutionBinding {
  sourceEventId: string;
  taskId: string;
  operationId: string;
  decisionId: string;
  actualPolicyVersion: string;
  receiptDigest: string;
  firstAttemptId: string;
}

export interface FileTrajectoryPolicyConsumeResult {
  gap: boolean;
  cursor: number;
  latest: number;
  feeds: FileTrajectoryPolicyFeed[];
  skipped: Array<{ sequence: number; sourceEventId: string; reason: string }>;
}

export interface FileTrajectoryConsumerCommitHook {
  (snapshot: FileTrajectoryPolicyConsumerSnapshot, feeds: readonly FileTrajectoryPolicyFeed[], skipped: ReadonlyArray<FileTrajectoryPolicyConsumeResult['skipped'][number]>): void;
}

export class FileTrajectoryConsumerGapError extends Error {
  constructor(readonly earliest: number, readonly cursor: number) {
    super(`file trajectory consumer cursor gap at ${cursor}; earliest retained sequence is ${earliest}`);
  }
}

const HASH = /^[a-f0-9]{64}$/;
const validHash = (value: unknown): value is string => typeof value === 'string' && HASH.test(value);
const clone = <T>(value: T): T => structuredClone(value);
const text = (value: unknown, label: string, max = 512): string => {
  if (typeof value !== 'string' || value.length === 0 || value.length > max || /[\0-\r]/.test(value)) {
    throw new Error(`file trajectory consumer invalid ${label}`);
  }
  return value;
};
const integer = (value: unknown, label: string, minimum = 0): number => {
  if (!Number.isSafeInteger(value) || (value as number) < minimum) throw new Error(`file trajectory consumer invalid ${label}`);
  return value as number;
};

/** TypeScript allows a Promise-returning callback where void is expected. */
export function requireTrajectorySync<T>(value: T, label: string): T {
  if (value && (typeof value === 'object' || typeof value === 'function')
    && 'then' in value && typeof value.then === 'function') {
    void Promise.resolve(value).catch(() => undefined);
    throw new Error(`file trajectory ${label} must be synchronous`);
  }
  return value;
}

function executionOf(record: FileTrajectoryJournalRecord): ExecutionBinding | undefined {
  const { sourceEventId, event } = record;
  const { receipt, attemptIds } = event;
  // A pre-query plan can change before dispatch. Pin the terminal receipt
  // from the first attempted execution, even if its outcome is still unknown.
  if (event.version !== 'file-trajectory-event.v1' || event.stage !== 'settlement'
    || !Array.isArray(attemptIds) || !attemptIds.length || attemptIds.length > 4096
    || new Set(attemptIds).size !== attemptIds.length
    || !receipt || typeof receipt.id !== 'string' || typeof receipt.policyVersion !== 'string'
    || receipt.id !== event.decisionId || receipt.policyVersion !== event.policyVersion
    || (receipt.nodeId !== undefined && receipt.nodeId !== event.taskId)) return;
  for (const id of attemptIds) text(id, 'attempt id');
  return {
    sourceEventId: text(sourceEventId, 'source event id'),
    taskId: text(event.taskId, 'task id'),
    operationId: text(event.operationId, 'operation id'),
    decisionId: text(event.decisionId, 'decision id'),
    actualPolicyVersion: text(receipt.policyVersion, 'actual policy version'),
    receiptDigest: fileTrajectoryDigest(receipt),
    firstAttemptId: attemptIds[0],
  };
}

class ExecutionIndex {
  readonly bindings = new Map<string, ExecutionBinding>();
  readonly operations = new Set<string>();

  bind(binding: ExecutionBinding, committed?: ExecutionIndex): boolean {
    const prior = this.bindings.get(binding.sourceEventId) ?? committed?.bindings.get(binding.sourceEventId);
    if (prior) return prior.taskId === binding.taskId && prior.operationId === binding.operationId
      && prior.decisionId === binding.decisionId && prior.actualPolicyVersion === binding.actualPolicyVersion
      && prior.receiptDigest === binding.receiptDigest && prior.firstAttemptId === binding.firstAttemptId;
    if (this.operations.has(binding.operationId) || committed?.operations.has(binding.operationId)) return false;
    if (this.bindings.size + (committed?.bindings.size ?? 0) >= 100_000) throw new Error('file trajectory consumer execution index full');
    this.operations.add(binding.operationId);
    this.bindings.set(binding.sourceEventId, binding);
    return true;
  }
}

/**
 * Durable, opt-in consumer for the trajectory journal. The cursor is advanced
 * only after the caller's persistence hook accepts the complete new snapshot.
 * The default feed is positive-only. Binary mode also requires the verifier's
 * explicit negative label. Tool completion alone never supplies a goal label.
 */
export class FileTrajectoryPolicyConsumer {
  private cursor = 0;
  private cursorHash?: string;
  private consuming = false;
  private executions = new ExecutionIndex();
  private delivered = new Map<string, { revision: number; eventHash: string; goalAchieved?: boolean }>();
  private readonly tenantId: string;
  private readonly verifyGoal: FileTrajectoryGoalVerifier;
  private readonly includeVerifiedFailures: boolean;

  constructor(options: {
    tenantId: string;
    verifyGoal: FileTrajectoryGoalVerifier;
    includeVerifiedFailures?: boolean;
    snapshot?: FileTrajectoryPolicyConsumerSnapshot;
    persist?: (snapshot: FileTrajectoryPolicyConsumerSnapshot) => void;
  }) {
    this.tenantId = text(options.tenantId, 'tenantId');
    if (typeof options.verifyGoal !== 'function') throw new Error('file trajectory consumer requires independent goal verifier');
    this.verifyGoal = options.verifyGoal;
    this.includeVerifiedFailures = options.includeVerifiedFailures === true;
    this.persistHook = options.persist;
    if (options.snapshot) this.restore(options.snapshot);
  }

  private readonly persistHook?: (snapshot: FileTrajectoryPolicyConsumerSnapshot) => void;

  get currentCursor(): number { return this.cursor; }

  snapshot(): FileTrajectoryPolicyConsumerSnapshot {
    return {
      version: 1,
      tenantId: this.tenantId,
      cursor: this.cursor,
      ...(this.includeVerifiedFailures ? { includeVerifiedFailures: true as const } : {}),
      ...(this.cursorHash ? { cursorHash: this.cursorHash, executions: Array.from(this.executions.bindings.values(), row => ({ ...row })) } : {}),
      delivered: [...this.delivered.entries()].map(([sourceEventId, value]) => ({ sourceEventId, ...value })),
    };
  }

  restore(snapshot: FileTrajectoryPolicyConsumerSnapshot): void {
    if (this.consuming) throw new Error('file trajectory consumer transaction in progress');
    if (!snapshot || snapshot.version !== 1 || snapshot.tenantId !== this.tenantId) throw new Error('file trajectory consumer snapshot identity mismatch');
    const cursor = integer(snapshot.cursor, 'cursor');
    if (snapshot.includeVerifiedFailures !== undefined && snapshot.includeVerifiedFailures !== true
      || cursor > 0 && this.includeVerifiedFailures !== (snapshot.includeVerifiedFailures === true))
      throw new Error('file trajectory consumer feedback contract mismatch');
    const { cursorHash, executions: bindings } = snapshot;
    const executions = new ExecutionIndex();
    if (cursorHash !== undefined || bindings !== undefined) {
      if (!validHash(cursorHash) || !cursor || !Array.isArray(bindings) || bindings.length > cursor || bindings.length > 100_000)
        throw new Error('file trajectory consumer invalid checkpoint anchor');
      for (const binding of bindings) {
        const sourceEventId = text(binding?.sourceEventId, 'source event id');
        if (executions.bindings.has(sourceEventId) || !validHash(binding.receiptDigest)
          || !executions.bind({
            sourceEventId,
            taskId: text(binding.taskId, 'task id'),
            decisionId: text(binding.decisionId, 'decision id'),
            operationId: text(binding.operationId, 'operation id'),
            actualPolicyVersion: text(binding.actualPolicyVersion, 'actual policy version'),
            receiptDigest: binding.receiptDigest,
            firstAttemptId: text(binding.firstAttemptId, 'first attempt id'),
          })) throw new Error('file trajectory consumer execution index conflict');
      }
    }
    if (!Array.isArray(snapshot.delivered) || snapshot.delivered.length > 100_000) throw new Error('file trajectory consumer delivered index invalid');
    const delivered = new Map<string, { revision: number; eventHash: string; goalAchieved?: boolean }>();
    let minimumCursor = executions.bindings.size;
    for (const row of snapshot.delivered) {
      const sourceEventId = text(row?.sourceEventId, 'source event id');
      const revision = integer(row?.revision, 'revision');
      minimumCursor += revision + (bindings ? 0 : 1);
      if (!validHash(row.eventHash) || delivered.has(sourceEventId) || minimumCursor > cursor
        || (bindings && !executions.bindings.has(sourceEventId))) throw new Error('file trajectory consumer delivered index conflict');
      if (this.includeVerifiedFailures ? typeof row.goalAchieved !== 'boolean' : row.goalAchieved !== undefined)
        throw new Error('file trajectory consumer invalid feedback label');
      delivered.set(sourceEventId, { revision, eventHash: row.eventHash,
        ...(this.includeVerifiedFailures ? { goalAchieved: row.goalAchieved } : {}) });
    }
    this.cursor = cursor;
    this.cursorHash = cursorHash;
    this.executions = executions;
    this.delivered = delivered;
  }

  /** Process at most `limit` journal records. A retained cursor gap is fatal
   * until an operator explicitly restores from a compatible checkpoint. */
  consume(journal: FileTrajectoryJournal, limit = 256, hooks?: { beforeCommit?: FileTrajectoryConsumerCommitHook }): FileTrajectoryPolicyConsumeResult {
    if (this.consuming) throw new Error('file trajectory consumer transaction in progress');
    this.consuming = true;
    try {
      return this.consumePage(journal, limit, hooks?.beforeCommit);
    } finally {
      this.consuming = false;
    }
  }

  private consumePage(journal: FileTrajectoryJournal, limit: number, beforeCommit?: FileTrajectoryConsumerCommitHook): FileTrajectoryPolicyConsumeResult {
    if (journal.tenantId !== this.tenantId) throw new Error('file trajectory consumer tenant mismatch');
    integer(limit, 'limit', 1);
    const page = journal.after(this.cursor, limit);
    if (page.gap) throw new FileTrajectoryConsumerGapError(page.earliest, this.cursor);
    let previous = journal.hashAt(this.cursor);
    if (this.cursor > page.latest || !previous || (this.cursorHash !== undefined && previous !== this.cursorHash))
      throw new Error('file trajectory consumer cursor does not match journal');
    if (page.events.length !== Math.min(limit, page.latest - this.cursor)) throw new Error('file trajectory consumer incomplete page');
    const upgrade = this.cursor > 0 && !this.cursorHash;
    if (!page.events.length && !upgrade) return { gap: false, cursor: this.cursor, latest: page.latest, feeds: [], skipped: [] };
    // Stage only this page. A standalone consumer without hooks need not
    // walk or copy its entire history to process each new record.
    const executions = new ExecutionIndex();
    if (upgrade) this.recoverExecutions(journal, page.earliest, executions);
    const nextDelivered = new Map<string, { revision: number; eventHash: string; goalAchieved?: boolean }>();
    const feeds: FileTrajectoryPolicyFeed[] = [];
    const skipped: FileTrajectoryPolicyConsumeResult['skipped'] = [];
    let sequence = this.cursor;
    for (const record of page.events) {
      if (record.sequence !== ++sequence || record.previousHash !== previous || !validHash(record.hash))
        throw new Error('file trajectory consumer discontinuous journal page');
      previous = record.hash;
      if (record.event.tenantId !== this.tenantId) throw new Error('file trajectory consumer event tenant mismatch');
      const prior = nextDelivered.get(record.sourceEventId) ?? this.delivered.get(record.sourceEventId);
      if (prior && record.revision < prior.revision) {
        skipped.push({ sequence: record.sequence, sourceEventId: record.sourceEventId, reason: 'older-revision' });
        continue;
      }
      if (prior && record.revision === prior.revision) {
        if (prior.eventHash !== record.hash) throw new Error('file trajectory consumer revision hash conflict');
        skipped.push({ sequence: record.sequence, sourceEventId: record.sourceEventId, reason: 'duplicate-revision' });
        continue;
      }
      const event = record.event;
      const binding = executionOf(record);
      const bound = binding && executions.bind(binding, this.executions);
      const verdict = event.evidence?.verdict;
      // A later note changes the journal category. Only a separate, matching
      // host verification can admit the underlying outcome in binary mode.
      const annotated = this.includeVerifiedFailures && event.outcome === 'manual-confirmed';
      const success = (event.outcome === 'goal-verified' || annotated) && verdict?.status === 'goal-achieved'
        && (verdict.goalAchieved === true || !this.includeVerifiedFailures && verdict.goalAchieved === undefined);
      const failed = this.includeVerifiedFailures && verdict?.status === 'goal-not-achieved'
        && verdict.goalAchieved === false && (annotated || ['tool-completed','infrastructure-failure','capability-failure'].includes(event.outcome));
      if (!success && !failed) {
        skipped.push({ sequence: record.sequence, sourceEventId: record.sourceEventId, reason: 'outcome-not-independent-goal' });
        continue;
      }
      if (!bound || !binding) {
        if (this.includeVerifiedFailures) throw new Error('binary goal execution binding invalid');
        skipped.push({ sequence: record.sequence, sourceEventId: record.sourceEventId, reason: 'policy-receipt-binding-invalid' });
        continue;
      }
      const verifyGoal = this.verifyGoal;
      const verification = requireTrajectorySync(verifyGoal(clone(record)), 'goal verifier');
      const evidenceDigest = verification?.evidenceDigest;
      if (!verification || verification.independentConfirmation !== true || !validHash(evidenceDigest)
        || (this.includeVerifiedFailures || verification.goalAchieved !== undefined) && verification.goalAchieved !== success) {
        if (this.includeVerifiedFailures) throw new Error('binary goal verification missing or inconsistent');
        skipped.push({ sequence: record.sequence, sourceEventId: record.sourceEventId, reason: 'independent-verification-missing' });
        continue;
      }
      const feed: FileTrajectoryPolicyFeed = {
        version: 'file-trajectory-policy-feed.v1',
        tenantId: this.tenantId,
        sourceEventId: record.sourceEventId,
        revision: record.revision,
        sequence: record.sequence,
        eventHash: record.hash,
        taskId: binding.taskId,
        decisionId: binding.decisionId,
        operationId: binding.operationId,
        attemptIds: [...event.attemptIds],
        actualPolicyVersion: binding.actualPolicyVersion,
        evidenceId: text(verification.evidenceId, 'evidence id'),
        evidenceDigest,
        verifierSource: text(verification.source, 'verifier source'),
        outcome: 'goal-verified',
        ...(this.includeVerifiedFailures ? { goalAchieved: success } : {}),
      };
      feeds.push(feed);
      nextDelivered.set(record.sourceEventId, { revision: record.revision, eventHash: record.hash,
        ...(this.includeVerifiedFailures ? { goalAchieved: success } : {}) });
    }
    const persist = this.persistHook;
    if (beforeCommit || persist) {
      const nextSnapshot: FileTrajectoryPolicyConsumerSnapshot = {
        version: 1, tenantId: this.tenantId, cursor: sequence, cursorHash: previous,
        ...(this.includeVerifiedFailures ? { includeVerifiedFailures: true as const } : {}),
        executions: [...this.executions.bindings.values(), ...executions.bindings.values()].map(row => ({ ...row })),
        delivered: Array.from(new Map([...this.delivered, ...nextDelivered]), ([sourceEventId, row]) => ({ sourceEventId, ...row })),
      };
      // Persistence is the commit point. Callbacks receive detached values.
      requireTrajectorySync(beforeCommit?.(persist ? clone(nextSnapshot) : nextSnapshot, clone(feeds), clone(skipped)), 'beforeCommit');
      requireTrajectorySync(persist?.(nextSnapshot), 'persistence');
    }
    this.cursor = sequence;
    this.cursorHash = previous;
    for (const [id, binding] of executions.bindings) {
      this.executions.bindings.set(id, binding);
      this.executions.operations.add(binding.operationId);
    }
    for (const [id, row] of nextDelivered) this.delivered.set(id, row);
    return { gap: false, cursor: this.cursor, latest: page.latest, feeds, skipped };
  }

  /** Older v1 snapshots lack receipt bindings. Rebuild from retained pages
   * once, without invoking the verifier or learning from the prefix again. */
  private recoverExecutions(journal: FileTrajectoryJournal, earliest: number, executions: ExecutionIndex): void {
    const missing = new Set(this.delivered.keys());
    for (let cursor = earliest - 1; cursor < this.cursor;) {
      const page = journal.after(cursor, Math.min(256, this.cursor - cursor));
      if (page.gap || !page.events.length) throw new FileTrajectoryConsumerGapError(page.earliest, cursor);
      for (const record of page.events) {
        const binding = executionOf(record);
        const bound = binding && executions.bind(binding);
        const delivered = this.delivered.get(record.sourceEventId);
        if (delivered?.revision === record.revision) {
          if (!bound || delivered.eventHash !== record.hash) throw new Error('file trajectory consumer legacy delivery mismatch');
          missing.delete(record.sourceEventId);
        }
        cursor = record.sequence;
      }
    }
    if (missing.size && earliest > 1) throw new FileTrajectoryConsumerGapError(earliest, 0);
    if (missing.size) throw new Error('file trajectory consumer missing legacy delivery');
  }
}

