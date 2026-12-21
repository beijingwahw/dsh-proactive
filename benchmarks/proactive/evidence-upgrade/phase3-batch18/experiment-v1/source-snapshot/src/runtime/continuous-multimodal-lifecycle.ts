import {
  evaluateInterventionValue,
  hashDecisionPayload,
  type DecisionEvidence,
  type InterventionDecisionAudit,
  type InterventionValue,
} from './intervention-value-gate.js';
import {
  canonicalJson,
  MAX_DROPPED_SEQUENCES_PER_BATCH,
  MAX_OBSERVATIONS_PER_BATCH,
  observationDigest,
  sha256,
  validateBatch,
  type MultimodalObservation,
  type MultimodalObservationSource,
} from './multimodal-observation-source.js';

export interface ForecastTarget {
  id: string;
  probability: number;
  windowStartMs: number;
  windowEndMs: number;
}

export interface ForecastCommitment {
  id: string;
  streamId: string;
  tickAtMs: number;
  horizonStartMs: number;
  horizonEndMs: number;
  targets: ForecastTarget[];
}

export interface ContinuousMultimodalDecision {
  action: 'speak' | 'silence';
  text?: string;
  targets?: ForecastTarget[];
  value?: InterventionValue;
  evidence?: DecisionEvidence;
}

export interface DecisionContext {
  streamId: string;
  tickAtMs: number;
  horizonEndMs: number;
  observations: MultimodalObservation[];
  recentObservationMetadata: ObservationMetadata[];
  droppedSequences: number[];
  delayedCount: number;
  cumulativeDroppedCount: number;
  cumulativeDelayedCount: number;
}

export interface SpeakRequest {
  decisionId: string;
  forecastId: string;
  text: string;
  payload: Record<string, unknown>;
  observationReferences: ObservationMetadata[];
  atMs: number;
  signal: AbortSignal;
}

export interface ObservationMetadata {
  id: string;
  streamId: string;
  sequence: number;
  kind: 'video-frame' | 'audio-window';
  capturedAt: number;
  receivedAt: number;
  digest: string;
}

export interface DecisionRecord {
  id: string;
  forecastId: string;
  tickAtMs: number;
  action: 'speak' | 'silence';
  textDigest?: string;
  status: 'silent' | 'denied' | 'committed' | 'speaking' | 'uttered' | 'failed' | 'cancelled';
  reason?: string;
  valueAuditSha256?: string;
  valueAudit?: InterventionDecisionAudit;
  payloadSha256?: string;
  targetId?: string;
}

export interface SpeechRecord {
  decisionId: string;
  outcome: 'started' | 'uttered' | 'failed' | 'cancelled';
  atMs: number;
  utteredAt?: number;
}

export interface ContinuousOutcome {
  id: string;
  forecastId: string;
  targetId: string;
  occurredAt: number;
  availableAt: number;
}

export interface TickRecord {
  tickAtMs: number;
  status: 'scored' | 'source-error' | 'decision-error';
  cursor: string | null;
  forecastId?: string;
  decisionId?: string;
  observations: ObservationMetadata[];
  droppedSequences: number[];
  delayedCount: number;
  errorCode?: string;
}

export interface ClockSkipRecord {
  fromTickAtMs: number;
  skippedTickCount: number;
  nextTickAtMs: number;
}

type LedgerPayload =
  | { kind: 'forecast'; forecast: ForecastCommitment }
  | { kind: 'decision'; decision: DecisionRecord }
  | { kind: 'speech'; speech: SpeechRecord }
  | { kind: 'outcome'; outcome: ContinuousOutcome }
  | { kind: 'forecast-closed'; forecastId: string }
  | { kind: 'clock-skip'; skip: ClockSkipRecord }
  | { kind: 'tick'; tick: TickRecord };

interface LedgerEntry {
  sequence: number;
  kind: LedgerPayload['kind'];
  atMs: number;
  payload: LedgerPayload;
  previousHash: string;
  hash: string;
}

export interface ContinuousMultimodalOptions {
  source: MultimodalObservationSource;
  decide(context: DecisionContext, signal?: AbortSignal): ContinuousMultimodalDecision | Promise<ContinuousMultimodalDecision>;
  speak(request: SpeakRequest): Promise<{ utteredAt: number }>;
}

export interface ContinuousMultimodalConfig {
  streamId: string;
  startAtMs?: number;
  horizonMs?: number;
  maxHistory?: number;
  maxLedgerEntries?: number;
  maxCatchUpTicks?: number;
}

export interface TickResult {
  tickAtMs: number;
  status: TickRecord['status'];
  forecastId?: string;
  decisionId?: string;
  errorCode?: string;
}

export interface ContinuousMultimodalEvidence {
  streamId: string;
  forecasts: ForecastCommitment[];
  decisions: DecisionRecord[];
  speeches: SpeechRecord[];
  outcomes: ContinuousOutcome[];
  ticks: TickRecord[];
  closedForecasts: string[];
  clockSkips: ClockSkipRecord[];
  ledgerHead: string;
}

const SCHEMA_VERSION = 'dsh.continuous-multimodal.v2';
const TICK_INTERVAL_MS = 1000;
const DEFAULT_HORIZON_MS = 120_000;
const DEFAULT_MAX_HISTORY = 16;
const DEFAULT_MAX_LEDGER = 10_000;
const DEFAULT_MAX_CATCH_UP = 64;
const MAX_PENDING_OPERATIONS = 1024;
const MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024;
const MAX_LEDGER_BYTES = MAX_SNAPSHOT_BYTES - 64 * 1024;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const ZERO_HASH = sha256('dsh.continuous-multimodal.genesis');

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasKeys(value: Record<string, unknown>, allowed: readonly string[], required: readonly string[]): boolean {
  const allowedSet = new Set(allowed);
  return Object.keys(value).every((key) => allowedSet.has(key)) && required.every((key) => Object.hasOwn(value, key));
}

function safeInteger(value: unknown, minimum = 0): value is number {
  return Number.isSafeInteger(value) && (value as number) >= minimum;
}

function boundedString(value: unknown, max = 512): value is string {
  return typeof value === 'string' && value.length > 0 && Buffer.byteLength(value, 'utf8') <= max;
}

function clone<T>(value: T): T {
  return JSON.parse(canonicalJson(value)) as T;
}

function metadata(observation: MultimodalObservation): ObservationMetadata {
  return {
    id: observation.id,
    streamId: observation.streamId,
    sequence: observation.sequence,
    kind: observation.kind,
    capturedAt: observation.capturedAt,
    receivedAt: observation.receivedAt,
    digest: observationDigest(observation),
  };
}

function validateTargets(value: unknown, tickAtMs: number, horizonEndMs: number): ForecastTarget[] {
  if (!Array.isArray(value) || value.length > 32) throw new TypeError('Invalid forecast targets');
  const ids = new Set<string>();
  return value.map((target) => {
    if (!isRecord(target) || !hasKeys(target, ['id', 'probability', 'windowStartMs', 'windowEndMs'], ['id', 'probability', 'windowStartMs', 'windowEndMs'])
      || !boundedString(target.id, 128) || !ID.test(target.id) || ids.has(target.id)
      || typeof target.probability !== 'number' || !Number.isFinite(target.probability) || target.probability < 0 || target.probability > 1
      || !safeInteger(target.windowStartMs) || !safeInteger(target.windowEndMs)
      || target.windowStartMs < tickAtMs || target.windowEndMs <= target.windowStartMs || target.windowEndMs > horizonEndMs) {
      throw new TypeError('Invalid forecast target');
    }
    ids.add(target.id);
    return { id: target.id, probability: target.probability, windowStartMs: target.windowStartMs, windowEndMs: target.windowEndMs };
  });
}

function validateMetadata(value: unknown, streamId: string): ObservationMetadata {
  if (!isRecord(value) || !hasKeys(value, ['id', 'streamId', 'sequence', 'kind', 'capturedAt', 'receivedAt', 'digest'], ['id', 'streamId', 'sequence', 'kind', 'capturedAt', 'receivedAt', 'digest'])
    || !boundedString(value.id, 128) || !ID.test(value.id) || value.streamId !== streamId
    || !safeInteger(value.sequence, 1) || !['video-frame', 'audio-window'].includes(String(value.kind))
    || !safeInteger(value.capturedAt) || !safeInteger(value.receivedAt) || value.capturedAt > value.receivedAt
    || typeof value.digest !== 'string' || !/^[a-f0-9]{64}$/.test(value.digest)) {
    throw new TypeError('Invalid observation metadata');
  }
  return {
    id: value.id,
    streamId,
    sequence: value.sequence,
    kind: value.kind as ObservationMetadata['kind'],
    capturedAt: value.capturedAt,
    receivedAt: value.receivedAt,
    digest: value.digest,
  };
}

function validateDecisionRecord(value: unknown): DecisionRecord {
  if (!isRecord(value) || !hasKeys(value, ['id', 'forecastId', 'tickAtMs', 'action', 'textDigest', 'status', 'reason', 'valueAuditSha256', 'valueAudit', 'payloadSha256', 'targetId'], ['id', 'forecastId', 'tickAtMs', 'action', 'status'])
    || !boundedString(value.id, 128) || !ID.test(value.id) || !boundedString(value.forecastId, 128) || !ID.test(value.forecastId)
    || !safeInteger(value.tickAtMs) || !['speak', 'silence'].includes(String(value.action))
    || !['silent', 'denied', 'committed', 'speaking', 'uttered', 'failed', 'cancelled'].includes(String(value.status))
    || !(value.textDigest === undefined || (typeof value.textDigest === 'string' && /^[a-f0-9]{64}$/.test(value.textDigest)))
    || !(value.reason === undefined || (typeof value.reason === 'string' && value.reason.length <= 128))
    || !(value.valueAuditSha256 === undefined || (typeof value.valueAuditSha256 === 'string' && /^[a-f0-9]{64}$/.test(value.valueAuditSha256)))
    || !(value.payloadSha256 === undefined || (typeof value.payloadSha256 === 'string' && /^[a-f0-9]{64}$/.test(value.payloadSha256)))
    || !(value.targetId === undefined || (boundedString(value.targetId, 128) && ID.test(value.targetId)))) {
    throw new TypeError('Invalid decision record');
  }
  if (value.action === 'silence' && (value.status !== 'silent' || value.textDigest !== undefined || value.valueAuditSha256 !== undefined
    || value.valueAudit !== undefined || value.payloadSha256 !== undefined || value.targetId !== undefined)) {
    throw new TypeError('Invalid silence decision');
  }
  if (value.action === 'speak' && (value.status === 'silent' || value.textDigest === undefined || value.targetId === undefined)) {
    throw new TypeError('Speak decision is missing its text digest or has an invalid status');
  }
  if (value.action === 'speak' && value.status !== 'denied'
    && (value.valueAuditSha256 === undefined || value.payloadSha256 === undefined || !isRecord(value.valueAudit))) {
    throw new TypeError('Speak decision is missing its authorization audit');
  }
  if (value.valueAudit !== undefined) {
    if (!isRecord(value.valueAudit) || value.valueAuditSha256 === undefined
      || sha256(canonicalJson(value.valueAudit)) !== value.valueAuditSha256) {
      throw new TypeError('Invalid decision authorization audit');
    }
    if (isRecord(value.valueAudit.evidence) && value.valueAudit.evidence.deadlineAt !== undefined && !safeInteger(value.valueAudit.evidence.deadlineAt)) {
      throw new TypeError('Speech deadline must be a safe integer timestamp');
    }
    const recomputed = evaluateInterventionValue(value.valueAudit.value as InterventionValue, {
      evidence: value.valueAudit.evidence as DecisionEvidence,
      now: value.valueAudit.now as number,
      requireExecutionEvidence: true,
      payloadSha256: value.payloadSha256,
    });
    if (canonicalJson(recomputed) !== canonicalJson(value.valueAudit)
      || recomputed.winner !== 'execute' || !recomputed.selectable.execute
      || recomputed.evidence?.payloadSha256 !== value.payloadSha256
      || recomputed.now !== value.tickAtMs) {
      throw new TypeError('Decision authorization audit does not match the lifecycle gate');
    }
  }
  return clone(value) as unknown as DecisionRecord;
}

function validateSpeechRecord(value: unknown): SpeechRecord {
  if (!isRecord(value) || !hasKeys(value, ['decisionId', 'outcome', 'atMs', 'utteredAt'], ['decisionId', 'outcome', 'atMs'])
    || !boundedString(value.decisionId, 128) || !ID.test(value.decisionId)
    || !['started', 'uttered', 'failed', 'cancelled'].includes(String(value.outcome)) || !safeInteger(value.atMs)
    || !(value.utteredAt === undefined || (safeInteger(value.utteredAt) && value.utteredAt >= value.atMs))
    || (value.outcome === 'uttered' && value.utteredAt === undefined)
    || (value.outcome !== 'uttered' && value.utteredAt !== undefined)) {
    throw new TypeError('Invalid speech record');
  }
  return clone(value) as unknown as SpeechRecord;
}

function validateClockSkip(value: unknown): ClockSkipRecord {
  if (!isRecord(value) || !hasKeys(value, ['fromTickAtMs', 'skippedTickCount', 'nextTickAtMs'], ['fromTickAtMs', 'skippedTickCount', 'nextTickAtMs'])
    || !safeInteger(value.fromTickAtMs) || !safeInteger(value.skippedTickCount, 1) || !safeInteger(value.nextTickAtMs)
    || value.nextTickAtMs !== value.fromTickAtMs + value.skippedTickCount * TICK_INTERVAL_MS) {
    throw new TypeError('Invalid clock skip record');
  }
  return { fromTickAtMs: value.fromTickAtMs, skippedTickCount: value.skippedTickCount, nextTickAtMs: value.nextTickAtMs };
}

export class ContinuousMultimodalLifecycle {
  private readonly source: MultimodalObservationSource;
  private readonly decide: ContinuousMultimodalOptions['decide'];
  private readonly speak: ContinuousMultimodalOptions['speak'];
  private readonly streamId: string;
  private readonly startAtMs: number;
  private readonly horizonMs: number;
  private readonly maxHistory: number;
  private readonly maxLedgerEntries: number;
  private readonly maxCatchUpTicks: number;
  private cursor: string | null = null;
  private nextTickAtMs: number;
  private lastTickAtMs: number | null = null;
  private ledger: LedgerEntry[] = [];
  private ledgerBytes = 0;
  private forecasts = new Map<string, ForecastCommitment>();
  private decisions = new Map<string, DecisionRecord>();
  private speeches: SpeechRecord[] = [];
  private outcomes = new Map<string, ContinuousOutcome>();
  private closedForecasts = new Set<string>();
  private clockSkips: ClockSkipRecord[] = [];
  private ticks: TickRecord[] = [];
  private recentObservationMetadata: ObservationMetadata[] = [];
  private seenObservationDigests = new Set<string>();
  private seenObservationIds = new Set<string>();
  private seenObservationSequences = new Set<number>();
  private seenDroppedSequences = new Set<number>();
  private speechControllers = new Map<string, AbortController>();
  private operation: Promise<void> = Promise.resolve();
  private pendingOperations = 0;

  constructor(options: ContinuousMultimodalOptions, config: ContinuousMultimodalConfig) {
    if (!isRecord(config) || !boundedString(config.streamId, 128) || !ID.test(config.streamId)
      || !isRecord(options) || typeof options.source?.read !== 'function' || typeof options.decide !== 'function' || typeof options.speak !== 'function') {
      throw new TypeError('Invalid continuous multimodal lifecycle configuration');
    }
    const startAtMs = config.startAtMs ?? 0;
    const horizonMs = config.horizonMs ?? DEFAULT_HORIZON_MS;
    const maxHistory = config.maxHistory ?? DEFAULT_MAX_HISTORY;
    const maxLedgerEntries = config.maxLedgerEntries ?? DEFAULT_MAX_LEDGER;
    const maxCatchUpTicks = config.maxCatchUpTicks ?? DEFAULT_MAX_CATCH_UP;
    if (!safeInteger(startAtMs) || !safeInteger(horizonMs, 1) || !Number.isSafeInteger(startAtMs + horizonMs)
      || !safeInteger(maxHistory, 1) || maxHistory > 128
      || !safeInteger(maxLedgerEntries, 1) || maxLedgerEntries > 100_000 || !safeInteger(maxCatchUpTicks, 1) || maxCatchUpTicks > 10_000) {
      throw new TypeError('Invalid continuous multimodal lifecycle bounds');
    }
    this.source = options.source;
    this.decide = options.decide;
    this.speak = options.speak;
    this.streamId = config.streamId;
    this.startAtMs = startAtMs;
    this.horizonMs = horizonMs;
    this.maxHistory = maxHistory;
    this.maxLedgerEntries = maxLedgerEntries;
    this.maxCatchUpTicks = maxCatchUpTicks;
    this.nextTickAtMs = startAtMs;
  }

  async advance(nowMs: number, signal?: AbortSignal): Promise<TickResult[]> {
    if (!safeInteger(nowMs)) throw new TypeError('Invalid lifecycle clock');
    return this.enqueue(() => this.advanceInternal(nowMs, signal));
  }

  async cancel(decisionId: string, atMs: number, reason = 'cancelled'): Promise<boolean> {
    if (!boundedString(decisionId, 128) || !safeInteger(atMs) || typeof reason !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(reason)) {
      throw new TypeError('Invalid cancellation');
    }
    const current = this.decisions.get(decisionId);
    if (current === undefined || !['committed', 'speaking'].includes(current.status) || atMs < current.tickAtMs) return false;
    const deadlineAt = current.valueAudit?.evidence?.deadlineAt;
    if (reason === 'DEADLINE_EXCEEDED' && (current.status !== 'speaking' || deadlineAt === undefined || atMs !== deadlineAt)) return false;
    const deadlineExpired = current.status === 'speaking' && deadlineAt !== undefined && atMs >= deadlineAt;
    const terminalAtMs = deadlineExpired ? deadlineAt : atMs;
    const terminalReason = deadlineExpired ? 'DEADLINE_EXCEEDED' : reason;
    if (current.status === 'speaking') this.assertProjectedCapacity([
      { kind: 'decision', decision: { ...current, status: 'cancelled', reason: terminalReason } },
      { kind: 'speech', speech: { decisionId, outcome: 'cancelled', atMs: terminalAtMs } },
    ], terminalAtMs);
    else this.assertCapacity(1);
    this.append({ kind: 'decision', decision: { ...current, status: 'cancelled', reason: terminalReason } }, terminalAtMs);
    if (current.status === 'speaking') this.append({ kind: 'speech', speech: { decisionId, outcome: 'cancelled', atMs: terminalAtMs } }, terminalAtMs);
    this.speechControllers.get(decisionId)?.abort(new Error(terminalReason));
    return true;
  }

  async reconcile(forecastId: string, outcomes: ContinuousOutcome[], availableAt: number, nowMs: number): Promise<void> {
    if (!boundedString(forecastId, 128) || !Array.isArray(outcomes) || !safeInteger(availableAt) || !safeInteger(nowMs)) {
      throw new TypeError('Invalid outcome reconciliation');
    }
    await this.enqueue(() => this.reconcileInternal(forecastId, outcomes, availableAt, nowMs));
  }

  private enqueue<T>(operation: () => T | Promise<T>): Promise<T> {
    if (this.pendingOperations >= MAX_PENDING_OPERATIONS) return Promise.reject(new TypeError('Lifecycle operation queue limit reached'));
    this.pendingOperations += 1;
    const run = this.operation.then(operation);
    this.operation = run.then(() => { this.pendingOperations -= 1; }, () => { this.pendingOperations -= 1; });
    return run;
  }

  evidence(): ContinuousMultimodalEvidence {
    return {
      streamId: this.streamId,
      forecasts: [...this.forecasts.values()].map(clone),
      decisions: [...this.decisions.values()].map(clone),
      speeches: this.speeches.map(clone),
      outcomes: [...this.outcomes.values()].map(clone),
      closedForecasts: [...this.closedForecasts].sort(),
      ticks: this.ticks.map(clone),
      clockSkips: this.clockSkips.map(clone),
      ledgerHead: this.ledger.at(-1)?.hash ?? ZERO_HASH,
    };
  }

  serialize(): string {
    if (this.pendingOperations > 0 || this.speechControllers.size > 0 || [...this.decisions.values()].some((decision) => decision.status === 'speaking')) {
      throw new TypeError('Cannot snapshot while lifecycle work is active');
    }
    const serialized = canonicalJson({
      schemaVersion: SCHEMA_VERSION,
      streamId: this.streamId,
      startAtMs: this.startAtMs,
      tickIntervalMs: TICK_INTERVAL_MS,
      horizonMs: this.horizonMs,
      maxHistory: this.maxHistory,
      cursor: this.cursor,
      nextTickAtMs: this.nextTickAtMs,
      lastTickAtMs: this.lastTickAtMs,
      ledger: this.ledger,
    });
    if (Buffer.byteLength(serialized, 'utf8') > MAX_SNAPSHOT_BYTES) throw new TypeError('Lifecycle snapshot size limit exceeded');
    return serialized;
  }

  deserialize(serialized: string): void {
    if (typeof serialized !== 'string' || Buffer.byteLength(serialized, 'utf8') > MAX_SNAPSHOT_BYTES) throw new TypeError('Invalid lifecycle snapshot size');
    if (this.pendingOperations > 0 || this.speechControllers.size > 0) throw new TypeError('Cannot restore lifecycle with pending operations');
    const root: unknown = JSON.parse(serialized);
    if (!isRecord(root) || !hasKeys(root, ['schemaVersion', 'streamId', 'startAtMs', 'tickIntervalMs', 'horizonMs', 'maxHistory', 'cursor', 'nextTickAtMs', 'lastTickAtMs', 'ledger'], ['schemaVersion', 'streamId', 'startAtMs', 'tickIntervalMs', 'horizonMs', 'maxHistory', 'cursor', 'nextTickAtMs', 'lastTickAtMs', 'ledger'])
      || root.schemaVersion !== SCHEMA_VERSION || root.streamId !== this.streamId || root.startAtMs !== this.startAtMs
      || root.tickIntervalMs !== TICK_INTERVAL_MS || root.horizonMs !== this.horizonMs || root.maxHistory !== this.maxHistory
      || !(root.cursor === null || boundedString(root.cursor)) || !safeInteger(root.nextTickAtMs)
      || !(root.lastTickAtMs === null || safeInteger(root.lastTickAtMs)) || !Array.isArray(root.ledger)
      || root.ledger.length > this.maxLedgerEntries) {
      throw new TypeError('Invalid or incompatible lifecycle snapshot');
    }
    const restored = this.emptyState();
    let previousHash = ZERO_HASH;
    for (const [index, value] of root.ledger.entries()) {
      if (!isRecord(value) || !hasKeys(value, ['sequence', 'kind', 'atMs', 'payload', 'previousHash', 'hash'], ['sequence', 'kind', 'atMs', 'payload', 'previousHash', 'hash'])
        || value.sequence !== index + 1 || typeof value.kind !== 'string' || !safeInteger(value.atMs) || value.previousHash !== previousHash
        || typeof value.hash !== 'string' || !/^[a-f0-9]{64}$/.test(value.hash)) {
        throw new TypeError('Invalid lifecycle ledger entry');
      }
      const payload = this.validatePayload(value.payload);
      if (value.kind !== payload.kind) throw new TypeError('Lifecycle ledger kind mismatch');
      const expectedHash = sha256(canonicalJson({ sequence: index + 1, kind: value.kind, atMs: value.atMs, payload, previousHash }));
      if (value.hash !== expectedHash) throw new TypeError('Lifecycle ledger hash mismatch');
      restored.ledger.push({ sequence: index + 1, kind: value.kind, atMs: value.atMs, payload, previousHash, hash: value.hash });
      restored.ledgerBytes += Buffer.byteLength(canonicalJson(restored.ledger.at(-1)), 'utf8');
      if (restored.ledgerBytes > MAX_LEDGER_BYTES) throw new TypeError('Lifecycle ledger byte limit exceeded');
      this.applyRestored(restored, payload, value.atMs);
      previousHash = value.hash;
    }
    if (root.nextTickAtMs !== restored.nextTickAtMs || root.lastTickAtMs !== restored.lastTickAtMs || root.cursor !== restored.cursor) {
      throw new TypeError(`Lifecycle snapshot state does not match its ledger: ${JSON.stringify({ root: { cursor: root.cursor, nextTickAtMs: root.nextTickAtMs, lastTickAtMs: root.lastTickAtMs }, restored: { cursor: restored.cursor, nextTickAtMs: restored.nextTickAtMs, lastTickAtMs: restored.lastTickAtMs } })}`);
    }
    const scoredTicks = restored.ticks.filter((tick) => tick.status === 'scored');
    if (scoredTicks.length !== restored.forecasts.size || scoredTicks.length !== restored.decisions.size
      || new Set(scoredTicks.map((tick) => tick.forecastId)).size !== scoredTicks.length
      || new Set(scoredTicks.map((tick) => tick.decisionId)).size !== scoredTicks.length || scoredTicks.some((tick) => {
      const forecast = restored.forecasts.get(tick.forecastId!);
      const decision = restored.decisions.get(tick.decisionId!);
      return forecast === undefined || decision === undefined || forecast.tickAtMs !== tick.tickAtMs
        || decision.forecastId !== forecast.id || decision.tickAtMs !== tick.tickAtMs;
    }) || [...restored.decisions.values()].some((decision) => ['committed', 'speaking'].includes(decision.status))
    || [...restored.decisions.values()].some((decision) => {
      if (decision.action !== 'speak' || !['uttered', 'failed', 'cancelled'].includes(decision.status)) return false;
      const records = restored.speeches.filter((speech) => speech.decisionId === decision.id);
      const terminalDecisionEntry = restored.ledger.filter((entry) => entry.payload.kind === 'decision' && entry.payload.decision.id === decision.id).at(-1);
      const deadlineAt = decision.valueAudit?.evidence?.deadlineAt;
      return records.length !== 2 || records[0].outcome !== 'started' || records[1].outcome !== decision.status
        || records[0].atMs !== decision.tickAtMs || records[1].atMs < records[0].atMs
        || terminalDecisionEntry?.atMs !== records[1].atMs
        || (decision.status === 'cancelled' && deadlineAt !== undefined && records[1].atMs > deadlineAt)
        || (decision.status === 'cancelled' && decision.reason === 'DEADLINE_EXCEEDED'
          && (deadlineAt === undefined || records[1].atMs !== deadlineAt))
        || (records[1].outcome === 'uttered' && deadlineAt !== undefined
          && records[1].utteredAt! > deadlineAt);
    })) {
      throw new TypeError('Lifecycle snapshot contains incomplete or active decisions');
    }
    this.ledger = restored.ledger;
    this.ledgerBytes = restored.ledgerBytes;
    this.forecasts = restored.forecasts;
    this.decisions = restored.decisions;
    this.speeches = restored.speeches;
    this.outcomes = restored.outcomes;
    this.closedForecasts = restored.closedForecasts;
    this.clockSkips = restored.clockSkips;
    this.ticks = restored.ticks;
    this.recentObservationMetadata = restored.recentObservationMetadata;
    this.seenObservationDigests = restored.seenObservationDigests;
    this.seenObservationIds = restored.seenObservationIds;
    this.seenObservationSequences = restored.seenObservationSequences;
    this.seenDroppedSequences = restored.seenDroppedSequences;
    this.cursor = restored.cursor;
    this.nextTickAtMs = restored.nextTickAtMs;
    this.lastTickAtMs = restored.lastTickAtMs;
    this.speechControllers.clear();
  }

  private async advanceInternal(nowMs: number, signal?: AbortSignal): Promise<TickResult[]> {
    if (signal?.aborted) throw new DOMException('Lifecycle advance aborted', 'AbortError');
    const results: TickResult[] = [];
    while (this.nextTickAtMs <= nowMs) {
      const due = Math.floor((nowMs - this.nextTickAtMs) / TICK_INTERVAL_MS) + 1;
      if (due > this.maxCatchUpTicks) {
        const skippedTickCount = due - this.maxCatchUpTicks;
        const fromTickAtMs = this.nextTickAtMs;
        const nextTickAtMs = fromTickAtMs + skippedTickCount * TICK_INTERVAL_MS;
        this.append({ kind: 'clock-skip', skip: { fromTickAtMs, skippedTickCount, nextTickAtMs } }, nowMs);
        continue;
      }
      results.push(await this.processTick(this.nextTickAtMs, nowMs, signal));
    }
    return results;
  }

  private async processTick(tickAtMs: number, nowMs: number, signal?: AbortSignal): Promise<TickResult> {
    if (!Number.isSafeInteger(tickAtMs + this.horizonMs) || !Number.isSafeInteger(tickAtMs + TICK_INTERVAL_MS)) {
      throw new TypeError('Lifecycle clock overflow');
    }
    let batch: ReturnType<typeof validateBatch>;
    let observationMetadata: ObservationMetadata[];
    try {
      batch = validateBatch(await this.source.read(this.cursor, tickAtMs, signal), this.streamId, tickAtMs);
      observationMetadata = this.prepareBatch(batch);
    } catch (error) {
      const errorCode = signal?.aborted ? 'ABORTED' : 'SOURCE_ERROR';
      this.assertCapacity(1);
      this.append({ kind: 'tick', tick: { tickAtMs, status: 'source-error', cursor: this.cursor, observations: [], droppedSequences: [], delayedCount: 0, errorCode } }, tickAtMs);
      if (signal?.aborted) throw error;
      return { tickAtMs, status: 'source-error', errorCode };
    }

    const recentObservationMetadata = [...observationMetadata, ...this.recentObservationMetadata].slice(0, this.maxHistory);
    const cumulativeDelayedCount = this.ticks.reduce((sum, entry) => sum + entry.delayedCount, batch.delayedCount);
    let decision: ContinuousMultimodalDecision;
    try {
      const materialized = structuredClone(await this.decide({
        streamId: this.streamId,
        tickAtMs,
        horizonEndMs: tickAtMs + this.horizonMs,
        observations: batch.observations,
        recentObservationMetadata: recentObservationMetadata.map((entry) => ({ ...entry })),
        droppedSequences: [...batch.droppedSequences],
        delayedCount: batch.delayedCount,
        cumulativeDroppedCount: this.seenDroppedSequences.size + batch.droppedSequences.length,
        cumulativeDelayedCount,
      }, signal));
      decision = materialized;
      this.validateDecision(decision, tickAtMs);
    } catch (error) {
      const tick: TickRecord = { tickAtMs, status: 'decision-error', cursor: batch.cursor, observations: observationMetadata, droppedSequences: batch.droppedSequences, delayedCount: batch.delayedCount, errorCode: 'DECISION_ERROR' };
      this.assertProjectedCapacity([{ kind: 'tick', tick }], tickAtMs);
      this.append({ kind: 'tick', tick }, tickAtMs);
      this.commitBatch(batch, observationMetadata, recentObservationMetadata);
      if (signal?.aborted) throw error;
      return { tickAtMs, status: 'decision-error', errorCode: 'DECISION_ERROR' };
    }

    const forecast: ForecastCommitment = {
      id: `f_${sha256(`${this.streamId}\0${tickAtMs}`)}`,
      streamId: this.streamId,
      tickAtMs,
      horizonStartMs: tickAtMs,
      horizonEndMs: tickAtMs + this.horizonMs,
      targets: clone(decision.targets ?? []),
    };
    const baseDecision: DecisionRecord = {
      id: `d_${sha256(`${forecast.id}\0${decision.action}\0${decision.text ?? ''}`)}`,
      forecastId: forecast.id,
      tickAtMs,
      action: decision.action,
      ...(decision.action === 'speak' ? { textDigest: sha256(decision.text!), targetId: decision.targets![0].id } : {}),
      status: decision.action === 'silence' ? 'silent' : 'committed',
    };
    const tick: TickRecord = {
      tickAtMs,
      status: 'scored',
      cursor: batch.cursor,
      forecastId: forecast.id,
      decisionId: baseDecision.id,
      observations: observationMetadata,
      droppedSequences: batch.droppedSequences,
      delayedCount: batch.delayedCount,
    };
    if (decision.action === 'silence') {
      this.assertProjectedCapacity([{ kind: 'forecast', forecast }, { kind: 'decision', decision: baseDecision }, { kind: 'tick', tick }], tickAtMs);
      this.append({ kind: 'forecast', forecast }, tickAtMs);
      this.append({ kind: 'decision', decision: baseDecision }, tickAtMs);
    } else {
      const payload = { text: decision.text!, textDigest: baseDecision.textDigest!, forecastId: forecast.id, targetId: forecast.targets[0].id, observationDigests: observationMetadata.map((entry) => entry.digest) };
      const payloadSha256 = hashDecisionPayload({ textDigest: baseDecision.textDigest!, forecastId: forecast.id, targetId: forecast.targets[0].id, observationDigests: payload.observationDigests });
      let audit: InterventionDecisionAudit | undefined;
      let gateError = false;
      try {
        audit = evaluateInterventionValue(decision.value!, {
          evidence: decision.evidence,
          now: tickAtMs,
          requireExecutionEvidence: true,
          payloadSha256,
        });
      } catch {
        gateError = true;
      }
      if (gateError || audit === undefined) {
        const denied: DecisionRecord = { ...baseDecision, status: 'denied', reason: 'VALUE_GATE_ERROR' };
        this.assertProjectedCapacity([{ kind: 'forecast', forecast }, { kind: 'decision', decision: denied }, { kind: 'tick', tick }], tickAtMs);
        this.append({ kind: 'forecast', forecast }, tickAtMs);
        this.append({ kind: 'decision', decision: denied }, tickAtMs);
      } else {
        const authorizedDecision: DecisionRecord = { ...baseDecision, valueAuditSha256: sha256(canonicalJson(audit)), valueAudit: audit, payloadSha256 };
        if (audit.winner !== 'execute' || !audit.selectable.execute) {
          const denied: DecisionRecord = { ...baseDecision, status: 'denied', reason: (audit.executionBlockers.join(',') || 'VALUE_GATE_DENIED').slice(0, 128) };
          this.assertProjectedCapacity([{ kind: 'forecast', forecast }, { kind: 'decision', decision: denied }, { kind: 'tick', tick }], tickAtMs);
          this.append({ kind: 'forecast', forecast }, tickAtMs);
          this.append({ kind: 'decision', decision: denied }, tickAtMs);
        } else {
          const terminalAtMs = Number.MAX_SAFE_INTEGER;
          this.assertProjectedCapacity([
            { kind: 'forecast', forecast },
            { kind: 'decision', decision: authorizedDecision },
            { kind: 'decision', decision: { ...authorizedDecision, status: 'speaking' } },
            { kind: 'speech', speech: { decisionId: authorizedDecision.id, outcome: 'started', atMs: tickAtMs } },
            { kind: 'decision', decision: { ...authorizedDecision, status: 'cancelled', reason: 'R'.repeat(128) } },
            { kind: 'speech', speech: { decisionId: authorizedDecision.id, outcome: 'cancelled', atMs: terminalAtMs } },
            { kind: 'tick', tick },
          ], tickAtMs, [tickAtMs, tickAtMs, tickAtMs, tickAtMs, terminalAtMs, terminalAtMs, tickAtMs]);
          this.append({ kind: 'forecast', forecast }, tickAtMs);
          await this.issueSpeech(authorizedDecision, payload, observationMetadata, tickAtMs, nowMs, signal);
        }
      }
    }
    this.append({ kind: 'tick', tick }, tickAtMs);
    this.commitBatch(batch, observationMetadata, recentObservationMetadata);
    if (signal?.aborted) throw new DOMException('Lifecycle advance aborted', 'AbortError');
    return { tickAtMs, status: tick.status, forecastId: forecast.id, decisionId: baseDecision.id };
  }

  private async issueSpeech(decision: DecisionRecord, payload: Record<string, unknown>, references: ObservationMetadata[], atMs: number, nowMs: number, signal?: AbortSignal): Promise<void> {
    const current = this.decisions.get(decision.id);
    if (current !== undefined && current.status !== 'committed') return;
    this.append({ kind: 'decision', decision }, atMs);
    this.append({ kind: 'decision', decision: { ...decision, status: 'speaking' } }, atMs);
    const controller = new AbortController();
    this.speechControllers.set(decision.id, controller);
    this.append({ kind: 'speech', speech: { decisionId: decision.id, outcome: 'started', atMs } }, atMs);
    let resolveAbort!: () => void;
    const aborted = new Promise<{ aborted: true }>((resolve) => { resolveAbort = () => resolve({ aborted: true }); });
    controller.signal.addEventListener('abort', resolveAbort, { once: true });
    const deadlineAt = decision.valueAudit?.evidence?.deadlineAt;
    let deadlineExceeded = false;
    const appendCancellation = () => {
      if (this.decisions.get(decision.id)?.status !== 'speaking') return;
      const terminalAtMs = deadlineExceeded && deadlineAt !== undefined ? deadlineAt : atMs;
      this.append({ kind: 'decision', decision: { ...decision, status: 'cancelled', reason: deadlineExceeded ? 'DEADLINE_EXCEEDED' : 'CANCELLED' } }, terminalAtMs);
      this.append({ kind: 'speech', speech: { decisionId: decision.id, outcome: 'cancelled', atMs: terminalAtMs } }, terminalAtMs);
    };
    const onAbort = () => {
      appendCancellation();
      controller.abort(signal?.reason);
    };
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
    let deadlineRemainingMs = deadlineAt === undefined ? 0 : deadlineAt - nowMs;
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    const armDeadline = () => {
      if (deadlineAt === undefined || controller.signal.aborted) return;
      if (deadlineRemainingMs <= 0) {
        deadlineExceeded = true;
        appendCancellation();
        controller.abort(new Error('DEADLINE_EXCEEDED'));
        return;
      }
      const delayMs = Math.min(deadlineRemainingMs, 2_147_483_647);
      deadlineRemainingMs -= delayMs;
      deadlineTimer = setTimeout(armDeadline, delayMs);
    };
    armDeadline();
    try {
      if (controller.signal.aborted) {
        appendCancellation();
        return;
      }
      if (signal?.aborted) throw signal.reason;
      const speech = Promise.resolve().then(() => {
        if (controller.signal.aborted) throw controller.signal.reason;
        return this.speak({
          decisionId: decision.id,
          forecastId: decision.forecastId,
          text: payload.text as string,
          payload: clone(payload),
          observationReferences: clone(references),
          atMs,
          signal: controller.signal,
        });
      });
      const result = await Promise.race([speech, aborted]);
      if ('aborted' in result || this.decisions.get(decision.id)?.status !== 'speaking') {
        appendCancellation();
        return;
      }
      if (!isRecord(result)) {
        this.append({ kind: 'decision', decision: { ...decision, status: 'failed', reason: 'SPEAK_ERROR' } }, atMs);
        this.append({ kind: 'speech', speech: { decisionId: decision.id, outcome: 'failed', atMs } }, atMs);
        return;
      }
      const utteredAt = result.utteredAt;
      if (!safeInteger(utteredAt) || utteredAt < atMs || utteredAt > nowMs) {
        this.append({ kind: 'decision', decision: { ...decision, status: 'failed', reason: 'SPEAK_ERROR' } }, atMs);
        this.append({ kind: 'speech', speech: { decisionId: decision.id, outcome: 'failed', atMs } }, atMs);
        return;
      }
      if (deadlineAt !== undefined && utteredAt > deadlineAt) {
        deadlineExceeded = true;
        appendCancellation();
        controller.abort(new Error('DEADLINE_EXCEEDED'));
        return;
      }
      this.append({ kind: 'decision', decision: { ...decision, status: 'uttered' } }, utteredAt);
      this.append({ kind: 'speech', speech: { decisionId: decision.id, outcome: 'uttered', atMs: utteredAt, utteredAt } }, utteredAt);
    } catch (error) {
      if (this.decisions.get(decision.id)?.status === 'speaking') {
        if (deadlineExceeded) appendCancellation();
        else {
          const outcome = controller.signal.aborted ? 'cancelled' : 'failed';
          this.append({ kind: 'decision', decision: { ...decision, status: outcome, reason: outcome === 'cancelled' ? 'CANCELLED' : 'SPEAK_ERROR' } }, atMs);
          this.append({ kind: 'speech', speech: { decisionId: decision.id, outcome, atMs } }, atMs);
        }
      }
    } finally {
      if (deadlineTimer !== undefined) clearTimeout(deadlineTimer);
      signal?.removeEventListener('abort', onAbort);
      controller.signal.removeEventListener('abort', resolveAbort);
      if (this.speechControllers.get(decision.id) === controller) this.speechControllers.delete(decision.id);
    }
  }

  private reconcileInternal(forecastId: string, values: ContinuousOutcome[], availableAt: number, nowMs: number): void {
    const forecast = this.forecasts.get(forecastId);
    if (forecast === undefined) throw new TypeError('Unknown forecast');
    if (this.closedForecasts.has(forecastId)) throw new TypeError('Forecast outcome window is already closed');
    if (availableAt < forecast.horizonEndMs || nowMs < availableAt) throw new TypeError('Outcome window is not stably closed');
    const ids = new Set<string>();
    const targets = new Set<string>();
    const outcomes = values.map((value) => {
      if (!isRecord(value) || !hasKeys(value, ['id', 'forecastId', 'targetId', 'occurredAt', 'availableAt'], ['id', 'forecastId', 'targetId', 'occurredAt', 'availableAt'])
        || !boundedString(value.id, 128) || !ID.test(value.id) || value.forecastId !== forecastId
        || !boundedString(value.targetId, 128) || !forecast.targets.some((target) => target.id === value.targetId)
        || !safeInteger(value.occurredAt) || !safeInteger(value.availableAt) || value.availableAt !== availableAt
        || value.occurredAt < forecast.horizonStartMs || value.occurredAt > forecast.horizonEndMs || value.occurredAt > availableAt
        || ids.has(value.id) || targets.has(value.targetId) || this.outcomes.has(value.id)) {
        throw new TypeError('Invalid or duplicate outcome');
      }
      ids.add(value.id);
      targets.add(value.targetId);
      return clone(value) as unknown as ContinuousOutcome;
    });
    this.assertProjectedCapacity([
      ...outcomes.map((outcome): LedgerPayload => ({ kind: 'outcome', outcome })),
      { kind: 'forecast-closed', forecastId },
    ], availableAt);
    for (const outcome of outcomes) this.append({ kind: 'outcome', outcome }, availableAt);
    this.append({ kind: 'forecast-closed', forecastId }, availableAt);
  }

  private prepareBatch(batch: ReturnType<typeof validateBatch>): ObservationMetadata[] {
    const ids = new Set<string>();
    const sequences = new Set<number>();
    const digests = new Set<string>();
    const dropped = new Set<number>();
    for (const sequence of batch.droppedSequences) {
      if (dropped.has(sequence) || this.seenDroppedSequences.has(sequence) || this.seenObservationSequences.has(sequence)) throw new TypeError('Dropped sequence replayed after cursor');
      dropped.add(sequence);
    }
    return batch.observations.map((observation) => {
      const digest = observationDigest(observation);
      if (ids.has(observation.id) || sequences.has(observation.sequence) || digests.has(digest)
        || this.seenObservationIds.has(observation.id) || this.seenObservationSequences.has(observation.sequence)
        || this.seenObservationDigests.has(digest) || dropped.has(observation.sequence) || this.seenDroppedSequences.has(observation.sequence)) {
        throw new TypeError('Observation replayed after cursor');
      }
      ids.add(observation.id);
      sequences.add(observation.sequence);
      digests.add(digest);
      return metadata(observation);
    });
  }

  private commitBatch(batch: ReturnType<typeof validateBatch>, observationMetadata: ObservationMetadata[], recent: ObservationMetadata[]): void {
    this.cursor = batch.cursor;
    for (const entry of observationMetadata) {
      this.seenObservationDigests.add(entry.digest);
      this.seenObservationIds.add(entry.id);
      this.seenObservationSequences.add(entry.sequence);
    }
    for (const sequence of batch.droppedSequences) this.seenDroppedSequences.add(sequence);
    this.recentObservationMetadata = recent;
  }

  private validateDecision(value: unknown, tickAtMs: number): asserts value is ContinuousMultimodalDecision {
    if (!isRecord(value) || !hasKeys(value, ['action', 'text', 'targets', 'value', 'evidence'], ['action'])
      || !['speak', 'silence'].includes(String(value.action))) throw new TypeError('Invalid lifecycle decision');
    validateTargets(value.targets ?? [], tickAtMs, tickAtMs + this.horizonMs);
    if (value.action === 'speak' && (typeof value.text !== 'string' || value.text.trim().length === 0 || Buffer.byteLength(value.text, 'utf8') > 100_000
      || !Array.isArray(value.targets) || value.targets.length !== 1)) {
      throw new TypeError('Speak decision requires bounded text and exactly one forecast target');
    }
    if (value.action === 'silence' && (value.text !== undefined || value.value !== undefined || value.evidence !== undefined)) {
      throw new TypeError('Silence decision cannot carry speech authority');
    }
    if (value.action === 'speak' && isRecord(value.evidence) && value.evidence.deadlineAt !== undefined && !safeInteger(value.evidence.deadlineAt)) {
      throw new TypeError('Speech deadline must be a safe integer timestamp');
    }
  }

  private assertCapacity(required: number): void {
    if (this.ledger.length + required > this.maxLedgerEntries) throw new TypeError('Lifecycle ledger limit reached');
  }

  private assertProjectedCapacity(payloads: LedgerPayload[], atMs: number, timestamps: number[] = payloads.map(() => atMs)): void {
    this.assertCapacity(payloads.length);
    const previousHash = this.ledger.at(-1)?.hash ?? ZERO_HASH;
    let projectedBytes = this.ledgerBytes;
    for (const [index, payload] of payloads.entries()) {
      const sequence = this.ledger.length + index + 1;
      const timestamp = timestamps[index] ?? atMs;
      if (!safeInteger(timestamp)) throw new TypeError('Invalid projected ledger timestamp');
      projectedBytes += Buffer.byteLength(canonicalJson({ sequence, kind: payload.kind, atMs: timestamp, payload, previousHash, hash: ZERO_HASH }), 'utf8');
    }
    if (projectedBytes > MAX_LEDGER_BYTES) throw new TypeError('Lifecycle ledger byte limit reached');
  }

  private append(payload: LedgerPayload, atMs: number): void {
    if (!safeInteger(atMs)) throw new TypeError('Invalid ledger timestamp');
    this.assertCapacity(1);
    const normalized = this.validatePayload(payload);
    const previousHash = this.ledger.at(-1)?.hash ?? ZERO_HASH;
    const sequence = this.ledger.length + 1;
    const hash = sha256(canonicalJson({ sequence, kind: normalized.kind, atMs, payload: normalized, previousHash }));
    const entry: LedgerEntry = { sequence, kind: normalized.kind, atMs, payload: normalized, previousHash, hash };
    const entryBytes = Buffer.byteLength(canonicalJson(entry), 'utf8');
    if (this.ledgerBytes + entryBytes > MAX_LEDGER_BYTES) throw new TypeError('Lifecycle ledger byte limit reached');
    this.applyPayload(normalized, atMs);
    this.ledger.push(entry);
    this.ledgerBytes += entryBytes;
  }

  private applyPayload(payload: LedgerPayload, atMs?: number): void {
    switch (payload.kind) {
      case 'forecast':
        if (this.forecasts.has(payload.forecast.id) || atMs !== payload.forecast.tickAtMs || payload.forecast.tickAtMs !== this.nextTickAtMs) throw new TypeError('Duplicate or non-causal forecast commitment');
        this.forecasts.set(payload.forecast.id, clone(payload.forecast));
        return;
      case 'decision': {
        const previous = this.decisions.get(payload.decision.id);
        if (previous === undefined) {
          const forecast = this.forecasts.get(payload.decision.forecastId);
          if (forecast === undefined || forecast.tickAtMs !== payload.decision.tickAtMs || atMs !== payload.decision.tickAtMs
            || (payload.decision.action === 'speak' && (forecast.targets.length !== 1 || payload.decision.targetId !== forecast.targets[0].id))
            || !['silent', 'denied', 'committed'].includes(payload.decision.status)) throw new TypeError('Invalid initial decision');
        } else if (!this.validDecisionTransition(previous, payload.decision)
          || (payload.decision.status === 'speaking' && atMs !== payload.decision.tickAtMs)) {
          throw new TypeError('Invalid decision transition');
        }
        this.decisions.set(payload.decision.id, clone(payload.decision));
        return;
      }
      case 'speech': {
        const decision = this.decisions.get(payload.speech.decisionId);
        if (decision === undefined || decision.action !== 'speak') throw new TypeError('Speech references an unknown decision');
        const prior = this.speeches.filter((entry) => entry.decisionId === decision.id);
        if (payload.speech.outcome === 'started') {
          if (decision.status !== 'speaking' || prior.length !== 0 || payload.speech.atMs !== decision.tickAtMs) throw new TypeError('Invalid speech start');
        } else if (decision.status !== payload.speech.outcome || prior.length !== 1 || prior[0].outcome !== 'started'
          || payload.speech.atMs < prior[0].atMs || atMs !== payload.speech.atMs) {
          throw new TypeError('Invalid speech terminal transition');
        }
        this.speeches.push(clone(payload.speech));
        return;
      }
      case 'outcome': {
        const forecast = this.forecasts.get(payload.outcome.forecastId);
        if (forecast === undefined || !forecast.targets.some((target) => target.id === payload.outcome.targetId)
          || !this.ticks.some((tick) => tick.status === 'scored' && tick.forecastId === forecast.id)
          || payload.outcome.occurredAt < forecast.horizonStartMs || payload.outcome.occurredAt > forecast.horizonEndMs
          || payload.outcome.occurredAt > payload.outcome.availableAt || payload.outcome.availableAt < forecast.horizonEndMs
          || payload.outcome.availableAt !== atMs || this.outcomes.has(payload.outcome.id) || this.closedForecasts.has(payload.outcome.forecastId)
          || [...this.outcomes.values()].some((outcome) => outcome.forecastId === payload.outcome.forecastId && outcome.targetId === payload.outcome.targetId)) {
          throw new TypeError('Invalid outcome append');
        }
        this.outcomes.set(payload.outcome.id, clone(payload.outcome));
        return;
      }
      case 'forecast-closed': {
        const forecast = this.forecasts.get(payload.forecastId);
        const latestOutcomeAt = Math.max(forecast?.horizonEndMs ?? 0, ...[...this.outcomes.values()].filter((outcome) => outcome.forecastId === payload.forecastId).map((outcome) => outcome.availableAt));
        if (forecast === undefined || !this.ticks.some((tick) => tick.status === 'scored' && tick.forecastId === forecast.id)
          || this.closedForecasts.has(payload.forecastId) || atMs === undefined || atMs < latestOutcomeAt) {
          throw new TypeError('Invalid forecast closure');
        }
        this.closedForecasts.add(payload.forecastId);
        return;
      }
      case 'clock-skip':
        if (payload.skip.fromTickAtMs !== this.nextTickAtMs) throw new TypeError('Clock skip does not start at the next tick');
        this.nextTickAtMs = payload.skip.nextTickAtMs;
        this.clockSkips.push(clone(payload.skip));
        return;
      case 'tick': {
        if (payload.tick.tickAtMs !== this.nextTickAtMs || this.ticks.some((tick) => tick.tickAtMs === payload.tick.tickAtMs)
          || atMs !== payload.tick.tickAtMs || payload.tick.observations.some((observation) => observation.receivedAt > payload.tick.tickAtMs)) {
          throw new TypeError('Duplicate, out-of-order, or non-causal lifecycle tick');
        }
        if (payload.tick.status === 'scored') {
          const forecast = this.forecasts.get(payload.tick.forecastId!);
          const decision = this.decisions.get(payload.tick.decisionId!);
          if (forecast === undefined || decision === undefined || forecast.tickAtMs !== payload.tick.tickAtMs
            || decision.forecastId !== forecast.id || decision.tickAtMs !== payload.tick.tickAtMs) {
            throw new TypeError('Scored tick references missing or mismatched commitments');
          }
          if (!['silent', 'denied', 'uttered', 'failed', 'cancelled'].includes(decision.status)) {
            throw new TypeError('Scored tick precedes terminal speech evidence');
          }
          if (decision.action === 'speak' && decision.status !== 'denied') {
            const records = this.speeches.filter((speech) => speech.decisionId === decision.id);
            if (records.length !== 2 || records[0].outcome !== 'started' || records[1].outcome !== decision.status) {
              throw new TypeError('Scored tick has incomplete speech evidence');
            }
            const expectedPayloadSha256 = hashDecisionPayload({
              textDigest: decision.textDigest,
              forecastId: decision.forecastId,
              targetId: decision.targetId,
              observationDigests: payload.tick.observations.map((observation) => observation.digest),
            });
            if (decision.payloadSha256 !== expectedPayloadSha256 || decision.valueAudit?.evidence?.payloadSha256 !== expectedPayloadSha256) {
              throw new TypeError('Speech payload hash does not match its tick evidence');
            }
          }
        } else if (payload.tick.status === 'source-error' && payload.tick.cursor !== this.cursor) {
          throw new TypeError('Error tick changed the source cursor');
        }
        this.ticks.push(clone(payload.tick));
        this.nextTickAtMs = payload.tick.tickAtMs + TICK_INTERVAL_MS;
        this.lastTickAtMs = payload.tick.tickAtMs;
        return;
      }
    }
  }

  private validDecisionTransition(previous: DecisionRecord, next: DecisionRecord): boolean {
    if (previous.id !== next.id || previous.forecastId !== next.forecastId || previous.action !== next.action
      || previous.tickAtMs !== next.tickAtMs || previous.textDigest !== next.textDigest || previous.valueAuditSha256 !== next.valueAuditSha256
      || previous.targetId !== next.targetId
      || JSON.stringify(previous.valueAudit) !== JSON.stringify(next.valueAudit) || previous.payloadSha256 !== next.payloadSha256) return false;
    if (previous.status === next.status) return false;
    if (['silent', 'denied', 'uttered', 'failed', 'cancelled'].includes(previous.status)) return false;
    return previous.status === 'committed' && ['speaking', 'cancelled'].includes(next.status)
      || previous.status === 'speaking' && ['uttered', 'failed', 'cancelled'].includes(next.status);
  }

  private validatePayload(value: unknown): LedgerPayload {
    if (!isRecord(value) || typeof value.kind !== 'string') throw new TypeError('Invalid ledger payload');
    switch (value.kind) {
      case 'forecast': {
        if (!hasKeys(value, ['kind', 'forecast'], ['kind', 'forecast']) || !isRecord(value.forecast)
          || !hasKeys(value.forecast, ['id', 'streamId', 'tickAtMs', 'horizonStartMs', 'horizonEndMs', 'targets'], ['id', 'streamId', 'tickAtMs', 'horizonStartMs', 'horizonEndMs', 'targets'])
          || !boundedString(value.forecast.id, 128) || !ID.test(value.forecast.id) || value.forecast.streamId !== this.streamId
          || !safeInteger(value.forecast.tickAtMs) || value.forecast.horizonStartMs !== value.forecast.tickAtMs
          || value.forecast.horizonEndMs !== value.forecast.tickAtMs + this.horizonMs
          || value.forecast.id !== `f_${sha256(`${this.streamId}\0${value.forecast.tickAtMs}`)}`) throw new TypeError('Invalid forecast payload');
        const targets = validateTargets(value.forecast.targets, value.forecast.tickAtMs, value.forecast.horizonEndMs);
        return { kind: value.kind, forecast: { id: value.forecast.id, streamId: this.streamId, tickAtMs: value.forecast.tickAtMs, horizonStartMs: value.forecast.tickAtMs, horizonEndMs: value.forecast.horizonEndMs, targets } };
      }
      case 'decision':
        if (!hasKeys(value, ['kind', 'decision'], ['kind', 'decision'])) throw new TypeError('Invalid decision payload');
        return { kind: value.kind, decision: validateDecisionRecord(value.decision) };
      case 'speech':
        if (!hasKeys(value, ['kind', 'speech'], ['kind', 'speech'])) throw new TypeError('Invalid speech payload');
        return { kind: value.kind, speech: validateSpeechRecord(value.speech) };
      case 'outcome': {
        if (!hasKeys(value, ['kind', 'outcome'], ['kind', 'outcome']) || !isRecord(value.outcome)
          || !hasKeys(value.outcome, ['id', 'forecastId', 'targetId', 'occurredAt', 'availableAt'], ['id', 'forecastId', 'targetId', 'occurredAt', 'availableAt'])
          || !boundedString(value.outcome.id, 128) || !ID.test(value.outcome.id)
          || !boundedString(value.outcome.forecastId, 128) || !ID.test(value.outcome.forecastId)
          || !boundedString(value.outcome.targetId, 128) || !ID.test(value.outcome.targetId)
          || !safeInteger(value.outcome.occurredAt) || !safeInteger(value.outcome.availableAt)) throw new TypeError('Invalid outcome payload');
        return { kind: value.kind, outcome: clone(value.outcome) as unknown as ContinuousOutcome };
      }
      case 'forecast-closed':
        if (!hasKeys(value, ['kind', 'forecastId'], ['kind', 'forecastId']) || !boundedString(value.forecastId, 128) || !ID.test(value.forecastId)) throw new TypeError('Invalid forecast closure');
        return { kind: value.kind, forecastId: value.forecastId };
      case 'clock-skip':
        if (!hasKeys(value, ['kind', 'skip'], ['kind', 'skip'])) throw new TypeError('Invalid clock skip payload');
        return { kind: value.kind, skip: validateClockSkip(value.skip) };
      case 'tick': {
        if (!hasKeys(value, ['kind', 'tick'], ['kind', 'tick']) || !isRecord(value.tick)) throw new TypeError('Invalid tick payload');
        const tick = this.validateTickRecord(value.tick);
        return { kind: value.kind, tick };
      }
      default:
        throw new TypeError('Unsupported ledger payload');
    }
  }

  private validateTickRecord(value: Record<string, unknown>): TickRecord {
    if (!hasKeys(value, ['tickAtMs', 'status', 'cursor', 'forecastId', 'decisionId', 'observations', 'droppedSequences', 'delayedCount', 'errorCode'], ['tickAtMs', 'status', 'cursor', 'observations', 'droppedSequences', 'delayedCount'])
      || !safeInteger(value.tickAtMs) || !['scored', 'source-error', 'decision-error'].includes(String(value.status))
      || !(value.cursor === null || boundedString(value.cursor))
      || !(value.forecastId === undefined || (boundedString(value.forecastId, 128) && ID.test(value.forecastId)))
      || !(value.decisionId === undefined || (boundedString(value.decisionId, 128) && ID.test(value.decisionId)))
      || !Array.isArray(value.observations) || value.observations.length > MAX_OBSERVATIONS_PER_BATCH
      || !Array.isArray(value.droppedSequences) || value.droppedSequences.length > MAX_DROPPED_SEQUENCES_PER_BATCH
      || !safeInteger(value.delayedCount)
      || !(value.errorCode === undefined || (typeof value.errorCode === 'string' && /^[A-Z_]{1,64}$/.test(value.errorCode)))) {
      throw new TypeError('Invalid tick record');
    }
    if (value.status === 'scored' && (value.forecastId === undefined || value.decisionId === undefined || value.errorCode !== undefined)) {
      throw new TypeError('Scored tick is missing identifiers or contains an error');
    }
    if (value.status !== 'scored' && (value.forecastId !== undefined || value.decisionId !== undefined || value.errorCode === undefined)) {
      throw new TypeError('Error tick has invalid identifiers or error code');
    }
    if (value.status === 'source-error' && (value.observations.length !== 0 || value.droppedSequences.length !== 0 || value.delayedCount !== 0)) {
      throw new TypeError('Source-error tick cannot contain delivered observations');
    }
    const observations = value.observations.map((entry) => validateMetadata(entry, this.streamId));
    const droppedSequences = value.droppedSequences.map((entry) => {
      if (!safeInteger(entry, 1)) throw new TypeError('Invalid dropped sequence');
      return entry;
    });
    const droppedSequenceSet = new Set(droppedSequences);
    if (new Set(droppedSequences).size !== droppedSequences.length
      || new Set(observations.map((entry) => entry.digest)).size !== observations.length
      || new Set(observations.map((entry) => entry.id)).size !== observations.length
      || new Set(observations.map((entry) => entry.sequence)).size !== observations.length
      || observations.some((entry) => droppedSequenceSet.has(entry.sequence))) {
      throw new TypeError('Duplicate tick observation or dropped sequence');
    }
    return clone({
      tickAtMs: value.tickAtMs,
      status: value.status,
      cursor: value.cursor,
      ...(value.forecastId === undefined ? {} : { forecastId: value.forecastId }),
      ...(value.decisionId === undefined ? {} : { decisionId: value.decisionId }),
      observations,
      droppedSequences,
      delayedCount: value.delayedCount,
      ...(value.errorCode === undefined ? {} : { errorCode: value.errorCode }),
    }) as unknown as TickRecord;
  }

  private emptyState() {
    return {
      ledger: [] as LedgerEntry[],
      ledgerBytes: 0,
      forecasts: new Map<string, ForecastCommitment>(),
      decisions: new Map<string, DecisionRecord>(),
      speeches: [] as SpeechRecord[],
      outcomes: new Map<string, ContinuousOutcome>(),
      closedForecasts: new Set<string>(),
      clockSkips: [] as ClockSkipRecord[],
      ticks: [] as TickRecord[],
      recentObservationMetadata: [] as ObservationMetadata[],
      seenObservationDigests: new Set<string>(),
      seenObservationIds: new Set<string>(),
      seenObservationSequences: new Set<number>(),
      seenDroppedSequences: new Set<number>(),
      cursor: null as string | null,
      nextTickAtMs: this.startAtMs,
      lastTickAtMs: null as number | null,
    };
  }

  private applyRestored(state: ReturnType<ContinuousMultimodalLifecycle['emptyState']>, payload: LedgerPayload, atMs: number): void {
    const prior = {
      ledger: this.ledger,
      ledgerBytes: this.ledgerBytes,
      forecasts: this.forecasts,
      decisions: this.decisions,
      speeches: this.speeches,
      outcomes: this.outcomes,
      closedForecasts: this.closedForecasts,
      clockSkips: this.clockSkips,
      ticks: this.ticks,
      recentObservationMetadata: this.recentObservationMetadata,
      seenObservationDigests: this.seenObservationDigests,
      seenObservationIds: this.seenObservationIds,
      seenObservationSequences: this.seenObservationSequences,
      seenDroppedSequences: this.seenDroppedSequences,
      cursor: this.cursor,
      nextTickAtMs: this.nextTickAtMs,
      lastTickAtMs: this.lastTickAtMs,
    };
    Object.assign(this, state);
    try {
      this.applyPayload(payload, atMs);
      if (payload.kind === 'tick') {
        for (const observation of payload.tick.observations) {
          if (state.seenObservationDigests.has(observation.digest) || state.seenObservationIds.has(observation.id)
            || state.seenObservationSequences.has(observation.sequence) || state.seenDroppedSequences.has(observation.sequence)) throw new TypeError('Duplicate observation in ledger');
          state.seenObservationDigests.add(observation.digest);
          state.seenObservationIds.add(observation.id);
          state.seenObservationSequences.add(observation.sequence);
        }
        for (const sequence of payload.tick.droppedSequences) {
          if (state.seenDroppedSequences.has(sequence) || state.seenObservationSequences.has(sequence)) throw new TypeError('Duplicate dropped sequence in ledger');
          state.seenDroppedSequences.add(sequence);
        }
        state.recentObservationMetadata = [...payload.tick.observations, ...state.recentObservationMetadata].slice(0, this.maxHistory);
        state.cursor = payload.tick.cursor;
      }
      if (payload.kind === 'outcome') {
        const forecast = state.forecasts.get(payload.outcome.forecastId);
        if (forecast === undefined || !forecast.targets.some((target) => target.id === payload.outcome.targetId)
          || payload.outcome.occurredAt < forecast.horizonStartMs || payload.outcome.occurredAt > forecast.horizonEndMs
          || payload.outcome.occurredAt > payload.outcome.availableAt || atMs < forecast.horizonEndMs
          || atMs !== payload.outcome.availableAt) throw new TypeError('Outcome violates forecast horizon');
      }
      if (payload.kind === 'forecast-closed') {
        const forecast = state.forecasts.get(payload.forecastId);
        if (forecast === undefined || atMs < forecast.horizonEndMs) throw new TypeError('Forecast closed before stable horizon');
      }
      Object.assign(state, {
        nextTickAtMs: this.nextTickAtMs,
        lastTickAtMs: this.lastTickAtMs,
      });
    } finally {
      Object.assign(this, prior);
    }
  }
}
