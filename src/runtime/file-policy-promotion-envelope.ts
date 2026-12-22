import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import { FilePromotionAuthority } from './file-promotion-authority.js';
import { goalPolicyFingerprint, validateGoalEvidence, type GoalEvidenceMetric, type GoalEvidenceProvider, type GoalEvidenceVerdict } from '../policy/goal-evidence.js';
import type { Policy } from '../policy/policy-types.js';
import type { FileTrajectoryExport, FileTrajectoryEvent } from './file-trajectory-bridge.js';

/** A fixed, paired file-trajectory promotion experiment. The envelope is a
 * provider for PolicyEvolver, while the independent scorer remains supplied by
 * the host. No default scorer and no automatic deployment are provided. */
export const FILE_TRAJECTORY_PROMOTION_METRIC: GoalEvidenceMetric = Object.freeze({
  id: 'file-trajectory-promotion.v1', unit: 'work-credit', aggregation: 'sum-per-fixed-suite',
  negativeValue: 'costs-and-failures-remain-negative-work-credit',
});

export interface FilePolicyTrajectoryScore {
  identifiable: boolean;
  /** True only when the registered design identifies a policy effect. A paired
   * descriptive delta is insufficient for deployment or promotion. */
  effectIdentifiable: boolean;
  /** Digest of the pre-registered assignment/comparator design and scorer. */
  designDigest: string;
  reason?: string;
  samples: number;
  effectiveSampleSize: number;
  policyVersion: string;
  decisionIds: string[];
  window: { start: number; end: number };
  verifiedGoalCount: number;
  unknownCount: number;
  costs: { known: boolean; total: number; unit: 'work-credit' };
  returnBounds: { estimate: number; lower: number; upper: number; unit: 'work-credit' };
}

export type FilePolicyTrajectoryScorer = (trajectory: FileTrajectoryExport) => FilePolicyTrajectoryScore;

export interface FilePolicyPromotionEnvelopeOptions {
  tenantId: string;
  candidatePolicy: Policy;
  baselinePolicy: Policy;
  candidateVersion: string;
  baselineVersion: string;
  candidateTrajectory: FileTrajectoryExport;
  baselineTrajectory: FileTrajectoryExport;
  /** Hash of the pre-registered task assignment, outcome metric and scoring design. */
  designDigest: string;
  independentScorer: FilePolicyTrajectoryScorer;
  minimumNetGain?: number;
  minimumSamples?: number;
  minimumEffectiveSampleSize?: number;
  now?: () => number;
  /** Optional trusted durable store. Initialize once, then always resume.
   * The host owns the connection. Mutually exclusive with persist. */
  authority?: { db: DatabaseSync; mode: 'initialize' | 'resume' };
  persist?: (snapshot: FilePolicyPromotionEnvelopeSnapshot) => void;
}

export interface FilePolicyPromotionEnvelopeSnapshot {
  version: 1;
  tenantId: string;
  candidatePolicyFingerprint: string;
  baselinePolicyFingerprint: string;
  candidateVersion: string;
  baselineVersion: string;
  designDigest: string;
  evidenceDigest: string;
  status: 'pending' | 'accepted' | 'rejected' | 'unidentifiable' | 'rolled-back';
  verdict?: GoalEvidenceVerdict;
  rollback?: { at: number; toPolicyVersion: string; reason: string };
}

const HASH = /^[a-f0-9]{64}$/;
const text = (value: unknown, label: string, max = 512): string => {
  if (typeof value !== 'string' || value.length === 0 || value.length > max || /[\0-\r]/.test(value)) throw new Error(`file promotion invalid ${label}`);
  return value;
};
const integer = (value: unknown, label: string, min = 0): number => {
  if (!Number.isSafeInteger(value) || (value as number) < min) throw new Error(`file promotion invalid ${label}`);
  return value as number;
};
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const clone = <T>(value: T): T => structuredClone(value);
const canonical = (value: unknown): string => {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('file promotion non-finite evidence');
    return Object.is(value, -0) ? '-0' : String(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (!value || typeof value !== 'object') throw new Error('file promotion unsupported evidence');
  return `{${Object.keys(value as Record<string, unknown>).sort().map(k => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`;
};
const digest = (value: unknown): string => createHash('sha256').update(canonical(value)).digest('hex');
const same = (a: unknown, b: unknown): boolean => isDeepStrictEqual(a, b);

function validatePolicy(policy: Policy, label: string): void {
  if (!policy || typeof policy.id !== 'string' || !policy.id || !Number.isSafeInteger(policy.version) || policy.version < 0
    || policy.type !== 'scheduler' || !policy.params || !policy.origin || !Number.isSafeInteger(policy.generation)
    || !Number.isSafeInteger(policy.createdAt) || policy.createdAt < 0) throw new Error(`file promotion invalid ${label} policy`);
}

function validateTrajectory(trajectory: FileTrajectoryExport, tenantId: string, policyVersion: string, label: string): void {
  if (!trajectory || trajectory.version !== 'file-trajectory-export.v1' || trajectory.cursorSource !== 'record-ordinal'
    || trajectory.tenantId !== tenantId || !Array.isArray(trajectory.events) || trajectory.events.length === 0
    || !trajectory.operations || trajectory.operations.version !== 1 || !HASH.test(trajectory.head)) throw new Error(`file promotion invalid ${label} trajectory`);
  const ids = new Set<string>();
  const receiptIds = new Set<string>();
  const eventIds = new Set<string>();
  const taskIds = new Set<string>();
  const operationIds = new Set<string>();
  const attemptIds = new Set<string>();
  if (!Array.isArray(trajectory.operations.records)) throw new Error(`file promotion invalid ${label} operation ledger`);
  const operations = new Map<string, FileTrajectoryExport['operations']['records'][number]>();
  for (const operation of trajectory.operations.records) {
    if (!operation || typeof operation.id !== 'string' || !operation.id || operations.has(operation.id)) {
      throw new Error(`file promotion ${label} duplicate operation identity`);
    }
    if (!Array.isArray(operation.attempts)) throw new Error(`file promotion ${label} invalid attempts`);
    for (const attempt of operation.attempts) {
      if (typeof attempt?.id !== 'string' || !attempt.id || attemptIds.has(attempt.id))
        throw new Error(`file promotion ${label} duplicate attempt identity`);
      attemptIds.add(attempt.id);
    }
    operations.set(operation.id, operation);
  }
  let previous = '0'.repeat(64);
  for (const [index, event] of trajectory.events.entries()) {
    if (!event || event.version !== 'file-trajectory-event.v1' || event.stage !== 'settlement' || event.sequence !== index + 1
      || event.previousHash !== previous || event.tenantId !== tenantId || event.policyVersion !== policyVersion
      || !event.receipt || event.receipt.id !== event.decisionId || event.receipt.policyVersion !== policyVersion
      || typeof event.eventId !== 'string' || !event.eventId || eventIds.has(event.eventId)
      || typeof event.taskId !== 'string' || !event.taskId || typeof event.decisionId !== 'string' || !event.decisionId
      || typeof event.operationId !== 'string' || !event.operationId || !Array.isArray(event.attemptIds)
      || new Set(event.attemptIds).size !== event.attemptIds.length
      || ids.has(event.decisionId) || taskIds.has(event.taskId) || operationIds.has(event.operationId) || !HASH.test(event.hash)) throw new Error(`file promotion ${label} policy version or event identity mismatch`);
    const receipts = [event.receipt, event.originalReceipt, event.queryReceipt]
      .filter((receipt): receipt is NonNullable<typeof receipt> => receipt !== undefined);
    for (const receipt of receipts) {
      if (typeof receipt.id !== 'string' || !receipt.id || receiptIds.has(receipt.id)
        || typeof receipt.policyVersion !== 'string' || !receipt.policyVersion) {
        throw new Error(`file promotion ${label} receipt identity mismatch`);
      }
      receiptIds.add(receipt.id);
    }
    const operation = operations.get(event.operationId);
    if (!operation || !Array.isArray(operation.attempts)
      || !same(operation.attempts.map(attempt => attempt.id), event.attemptIds)
      || operation.attempts.some(attempt => typeof attempt.id !== 'string' || !attempt.id)) {
      throw new Error(`file promotion ${label} operation or attempt identity mismatch`);
    }
    const queryOperationId = event.evidence?.queryOperationId;
    if (queryOperationId !== undefined) {
      const query = operations.get(queryOperationId);
      if (!query || queryOperationId === event.operationId || operationIds.has(queryOperationId)
        || !Array.isArray(event.evidence.queryAttemptIds)
        || !same(query.attempts.map(attempt => attempt.id), event.evidence.queryAttemptIds)) {
        throw new Error(`file promotion ${label} query operation or attempt identity mismatch`);
      }
      operationIds.add(queryOperationId);
    }
    ids.add(event.decisionId);
    eventIds.add(event.eventId);
    taskIds.add(event.taskId); operationIds.add(event.operationId);
    const { hash: _hash, ...body } = event;
    if (digest(body) !== event.hash) throw new Error(`file promotion ${label} event hash mismatch`);
    previous = event.hash;
  }
  if (trajectory.head !== previous) throw new Error(`file promotion ${label} trajectory head mismatch`);
}

function validateScore(score: FilePolicyTrajectoryScore, trajectory: FileTrajectoryExport, policyVersion: string, designDigest: string, label: string, minimumSamples: number, minimumEss: number): void {
  const eventIds = new Set(trajectory.events.map(event => event.decisionId));
  const verifiedGoalCount = trajectory.events.filter(event => event.outcome === 'goal-verified').length;
  const unknownCount = trajectory.events.filter(event => event.outcome === 'outcome-unknown' || event.outcome === 'result-missing').length;
  if (!score || score.identifiable !== true || score.effectIdentifiable !== true || score.designDigest !== designDigest || !HASH.test(score.designDigest)
    || typeof score.reason !== 'undefined' && typeof score.reason !== 'string'
    || score.policyVersion !== policyVersion || !Number.isSafeInteger(score.samples) || score.samples !== trajectory.events.length
    || !Array.isArray(score.decisionIds) || !same(score.decisionIds, trajectory.events.map(event => event.decisionId))
    || new Set(score.decisionIds).size !== score.decisionIds.length
    || score.decisionIds.some(id => typeof id !== 'string' || !eventIds.has(id))
    || score.samples < minimumSamples || !finite(score.effectiveSampleSize) || score.effectiveSampleSize < minimumEss || score.effectiveSampleSize > score.samples
    || !score.window || !Number.isSafeInteger(score.window.start) || score.window.start < 0 || !Number.isSafeInteger(score.window.end) || score.window.end < score.window.start
    || !Number.isSafeInteger(score.verifiedGoalCount) || score.verifiedGoalCount !== verifiedGoalCount
    || !Number.isSafeInteger(score.unknownCount) || score.unknownCount !== unknownCount || score.unknownCount !== 0
    || !score.costs || score.costs.known !== true || score.costs.unit !== 'work-credit' || !finite(score.costs.total) || score.costs.total < 0
    || !score.returnBounds || score.returnBounds.unit !== 'work-credit'
    || !finite(score.returnBounds.estimate) || !finite(score.returnBounds.lower) || !finite(score.returnBounds.upper)
    || score.returnBounds.lower > score.returnBounds.estimate || score.returnBounds.estimate > score.returnBounds.upper) {
    throw new Error(`file promotion ${label} score is unidentifiable or outside support`);
  }
}

function unavailable(candidate: Policy, baseline: Policy, reason: string, evidenceDigest: string): GoalEvidenceVerdict {
  return {
    evidenceId: `file-trajectory-${evidenceDigest.slice(0, 24)}`, phase: 'promotion', status: 'unidentifiable',
    candidateFingerprint: goalPolicyFingerprint(candidate), baselineFingerprint: goalPolicyFingerprint(baseline),
    metric: FILE_TRAJECTORY_PROMOTION_METRIC, scope: 'fixed-task-suite', evidenceDigest, reason: reason.slice(0, 4000),
    window: { start: 0, end: 0 }, decisionIds: [], budgetVerified: false,
  };
}

/**
 * A durable evidence boundary for a file-domain promotion candidate. It never
 * changes a PolicyEvolver or a FileChangeDomain by itself. A host may pass this
 * provider explicitly to PolicyEvolver after checking the returned verdict.
 */
export class FilePolicyPromotionEnvelope implements GoalEvidenceProvider {
  readonly metric = FILE_TRAJECTORY_PROMOTION_METRIC;
  private readonly candidatePolicy: Policy;
  private readonly baselinePolicy: Policy;
  private readonly candidateTrajectory: FileTrajectoryExport;
  private readonly baselineTrajectory: FileTrajectoryExport;
  private readonly independentScorer: FilePolicyTrajectoryScorer;
  private readonly minimumNetGain: number;
  private readonly minimumSamples: number;
  private readonly minimumEffectiveSampleSize: number;
  private readonly now: () => number;
  private status: FilePolicyPromotionEnvelopeSnapshot['status'] = 'pending';
  private busy = false;
  private readonly authority?: FilePromotionAuthority;
  private verdict?: GoalEvidenceVerdict;
  private rollbackState?: FilePolicyPromotionEnvelopeSnapshot['rollback'];
  private readonly evidenceDigest: string;
  private readonly tenantId: string;
  private readonly candidateVersion: string;
  private readonly baselineVersion: string;
  private readonly designDigest: string;
  constructor(private readonly options: FilePolicyPromotionEnvelopeOptions) {
    this.tenantId = text(options.tenantId, 'tenantId');
    validatePolicy(options.candidatePolicy, 'candidate'); validatePolicy(options.baselinePolicy, 'baseline');
    if (options.candidatePolicy.id === options.baselinePolicy.id) throw new Error('file promotion candidate and baseline must differ');
    this.candidateVersion = text(options.candidateVersion, 'candidateVersion'); this.baselineVersion = text(options.baselineVersion, 'baselineVersion');
    if (this.candidateVersion === this.baselineVersion) throw new Error('file promotion policy versions must differ');
    this.designDigest = text(options.designDigest, 'designDigest', 64);
    if (!HASH.test(this.designDigest)) throw new Error('file promotion invalid designDigest');
    validateTrajectory(options.candidateTrajectory, this.tenantId, this.candidateVersion, 'candidate');
    validateTrajectory(options.baselineTrajectory, this.tenantId, this.baselineVersion, 'baseline');
    const candidateTasks = options.candidateTrajectory.events.map(event => event.taskId);
    const baselineTasks = options.baselineTrajectory.events.map(event => event.taskId);
    if (!same(candidateTasks, baselineTasks)) throw new Error('file promotion candidate and baseline must share the same ordered task suite');
    this.candidatePolicy = clone(options.candidatePolicy); this.baselinePolicy = clone(options.baselinePolicy);
    this.candidateTrajectory = clone(options.candidateTrajectory); this.baselineTrajectory = clone(options.baselineTrajectory);
    if (typeof options.independentScorer !== 'function') throw new Error('file promotion requires an independent scorer');
    this.independentScorer = options.independentScorer;
    this.minimumNetGain = options.minimumNetGain ?? 0;
    this.minimumSamples = options.minimumSamples ?? 2;
    this.minimumEffectiveSampleSize = options.minimumEffectiveSampleSize ?? this.minimumSamples;
    if (!finite(this.minimumNetGain) || this.minimumNetGain < 0 || !Number.isSafeInteger(this.minimumSamples) || this.minimumSamples < 1
      || !finite(this.minimumEffectiveSampleSize) || this.minimumEffectiveSampleSize < 1) throw new Error('file promotion invalid thresholds');
    this.now = options.now ?? (() => Date.now());
    this.evidenceDigest = digest({ tenantId: this.tenantId, candidateVersion: this.candidateVersion, baselineVersion: this.baselineVersion,
      designDigest: this.designDigest, candidate: this.candidateTrajectory, baseline: this.baselineTrajectory });
    if (options.authority !== undefined) {
      if (options.persist !== undefined) throw new Error('file promotion requires a single persistence owner');
      this.authority = new FilePromotionAuthority(options.authority.db, this.snapshot(), options.authority.mode, canonical);
      this.restore(this.authority.checkpoint());
    }
  }
  get evidenceIdentity(): { tenantId: string; candidateVersion: string; baselineVersion: string; digest: string } {
    return { tenantId: this.tenantId, candidateVersion: this.candidateVersion, baselineVersion: this.baselineVersion, digest: this.evidenceDigest };
  }
  evaluate(candidate: Policy, baseline: Policy, phase: GoalEvidenceVerdict['phase']): GoalEvidenceVerdict {
    return this.exclusive(() => {
      this.authority?.requireCurrent(this.snapshot());
      const result = this.score(candidate, baseline, phase);
      if (this.status !== 'rolled-back') this.commit(result);
      return clone(result);
    });
  }
  // Validation and recovery must never publish a new settlement.
  private score(candidate: Policy, baseline: Policy, phase: GoalEvidenceVerdict['phase']): GoalEvidenceVerdict {
    if (phase !== 'promotion') throw new Error('file promotion envelope only supports promotion');
    // Deployment timestamps and immutable lineage metadata may be assigned by
    // PolicyEvolver after this envelope is constructed. The policy fingerprint
    // intentionally binds the executable definition while allowing that host
    // lifecycle metadata to change.
    if (goalPolicyFingerprint(candidate) !== goalPolicyFingerprint(this.candidatePolicy)
      || goalPolicyFingerprint(baseline) !== goalPolicyFingerprint(this.baselinePolicy)) throw new Error('file promotion policy identity mismatch');
    if (this.status === 'rolled-back') return unavailable(candidate, baseline, 'file promotion evidence rolled back', this.evidenceDigest);
    const candidateFingerprint = goalPolicyFingerprint(candidate), baselineFingerprint = goalPolicyFingerprint(baseline);
    let cs: FilePolicyTrajectoryScore, bs: FilePolicyTrajectoryScore;
    try {
      cs = this.independentScorer(clone(this.candidateTrajectory)); bs = this.independentScorer(clone(this.baselineTrajectory));
      validateScore(cs, this.candidateTrajectory, this.candidateVersion, this.designDigest, 'candidate', this.minimumSamples, this.minimumEffectiveSampleSize);
      validateScore(bs, this.baselineTrajectory, this.baselineVersion, this.designDigest, 'baseline', this.minimumSamples, this.minimumEffectiveSampleSize);
    } catch (error) {
      return unavailable(candidate, baseline, (error instanceof Error ? error.message : String(error)) || 'independent scoring failed', this.evidenceDigest);
    }
    const start = Math.max(cs.window.start, bs.window.start), end = Math.min(cs.window.end, bs.window.end);
    const lowerCandidate = cs.returnBounds.lower, upperBaseline = bs.returnBounds.upper, lowerDifference = lowerCandidate - upperBaseline;
    const upperCandidate = cs.returnBounds.upper, lowerBaseline = bs.returnBounds.lower, upperDifference = upperCandidate - lowerBaseline;
    const ids = [...cs.decisionIds, ...bs.decisionIds];
    if (end < start || cs.costs.unit !== bs.costs.unit || cs.designDigest !== bs.designDigest) {
      return unavailable(candidate, baseline, 'candidate and baseline windows or cost units do not match', this.evidenceDigest);
    }
    const status = lowerDifference > this.minimumNetGain ? 'accepted' : 'rejected';
    const result: GoalEvidenceVerdict = {
      evidenceId: `file-trajectory-${this.evidenceDigest.slice(0, 24)}`, phase, status,
      candidateFingerprint, baselineFingerprint, metric: FILE_TRAJECTORY_PROMOTION_METRIC, scope: 'fixed-task-suite',
      evidenceDigest: this.evidenceDigest,
      reason: `independent trajectory scorer; candidate lower return ${lowerCandidate} minus baseline upper return ${upperBaseline}; bounds [${lowerDifference}, ${upperDifference}]`,
      window: { start, end }, decisionIds: ids, budgetVerified: true,
      comparison: { candidate: lowerCandidate, baseline: upperBaseline, difference: lowerDifference, minimum: this.minimumNetGain },
    };
    validateGoalEvidence(result, candidate, baseline, this.metric);
    return result;
  }
  revalidate(verdict: GoalEvidenceVerdict, candidate: Policy, baseline: Policy): boolean {
    if (this.status === 'rolled-back') return false;
    try {
      return this.exclusive(() => {
        if (this.authority && !same(verdict, this.verdict)) return false;
        if (!same(this.score(candidate, baseline, verdict.phase), verdict)) return false;
        this.authority?.requireCurrent(this.snapshot());
        return true;
      });
    } catch { return false; }
  }
  rollback(reason: string): FilePolicyPromotionEnvelopeSnapshot {
    return this.exclusive(() => {
      const safe = text(reason, 'rollback reason', 2048);
      this.authority?.requireCurrent(this.snapshot());
      if (this.status === 'rolled-back') return this.snapshot();
      const at = integer(this.now(), 'rollback timestamp');
      this.commit(undefined, { at, toPolicyVersion: this.baselineVersion, reason: safe });
      return this.snapshot();
    });
  }
  snapshot(): FilePolicyPromotionEnvelopeSnapshot {
    return { version: 1, tenantId: this.tenantId, candidatePolicyFingerprint: goalPolicyFingerprint(this.candidatePolicy), baselinePolicyFingerprint: goalPolicyFingerprint(this.baselinePolicy),
      candidateVersion: this.candidateVersion, baselineVersion: this.baselineVersion, designDigest: this.designDigest, evidenceDigest: this.evidenceDigest, status: this.status,
      ...(this.verdict ? { verdict: clone(this.verdict) } : {}), ...(this.rollbackState ? { rollback: clone(this.rollbackState) } : {}) };
  }
  restore(snapshot: FilePolicyPromotionEnvelopeSnapshot): void {
    this.exclusive(() => this.restoreChecked(clone(snapshot)));
  }
  private restoreChecked(snapshot: FilePolicyPromotionEnvelopeSnapshot): void {
    if (!snapshot || snapshot.version !== 1 || snapshot.tenantId !== this.tenantId || snapshot.evidenceDigest !== this.evidenceDigest
      || snapshot.candidateVersion !== this.candidateVersion || snapshot.baselineVersion !== this.baselineVersion
      || snapshot.designDigest !== this.designDigest
      || snapshot.candidatePolicyFingerprint !== goalPolicyFingerprint(this.candidatePolicy) || snapshot.baselinePolicyFingerprint !== goalPolicyFingerprint(this.baselinePolicy)
      || !['pending', 'accepted', 'rejected', 'unidentifiable', 'rolled-back'].includes(snapshot.status)) throw new Error('file promotion snapshot identity mismatch');
    if (snapshot.verdict) {
      validateGoalEvidence(snapshot.verdict, this.candidatePolicy, this.baselinePolicy, this.metric);
      if (snapshot.verdict.evidenceDigest !== this.evidenceDigest || snapshot.verdict.phase !== 'promotion') throw new Error('file promotion snapshot verdict mismatch');
    }
    if (['accepted', 'rejected', 'unidentifiable'].includes(snapshot.status)
      && (!snapshot.verdict || snapshot.verdict.status !== snapshot.status)) throw new Error('file promotion snapshot status/verdict mismatch');
    if (snapshot.status === 'pending' && (snapshot.verdict || snapshot.rollback)) throw new Error('file promotion pending snapshot contains settlement');
    if (snapshot.rollback && (!Number.isSafeInteger(snapshot.rollback.at) || snapshot.rollback.at < 0
      || snapshot.rollback.toPolicyVersion !== this.baselineVersion || typeof snapshot.rollback.reason !== 'string'
      || snapshot.rollback.reason.length === 0 || snapshot.rollback.reason.length > 2048)) throw new Error('file promotion invalid rollback record');
    if (snapshot.status !== 'rolled-back' && snapshot.rollback) throw new Error('file promotion rollback attached to active settlement');
    if (snapshot.status === 'rolled-back' && (!snapshot.rollback || snapshot.rollback.toPolicyVersion !== this.baselineVersion || snapshot.verdict)) throw new Error('file promotion rollback mismatch');
    if (this.status === 'rolled-back' && !same(snapshot, this.snapshot()))
      throw new Error('file promotion rollback is terminal for this evidence');
    if ((snapshot.status === 'accepted' || snapshot.status === 'rejected')
      && !same(snapshot.verdict, this.score(this.candidatePolicy, this.baselinePolicy, 'promotion')))
      throw new Error('file promotion snapshot contradicts independent scoring or current thresholds');
    this.authority?.requireCurrent(snapshot);
    this.status = snapshot.status;
    this.verdict = snapshot.verdict;
    this.rollbackState = snapshot.rollback;
  }
  private exclusive<T>(work: () => T): T {
    if (this.busy) throw new Error('file promotion operation already in progress');
    this.busy = true;
    try { return work(); } finally { this.busy = false; }
  }
  private commit(...change: [GoalEvidenceVerdict] | [undefined, NonNullable<FilePolicyPromotionEnvelopeSnapshot['rollback']>]): void {
    const [verdict, rollback] = change;
    const previous = this.snapshot();
    this.verdict = verdict && clone(verdict);
    this.status = verdict?.status ?? 'rolled-back';
    this.rollbackState = rollback;
    try {
      if (this.authority) return this.authority.commit(this.snapshot());
      const result: unknown = this.options.persist?.(this.snapshot());
      if (result && typeof result === 'object' && 'then' in result) {
        void Promise.resolve(result).catch(() => undefined);
        throw new Error('file promotion persistence must complete synchronously');
      }
    } catch (error) {
      // Restore only our own pre-write state. Public restore independently
      // re-scores verdicts and cannot undo a committed rollback.
      this.status = previous.status;
      this.verdict = previous.verdict;
      this.rollbackState = previous.rollback;
      throw error;
    }
  }
}





