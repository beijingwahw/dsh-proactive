import { createHash } from 'node:crypto';
import { OperationLedger, OperationBlockedError, operationId, operationBinding, type OperationIdentity, type OperationRecord, type OperationLedgerSnapshot, type OperationAttemptIdFactory } from './runtime/operation-ledger.js';

/** JSON-only values keep persisted intentions declarative and non-executable. */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export interface EvidenceClaim {
  kind: string;
  value: JsonValue;
}

export interface Observation {
  id: string;
  source: string;
  type: string;
  tenantId?: string;
  payload: JsonObject;
  receivedAt: number;
  evidence?: EvidenceClaim[];
  /** Optional caller-supplied integrity hint; it must match the content digest. */
  digest?: string;
}

export interface ObservationReference {
  source: string;
  observationId: string;
  receivedAt: number;
  digest?: string;
}

export interface ObservationWindow {
  notBefore?: number;
  notAfter?: number;
}

interface ConditionBase {
  /** Latest assessment time at which this condition may activate. */
  deadline?: number;
  /** Number of distinct recorded observations required; values above one observe first. */
  minSupport?: number;
  /** An observe-only condition can collect support but never issues by itself. */
  onMatch?: 'issue' | 'observe';
}

export interface ObservationCondition extends ConditionBase {
  kind: 'observation';
  source: string;
  type: string;
  tenantId?: string;
  payloadEquals?: JsonObject;
  receivedAt?: ObservationWindow;
}

export interface EvidenceCondition extends ConditionBase {
  kind: 'evidence';
  evidenceKind: string;
  valueEquals: JsonValue;
  /** Every reference must itself contain the named evidence claim. */
  support: ObservationReference[];
}

export interface AllCondition extends ConditionBase {
  kind: 'all';
  conditions: ActivationCondition[];
}

export type ActivationCondition = ObservationCondition | EvidenceCondition | AllCondition;
export type IntentionOccurrence = 'ONCE' | 'RECURRING';
export type IntentionStatus = 'pending' | 'issued' | 'satisfied' | 'cancelled' | 'expired';

export type IntentionAutomation = 'manual' | 'auto';

export interface ActionMetadata {
  kind: string;
  /** Producer-assigned business identity; tenant is inherited from the intention. */
  operation?: { instanceId: string; occurrence?: string };
  /** Defaults to manual; auto is required for any future automatic execution path. */
  automation?: IntentionAutomation;
  target?: string;
  channel?: string;
  parameters?: JsonObject;
  metadata?: JsonObject;
}

export interface IntentionProposal {
  objective: string;
  action: ActionMetadata;
  condition: ActivationCondition;
  occurrence: IntentionOccurrence;
  /** The current observation that forms the intention; it cannot activate or resolve it. */
  observation: Observation;
  tenantId?: string;
  expiresAt?: number;
  /** Additional already-recorded references retained as formation evidence. */
  supportingEvidence?: ObservationReference[];
}

export interface IntentionRevision {
  expectedRevision: number;
  action?: ActionMetadata;
  condition?: ActivationCondition;
  expiresAt?: number | null;
  reason?: string;
}

export type IntentionAuditKind = 'formed' | 'revised' | 'issued' | 'cancelled' | 'satisfied' | 'expired';

export interface IntentionAuditEntry {
  kind: IntentionAuditKind;
  at: number;
  observation: ObservationReference;
  receiptId?: string;
  reason?: string;
}

export interface Intention {
  id: string;
  objective: string;
  action: ActionMetadata;
  condition: ActivationCondition;
  occurrence: IntentionOccurrence;
  evidenceRefs: ObservationReference[];
  formation: ObservationReference;
  createdAt: number;
  updatedAt: number;
  tenantId?: string;
  status: IntentionStatus;
  lastIssuedAt?: number;
  issuedObservationIds: string[];
  issuanceReceiptId?: string;
  expiresAt?: number;
  /** Increases only on actual issuance. */
  generation: number;
  /** Increases on each committed issuance, revision, or terminal transition. */
  revision: number;
  audit: IntentionAuditEntry[];
}

export interface Proposal {
  token: string;
  intentionId: string;
  objective: string;
  action: ActionMetadata;
  occurrence: IntentionOccurrence;
  tenantId?: string;
  observation: Observation;
  observationIdentity: string;
  generation: number;
  revision: number;
  createdAt: number;
  expiresAt: number;
}

export type IssuanceResult = { issued: true; receiptId: string } | { issued: false; receiptId?: string };
export type ProspectiveIssuer = (proposal: Proposal) => IssuanceResult | Promise<IssuanceResult>;

interface WaitAssessment {
  kind: 'wait';
  intentionId?: string;
  reason: string;
  evidence?: ObservationReference;
}

interface ObserveAssessment {
  kind: 'observe';
  intentionId: string;
  reason: string;
  evidence: ObservationReference;
  matchedObservationIds: string[];
}

interface ActAssessment {
  kind: 'act';
  intentionId: string;
  reason: string;
  evidence: ObservationReference;
  matchedObservationIds: string[];
  proposal: Proposal;
}

export type Assessment = WaitAssessment | ObserveAssessment | ActAssessment;
/** Read-only assessment: matching actions are reported without reserving an issuance proposal. */
export type ObservationAssessment = WaitAssessment | ObserveAssessment | Omit<ActAssessment, 'proposal'>;

export interface IssuedEnactResult {
  kind: 'issued';
  intention: Intention;
  receiptId: string;
  proposal: Proposal;
}

export type EnactResult =
  | IssuedEnactResult
  | { kind: 'not-issued'; reason: string; assessments: Assessment[] };

export interface EnactAllResult {
  kind: 'issued' | 'partial' | 'not-issued';
  issued: IssuedEnactResult[];
  notIssued: Array<{ intentionId: string; reason: string }>;
  assessments: Assessment[];
  remainingActCount: number;
}

export interface IntentionFilter {
  status?: IntentionStatus;
  tenantId?: string;
  occurrence?: IntentionOccurrence;
  objectiveContains?: string;
}

export interface ProspectiveMemoryStats {
  intentions: number;
  pending: number;
  issued: number;
  satisfied: number;
  cancelled: number;
  expired: number;
  terminal: number;
  evidence: number;
  protectedEvidence: number;
  liveProposals: number;
  totalIssued: number;
  intentionCounter: number;
  reservationCounter: number;
  evidenceCounter: number;
}

export interface ProspectiveMemoryConfig {
  /** Trusted host supplies the same ledger to the ordinary invocation gateway. */
  operationLedger?: OperationLedger;
  /** Optional deterministic attempt identity source for replay and simulation. */
  attemptIdFactory?: OperationAttemptIdFactory;
  /** Trusted host hook: synchronously persist serialize() before/after execution facts change. */
  onExecutionStateChange?: () => void;
  /** Hard cap on retained observation bodies. Pending references are never evicted. */
  maxEvidence?: number;
  /** Hard cap on terminal intention records. Pending intentions are never evicted. */
  maxTerminalIntentions?: number;
  /** Lifetime of an uncommitted proposal, measured by the injected clock. */
  proposalTtlMs?: number;
  /** Maximum JSON bytes in an observation payload, action, condition, or evidence value. */
  maxJsonBytes?: number;
  /** Hard cap on intentions issued for one observation by enactAll(). */
  maxEnactmentsPerObservation?: number;
  now?: () => number;
}

interface StoredObservation {
  sequence: number;
  observation: Observation;
}

interface Reservation {
  proposal: Proposal;
  executing?: boolean;
}

interface Snapshot {
  version: 2;
  intentionCounter: number;
  reservationCounter: number;
  evidenceCounter: number;
  intentions: Intention[];
  observations: StoredObservation[];
  operations: OperationLedgerSnapshot;
}

export class ProspectiveMemoryError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ProspectiveMemoryError';
  }
}

const VERSION = 2;
const DIGEST = /^[a-f0-9]{64}$/;
const INTENTION_ID = /^pmi_([0-9a-z]+)_([a-f0-9]{64})$/;
const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const STATUSES: readonly IntentionStatus[] = ['pending', 'issued', 'satisfied', 'cancelled', 'expired'];

/**
 * Cue-conditioned future intentions with a strict formation/activation/resolution boundary.
 * All reads and issuer arguments are defensive copies. No caller code is persisted or evaluated.
 */
export class ProspectiveMemory {
  private readonly maxEvidence: number;
  private readonly maxTerminalIntentions: number;
  private readonly proposalTtlMs: number;
  private readonly maxJsonBytes: number;
  private readonly maxEnactmentsPerObservation: number;
  private readonly clock: () => number;
  private intentions = new Map<string, Intention>();
  private observations = new Map<string, StoredObservation>();
  private observationIds = new Map<string, string>();
  private reservations = new Map<string, Reservation>();
  private intentionCounter = 0;
  private reservationCounter = 0;
  private evidenceCounter = 0;
  private operations: OperationLedger;
  private readonly onExecutionStateChange?: () => void;
  private readonly attemptIdFactory?: OperationAttemptIdFactory;
  private readonly sharedOperations: boolean;

  constructor(config: ProspectiveMemoryConfig = {}) {
    this.onExecutionStateChange = config.onExecutionStateChange;
    this.attemptIdFactory = config.attemptIdFactory;
    this.sharedOperations = config.operationLedger !== undefined;
    this.operations = config.operationLedger ?? new OperationLedger({ now: () => this.now(), persist: () => this.onExecutionStateChange?.(), attemptIdFactory: config.attemptIdFactory });
    this.maxEvidence = positiveInteger(config.maxEvidence ?? 1_000, 'maxEvidence');
    this.maxTerminalIntentions = positiveInteger(config.maxTerminalIntentions ?? 256, 'maxTerminalIntentions');
    this.proposalTtlMs = positiveInteger(config.proposalTtlMs ?? 30_000, 'proposalTtlMs');
    this.maxJsonBytes = positiveInteger(config.maxJsonBytes ?? 65_536, 'maxJsonBytes');
    this.maxEnactmentsPerObservation = positiveInteger(config.maxEnactmentsPerObservation ?? 16, 'maxEnactmentsPerObservation');
    if (this.maxEnactmentsPerObservation > 1_024) fail('invalid-config', 'maxEnactmentsPerObservation must not exceed 1024');
    if (config.now !== undefined && typeof config.now !== 'function') fail('invalid-clock', 'now must be a function');
    this.clock = config.now ?? Date.now;
  }

  /** Form an intention from a current recorded observation. Failure is atomic. */
  form(proposal: IntentionProposal): Intention {
    const input = objectValue(proposal, 'proposal', ['objective', 'action', 'condition', 'occurrence', 'observation'], [
      'tenantId',
      'expiresAt',
      'supportingEvidence',
    ]);
    const objective = text(input.objective, 'objective', 4_096);
    const action = parseAction(input.action, this.maxJsonBytes);
    const occurrence = enumValue(input.occurrence, 'occurrence', ['ONCE', 'RECURRING']) as IntentionOccurrence;
    const tenantId = optionalText(input.tenantId, 'tenantId');
    const now = this.now();
    const expiresAt = optionalTimestamp(input.expiresAt, 'expiresAt');
    if (expiresAt !== undefined && expiresAt <= now) fail('invalid-expiry', 'expiresAt must be after formation');
    const observation = normalizeObservation(input.observation, this.maxJsonBytes);
    if (tenantId !== observation.tenantId) fail('tenant-mismatch', 'formation observation tenant must match intention tenant');
    const parsedCondition = parseCondition(input.condition, this.maxEvidence, this.maxJsonBytes, now);
    this.validateConditionReferences(parsedCondition, observation);
    const condition = this.canonicalizeConditionReferences(parsedCondition, observation);
    assertConditionSatisfiable(condition);
    assertConditionTenant(condition, tenantId);

    const formation = referenceOf(observation);
    const extraRefs = input.supportingEvidence === undefined ? [] : parseReferences(input.supportingEvidence, this.maxEvidence);
    const evidenceRefs = [formation];
    for (const ref of extraRefs) {
      const known = this.matchesCurrentReference(ref, observation) ? formation : this.resolveKnownReference(ref);
      if (!evidenceRefs.some((entry) => sameReference(entry, known))) evidenceRefs.push(known);
    }
    if (evidenceRefs.length > this.maxEvidence) fail('evidence-capacity', 'formation references exceed the evidence bound');

    let counter = this.intentionCounter;
    if (!Number.isSafeInteger(counter) || counter < 0) fail('counter-exhausted', 'intention counter exhausted');
    let id = intentionId(counter, formation.digest!, objective);
    while (this.intentions.has(id)) {
      counter += 1;
      if (!Number.isSafeInteger(counter)) fail('counter-exhausted', 'intention counter exhausted');
      id = intentionId(counter, formation.digest!, objective);
    }

    // Capacity is checked before committing the new intention or advancing its counter.
    const protectedForFormation = [
      ...conditionReferences(condition).flatMap((ref) => ref.digest === undefined ? [] : [ref.digest]),
      ...extraRefs.flatMap((ref) => ref.digest === undefined ? [] : [ref.digest]),
      observation.digest!,
    ];
    this.registerObservation(observation, protectedForFormation);
    const intention: Intention = {
      id,
      objective,
      action,
      condition,
      occurrence,
      evidenceRefs,
      formation,
      createdAt: now,
      updatedAt: now,
      ...(tenantId === undefined ? {} : { tenantId }),
      status: 'pending',
      issuedObservationIds: [],
      generation: 0,
      revision: 0,
      audit: [{ kind: 'formed', at: now, observation: clone(formation) }],
      ...(expiresAt === undefined ? {} : { expiresAt }),
    };
    this.intentionCounter = counter + 1;
    this.intentions.set(id, intention);
    return clone(intention);
  }

  /** Assess pending intentions, optionally restricted to one tenant before any proposal is reserved. */
  assess(observation: Observation, tenantId?: string): Assessment[] {
    const scopedTenant = tenantId === undefined ? undefined : optionalText(tenantId, 'tenantId');
    return this.assessInternal(observation, this.now(), scopedTenant);
  }

  /** Record and evaluate an observation without reserving proposals or authorizing actions. */
  observe(observation: Observation, tenantId?: string): ObservationAssessment[] {
    const scopedTenant = tenantId === undefined ? undefined : optionalText(tenantId, 'tenantId');
    return this.assessInternal(observation, this.now(), scopedTenant, false);
  }

  /** Reserve one matching intention, invoke it once, then commit a valid receipt. */
  async enact(observation: Observation, issuer: ProspectiveIssuer, tenantId?: string): Promise<EnactResult> {
    if (typeof issuer !== 'function') fail('invalid-issuer', 'issuer must be a function');
    const scopedTenant = tenantId === undefined ? undefined : optionalText(tenantId, 'tenantId');
    const assessments = this.assessInternal(observation, this.now(), scopedTenant);
    const act = assessments
      .filter((entry): entry is ActAssessment => entry.kind === 'act')
      .sort((left, right) => this.compareActPriority(left, right))[0];
    if (!act) {
      return { kind: 'not-issued', reason: assessments[0]?.reason ?? 'no-match', assessments: clone(assessments) };
    }
    return this.issueAct(act, assessments, issuer);
  }

  /** Issue every matching intention up to the configured per-observation bound. */
  async enactAll(observation: Observation, issuer: ProspectiveIssuer, tenantId?: string): Promise<EnactAllResult> {
    if (typeof issuer !== 'function') fail('invalid-issuer', 'issuer must be a function');
    const scopedTenant = tenantId === undefined ? undefined : optionalText(tenantId, 'tenantId');
    const assessments = this.assessInternal(observation, this.now(), scopedTenant);
    const acts = assessments
      .filter((entry): entry is ActAssessment => entry.kind === 'act')
      .sort((left, right) => this.compareActPriority(left, right));
    if (acts.length === 0) {
      return { kind: 'not-issued', issued: [], notIssued: [], assessments: clone(assessments), remainingActCount: 0 };
    }
    const selected = acts.slice(0, this.maxEnactmentsPerObservation);
    const issued: IssuedEnactResult[] = [];
    const notIssued: Array<{ intentionId: string; reason: string }> = [];
    const processed = new Set<string>();
    try {
      for (const act of selected) {
        processed.add(act.proposal.token);
        const result = await this.issueAct(act, assessments, issuer);
        if (result.kind === 'issued') issued.push(result);
        else notIssued.push({ intentionId: act.intentionId, reason: result.reason });
      }
    } finally {
      for (const act of acts) {
        if (!processed.has(act.proposal.token)) this.reservations.delete(act.proposal.token);
      }
    }
    const remainingActCount = acts.length - selected.length;
    const kind = issued.length === 0 ? 'not-issued' : notIssued.length > 0 || remainingActCount > 0 ? 'partial' : 'issued';
    return { kind, issued, notIssued, assessments: clone(assessments), remainingActCount };
  }

  /** Issue only the named matching intentions, up to the configured per-observation bound. */
  async enactSelected(observation: Observation, intentionIds: readonly string[], issuer: ProspectiveIssuer, tenantId?: string): Promise<EnactAllResult> {
    if (typeof issuer !== 'function') fail('invalid-issuer', 'issuer must be a function');
    if (!Array.isArray(intentionIds)) fail('invalid-intention-ids', 'intentionIds must be an array');
    const requested = new Set(intentionIds.map((id) => text(id, 'intentionIds entry', 512)));
    const scopedTenant = tenantId === undefined ? undefined : optionalText(tenantId, 'tenantId');
    const assessments = this.assessInternal(observation, this.now(), scopedTenant);
    const acts = assessments
      .filter((entry): entry is ActAssessment => entry.kind === 'act')
      .sort((left, right) => this.compareActPriority(left, right));
    const eligible = acts.filter((act) => requested.has(act.intentionId));
    const selected = eligible.slice(0, this.maxEnactmentsPerObservation);
    const selectedTokens = new Set(selected.map((act) => act.proposal.token));
    const issued: IssuedEnactResult[] = [];
    const notIssued: Array<{ intentionId: string; reason: string }> = [];
    try {
      for (const act of selected) {
        const result = await this.issueAct(act, assessments, issuer);
        if (result.kind === 'issued') issued.push(result);
        else notIssued.push({ intentionId: act.intentionId, reason: result.reason });
      }
    } finally {
      for (const act of acts) {
        if (!selectedTokens.has(act.proposal.token)) this.reservations.delete(act.proposal.token);
      }
    }
    const remainingActCount = eligible.length - selected.length;
    const kind = issued.length === 0 ? 'not-issued' : notIssued.length > 0 || remainingActCount > 0 ? 'partial' : 'issued';
    return { kind, issued, notIssued, assessments: clone(assessments), remainingActCount };
  }

  private compareActPriority(left: ActAssessment, right: ActAssessment): number {
    const leftIntention = this.intentions.get(left.intentionId);
    const rightIntention = this.intentions.get(right.intentionId);
    if (leftIntention === undefined || rightIntention === undefined) return compareText(left.intentionId, right.intentionId);
    const leftNeverIssued = leftIntention.lastIssuedAt === undefined;
    const rightNeverIssued = rightIntention.lastIssuedAt === undefined;
    if (leftNeverIssued !== rightNeverIssued) return leftNeverIssued ? -1 : 1;
    if (leftIntention.lastIssuedAt !== rightIntention.lastIssuedAt) {
      return leftIntention.lastIssuedAt! - rightIntention.lastIssuedAt!;
    }
    if (leftIntention.createdAt !== rightIntention.createdAt) return leftIntention.createdAt - rightIntention.createdAt;
    const leftCounter = Number.parseInt(INTENTION_ID.exec(left.intentionId)?.[1] ?? '', 36);
    const rightCounter = Number.parseInt(INTENTION_ID.exec(right.intentionId)?.[1] ?? '', 36);
    if (Number.isSafeInteger(leftCounter) && Number.isSafeInteger(rightCounter) && leftCounter !== rightCounter) {
      return leftCounter - rightCounter;
    }
    return compareText(left.intentionId, right.intentionId);
  }

  private async issueAct(act: ActAssessment, assessments: Assessment[], issuer: ProspectiveIssuer): Promise<EnactResult> {
    const reservation = this.reservations.get(act.proposal.token);
    if (!reservation) return { kind: 'not-issued', reason: 'reservation-lost', assessments: clone(assessments) };
    const proposal = reservation.proposal;
    const current = this.intentions.get(proposal.intentionId);
    if (!current || current.status !== 'pending' || current.revision !== proposal.revision || this.now() >= proposal.expiresAt) {
      this.reservations.delete(proposal.token);
      return { kind: 'not-issued', reason: 'proposal-no-longer-authorized', assessments: clone(assessments) };
    }
    let attempt: { operationId: string; attemptId: string };
    // Bind every executable business field. Routing/display metadata and the
    // producer identity stay outside the payload, while target/channel changes
    // must create an identity conflict instead of reusing an old effect key.
    try { attempt = this.operations.begin(this.operationIdentity(proposal), this.actionBinding(proposal)); }
    catch (error) {
      this.reservations.delete(proposal.token);
      return { kind: 'not-issued', reason: error instanceof OperationBlockedError ? error.message : errorCode(error), assessments: clone(assessments) };
    }
    reservation.executing = true;
    let result: IssuanceResult;
    try {
      const { kind, parameters, target, channel } = proposal.action;
      const delegated = target === undefined && channel === undefined ? undefined
        : { tool: kind, args: parameters ?? {}, target, channel };
      result = await this.operations.withAttempt(attempt, () => issuer(clone(reservation.proposal)), delegated);
    } catch (error) {
      const committed = error !== null && typeof error === 'object' && 'effectCommitted' in error && error.effectCommitted === true;
      const notStarted = !committed && error !== null && typeof error === 'object' && 'executionNotStarted' in error && error.executionNotStarted === true;
      try {
        this.operations.finish(attempt.operationId, attempt.attemptId, committed ? 'effect-confirmed' : notStarted ? 'not-executed' : 'outcome-unknown',
          committed ? 'issuer-reported-effect-committed' : notStarted ? 'trusted-issuer-rejected-before-execution' : 'issuer-threw-without-nonexecution-proof');
      } finally { this.reservations.delete(act.proposal.token); }
      return { kind: 'not-issued', reason: committed ? 'effect-confirmed-reconciliation-required' : notStarted ? 'issuer-denied' : 'outcome-unknown', assessments: clone(assessments) };
    }
    try {
      if (!isObject(result) || typeof result.issued !== 'boolean') {
        this.operations.finish(attempt.operationId, attempt.attemptId, 'outcome-unknown', 'issuer-invalid-result');
        return { kind: 'not-issued', reason: 'issuer-invalid', assessments: clone(assessments) };
      }
      if (result.issued !== true) {
        this.operations.finish(attempt.operationId, attempt.attemptId, 'not-executed', 'issuer-explicitly-denied-execution');
        return { kind: 'not-issued', reason: 'issuer-denied', assessments: clone(assessments) };
      }
      // Even a malformed receipt cannot turn acknowledged completion back into
      // non-execution. Receipt validation is a separate bookkeeping concern.
      this.operations.finish(attempt.operationId, attempt.attemptId, 'tool-completed', 'issuer-reported-completion',
        typeof result.receiptId === 'string' && result.receiptId.trim() && result.receiptId.length <= 1024 ? result.receiptId : undefined);
      if (typeof result.receiptId !== 'string' || !result.receiptId.trim()) {
        return { kind: 'not-issued', reason: 'issuer-receipt-missing', assessments: clone(assessments) };
      }
      // Record the completed execution BEFORE updating the intention projection.
      // A token deadline is an authorization boundary, not a deadline for facts.
      const receipt = text(result.receiptId, 'receiptId', 1_024);
      const intention = this.commitCompleted(reservation, receipt);
      return { kind: 'issued', intention, receiptId: receipt, proposal: clone(reservation.proposal) };
    } catch (error) {
      return { kind: 'not-issued', reason: errorCode(error), assessments: clone(assessments) };
    } finally {
      this.reservations.delete(act.proposal.token);
      this.applyPrune();
    }
  }

  /** Read-only execution facts are independent of cancellable intention state. */
  executionRecords(): OperationRecord[] { return this.operations.list(); }

  private operationIdentity(proposal: Pick<Proposal, 'intentionId' | 'tenantId' | 'occurrence' | 'observationIdentity' | 'action'>): OperationIdentity {
    return { ...(proposal.tenantId === undefined ? {} : { tenantId: proposal.tenantId }),
      instanceId: proposal.action.operation?.instanceId ?? proposal.intentionId,
      occurrence: proposal.action.operation?.occurrence ?? (proposal.occurrence === 'ONCE' ? 'once' : proposal.observationIdentity) };
  }

  private actionBinding(proposal: Pick<Proposal, 'action'>): string {
    if (proposal.action.target === undefined && proposal.action.channel === undefined)
      return operationBinding(proposal.action.kind, proposal.action.parameters ?? {});
    return operationBinding('prospective-action', {
      kind: proposal.action.kind,
      ...(proposal.action.target === undefined ? {} : { target: proposal.action.target }),
      ...(proposal.action.channel === undefined ? {} : { channel: proposal.action.channel }),
      parameters: proposal.action.parameters ?? {},
    });
  }

  private commitCompleted(reservation: Reservation, receipt: string): Intention {
    const intention = this.mutableIntention(reservation.proposal.intentionId);
    // Cancel/expiry/satisfaction remain meaningful intent transitions. Their late
    // completion is retained in the operation ledger rather than rewriting history.
    if (intention.status !== 'pending') return clone(intention);
    return this.commitReserved(reservation, receipt, this.now(), true);
  }

  /** Explicit two-phase issuance. A token is single-use and expires at its exact deadline. */
  commitIssued(token: string, receiptId: string): Intention {
    const validToken = text(token, 'token', 512);
    const receipt = text(receiptId, 'receiptId', 1_024);
    const reservation = this.reservations.get(validToken);
    if (!reservation) fail('invalid-token', 'unknown, replayed, or restored token');
    const now = this.now();
    try {
      // The explicit receipt is already a host assertion that the action
      // happened. Record that fact before checking the proposal TTL. The TTL
      // limits authorization, but it must never erase a known external effect
      // that arrived after the token expired.
      this.operations.recordKnownCompletion(this.operationIdentity(reservation.proposal), this.actionBinding(reservation.proposal), 'explicit-commit-receipt', receipt);
      if (now >= reservation.proposal.expiresAt) {
        this.reservations.delete(validToken);
        fail('token-expired', 'proposal token expired; execution fact retained');
      }
      const committed = this.commitReserved(reservation, receipt, now);
      this.invalidateReservations(committed.id);
      return committed;
    } catch (error) {
      this.reservations.delete(validToken);
      throw error;
    }
  }

  /** Atomically revise a pending intention without changing its identity, formation, or occurrence. */
  revise(id: string, revision: IntentionRevision, support: Observation | ObservationReference): Intention {
    const input = objectValue(revision, 'revision', ['expectedRevision'], ['action', 'condition', 'expiresAt', 'reason']);
    const expectedRevision = integer(input.expectedRevision, 'expectedRevision');
    if (input.action === undefined && input.condition === undefined && input.expiresAt === undefined) {
      fail('invalid-revision', 'at least one revised field is required');
    }
    const reason = input.reason === undefined ? undefined : text(input.reason, 'reason', 1_024);
    const intention = this.mutableIntention(id);
    if (intention.status !== 'pending') fail('invalid-state', 'only pending intentions can be revised');
    if (intention.revision !== expectedRevision) fail('stale-revision', 'intention revision changed');
    const now = this.now();
    this.sweepReservations(now);
    if (now < intention.updatedAt) fail('clock-regression', 'revision time precedes intention state');
    if (intention.expiresAt !== undefined && now >= intention.expiresAt) {
      fail('intention-expired', 'expired intentions cannot be revised');
    }
    if ([...this.reservations.values()].some((entry) => entry.proposal.intentionId === intention.id)) {
      fail('proposal-pending', 'cannot revise an intention with a live proposal');
    }
    const action = input.action === undefined ? clone(intention.action) : parseAction(input.action, this.maxJsonBytes);
    const parsedCondition = input.condition === undefined
      ? clone(intention.condition)
      : parseCondition(input.condition, this.maxEvidence, this.maxJsonBytes, now);
    const expiresAt = input.expiresAt === undefined
      ? intention.expiresAt
      : input.expiresAt === null ? undefined : timestamp(input.expiresAt, 'expiresAt');
    if (expiresAt !== undefined && expiresAt <= now) fail('invalid-expiry', 'expiresAt must be after revision');

    const supportObservation = isObject(support) && typeof support.id === 'string'
      ? normalizeObservation(support, this.maxJsonBytes)
      : undefined;
    this.validateConditionReferences(parsedCondition, supportObservation);
    const condition = this.canonicalizeConditionReferences(parsedCondition, supportObservation);
    assertConditionSatisfiable(condition);
    assertConditionTenant(condition, intention.tenantId);
    const priorConditionTenant = conditionTenant(intention.condition);
    const nextConditionTenant = conditionTenant(condition);
    if (priorConditionTenant !== undefined && nextConditionTenant !== undefined && priorConditionTenant !== nextConditionTenant) {
      fail('tenant-mismatch', 'revision cannot change the condition tenant');
    }
    const supportTenant = intention.tenantId ?? priorConditionTenant;
    if (supportObservation?.tenantId !== undefined && supportTenant !== undefined && supportObservation.tenantId !== supportTenant) {
      fail('tenant-mismatch', 'revision observation tenant must match intention tenant');
    }
    const knownRef = supportObservation === undefined ? this.resolveKnownReference(support as ObservationReference) : referenceOf(supportObservation);
    this.rejectFormation(knownRef, intention);
    const protectedDigests = this.protectedDigests();
    protectedDigests.add(knownRef.digest!);
    for (const conditionRef of conditionReferences(condition)) protectedDigests.add(conditionRef.digest!);
    let retained = this.observations.size;
    if (!this.observations.has(knownRef.digest!)) retained += 1;
    const evictable = [...this.observations.values()]
      .filter((entry) => !protectedDigests.has(entry.observation.digest!))
      .sort((a, b) => a.sequence - b.sequence);
    if (retained - evictable.length > this.maxEvidence) fail('evidence-capacity', 'retention bound would evict protected pending evidence');
    if (supportObservation !== undefined) this.registerObservation(supportObservation);
    intention.action = action;
    intention.condition = condition;
    if (expiresAt === undefined) delete intention.expiresAt;
    else intention.expiresAt = expiresAt;
    intention.revision += 1;
    intention.updatedAt = now;
    intention.audit.push({ kind: 'revised', at: now, observation: clone(knownRef), ...(reason === undefined ? {} : { reason }) });
    this.appendEvidence(intention, knownRef);
    return clone(intention);
  }

  cancel(id: string, support: Observation | ObservationReference): Intention {
    const intention = this.mutableIntention(id);
    if (intention.status !== 'pending') fail('invalid-state', 'only pending intentions can be cancelled');
    return this.resolve(id, 'cancelled', support, 'cancelled-by-evidence');
  }

  satisfy(id: string, support: Observation | ObservationReference): Intention {
    const intention = this.mutableIntention(id);
    if (intention.status !== 'pending' && intention.status !== 'issued') {
      fail('invalid-state', 'only pending or issued intentions can be satisfied');
    }
    return this.resolve(id, 'satisfied', support, 'satisfied-by-evidence');
  }

  /** Expire pending deadlines using recorded, non-formation evidence, optionally within one tenant. */
  expireSweep(support: Observation | ObservationReference, at?: number, tenantId?: string): Intention[] {
    const now = at === undefined ? this.now() : timestamp(at, 'at');
    const scopedTenant = tenantId === undefined ? undefined : optionalText(tenantId, 'tenantId');
    if (scopedTenant !== undefined && (!isObject(support) || typeof support.id !== 'string' || support.tenantId !== scopedTenant)) {
      fail('tenant-mismatch', 'tenant expiry requires an observation bound to the same tenant');
    }
    const expired = [...this.intentions.values()]
      .filter((entry) => entry.status === 'pending' && entry.expiresAt !== undefined && now >= entry.expiresAt)
      .filter((entry) => scopedTenant === undefined || entry.tenantId === scopedTenant)
      .sort((a, b) => a.expiresAt! - b.expiresAt! || compareText(a.id, b.id));
    if (expired.some((entry) => now < entry.updatedAt)) fail('clock-regression', 'expiry time precedes intention state');
    if (expired.length === 0) return [];
    const releasable = this.releasableDigests(expired);
    const ref = this.resolveSupport(support, expired, releasable);
    for (const intention of expired) {
      intention.status = 'expired';
      intention.updatedAt = now;
      intention.revision += 1;
      intention.audit.push({ kind: 'expired', at: now, observation: clone(ref), reason: 'deadline-reached' });
      this.appendEvidence(intention, ref);
      this.invalidateReservations(intention.id);
    }
    if (expired.length > 0) this.prune();
    return clone(expired);
  }

  list(filter: IntentionFilter = {}): Intention[] {
    const parsed = objectValue(filter, 'filter', [], ['status', 'tenantId', 'occurrence', 'objectiveContains']);
    if (parsed.status !== undefined) enumValue(parsed.status, 'status', STATUSES);
    if (parsed.tenantId !== undefined) optionalText(parsed.tenantId, 'tenantId');
    if (parsed.occurrence !== undefined) enumValue(parsed.occurrence, 'occurrence', ['ONCE', 'RECURRING']);
    const objectiveContains = parsed.objectiveContains === undefined ? undefined : text(parsed.objectiveContains, 'objectiveContains', 4_096);
    return [...this.intentions.values()]
      .filter((entry) => parsed.status === undefined || entry.status === parsed.status)
      .filter((entry) => parsed.tenantId === undefined || entry.tenantId === parsed.tenantId)
      .filter((entry) => parsed.occurrence === undefined || entry.occurrence === parsed.occurrence)
      .filter((entry) => objectiveContains === undefined || entry.objective.includes(objectiveContains))
      .sort((a, b) => a.createdAt - b.createdAt || compareText(a.id, b.id))
      .map((entry) => clone(entry));
  }

  get(id: string): Intention | undefined {
    const intention = this.intentions.get(text(id, 'id', 512));
    return intention === undefined ? undefined : clone(intention);
  }

  getStatus(id: string): IntentionStatus | undefined {
    return this.intentions.get(text(id, 'id', 512))?.status;
  }

  find(filter: IntentionFilter = {}): Intention[] {
    return this.list(filter);
  }

  stats(): ProspectiveMemoryStats {
    const values = [...this.intentions.values()];
    const count = (status: IntentionStatus): number => values.filter((entry) => entry.status === status).length;
    return {
      intentions: values.length,
      pending: count('pending'),
      issued: count('issued'),
      satisfied: count('satisfied'),
      cancelled: count('cancelled'),
      expired: count('expired'),
      terminal: values.length - count('pending'),
      evidence: this.observations.size,
      protectedEvidence: this.protectedDigests().size,
      liveProposals: this.reservations.size,
      totalIssued: values.reduce((sum, entry) => sum + entry.generation, 0),
      intentionCounter: this.intentionCounter,
      reservationCounter: this.reservationCounter,
      evidenceCounter: this.evidenceCounter,
    };
  }

  /** Canonical, deterministic JSON. Live proposal tokens are deliberately excluded. */
  serialize(): string {
    const snapshot: Snapshot = {
      version: VERSION,
      intentionCounter: this.intentionCounter,
      reservationCounter: this.reservationCounter,
      evidenceCounter: this.evidenceCounter,
      intentions: [...this.intentions.values()].sort((a, b) => compareText(a.id, b.id)).map((entry) => clone(entry)),
      observations: [...this.observations.values()].sort((a, b) => a.sequence - b.sequence).map((entry) => clone(entry)),
      operations: this.operations.snapshot(),
    };
    return canonicalJson(snapshot);
  }

  export(): string {
    return this.serialize();
  }

  /** Strict validation into temporary maps; the live state is swapped only after full success. */
  deserialize(serialized: string): void {
    if (typeof serialized !== 'string') fail('invalid-snapshot', 'snapshot must be a JSON string');
    let raw: unknown;
    try {
      raw = JSON.parse(serialized);
    } catch {
      fail('invalid-snapshot', 'snapshot is not valid JSON');
    }
    const root = objectValue(raw, 'snapshot', [
      'version',
      'intentionCounter',
      'reservationCounter',
      'evidenceCounter',
      'intentions',
      'observations',
    ], ['operations']);
    if (root.version !== VERSION && root.version !== 1) fail('invalid-snapshot', 'unsupported snapshot version');
    const operations = new OperationLedger({ now: () => this.now(), persist: () => this.onExecutionStateChange?.(), attemptIdFactory: this.attemptIdFactory });
    if (root.version === VERSION) operations.restore(root.operations as OperationLedgerSnapshot);
    else if (root.operations !== undefined) fail('invalid-snapshot', 'v1 snapshot cannot contain v2 operation state');
    const intentionCounter = counter(root.intentionCounter, 'intentionCounter');
    const reservationCounter = counter(root.reservationCounter, 'reservationCounter');
    const evidenceCounter = counter(root.evidenceCounter, 'evidenceCounter');
    if (!Array.isArray(root.intentions) || !Array.isArray(root.observations)) fail('invalid-snapshot', 'invalid snapshot arrays');
    if (root.intentions.length > 100_000 || root.observations.length > this.maxEvidence) {
      fail('invalid-snapshot', 'snapshot exceeds configured bounds');
    }

    const observations = new Map<string, StoredObservation>();
    const observationIds = new Map<string, string>();
    const sequences = new Set<number>();
    let maxSequence = -1;
    for (const value of root.observations) {
      const stored = parseStoredObservation(value, this.maxJsonBytes);
      if (stored.sequence >= evidenceCounter || sequences.has(stored.sequence)) fail('invalid-snapshot', 'invalid evidence sequence');
      const identity = stored.observation.digest!;
      if (observations.has(identity)) fail('invalid-snapshot', 'duplicate observation identity');
      const priorId = observationIds.get(stored.observation.id);
      if (priorId !== undefined && priorId !== identity) fail('invalid-snapshot', 'observation id reused with different content');
      observationIds.set(stored.observation.id, identity);
      observations.set(identity, stored);
      sequences.add(stored.sequence);
      maxSequence = Math.max(maxSequence, stored.sequence);
    }
    if (evidenceCounter !== maxSequence + 1) fail('invalid-snapshot', 'evidence counter does not match retained evidence');

    const intentions = new Map<string, Intention>();
    let terminal = 0;
    for (const value of root.intentions) {
      const intention = parseIntention(value, this.maxEvidence, this.maxJsonBytes);
      if (intentions.has(intention.id)) fail('invalid-snapshot', 'duplicate intention id');
      const match = INTENTION_ID.exec(intention.id);
      if (!match) fail('invalid-snapshot', 'invalid deterministic intention id');
      const idCounter = Number.parseInt(match[1]!, 36);
      if (!Number.isSafeInteger(idCounter) || idCounter >= intentionCounter) fail('invalid-snapshot', 'intention counter mismatch');
      if (intentionId(idCounter, intention.formation.digest!, intention.objective) !== intention.id) {
        fail('invalid-snapshot', 'intention id does not bind its formation evidence');
      }
      if (intention.status !== 'pending') terminal += 1;
      for (const ref of intention.evidenceRefs) this.validateStoredReference(ref, observations, intention.status === 'pending');
      for (const ref of conditionReferences(intention.condition)) {
        this.validateStoredReference(ref, observations, intention.status === 'pending');
      }
      this.validateSnapshotCondition(intention.condition, observations);
      if (intention.status === 'pending') {
        for (const identity of intention.issuedObservationIds) {
          if (!observations.has(identity)) fail('invalid-snapshot', 'pending recurring dedupe evidence is missing');
        }
      }
      intentions.set(intention.id, intention);
    }
    if (terminal > this.maxTerminalIntentions) fail('invalid-snapshot', 'terminal history exceeds configured bound');

    this.intentions = intentions;
    this.observations = observations;
    this.observationIds = observationIds;
    this.intentionCounter = intentionCounter;
    this.reservationCounter = reservationCounter;
    this.evidenceCounter = evidenceCounter;
    if (this.sharedOperations) this.operations.restore(operations.snapshot());
    else this.operations = operations;
    // In-flight/assessed proposals are process-local capabilities, never restored.
    this.reservations = new Map();
  }

  /** Apply retention bounds. Pending intentions and every reference they need are protected. */
  prune(): { evidenceRemoved: number; intentionsRemoved: number } {
    this.sweepReservations(this.now());
    return this.applyPrune();
  }

  private assessInternal(rawObservation: Observation, now: number, tenantId: string | undefined, reserve?: true): Assessment[];
  private assessInternal(rawObservation: Observation, now: number, tenantId: string | undefined, reserve: false): ObservationAssessment[];
  private assessInternal(rawObservation: Observation, now: number, tenantId?: string, reserve = true): Assessment[] | ObservationAssessment[] {
    this.sweepReservations(now);
    let observation: Observation;
    try {
      observation = normalizeObservation(rawObservation, this.maxJsonBytes);
      if (tenantId !== undefined && observation.tenantId !== tenantId) {
        return [{ kind: 'wait', reason: 'tenant-mismatch' }];
      }
      this.registerObservation(observation);
    } catch (error) {
      return [{ kind: 'wait', reason: errorCode(error) }];
    }
    const evidence = referenceOf(observation);
    const results: Array<Assessment | ObservationAssessment> = [];
    const pending = [...this.intentions.values()]
      .filter((entry) => entry.status === 'pending')
      .filter((entry) => tenantId === undefined || entry.tenantId === tenantId || (entry.tenantId === undefined && conditionTenant(entry.condition) === tenantId))
      .sort((a, b) => a.createdAt - b.createdAt || compareText(a.id, b.id));
    for (const intention of pending) {
      if (intention.formation.observationId === observation.id || intention.formation.digest === evidence.digest) {
        results.push({ kind: 'wait', intentionId: intention.id, reason: 'formation-cue', evidence });
        continue;
      }
      if (intention.expiresAt !== undefined && now >= intention.expiresAt) {
        results.push({ kind: 'wait', intentionId: intention.id, reason: 'intention-expired', evidence });
        continue;
      }
      if (intention.tenantId !== undefined && intention.tenantId !== observation.tenantId) {
        results.push({ kind: 'wait', intentionId: intention.id, reason: 'tenant-mismatch', evidence });
        continue;
      }
      if (intention.issuedObservationIds.includes(evidence.digest!)) {
        results.push({ kind: 'wait', intentionId: intention.id, reason: 'already-issued', evidence });
        continue;
      }
      const operation = this.operations.get(operationId(this.operationIdentity({ intentionId: intention.id, tenantId: intention.tenantId,
        occurrence: intention.occurrence, observationIdentity: evidence.digest!, action: intention.action })));
      if (operation && (operation.state !== 'not-executed' || operation.cancelRequested)) {
        results.push({ kind: 'wait', intentionId: intention.id, reason: `operation-${operation.state}`, evidence });
        continue;
      }
      const evaluation = this.evaluateCondition(intention.condition, observation, now);
      if (!evaluation.matched) {
        results.push({ kind: 'wait', intentionId: intention.id, reason: 'condition-not-met', evidence });
        continue;
      }
      const matchedObservationIds = [...this.observations.values()]
        .filter((stored) => this.evaluateCondition(intention.condition, stored.observation, now).matched)
        .map((stored) => stored.observation.digest!)
        .sort();
      if (evaluation.observeOnly || evaluation.support < evaluation.requiredSupport) {
        results.push({
          kind: 'observe',
          intentionId: intention.id,
          reason: evaluation.observeOnly ? 'observe-only' : 'support-pending',
          evidence,
          matchedObservationIds,
        });
        continue;
      }
      const active = [...this.reservations.values()].find((entry) => entry.proposal.intentionId === intention.id);
      if (active) {
        results.push({
          kind: 'wait',
          intentionId: intention.id,
          reason: active.proposal.observationIdentity === evidence.digest ? 'issuance-in-flight' : 'proposal-pending',
          evidence,
        });
        continue;
      }
      if (!reserve) {
        results.push({
          kind: 'act',
          intentionId: intention.id,
          reason: 'condition-met',
          evidence,
          matchedObservationIds,
        });
        continue;
      }
      const proposal = this.reserve(intention, observation, evidence, now);
      results.push({
        kind: 'act',
        intentionId: intention.id,
        reason: 'condition-met',
        evidence,
        matchedObservationIds,
        proposal,
      });
    }
    return results;
  }

  private evaluateCondition(
    condition: ActivationCondition,
    observation: Observation,
    now: number,
  ): { matched: boolean; support: number; requiredSupport: number; observeOnly: boolean } {
    if (condition.deadline !== undefined && now > condition.deadline) {
      return { matched: false, support: 0, requiredSupport: condition.minSupport ?? 1, observeOnly: false };
    }
    if (condition.kind === 'all') {
      const children = condition.conditions.map((child) => this.evaluateCondition(child, observation, now));
      const matched = children.every((child) => child.matched);
      const support = matched
        ? [...this.observations.values()].filter((stored) =>
            condition.conditions.every((child) => this.evaluateCondition(child, stored.observation, now).matched),
          ).length
        : 0;
      return {
        matched,
        support,
        requiredSupport: Math.max(condition.minSupport ?? 1, ...children.map((child) => child.requiredSupport)),
        observeOnly: condition.onMatch === 'observe' || children.some((child) => child.observeOnly),
      };
    }
    let matched = condition.kind === 'observation' && this.matchesObservation(condition, observation);
    if (condition.kind === 'evidence') {
      matched = this.hasClaim(observation, condition.evidenceKind, condition.valueEquals);
      for (const ref of condition.support) {
        const supporting = this.observations.get(ref.digest!);
        if (!supporting || !this.hasClaim(supporting.observation, condition.evidenceKind, condition.valueEquals)) matched = false;
      }
    }
    const support = matched ? this.countSupport(condition, now) : 0;
    return {
      matched,
      support,
      requiredSupport: condition.minSupport ?? 1,
      observeOnly: condition.onMatch === 'observe',
    };
  }

  private matchesObservation(condition: ObservationCondition, observation: Observation): boolean {
    if (observation.source !== condition.source || observation.type !== condition.type) return false;
    if (condition.tenantId !== undefined && observation.tenantId !== condition.tenantId) return false;
    if (condition.payloadEquals !== undefined && !jsonSubset(observation.payload, condition.payloadEquals)) return false;
    if (condition.receivedAt?.notBefore !== undefined && observation.receivedAt < condition.receivedAt.notBefore) return false;
    if (condition.receivedAt?.notAfter !== undefined && observation.receivedAt > condition.receivedAt.notAfter) return false;
    return true;
  }

  private countSupport(condition: ObservationCondition | EvidenceCondition, now: number): number {
    let count = 0;
    for (const stored of this.observations.values()) {
      const candidate = stored.observation;
      if (condition.deadline !== undefined && now > condition.deadline) continue;
      if (condition.kind === 'observation') {
        if (this.matchesObservation(condition, candidate)) count += 1;
      } else if (
        this.hasClaim(candidate, condition.evidenceKind, condition.valueEquals) &&
        condition.support.every((ref) => {
          const supporting = this.observations.get(ref.digest!);
          return supporting !== undefined && this.hasClaim(supporting.observation, condition.evidenceKind, condition.valueEquals);
        })
      ) {
        count += 1;
      }
    }
    return count;
  }

  private hasClaim(observation: Observation, kind: string, value: JsonValue): boolean {
    return observation.evidence?.some((claim) => claim.kind === kind && canonicalJson(claim.value) === canonicalJson(value)) ?? false;
  }

  private reserve(intention: Intention, observation: Observation, evidence: ObservationReference, now: number): Proposal {
    const counter = this.reservationCounter;
    if (!Number.isSafeInteger(counter) || counter < 0) fail('counter-exhausted', 'reservation counter exhausted');
    const expiresAt = now + this.proposalTtlMs;
    if (!Number.isSafeInteger(expiresAt)) fail('invalid-expiry', 'proposal expiry overflow');
    const proposal: Proposal = {
      token: '',
      intentionId: intention.id,
      objective: intention.objective,
      action: clone(intention.action),
      occurrence: intention.occurrence,
      ...(intention.tenantId === undefined ? {} : { tenantId: intention.tenantId }),
      observation: clone(observation),
      observationIdentity: evidence.digest!,
      generation: intention.generation,
      revision: intention.revision,
      createdAt: now,
      expiresAt,
    };
    const binding = canonicalJson({ counter, proposal });
    proposal.token = `pm1.${sha256(binding)}`;
    this.reservationCounter += 1;
    this.reservations.set(proposal.token, { proposal });
    return clone(proposal);
  }

  private commitReserved(reservation: Reservation, receipt: string, now: number, completed = false): Intention {
    const { proposal } = reservation;
    const intention = this.intentions.get(proposal.intentionId);
    if (!intention || intention.status !== 'pending') fail('invalid-state', 'intention is no longer issuable');
    if (intention.revision !== proposal.revision || intention.generation !== proposal.generation) {
      fail('stale-proposal', 'intention generation or revision changed');
    }
    if (!completed && intention.expiresAt !== undefined && now >= intention.expiresAt) fail('intention-expired', 'intention expired');
    if (intention.issuedObservationIds.includes(proposal.observationIdentity)) fail('already-issued', 'observation was already issued');
    const stored = this.observations.get(proposal.observationIdentity);
    if (!stored || stored.observation.digest !== proposal.observationIdentity) fail('invalid-evidence', 'bound observation is unavailable');
    const ref = referenceOf(stored.observation);
    intention.generation += 1;
    intention.revision += 1;
    intention.lastIssuedAt = now;
    intention.issuanceReceiptId = receipt;
    intention.updatedAt = now;
    intention.issuedObservationIds.push(proposal.observationIdentity);
    intention.audit.push({ kind: 'issued', at: now, observation: clone(ref), receiptId: receipt });
    this.appendEvidence(intention, ref);
    if (intention.occurrence === 'ONCE') intention.status = 'issued';
    this.applyPrune();
    return clone(intention);
  }

  private resolve(id: string, status: 'cancelled' | 'satisfied', support: Observation | ObservationReference, reason: string): Intention {
    const intention = this.mutableIntention(id);
    const now = this.now();
    const ref = this.resolveSupport(support, [intention], this.releasableDigests([intention]));
    intention.status = status;
    intention.updatedAt = now;
    intention.revision += 1;
    intention.audit.push({ kind: status, at: intention.updatedAt, observation: clone(ref), reason });
    this.appendEvidence(intention, ref);
    if (status === 'cancelled') {
      for (const operation of this.operations.list()) {
        if (operation.identity.instanceId === (intention.action.operation?.instanceId ?? intention.id)
          && operation.identity.tenantId === intention.tenantId
          && (intention.action.operation?.occurrence === undefined || operation.identity.occurrence === intention.action.operation.occurrence)) this.operations.requestCancellation(operation.id);
      }
    }
    this.invalidateReservations(intention.id);
    this.applyPrune();
    return clone(intention);
  }

  private mutableIntention(id: string): Intention {
    const intention = this.intentions.get(text(id, 'id', 512));
    if (!intention) fail('unknown-intention', 'intention not found');
    return intention;
  }

  private resolveSupport(support: Observation | ObservationReference, intentions: Intention[] = [], releasable: Iterable<string> = []): ObservationReference {
    if (isObject(support) && typeof support.id === 'string') {
      const observation = normalizeObservation(support, this.maxJsonBytes);
      const ref = referenceOf(observation);
      for (const intention of intentions) this.rejectFormation(ref, intention);
      this.registerObservation(observation, [], releasable);
      return ref;
    }
    const ref = parseReference(support);
    const known = this.resolveKnownReference(ref);
    for (const intention of intentions) this.rejectFormation(ref, intention);
    return ref;
  }

  private rejectFormation(ref: ObservationReference, intention?: Intention): void {
    if (!intention) return;
    if (ref.observationId === intention.formation.observationId || ref.digest === intention.formation.digest) {
      fail('formation-cue', 'formation observation cannot resolve an intention');
    }
  }

  private appendEvidence(intention: Intention, ref: ObservationReference): void {
    if (!intention.evidenceRefs.some((entry) => sameReference(entry, ref))) intention.evidenceRefs.push(clone(ref));
  }

  private registerObservation(raw: Observation, additionalProtected: Iterable<string> = [], releasable: Iterable<string> = []): Observation {
    const observation = normalizeObservation(raw, this.maxJsonBytes);
    const identity = observation.digest!;
    const existing = this.observations.get(identity);
    if (existing) {
      if (canonicalJson(existing.observation) !== canonicalJson(observation)) fail('evidence-conflict', 'observation identity conflict');
      return existing.observation;
    }
    const priorIdentity = this.observationIds.get(observation.id);
    if (priorIdentity !== undefined) fail('observation-id-conflict', 'observation id already identifies different content');
    if (!Number.isSafeInteger(this.evidenceCounter) || this.evidenceCounter < 0 || this.evidenceCounter >= Number.MAX_SAFE_INTEGER) {
      fail('counter-exhausted', 'evidence counter exhausted');
    }
    this.makeEvidenceRoom(1, additionalProtected, releasable);
    const sequence = this.evidenceCounter;
    const stored: StoredObservation = { sequence, observation };
    this.observations.set(identity, stored);
    this.observationIds.set(observation.id, identity);
    this.evidenceCounter += 1;
    return observation;
  }

  private makeEvidenceRoom(required: number, additionalProtected: Iterable<string> = [], releasable: Iterable<string> = []): void {
    while (this.observations.size + required > this.maxEvidence) {
      const protectedDigests = this.protectedDigests();
      for (const identity of additionalProtected) protectedDigests.add(identity);
      for (const identity of releasable) protectedDigests.delete(identity);
      const candidate = [...this.observations.values()]
        .filter((entry) => !protectedDigests.has(entry.observation.digest!))
        .sort((a, b) => a.sequence - b.sequence)[0];
      if (!candidate) fail('evidence-capacity', 'retention bound would evict protected pending evidence');
      this.removeObservation(candidate.observation.digest!);
    }
  }

  private removeObservation(identity: string): void {
    const stored = this.observations.get(identity);
    if (!stored) return;
    this.observations.delete(identity);
    if (this.observationIds.get(stored.observation.id) === identity) this.observationIds.delete(stored.observation.id);
  }

  private protectedDigests(): Set<string> {
    const protectedDigests = new Set<string>();
    for (const intention of this.intentions.values()) {
      if (intention.status !== 'pending') continue;
      for (const ref of intention.evidenceRefs) if (ref.digest) protectedDigests.add(ref.digest);
      for (const ref of conditionReferences(intention.condition)) if (ref.digest) protectedDigests.add(ref.digest);
      for (const identity of intention.issuedObservationIds) protectedDigests.add(identity);
    }
    for (const reservation of this.reservations.values()) protectedDigests.add(reservation.proposal.observationIdentity);
    return protectedDigests;
  }

  private releasableDigests(intentions: Intention[]): Set<string> {
    const releasable = new Set<string>();
    for (const intention of intentions) {
      for (const ref of intention.evidenceRefs) if (ref.digest) releasable.add(ref.digest);
      for (const ref of conditionReferences(intention.condition)) if (ref.digest) releasable.add(ref.digest);
      for (const identity of intention.issuedObservationIds) releasable.add(identity);
    }
    return releasable;
  }

  private applyPrune(): { evidenceRemoved: number; intentionsRemoved: number } {
    let intentionsRemoved = 0;
    const protectedTerminals = new Set([...this.reservations.values()].filter(r => r.executing).map(r => r.proposal.intentionId));
    const protectedCount = [...this.intentions.values()].filter(entry => entry.status !== 'pending' && protectedTerminals.has(entry.id)).length;
    const terminal = [...this.intentions.values()]
      .filter((entry) => entry.status !== 'pending' && !protectedTerminals.has(entry.id))
      .sort((a, b) => a.updatedAt - b.updatedAt || compareText(a.id, b.id));
    // Executing terminal intentions consume retention slots too. Counting only
    // evictable entries produced max+1 snapshots that deserialize rejected.
    for (const intention of terminal.slice(0, Math.max(0, terminal.length + protectedCount - this.maxTerminalIntentions))) {
      this.intentions.delete(intention.id);
      intentionsRemoved += 1;
    }
    let evidenceRemoved = 0;
    while (this.observations.size > this.maxEvidence) {
      const protectedDigests = this.protectedDigests();
      const candidate = [...this.observations.values()]
        .filter((entry) => !protectedDigests.has(entry.observation.digest!))
        .sort((a, b) => a.sequence - b.sequence)[0];
      if (!candidate) break;
      this.removeObservation(candidate.observation.digest!);
      evidenceRemoved += 1;
    }
    return { evidenceRemoved, intentionsRemoved };
  }

  private invalidateReservations(intentionId: string): void {
    for (const [token, reservation] of this.reservations) {
      if (reservation.proposal.intentionId === intentionId && !reservation.executing) this.reservations.delete(token);
    }
  }

  private sweepReservations(now: number): void {
    for (const [token, reservation] of this.reservations) {
      if (now >= reservation.proposal.expiresAt && !reservation.executing) this.reservations.delete(token);
    }
  }

  private canonicalizeConditionReferences(condition: ActivationCondition, current?: Observation): ActivationCondition {
    if (condition.kind === 'all') {
      return { ...condition, conditions: condition.conditions.map((child) => this.canonicalizeConditionReferences(child, current)) };
    }
    if (condition.kind === 'observation') return clone(condition);
    return {
      ...condition,
      support: condition.support.map((ref) =>
        current !== undefined && this.matchesCurrentReference(ref, current) ? referenceOf(current) : this.resolveKnownReference(ref),
      ),
    };
  }

  private validateConditionReferences(condition: ActivationCondition, current?: Observation): void {
    if (condition.kind === 'evidence') {
      for (const ref of condition.support) {
        const supporting = current !== undefined && this.matchesCurrentReference(ref, current)
          ? current
          : this.observations.get(this.resolveKnownReference(ref).digest!)?.observation;
        if (!supporting || !this.hasClaim(supporting, condition.evidenceKind, condition.valueEquals)) {
          fail('unsatisfiable-condition', 'supporting reference lacks the required evidence claim');
        }
      }
    }
    for (const child of condition.kind === 'all' ? condition.conditions : []) this.validateConditionReferences(child, current);
  }

  private matchesCurrentReference(ref: ObservationReference, current: Observation): boolean {
    return (
      ref.source === current.source &&
      ref.observationId === current.id &&
      ref.receivedAt === current.receivedAt &&
      (ref.digest === undefined || ref.digest === current.digest)
    );
  }

  private resolveKnownReference(raw: ObservationReference): ObservationReference {
    const ref = parseReference(raw);
    const matches = [...this.observations.values()].filter((stored) => {
      const observation = stored.observation;
      return (
        observation.source === ref.source &&
        observation.id === ref.observationId &&
        observation.receivedAt === ref.receivedAt &&
        (ref.digest === undefined || observation.digest === ref.digest)
      );
    });
    if (matches.length !== 1) fail('unknown-evidence', 'evidence reference is unknown or ambiguous');
    return referenceOf(matches[0]!.observation);
  }

  private validateSnapshotCondition(condition: ActivationCondition, observations: Map<string, StoredObservation>): void {
    if (condition.kind === 'evidence') {
      for (const ref of condition.support) {
        const stored = ref.digest === undefined ? undefined : observations.get(ref.digest);
        if (stored && !this.hasClaim(stored.observation, condition.evidenceKind, condition.valueEquals)) {
          fail('invalid-snapshot', 'evidence condition support does not contain its named claim');
        }
      }
    }
    for (const child of condition.kind === 'all' ? condition.conditions : []) this.validateSnapshotCondition(child, observations);
  }

  private validateStoredReference(ref: ObservationReference, observations: Map<string, StoredObservation>, required: boolean): void {
    const stored = ref.digest === undefined ? undefined : observations.get(ref.digest);
    if (!stored) {
      if (required) fail('invalid-snapshot', 'pending intention evidence is missing');
      return;
    }
    if (!sameReference(ref, referenceOf(stored.observation))) fail('invalid-snapshot', 'evidence reference does not match observation');
  }

  private now(): number {
    const now = this.clock();
    return timestamp(now, 'clock');
  }
}

function normalizeObservation(value: unknown, maxJsonBytes: number): Observation {
  const input = objectValue(value, 'observation', ['id', 'source', 'type', 'payload', 'receivedAt'], ['tenantId', 'evidence', 'digest']);
  const id = text(input.id, 'observation.id', 512);
  const source = text(input.source, 'observation.source', 512);
  const type = text(input.type, 'observation.type', 512);
  const tenantId = optionalText(input.tenantId, 'observation.tenantId');
  const payload = jsonObject(input.payload, 'observation.payload', maxJsonBytes);
  const receivedAt = timestamp(input.receivedAt, 'observation.receivedAt');
  const digest = optionalDigest(input.digest);
  const body = {
    id,
    source,
    type,
    ...(tenantId === undefined ? {} : { tenantId }),
    payload,
    receivedAt,
  };
  let evidence: EvidenceClaim[] | undefined;
  if (input.evidence !== undefined) {
    if (!Array.isArray(input.evidence) || input.evidence.length > 64) fail('invalid-evidence', 'evidence claims must be a bounded array');
    evidence = input.evidence.map((claim) => {
      const parsed = objectValue(claim, 'evidence claim', ['kind', 'value']);
      return { kind: text(parsed.kind, 'evidence.kind', 256), value: jsonValue(parsed.value, 'evidence.value', maxJsonBytes, 0) };
    });
    const keys = evidence.map((claim) => canonicalJson([claim.kind, claim.value]));
    if (new Set(keys).size !== keys.length) fail('invalid-evidence', 'duplicate evidence claim');
  }
  const withEvidence = evidence === undefined ? body : { ...body, evidence };
  const identity = sha256(canonicalJson(withEvidence));
  if (digest !== undefined && digest !== identity) fail('evidence-tampered', 'observation digest does not match content');
  return { ...withEvidence, digest: identity };
}

function referenceOf(observation: Observation): ObservationReference {
  return {
    source: observation.source,
    observationId: observation.id,
    receivedAt: observation.receivedAt,
    digest: observation.digest!,
  };
}

function parseAction(value: unknown, maxJsonBytes: number): ActionMetadata {
  const action = objectValue(value, 'action', ['kind'], ['automation', 'target', 'channel', 'parameters', 'metadata', 'operation']);
  const op = action.operation === undefined ? undefined : objectValue(action.operation, 'action.operation', ['instanceId'], ['occurrence']);
  return {
    kind: text(action.kind, 'action.kind', 256),
    ...(op === undefined ? {} : { operation: { instanceId: text(op.instanceId, 'operation.instanceId', 1024),
      ...(op.occurrence === undefined ? {} : { occurrence: text(op.occurrence, 'operation.occurrence', 1024) }) } }),
    automation: enumValue(action.automation ?? 'manual', 'action.automation', ['manual', 'auto']) as IntentionAutomation,
    ...(action.target === undefined ? {} : { target: text(action.target, 'action.target', 1_024) }),
    ...(action.channel === undefined ? {} : { channel: text(action.channel, 'action.channel', 256) }),
    ...(action.parameters === undefined
      ? {}
      : { parameters: jsonObject(action.parameters, 'action.parameters', maxJsonBytes) }),
    ...(action.metadata === undefined ? {} : { metadata: jsonObject(action.metadata, 'action.metadata', maxJsonBytes) }),
  };
}

function parseCondition(value: unknown, maxEvidence: number, maxJsonBytes: number, formationNow?: number, depth = 0, budget = { nodes: 0 }): ActivationCondition {
  if (depth > 8 || ++budget.nodes > 128) fail('invalid-condition', 'condition nesting or node count exceeds the safe bound');
  if (!isObject(value)) fail('invalid-condition', 'condition must be an object');
  const kind = value.kind;
  if (kind === 'observation') {
    const condition = objectValue(value, 'observation condition', ['kind', 'source', 'type'], [
      'tenantId',
      'payloadEquals',
      'receivedAt',
      'deadline',
      'minSupport',
      'onMatch',
    ]);
    const window = condition.receivedAt === undefined
      ? undefined
      : objectValue(condition.receivedAt, 'receivedAt window', [], ['notBefore', 'notAfter']);
    const notBefore = window?.notBefore === undefined ? undefined : timestamp(window.notBefore, 'notBefore');
    const notAfter = window?.notAfter === undefined ? undefined : timestamp(window.notAfter, 'notAfter');
    if (notBefore !== undefined && notAfter !== undefined && notBefore > notAfter) fail('invalid-condition', 'reversed observation window');
    const deadline = optionalTimestamp(condition.deadline, 'condition.deadline');
    if (formationNow !== undefined && deadline !== undefined && deadline <= formationNow) fail('invalid-condition', 'condition deadline must be prospective');
    if (deadline !== undefined && notBefore !== undefined && deadline < notBefore) fail('invalid-condition', 'deadline precedes observation window');
    return {
      kind,
      source: text(condition.source, 'condition.source', 512),
      type: text(condition.type, 'condition.type', 512),
      ...(condition.tenantId === undefined ? {} : { tenantId: text(condition.tenantId, 'condition.tenantId', 512) }),
      ...(condition.payloadEquals === undefined
        ? {}
        : { payloadEquals: jsonObject(condition.payloadEquals, 'payloadEquals', maxJsonBytes) }),
      ...(window === undefined ? {} : { receivedAt: { ...(notBefore === undefined ? {} : { notBefore }), ...(notAfter === undefined ? {} : { notAfter }) } }),
      ...parseConditionOptions(condition, maxEvidence),
      ...(deadline === undefined ? {} : { deadline }),
    };
  }
  if (kind === 'evidence') {
    const condition = objectValue(value, 'evidence condition', ['kind', 'evidenceKind', 'valueEquals', 'support'], [
      'deadline',
      'minSupport',
      'onMatch',
    ]);
    if (!Array.isArray(condition.support) || condition.support.length === 0) fail('invalid-condition', 'evidence condition requires support');
    const deadline = optionalTimestamp(condition.deadline, 'condition.deadline');
    if (formationNow !== undefined && deadline !== undefined && deadline <= formationNow) fail('invalid-condition', 'condition deadline must be prospective');
    return {
      kind,
      evidenceKind: text(condition.evidenceKind, 'evidenceKind', 256),
      valueEquals: jsonValue(condition.valueEquals, 'valueEquals', maxJsonBytes, 0),
      support: parseReferences(condition.support, maxEvidence),
      ...parseConditionOptions(condition, maxEvidence),
      ...(deadline === undefined ? {} : { deadline }),
    };
  }
  if (kind === 'all') {
    const condition = objectValue(value, 'all condition', ['kind', 'conditions'], ['deadline', 'minSupport', 'onMatch']);
    if (!Array.isArray(condition.conditions) || condition.conditions.length === 0 || condition.conditions.length > 64) {
      fail('invalid-condition', 'all condition requires 1..64 children');
    }
    const deadline = optionalTimestamp(condition.deadline, 'condition.deadline');
    if (formationNow !== undefined && deadline !== undefined && deadline <= formationNow) fail('invalid-condition', 'condition deadline must be prospective');
    return {
      kind,
      conditions: condition.conditions.map((child) => parseCondition(child, maxEvidence, maxJsonBytes, formationNow, depth + 1, budget)),
      ...parseConditionOptions(condition, maxEvidence),
      ...(deadline === undefined ? {} : { deadline }),
    };
  }
  fail('invalid-condition', 'unknown or executable condition kind');
}

function parseConditionOptions(value: Record<string, unknown>, maxEvidence: number): Pick<ConditionBase, 'minSupport' | 'onMatch'> {
  const minSupport = value.minSupport === undefined ? 1 : integer(value.minSupport, 'minSupport');
  if (minSupport < 1 || minSupport > maxEvidence) fail('invalid-condition', 'minSupport exceeds evidence bound');
  if (value.onMatch !== undefined && value.onMatch !== 'issue' && value.onMatch !== 'observe') fail('invalid-condition', 'invalid onMatch');
  return { minSupport, ...(value.onMatch === undefined ? {} : { onMatch: value.onMatch }) };
}

function conditionReferences(condition: ActivationCondition): ObservationReference[] {
  if (condition.kind === 'evidence') return condition.support;
  if (condition.kind === 'all') return condition.conditions.flatMap(conditionReferences);
  return [];
}

function assertConditionSatisfiable(condition: ActivationCondition): void {
  const leaves: ObservationCondition[] = [];
  const deadlines: number[] = [];
  const visit = (entry: ActivationCondition): void => {
    if (entry.deadline !== undefined) deadlines.push(entry.deadline);
    if (entry.kind === 'observation') leaves.push(entry);
    if (entry.kind === 'all') entry.conditions.forEach(visit);
  };
  visit(condition);
  const deadline = deadlines.length === 0 ? undefined : Math.min(...deadlines);
  for (let index = 0; index < leaves.length; index += 1) {
    const leaf = leaves[index]!;
    if (deadline !== undefined && leaf.receivedAt?.notBefore !== undefined && leaf.receivedAt.notBefore > deadline) {
      fail('invalid-condition', 'conjoined deadline makes the observation condition unsatisfiable');
    }
    for (const other of leaves.slice(index + 1)) {
      if (leaf.source !== other.source || leaf.type !== other.type) fail('invalid-condition', 'conjoined source or type is unsatisfiable');
      if (leaf.tenantId !== undefined && other.tenantId !== undefined && leaf.tenantId !== other.tenantId) {
        fail('invalid-condition', 'conjoined tenant is unsatisfiable');
      }
      if (leaf.payloadEquals !== undefined && other.payloadEquals !== undefined && !jsonCompatible(leaf.payloadEquals, other.payloadEquals)) {
        fail('invalid-condition', 'conjoined payload constraints are unsatisfiable');
      }
      const notBefore = Math.max(leaf.receivedAt?.notBefore ?? 0, other.receivedAt?.notBefore ?? 0);
      const notAfter = Math.min(leaf.receivedAt?.notAfter ?? Number.POSITIVE_INFINITY, other.receivedAt?.notAfter ?? Number.POSITIVE_INFINITY);
      if (notBefore > notAfter) fail('invalid-condition', 'conjoined observation windows are disjoint');
    }
  }
}

function conditionTenant(condition: ActivationCondition): string | undefined {
  if (condition.kind === 'observation') return condition.tenantId;
  if (condition.kind === 'evidence') return undefined;
  for (const child of condition.conditions) {
    const tenantId = conditionTenant(child);
    if (tenantId !== undefined) return tenantId;
  }
  return undefined;
}

function assertConditionTenant(condition: ActivationCondition, tenantId: string | undefined): void {
  if (tenantId === undefined) return;
  const visit = (entry: ActivationCondition): void => {
    if (entry.kind === 'observation' && entry.tenantId !== undefined && entry.tenantId !== tenantId) {
      fail('invalid-condition', 'condition tenant cannot match the intention tenant');
    }
    if (entry.kind === 'all') entry.conditions.forEach(visit);
  };
  visit(condition);
}

function jsonCompatible(a: JsonValue, b: JsonValue): boolean {
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return canonicalJson(a) === canonicalJson(b);
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, index) => jsonCompatible(value, b[index]!));
  }
  return Object.keys(a).every((key) => !(key in b) || jsonCompatible(a[key]!, b[key]!));
}

function parseReferences(value: unknown, max: number): ObservationReference[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) fail('invalid-reference', 'references must be a nonempty bounded array');
  return value.map(parseReference);
}

function parseReference(value: unknown): ObservationReference {
  const ref = objectValue(value, 'observation reference', ['source', 'observationId', 'receivedAt'], ['digest']);
  return {
    source: text(ref.source, 'reference.source', 512),
    observationId: text(ref.observationId, 'reference.observationId', 512),
    receivedAt: timestamp(ref.receivedAt, 'reference.receivedAt'),
    ...(ref.digest === undefined ? {} : { digest: optionalDigest(ref.digest)! }),
  };
}

function parseIntention(value: unknown, maxEvidence: number, maxJsonBytes: number): Intention {
  const input = objectValue(value, 'intention', [
    'id',
    'objective',
    'action',
    'condition',
    'occurrence',
    'evidenceRefs',
    'formation',
    'createdAt',
    'updatedAt',
    'status',
    'issuedObservationIds',
    'generation',
    'revision',
    'audit',
  ], ['tenantId', 'lastIssuedAt', 'issuanceReceiptId', 'expiresAt']);
  const id = text(input.id, 'intention.id', 512);
  const objective = text(input.objective, 'objective', 4_096);
  const occurrence = enumValue(input.occurrence, 'occurrence', ['ONCE', 'RECURRING']) as IntentionOccurrence;
  const status = enumValue(input.status, 'status', STATUSES) as IntentionStatus;
  const createdAt = timestamp(input.createdAt, 'createdAt');
  const updatedAt = timestamp(input.updatedAt, 'updatedAt');
  const expiresAt = optionalTimestamp(input.expiresAt, 'expiresAt');
  if (updatedAt < createdAt || (expiresAt !== undefined && expiresAt <= createdAt)) fail('invalid-snapshot', 'invalid intention timestamps');
  const evidenceRefs = parseReferences(input.evidenceRefs, status === 'pending' ? maxEvidence : maxEvidence + 1);
  if (evidenceRefs.some((ref) => ref.digest === undefined)) fail('invalid-snapshot', 'intention references require digests');
  const formation = parseReference(input.formation);
  if (formation.digest === undefined || !sameReference(formation, evidenceRefs[0]!)) fail('invalid-snapshot', 'invalid formation reference');
  if (!Array.isArray(input.issuedObservationIds) || input.issuedObservationIds.length > maxEvidence) fail('invalid-snapshot', 'invalid dedupe ids');
  const issuedObservationIds = input.issuedObservationIds.map((identity) => {
    if (typeof identity !== 'string' || !DIGEST.test(identity)) fail('invalid-snapshot', 'invalid issued observation identity');
    return identity;
  });
  if (new Set(issuedObservationIds).size !== issuedObservationIds.length) fail('invalid-snapshot', 'duplicate dedupe identity');
  if (!Array.isArray(input.audit) || input.audit.length === 0 || input.audit.length > maxEvidence + 1) fail('invalid-snapshot', 'invalid audit history');
  const audit = input.audit.map((entry): IntentionAuditEntry => {
    const raw = objectValue(entry, 'audit entry', ['kind', 'at', 'observation'], ['receiptId', 'reason']);
    const kind = enumValue(raw.kind, 'audit kind', ['formed', 'revised', 'issued', 'cancelled', 'satisfied', 'expired']) as IntentionAuditKind;
    const ref = parseReference(raw.observation);
    if (ref.digest === undefined) fail('invalid-snapshot', 'audit references require digests');
    return {
      kind,
      at: timestamp(raw.at, 'audit.at'),
      observation: ref,
      ...(raw.receiptId === undefined ? {} : { receiptId: text(raw.receiptId, 'audit.receiptId', 1_024) }),
      ...(raw.reason === undefined ? {} : { reason: text(raw.reason, 'audit.reason', 1_024) }),
    };
  });
  const issued = audit.filter((entry) => entry.kind === 'issued');
  if (audit[0]!.kind !== 'formed' || audit[0]!.at !== createdAt || !sameReference(audit[0]!.observation, formation)) {
    fail('invalid-snapshot', 'audit must begin with matching formation evidence');
  }
  if (audit.slice(1).some((entry) => entry.kind === 'formed')) fail('invalid-snapshot', 'duplicate formation audit');
  if (issued.length !== issuedObservationIds.length || issued.some((entry, index) => entry.observation.digest !== issuedObservationIds[index])) {
    fail('invalid-snapshot', 'issuance audit and recurring dedupe disagree');
  }
  if (occurrence === 'ONCE' && issued.length > 1) fail('invalid-snapshot', 'ONCE intention issued more than once');
  const terminalKinds: Partial<Record<IntentionStatus, IntentionAuditKind>> = { issued: 'issued', satisfied: 'satisfied', cancelled: 'cancelled', expired: 'expired' };
  const terminalKind = terminalKinds[status];
  if (status === 'pending' && terminalKind !== undefined) fail('invalid-snapshot', 'pending intention has terminal audit');
  if (terminalKind !== undefined && audit.at(-1)?.kind !== terminalKind) fail('invalid-snapshot', 'terminal status lacks matching audit');
  if (audit.slice(0, -1).some((entry) => ['cancelled', 'satisfied', 'expired'].includes(entry.kind))) fail('invalid-snapshot', 'terminal transition is not final');
  if (status === 'issued' && occurrence !== 'ONCE') fail('invalid-snapshot', 'RECURRING intention cannot remain issued');
  if ((status === 'cancelled' || status === 'expired') && occurrence === 'ONCE' && issued.length !== 0) {
    fail('invalid-snapshot', 'issued ONCE intention cannot be cancelled or expired');
  }
  const expectedRefs: ObservationReference[] = [];
  for (const entry of audit) {
    if (!expectedRefs.some((ref) => sameReference(ref, entry.observation))) expectedRefs.push(entry.observation);
  }
  if (expectedRefs.length !== evidenceRefs.length || expectedRefs.some((ref, index) => !sameReference(ref, evidenceRefs[index]!))) {
    fail('invalid-snapshot', 'evidence refs do not match audit history');
  }
  const condition = parseCondition(input.condition, maxEvidence, maxJsonBytes);
  const tenantId = optionalText(input.tenantId, 'tenantId');
  assertConditionSatisfiable(condition);
  assertConditionTenant(condition, tenantId);
  const generation = integer(input.generation, 'generation');
  const revision = integer(input.revision, 'revision');
  if (generation !== issued.length || revision !== audit.length - 1 || audit.at(-1)!.at !== updatedAt) {
    fail('invalid-snapshot', 'counters or updatedAt do not match audit history');
  }
  const lastIssuedAt = optionalTimestamp(input.lastIssuedAt, 'lastIssuedAt');
  const receiptId = input.issuanceReceiptId === undefined ? undefined : text(input.issuanceReceiptId, 'issuanceReceiptId', 1_024);
  if (issued.length === 0) {
    if (lastIssuedAt !== undefined || receiptId !== undefined) fail('invalid-snapshot', 'receipt without issuance');
  } else {
    const last = issued.at(-1)!;
    if (lastIssuedAt !== last.at || receiptId !== last.receiptId || !receiptId) fail('invalid-snapshot', 'issuance receipt mismatch');
  }
  if (audit.slice(1).some((entry) => entry.kind === 'issued' && !entry.receiptId)) fail('invalid-snapshot', 'issued audit requires receipt');
  return {
    id,
    objective,
    action: parseAction(input.action, maxJsonBytes),
    condition,
    occurrence,
    evidenceRefs,
    formation,
    createdAt,
    updatedAt,
    ...(tenantId === undefined ? {} : { tenantId }),
    status,
    issuedObservationIds,
    generation,
    revision,
    audit,
    ...(lastIssuedAt === undefined ? {} : { lastIssuedAt }),
    ...(receiptId === undefined ? {} : { issuanceReceiptId: receiptId }),
    ...(expiresAt === undefined ? {} : { expiresAt }),
  };
}

function parseStoredObservation(value: unknown, maxJsonBytes: number): StoredObservation {
  const stored = objectValue(value, 'stored observation', ['sequence', 'observation']);
  if (!isObject(stored.observation) || !Object.hasOwn(stored.observation, 'digest')) {
    fail('invalid-snapshot', 'stored observations require an explicit digest');
  }
  return { sequence: integer(stored.sequence, 'evidence sequence'), observation: normalizeObservation(stored.observation, maxJsonBytes) };
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sameReference(a: ObservationReference, b: ObservationReference): boolean {
  return a.source === b.source && a.observationId === b.observationId && a.receivedAt === b.receivedAt && a.digest === b.digest;
}

function jsonSubset(actual: JsonValue, expected: JsonValue): boolean {
  if (expected === null || typeof expected !== 'object') return canonicalJson(actual) === canonicalJson(expected);
  if (actual === null || typeof actual !== 'object' || Array.isArray(actual) !== Array.isArray(expected)) return false;
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && actual.length === expected.length && expected.every((value, index) => jsonSubset(actual[index]!, value));
  }
  const actualObject = actual as { [key: string]: JsonValue };
  return Object.entries(expected).every(([key, value]) => key in actualObject && jsonSubset(actualObject[key]!, value));
}

function jsonObject(value: unknown, label: string, maxJsonBytes: number): JsonObject {
  const parsed = jsonValue(value, label, maxJsonBytes, 0);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) fail('invalid-json', `${label} must be an object`);
  return parsed;
}

function jsonValue(value: unknown, label: string, maxJsonBytes: number, depth: number): JsonValue {
  if (depth > 32) fail('invalid-json', `${label} is too deeply nested`);
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('invalid-json', `${label} contains a non-finite number`);
    return value;
  }
  if (Array.isArray(value)) {
    const result: JsonValue[] = [];
    for (let index = 0; index < value.length; index += 1) {
      if (!(index in value)) fail('invalid-json', `${label} contains a sparse array`);
      result.push(jsonValue(value[index], label, maxJsonBytes, depth + 1));
    }
    assertJsonBound(result, label, maxJsonBytes);
    return result;
  }
  if (isObject(value)) {
    const result: { [key: string]: JsonValue } = {};
    for (const key of Object.keys(value)) {
      if (UNSAFE_KEYS.has(key)) fail('unsafe-json', `${label} contains unsafe key ${key}`);
      const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
      if (!('value' in descriptor)) fail('unsafe-json', `${label} contains an accessor`);
      result[key] = jsonValue(descriptor.value, label, maxJsonBytes, depth + 1);
    }
    assertJsonBound(result, label, maxJsonBytes);
    return result;
  }
  fail('invalid-json', `${label} contains a non-JSON value`);
}

function assertJsonBound(value: JsonValue, label: string, maxJsonBytes: number): void {
  if (Buffer.byteLength(canonicalJson(value), 'utf8') > maxJsonBytes) fail('json-bound', `${label} exceeds maxJsonBytes`);
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function intentionId(counter: number, formationDigest: string, objective: string): string {
  return `pmi_${counter.toString(36)}_${sha256(canonicalJson([counter, formationDigest, objective]))}`;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function objectValue(value: unknown, label: string, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!isObject(value)) fail('invalid-object', `${label} must be an object`);
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) fail('invalid-object', `${label} must be a plain object`);
  if (Object.getOwnPropertySymbols(value).length > 0) fail('invalid-object', `${label} contains symbols`);
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail('invalid-object', `${label} contains unknown field ${key}`);
    if (!Object.getOwnPropertyDescriptor(value, key) || !('value' in Object.getOwnPropertyDescriptor(value, key)!)) {
      fail('invalid-object', `${label} contains an accessor`);
    }
  }
  for (const key of required) if (!Object.hasOwn(value, key)) fail('invalid-object', `${label} is missing ${key}`);
  return value;
}

function text(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail('invalid-text', `${label} must be a nonempty bounded string`);
  return value;
}

function optionalText(value: unknown, label: string): string | undefined {
  return value === undefined ? undefined : text(value, label, 512);
}

function timestamp(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) fail('invalid-timestamp', `${label} must be a nonnegative safe integer`);
  return value;
}

function optionalTimestamp(value: unknown, label: string): number | undefined {
  return value === undefined ? undefined : timestamp(value, label);
}

function integer(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) fail('invalid-counter', `${label} must be a nonnegative safe integer`);
  return value;
}

function positiveInteger(value: number, label: string): number {
  const parsed = integer(value, label);
  if (parsed < 1) fail('invalid-config', `${label} must be positive`);
  return parsed;
}

function counter(value: unknown, label: string): number {
  const parsed = integer(value, label);
  if (parsed >= Number.MAX_SAFE_INTEGER) fail('invalid-counter', `${label} is exhausted`);
  return parsed;
}

function optionalDigest(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !DIGEST.test(value)) fail('invalid-digest', 'digest must be lowercase SHA-256 hex');
  return value;
}

function enumValue(value: unknown, label: string, allowed: readonly string[]): string {
  if (typeof value !== 'string' || !allowed.includes(value)) fail('invalid-enum', `${label} is invalid`);
  return value;
}

function fail(code: string, message: string): never {
  throw new ProspectiveMemoryError(code, message);
}

function errorCode(error: unknown): string {
  return error instanceof ProspectiveMemoryError ? error.code : 'invalid-observation';
}
