import { createHash, randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';

/** Business identity is supplied by the operation producer, never derived from args
 * or an attempt. occurrence identifies a legitimately repeatable business event. */
export interface OperationIdentity { tenantId?: string; instanceId: string; occurrence: string }
export type OperationState = 'not-executed' | 'in-flight' | 'outcome-unknown' | 'tool-completed' | 'effect-confirmed' | 'goal-verified';
export interface OperationAttempt {
  id: string;
  state: OperationState;
  startedAt: number;
  updatedAt: number;
  evidence?: string;
  receiptId?: string;
}
export interface OperationRecord {
  id: string;
  identity: OperationIdentity;
  /** Binds tool/action/arguments; reusing an identity with different work is an error. */
  binding: string;
  state: OperationState;
  cancelRequested: boolean;
  attempts: OperationAttempt[];
  /** Terminal remote proof that a specific attempt had no effect. Kept even
   * when a contradictory late callback arrives, so cancellation cannot erase
   * the earlier fact. */
  noEffectConfirmed?: { attemptId: string; evidence: string; at: number };
  compensation?: { state: 'unknown' | 'confirmed'; evidence: string; at: number };
  reconciled?: { state: 'tool-completed' | 'effect-confirmed' | 'goal-verified'; evidence: string; receiptId?: string; at: number };
}
export interface RecoveryObservation {
  state: 'not-executed' | 'outcome-unknown' | 'tool-completed' | 'effect-confirmed' | 'goal-verified';
  evidence: string;
  receiptId?: string;
  /** No-effect evidence must be terminal; an empty eventually consistent query is insufficient. */
  terminal?: boolean;
}
export interface OperationRecoveryAdapter {
  binding: string;
  query?: (record: OperationRecord) => Promise<RecoveryObservation>;
  /** A host-vetted remote guarantee, valid for this operation key through expiresAt. */
  idempotency?: { guarantee: 'operation-key'; expiresAt: number; evidence: string };
  retry?: (control: OperationLease & { idempotencyKey: string }) => Promise<RecoveryObservation>;
  cancel?: (record: OperationRecord) => Promise<RecoveryObservation>;
  compensate?: (record: OperationRecord) => Promise<{ confirmed: boolean; evidence: string }>;
}
export interface OperationLedgerSnapshot { version: 1; records: OperationRecord[] }
export interface OperationLease { operationId: string; attemptId: string }
export interface OperationAttemptIdInput { operationId: string; identity: OperationIdentity; attempt: number; at: number }
export type OperationAttemptIdFactory = (input: OperationAttemptIdInput) => string;
const attemptContext = new AsyncLocalStorage<{ ledger: OperationLedger; lease: OperationLease; binding: string; claimed: boolean }>();
/** Business payload binding shared by all entry paths; routing metadata is excluded. */
export function operationBinding(tool: string, args: unknown): string {
  const canonical = (v: unknown): string => Array.isArray(v) ? `[${v.map(canonical).join(',')}]`
    : v !== null && typeof v === 'object' ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}` : JSON.stringify(v);
  return createHash('sha256').update(canonical([tool, args])).digest('hex');
}
export class OperationBlockedError extends Error {
  constructor(readonly record: OperationRecord) { super(`operation-${record.cancelRequested ? 'cancel-requested' : record.state}`); }
}
export class OperationPersistenceError extends Error {
  constructor(readonly record: OperationRecord, readonly effectCommitted: boolean) {
    super('operation state retained in memory, persistence unavailable');
  }
}
const STATES: OperationState[] = ['not-executed', 'in-flight', 'outcome-unknown', 'tool-completed', 'effect-confirmed', 'goal-verified'];
const known = (s: OperationState) => ['tool-completed', 'effect-confirmed', 'goal-verified'].includes(s);
function requireText(value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) throw new Error(`invalid ${name}`);
}
export function operationId(identity: OperationIdentity): string {
  requireText(identity.instanceId, 'operation instance'); requireText(identity.occurrence, 'occurrence');
  if (identity.tenantId !== undefined) requireText(identity.tenantId, 'tenant');
  return `op1.${createHash('sha256').update(JSON.stringify([identity.tenantId ?? null, identity.instanceId, identity.occurrence])).digest('hex')}`;
}
function stateOf(attempts: OperationAttempt[]): OperationState {
  for (const state of ['goal-verified', 'effect-confirmed', 'tool-completed', 'in-flight', 'outcome-unknown'] as const) {
    if (attempts.some(a => a.state === state)) return state;
  }
  return 'not-executed';
}
function recordState(record: OperationRecord): OperationState {
  const state = stateOf(record.attempts);
  return record.reconciled && STATES.indexOf(record.reconciled.state) > STATES.indexOf(state) ? record.reconciled.state : state;
}

/** One owner per ledger. Persist must synchronously commit a complete snapshot.
 * Pre-execution persistence failure prevents execution. Post-execution failure
 * retains known facts in memory; a persisted in-flight attempt recovers as unknown.
 * There is deliberately no TTL-based eviction or automatic unknown-result retry. */
export class OperationLedger {
  private records = new Map<string, OperationRecord>();
  private readonly recovering = new Set<string>();
  constructor(private readonly options: { now?: () => number; persist?: (snapshot: OperationLedgerSnapshot) => void; maxRecords?: number; attemptIdFactory?: OperationAttemptIdFactory } = {}) {}
  list(): OperationRecord[] { return structuredClone([...this.records.values()]); }
  get(id: string): OperationRecord | undefined { const r = this.records.get(id); return r && structuredClone(r); }
  snapshot(): OperationLedgerSnapshot { return { version: 1, records: this.list() }; }

  withAttempt<T>(lease: OperationLease, work: () => T, delegation?: { tool: string; args: unknown; target?: string; channel?: string }): T {
    const record = this.mutable(lease.operationId);
    if (!record.attempts.some(a => a.id === lease.attemptId && a.state === 'in-flight')) throw new Error('operation-attempt-not-live');
    let binding = record.binding;
    if (delegation) {
      const { tool, args, target, channel } = delegation;
      const payload = { kind: tool, ...(target === undefined ? {} : { target }),
        ...(channel === undefined ? {} : { channel }), parameters: args };
      if (record.binding !== operationBinding('prospective-action', payload)) throw new Error('operation-identity-conflict');
      // Only the delegated gateway sees the tool payload without the outer
      // routing fields. The durable business binding still covers both.
      binding = operationBinding(tool, args);
    }
    return attemptContext.run({ ledger: this, lease: { ...lease }, binding, claimed: false }, work);
  }
  pendingIdentity(binding: string): OperationIdentity | undefined {
    const active = attemptContext.getStore();
    return active?.ledger === this && active.binding === binding && !active.claimed ? structuredClone(this.mutable(active.lease.operationId).identity) : undefined;
  }
  /** A delegated gateway may claim a prospective attempt once. Nested tools cannot
   * accidentally reuse it as a second effect under the same identity. */
  claimInvocation(binding: string, identity: OperationIdentity): OperationLease | undefined {
    const active = attemptContext.getStore();
    if (active?.ledger !== this || active.binding !== binding || active.claimed || active.lease.operationId !== operationId(identity)) return undefined;
    const record = this.mutable(active.lease.operationId);
    if (record.cancelRequested || record.state !== 'in-flight'
      || !record.attempts.some(a => a.id === active.lease.attemptId && a.state === 'in-flight')) throw new OperationBlockedError(structuredClone(record));
    active.claimed = true; return { ...active.lease };
  }

  begin(identity: OperationIdentity, binding: string): { operationId: string; attemptId: string } {
    return this.start(identity, binding, false);
  }
  /** Record a completion that the caller already knows happened outside the
   * ledger (for example an explicit two-phase issuer receipt). Unlike begin(),
   * this method never rejects the known fact because a cancellation or a
   * persistence error raced with the external action. The resulting attempt is
   * retained in memory even when durable persistence fails. */
  recordKnownCompletion(identity: OperationIdentity, binding: string, evidence: string, receiptId?: string): OperationLease {
    const id = operationId(identity); requireText(binding, 'binding'); requireText(evidence, 'execution evidence');
    if (receiptId !== undefined) requireText(receiptId, 'receipt');
    const prior = this.records.get(id);
    if (prior && prior.binding !== binding) throw new Error('operation-identity-conflict');
    // This is a fact-ingestion path, so a cancellation flag cannot reject a
    // late completion that is already known to have happened. Only an already
    // known terminal success is a duplicate that must remain blocked.
    if (prior && known(prior.state)) throw new OperationBlockedError(structuredClone(prior));
    const record: OperationRecord = prior ? structuredClone(prior)
      : { id, identity: structuredClone(identity), binding, state: 'not-executed', cancelRequested: false, attempts: [] };
    const unresolved = [...record.attempts].reverse().find(attempt => attempt.state === 'in-flight' || attempt.state === 'outcome-unknown');
    const attemptId = unresolved?.id ?? (this.options.attemptIdFactory?.({ operationId: id, identity: structuredClone(identity), attempt: record.attempts.length, at: this.now() }) ?? `attempt.${randomUUID()}`);
    if (!unresolved) {
      requireText(attemptId, 'attempt id');
      if ([...this.records.values()].some(entry => entry.attempts.some(attempt => attempt.id === attemptId))) throw new Error('duplicate-attempt-id');
      const at = this.now();
      record.attempts.push({ id: attemptId, state: 'tool-completed', startedAt: at, updatedAt: at, evidence, ...(receiptId === undefined ? {} : { receiptId }) });
    } else {
      unresolved.state = 'tool-completed'; unresolved.updatedAt = Math.max(unresolved.startedAt, this.now()); unresolved.evidence = evidence;
      if (receiptId !== undefined) unresolved.receiptId = receiptId;
    }
    record.state = recordState(record); this.records.set(id, record);
    this.persistFact(record);
    return { operationId: id, attemptId };
  }
  private start(identity: OperationIdentity, binding: string, idempotentRetry: boolean): OperationLease {
    const id = operationId(identity); requireText(binding, 'binding');
    const prior = this.records.get(id);
    if (prior && prior.binding !== binding) throw new Error('operation-identity-conflict');
    if (prior && (prior.cancelRequested || (prior.state !== 'not-executed' && !(idempotentRetry && prior.state === 'outcome-unknown')))) throw new OperationBlockedError(structuredClone(prior));
    if (!prior && this.records.size >= (this.options.maxRecords ?? 100000)) throw new Error('operation-ledger-full');
    const record: OperationRecord = prior ? structuredClone(prior)
      : { id, identity: structuredClone(identity), binding, state: 'not-executed', cancelRequested: false, attempts: [] };
    const at = this.now();
    const attemptOrdinal = record.attempts.length;
    const attemptId = this.options.attemptIdFactory?.({operationId:id, identity:structuredClone(identity), attempt:attemptOrdinal, at}) ?? `attempt.${randomUUID()}`;
    requireText(attemptId, 'attempt id');
    if ([...this.records.values()].some((entry) => entry.attempts.some((attempt) => attempt.id === attemptId))) throw new Error('duplicate-attempt-id');
    const attempt: OperationAttempt = { id: attemptId, state: 'in-flight', startedAt: at, updatedAt: at };
    record.attempts.push(attempt); record.state = 'in-flight'; this.records.set(id, record);
    try { this.options.persist?.(this.snapshot()); }
    catch { if (prior) this.records.set(id, prior); else this.records.delete(id); throw new OperationPersistenceError(structuredClone(record), false); }
    return { operationId: id, attemptId: attempt.id };
  }

  finish(id: string, attemptId: string, state: Exclude<OperationState, 'in-flight'>, evidence: string, receiptId?: string): OperationRecord {
    if (!STATES.includes(state)) throw new Error('invalid operation outcome');
    requireText(evidence, 'execution evidence');
    if (receiptId !== undefined) requireText(receiptId, 'receipt');
    const record = this.mutable(id), attempt = record.attempts.find(a => a.id === attemptId);
    if (!attempt) throw new Error('unknown-operation-attempt');
    const noEffect = record.noEffectConfirmed?.attemptId === attemptId;
    // A terminal cancellation proof remains an immutable fact. A later
    // completion callback may add a contradictory execution fact, but an
    // unknown or demoting callback cannot rewrite the proven no-effect state.
    if (noEffect && (state === 'outcome-unknown' || state === 'not-executed')) return structuredClone(record);
    // A timeout, cancellation, later failed retry or missing result cannot demote
    // an already known execution fact. Goal verification requires its own evidence.
    if (known(attempt.state) && STATES.indexOf(state) < STATES.indexOf(attempt.state)) return structuredClone(record);
    const at = this.now();
    attempt.state = state; attempt.updatedAt = Math.max(attempt.startedAt, at); attempt.evidence = evidence;
    if (receiptId !== undefined) attempt.receiptId = receiptId;
    record.state = recordState(record);
    this.persistFact(record);
    return structuredClone(record);
  }

  requestCancellation(id: string): OperationRecord {
    const record = this.mutable(id); record.cancelRequested = true;
    this.persistFact(record); return structuredClone(record);
  }

  /** Adapter evidence must describe the operation's real remote status. A query
   * timeout is unknown, never proof of non-execution. Confirmed no-effect permits
   * a subsequent attempt only after all unresolved attempts are reconciled. */
  reconcile(id: string, result: { state: 'outcome-unknown' | 'not-executed' | 'tool-completed' | 'effect-confirmed' | 'goal-verified'; evidence: string; receiptId?: string }): OperationRecord {
    const record = this.mutable(id);
    if (!['outcome-unknown', 'not-executed', 'tool-completed', 'effect-confirmed', 'goal-verified'].includes(result.state)) throw new Error('invalid reconciliation outcome');
    requireText(result.evidence, 'reconciliation evidence');
    if (result.receiptId !== undefined) requireText(result.receiptId, 'receipt');
    if (known(result.state)) {
      // An operation query may prove an effect without identifying which attempt
      // produced it. Preserve attempt uncertainty instead of inventing attribution.
      const previous = record.reconciled;
      if (!previous || STATES.indexOf(result.state) > STATES.indexOf(previous.state)
        || (result.state === previous.state && previous.receiptId === undefined && result.receiptId !== undefined)) {
        record.reconciled = { state: result.state as 'tool-completed' | 'effect-confirmed' | 'goal-verified',
          evidence: result.evidence, ...(result.receiptId ? { receiptId: result.receiptId } : {}), at: this.now() };
      }
      record.state = recordState(record); this.persistFact(record); return this.get(id)!;
    }
    if (record.attempts.some(a => a.state === 'in-flight')) throw new Error('operation-still-in-flight');
    const unresolved = record.attempts.filter(a => a.state === 'outcome-unknown');
    if (unresolved.length === 0) return structuredClone(record);
    // The adapter query applies to this stable operation key, not just one reply.
    for (const attempt of unresolved) {
      attempt.state = result.state; attempt.evidence = result.evidence; attempt.updatedAt = Math.max(attempt.updatedAt, this.now());
      if (result.receiptId !== undefined) attempt.receiptId = result.receiptId;
    }
    record.state = recordState(record); this.persistFact(record); return structuredClone(record);
  }

  /** Query first; retry at most once, only with terminal no-effect evidence or a
   * still-valid remote operation-key guarantee. Capabilities belong to the actual
   * tool adapter; a local request cache is not a remote idempotency guarantee. */
  async recover(id: string, adapter: OperationRecoveryAdapter, options: { retry?: boolean } = {}): Promise<OperationRecord> {
    this.assertAdapter(id, adapter);
    if (this.recovering.has(id)) throw new Error('operation-recovery-in-flight');
    this.recovering.add(id);
    try {
      if (this.mutable(id).state === 'in-flight') return this.get(id)!;
      if (adapter.query) {
        let result: RecoveryObservation;
        try { result = await adapter.query(this.get(id)!); }
        catch { result = { state: 'outcome-unknown', evidence: 'result-query-failed' }; }
        if (result.state === 'not-executed' && result.terminal !== true) result = { state: 'outcome-unknown', evidence: 'nonterminal-no-effect-query' };
        this.applyRemoteObservation(id, result);
      }
      const record = this.mutable(id), guarantee = adapter.idempotency;
      const reliable = guarantee?.guarantee === 'operation-key' && Number.isSafeInteger(guarantee.expiresAt)
        && guarantee.expiresAt > this.now() && typeof guarantee.evidence === 'string' && guarantee.evidence.length > 0;
      if (!options.retry || !adapter.retry || record.cancelRequested || known(record.state)
        || (record.state !== 'not-executed' && !(record.state === 'outcome-unknown' && reliable))) return this.get(id)!;
      const lease = this.start(record.identity, record.binding, reliable);
      let result: RecoveryObservation;
      try {
        result = await adapter.retry({ ...lease, idempotencyKey: id });
      } catch (error) {
        const committed = error !== null && typeof error === 'object' && 'effectCommitted' in error && error.effectCommitted === true;
        result = { state: committed ? 'effect-confirmed' : 'outcome-unknown', evidence: committed ? 'retry-confirmed-effect' : 'retry-result-unknown' };
      }
      const state = result.state === 'not-executed' && result.terminal !== true ? 'outcome-unknown' : result.state;
      this.finish(id, lease.attemptId, state, result.evidence, result.receiptId);
      return this.get(id)!;
    } finally { this.recovering.delete(id); }
  }

  async cancelRemote(id: string, adapter: OperationRecoveryAdapter): Promise<OperationRecord> {
    this.assertAdapter(id, adapter); this.requestCancellation(id);
    if (!adapter.cancel) return this.get(id)!;
    const result = await adapter.cancel(this.get(id)!);
    // Acknowledging a request does not prove cancellation or non-execution.
    if (result.state !== 'not-executed' || result.terminal === true) this.applyRemoteObservation(id, result);
    return this.get(id)!;
  }

  async compensate(id: string, adapter: OperationRecoveryAdapter): Promise<OperationRecord> {
    this.assertAdapter(id, adapter);
    const record = this.mutable(id);
    if (!adapter.compensate || !['effect-confirmed', 'goal-verified'].includes(record.state)) throw new Error('compensation-unavailable');
    if (record.compensation) return this.get(id)!; // Unknown compensation is not safe to repeat.
    record.compensation = { state: 'unknown', evidence: 'compensation-started', at: this.now() }; this.persistFact(record);
    try {
      const result = await adapter.compensate(this.get(id)!); requireText(result.evidence, 'compensation evidence');
      record.compensation = { state: result.confirmed ? 'confirmed' : 'unknown', evidence: result.evidence, at: this.now() };
    } catch { record.compensation = { state: 'unknown', evidence: 'compensation-result-unknown', at: this.now() }; }
    this.persistFact(record); return this.get(id)!;
  }
  private applyRemoteObservation(id: string, result: RecoveryObservation): void {
    // An operation-level receipt can arrive before the dispatcher settles its attempt.
    // A negative or pending reply cannot rule out a concurrently executing attempt.
    const record = this.mutable(id);
    // A terminal remote proof of non-execution is sufficient on its own. It
    // may come from a result query, cancellation acknowledgement, or a host
    // recovery endpoint. Requiring a local cancel flag would leave a proven
    // no-effect attempt stuck as unknown and needlessly block safe retry.
    if (result.state === 'not-executed' && result.terminal === true) {
      requireText(result.evidence, 'reconciliation evidence');
      if (result.receiptId !== undefined) requireText(result.receiptId, 'receipt');
      const unresolved = record.attempts.filter(a => a.state === 'in-flight' || a.state === 'outcome-unknown');
      for (const attempt of unresolved) {
        attempt.state = 'not-executed';
        attempt.updatedAt = Math.max(attempt.startedAt, this.now());
        attempt.evidence = result.evidence;
        if (result.receiptId !== undefined) attempt.receiptId = result.receiptId;
      }
      const confirmed = record.attempts.filter(a => a.state === 'not-executed').sort((a, b) => a.updatedAt - b.updatedAt).at(-1);
      if (confirmed) record.noEffectConfirmed = { attemptId: confirmed.id, evidence: result.evidence, at: this.now() };
      record.state = recordState(record);
      this.persistFact(record);
      return;
    }
    if (known(result.state)) {
      this.reconcile(id, result);
      return;
    }
    const live = record.attempts.find(a => a.state === 'in-flight');
    if (!live) {
      this.reconcile(id, result);
      return;
    }
  }
  private assertAdapter(id: string, adapter: OperationRecoveryAdapter): void {
    if (this.mutable(id).binding !== adapter.binding) throw new Error('recovery-adapter-binding-mismatch');
  }

  restore(snapshot: OperationLedgerSnapshot): void {
    if (!snapshot || snapshot.version !== 1 || !Array.isArray(snapshot.records) || snapshot.records.length > (this.options.maxRecords ?? 100000)) throw new Error('invalid operation snapshot');
    const records = new Map<string, OperationRecord>(), attemptIds = new Set<string>();
    for (const raw of snapshot.records) {
      const r = structuredClone(raw);
      if (operationId(r.identity) !== r.id || records.has(r.id) || typeof r.cancelRequested !== 'boolean' || !Array.isArray(r.attempts) || r.attempts.length === 0) throw new Error('invalid operation record');
      requireText(r.binding, 'binding');
      if (r.compensation && (!['unknown', 'confirmed'].includes(r.compensation.state) || !Number.isSafeInteger(r.compensation.at) || r.compensation.at < 0 || !['effect-confirmed', 'goal-verified'].includes(r.state))) throw new Error('invalid compensation state');
      if (r.compensation) requireText(r.compensation.evidence, 'compensation evidence');
      if (r.noEffectConfirmed) {
        requireText(r.noEffectConfirmed.attemptId, 'no-effect attempt');
        requireText(r.noEffectConfirmed.evidence, 'no-effect evidence');
        if (!Number.isSafeInteger(r.noEffectConfirmed.at) || r.noEffectConfirmed.at < 0
          || !r.attempts.some(a => a.id === r.noEffectConfirmed!.attemptId
            && a.state !== 'in-flight' && a.state !== 'outcome-unknown')) {
          throw new Error('invalid no-effect confirmation');
        }
      }
      if (r.reconciled) {
        if (!known(r.reconciled.state) || !Number.isSafeInteger(r.reconciled.at) || r.reconciled.at < 0) throw new Error('invalid reconciled state');
        requireText(r.reconciled.evidence, 'reconciliation evidence');
        if (r.reconciled.receiptId !== undefined) requireText(r.reconciled.receiptId, 'reconciliation receipt');
      }
      for (const a of r.attempts) {
        requireText(a.id, 'attempt');
        if (attemptIds.has(a.id) || !STATES.includes(a.state) || !Number.isSafeInteger(a.startedAt) || a.startedAt < 0 || !Number.isSafeInteger(a.updatedAt) || a.updatedAt < a.startedAt) throw new Error('invalid operation attempt');
        attemptIds.add(a.id);
        if (a.state !== 'in-flight') requireText(a.evidence, 'attempt evidence');
        if (a.receiptId !== undefined) requireText(a.receiptId, 'receipt');
      }
      if (recordState(r) !== r.state) throw new Error('operation state contradicts attempts');
      for (const a of r.attempts) if (a.state === 'in-flight') { a.state = 'outcome-unknown'; a.evidence = 'process-restarted-during-execution'; }
      r.state = recordState(r); records.set(r.id, r);
    }
    this.records = records;
  }
  private mutable(id: string): OperationRecord { const r = this.records.get(id); if (!r) throw new Error('unknown-operation'); return r; }
  private persistFact(r: OperationRecord): void {
    try { this.options.persist?.(this.snapshot()); }
    catch { throw new OperationPersistenceError(structuredClone(r), r.state === 'effect-confirmed' || r.state === 'goal-verified'); }
  }
  private now(): number { const at = this.options.now?.() ?? Date.now(); if (!Number.isSafeInteger(at) || at < 0) throw new Error('invalid operation clock'); return at; }
}
