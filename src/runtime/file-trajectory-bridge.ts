import { createHash } from 'node:crypto';
import type { FileChangeRecord, FileGoalVerdict, FileInformationObservation } from './file-change-contract.js';
import type { FileChangeSnapshot } from './file-change-domain.js';

export type FileTrajectoryStage = 'settlement';
export type FileTrajectoryOutcome =
  | 'not-executed' | 'tool-completed' | 'goal-verified' | 'manual-confirmed'
  | 'infrastructure-failure' | 'capability-failure' | 'result-missing' | 'outcome-unknown';

export interface FileTrajectoryReceipt {
  id: string;
  taskType: string;
  nodeId: string;
  chosenModel: string;
  candidates: string[] | null;
  policyVersion: string;
  predictions: Record<string, number | null>;
  behaviorProbabilities: Record<string, number> | null;
  context: Record<string, unknown>;
  budget: { tokens: number | null; cost: number | null; wallClockMs: number | null };
  at: number;
}

export interface FileTrajectoryEvidence {
  baselineDigest: string;
  observationDigest?: string;
  artifactDigest?: string;
  resultQueryDigests: string[];
  deadlineAt: number;
  queryOperationId?: string;
  queryAttemptIds?: string[];
  queryState?: string;
  queryAttemptCount?: number;
  raw: {
    task: { phase: 'train' | 'eval'; windowStart: number; windowEnd: number; deadlineAt: number; dispatchDelayMs?: number };
    baseline: Record<string, string>;
    query?: { decisionId: string; operationId: string; observation: FileInformationObservation };
    observation?: { at: number; files: Record<string, string>; artifact: string | null };
  };
  verdict?: FileGoalVerdict;
}

export interface FileTrajectoryEvent {
  version: 'file-trajectory-event.v1';
  sequence: number;
  eventId: string;
  tenantId: string;
  taskId: string;
  stage: FileTrajectoryStage;
  decisionId: string;
  policyVersion: string;
  operationId: string;
  attemptIds: string[];
  /** The receipt used for the terminal action. */
  receipt: FileTrajectoryReceipt;
  /** Frozen pre-query receipt, when a query preceded the action. */
  originalReceipt?: FileTrajectoryReceipt;
  /** Frozen query receipt, when information was acquired. */
  queryReceipt?: FileTrajectoryReceipt;
  evidence: FileTrajectoryEvidence;
  outcome: FileTrajectoryOutcome;
  previousHash: string;
  hash: string;
}

export interface FileTrajectoryExport {
  version: 'file-trajectory-export.v1';
  cursorSource: 'record-ordinal';
  tenantId: string;
  events: FileTrajectoryEvent[];
  operations: FileChangeSnapshot['operations'];
  head: string;
}

const ZERO = '0'.repeat(64);
function canonical(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') return Number.isFinite(value) ? (Object.is(value, -0) ? '-0' : String(value)) : 'null';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value !== 'object') return 'null';
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).sort().map(key => `${JSON.stringify(key)}:${canonical(object[key])}`).join(',')}}`;
}
const sha = (value: unknown): string => createHash('sha256').update(canonical(value)).digest('hex');
const copy = <T>(value: T): T => structuredClone(value);
const receipt = (value: FileChangeRecord['decision']): FileTrajectoryReceipt => copy(value);

function outcome(record: FileChangeRecord, snapshot: FileChangeSnapshot): FileTrajectoryOutcome {
  if (snapshot.humanConfirmations?.events.some(event => event.taskId === record.task.id)) return 'manual-confirmed';
  if (record.closure) return 'not-executed';
  // Reconciliation can establish the goal even after a crash lost the
  // handler's return. It does not identify which attempt produced the effect.
  if (record.verdict?.status === 'goal-achieved') return 'goal-verified';
  if (!record.execution && record.verdict?.status === 'goal-not-achieved'
    && snapshot.operations.records.some(op => op.id === record.operationId && op.attempts.length
      && (op.state === 'effect-confirmed' || op.state === 'tool-completed'))) return 'tool-completed';
  if (!record.execution) return 'outcome-unknown';
  if (record.verdict?.status === 'result-missing') return 'result-missing';
  if (record.execution.error) return record.execution.error.toLowerCase().includes('capabil') ? 'capability-failure' : 'infrastructure-failure';
  if (record.verdict?.status === 'not-executed') return 'not-executed';
  if (record.verdict?.status === 'goal-not-achieved') return 'tool-completed';
  return 'outcome-unknown';
}

export function fileTrajectoryEvidence(record: FileChangeRecord, snapshot: Pick<FileChangeSnapshot,'operations'>): FileTrajectoryEvidence {
  const baselineDigest = sha(record.baseline);
  const observationDigest = record.observation ? sha(record.observation) : undefined;
  const artifactDigest = record.observation?.artifact === null || record.observation?.artifact === undefined
    ? undefined : sha(record.observation.artifact);
  const queryOperation = record.information
    ? snapshot.operations.records.find(operation => operation.id === record.information!.operationId)
    : undefined;
  return {
    baselineDigest,
    ...(observationDigest ? { observationDigest } : {}),
    ...(artifactDigest ? { artifactDigest } : {}),
    resultQueryDigests: (record.resultQueries ?? []).map(query => sha(query)),
    deadlineAt: record.task.deadlineAt,
    ...(queryOperation ? {
      queryOperationId: queryOperation.id,
      queryAttemptIds: queryOperation.attempts.map(attempt => attempt.id),
      queryAttemptCount: queryOperation.attempts.length,
      queryState: queryOperation.state,
    } : {}),
    raw: {
      task: { phase: record.task.phase, windowStart: record.task.windowStart, windowEnd: record.task.windowEnd, deadlineAt: record.task.deadlineAt,
        ...(record.task.dispatchDelayMs === undefined ? {} : { dispatchDelayMs: record.task.dispatchDelayMs }) },
      baseline: copy(record.baseline),
      ...(record.information?.observation ? { query: { decisionId: record.information.decision.id, operationId: record.information.operationId, observation: copy(record.information.observation) } } : {}),
      ...(record.observation ? { observation: copy(record.observation) } : {}),
    },
    ...(record.verdict ? { verdict: copy(record.verdict) } : {}),
  };
}

/** Read-only research export. The cursor is record-ordinal until a durable
 * high-throughput journal is explicitly enabled. */
export function exportFileTrajectory(snapshot: FileChangeSnapshot): FileTrajectoryExport {
  const events: FileTrajectoryEvent[] = [];
  let previousHash = ZERO;
  let sequence = 0;
  for (const record of snapshot.records) {
    const action = record.decision;
    const original = record.priorDecision ?? (record.information ? record.decision : undefined);
    const operation = snapshot.operations.records.find(value => value.id === record.operationId);
    const eventBody = {
      version: 'file-trajectory-event.v1' as const,
      sequence: ++sequence,
      tenantId: snapshot.config.tenantId,
      taskId: record.task.id,
      stage: 'settlement' as const,
      decisionId: action.id,
      policyVersion: action.policyVersion,
      operationId: record.operationId,
      attemptIds: operation?.attempts.map(attempt => attempt.id) ?? [],
      receipt: receipt(action),
      ...(original && original.id !== action.id ? { originalReceipt: receipt(original) } : {}),
      ...(record.information ? { queryReceipt: receipt(record.information.decision) } : {}),
      evidence: fileTrajectoryEvidence(record, snapshot),
      outcome: outcome(record, snapshot),
      previousHash,
    };
    // The settlement receipt may be replaced after a late result or a
    // query-assisted action. The durable trajectory identity follows the
    // business operation instance, so that change is a revision of one fact.
    const eventId = fileTrajectoryEventId(snapshot.config.tenantId, record);
    const eventWithId = { ...eventBody, eventId };
    const hash = sha(eventWithId);
    events.push({ ...eventWithId, hash });
    previousHash = hash;
  }
  return { version: 'file-trajectory-export.v1', cursorSource: 'record-ordinal', tenantId: snapshot.config.tenantId, events, operations: copy(snapshot.operations), head: previousHash };
}

export function fileTrajectoryEventId(tenantId:string, record:FileChangeRecord) {
  return `file-event.${sha([tenantId, record.task.id, record.operationId]).slice(0,32)}`;
}
