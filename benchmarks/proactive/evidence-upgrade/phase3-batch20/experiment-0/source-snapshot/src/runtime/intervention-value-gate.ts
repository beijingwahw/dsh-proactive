import { createHash } from 'node:crypto';
import type { DecisionAction } from '../decision-engine.js';

export const INTERVENTION_ACTIONS = ['execute', 'defer', 'dismiss', 'ask-user'] as const satisfies readonly DecisionAction[];

export interface Interval01 {
  low: number;
  high: number;
}

export interface InterventionValueArm {
  probability: Interval01;
  benefit: number;
  prematureHarm: number;
  actionCost: number;
  availability: Interval01;
  durationMs: number;
  delayMs?: number;
}

export interface InterventionValue {
  schemaVersion: 1;
  arms: Record<DecisionAction, InterventionValueArm>;
}

export interface DecisionEvidence {
  producer: string;
  payloadSha256: string;
  observedAt?: number;
  deadlineAt?: number;
  freshnessMs?: number;
  sourceQuality?: Interval01;
  independentSources?: number;
  explicitRequest?: boolean;
  authorized?: boolean;
  preconditionsMet?: boolean;
  cancelled?: boolean;
  competitionClear?: boolean;
}

export interface InterventionValueGateOptions {
  margin?: number;
  maxDeferMs?: number;
  evidence?: DecisionEvidence;
  now?: number;
  requireExecutionEvidence?: boolean;
  payloadSha256?: string;
}

export interface InterventionDecisionAudit {
  schemaVersion: 1;
  value: InterventionValue;
  evidence?: DecisionEvidence;
  now: number;
  slackMs?: number;
  margin: number;
  scores: Record<DecisionAction, number>;
  selectable: Record<DecisionAction, boolean>;
  effectiveAvailability: Record<DecisionAction, Interval01>;
  executionBlockers: string[];
  winner: DecisionAction;
  deferMs?: number;
}

const UNIT_KEYS = new Set(['low', 'high']);
const ARM_KEYS = new Set(['probability', 'benefit', 'prematureHarm', 'actionCost', 'availability', 'durationMs', 'delayMs']);
const EVIDENCE_KEYS = new Set(['producer', 'payloadSha256', 'observedAt', 'deadlineAt', 'freshnessMs', 'sourceQuality', 'independentSources', 'explicitRequest', 'authorized', 'preconditionsMet', 'cancelled', 'competitionClear']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>, required: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.every((key) => allowed.has(key)) && required.every((key) => Object.hasOwn(value, key));
}

function isUnit(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

function isInterval(value: unknown): value is Interval01 {
  return isRecord(value)
    && hasExactKeys(value, UNIT_KEYS, ['low', 'high'])
    && isUnit(value.low)
    && isUnit(value.high)
    && value.low <= value.high;
}

function isArm(value: unknown): value is InterventionValueArm {
  if (!isRecord(value) || !hasExactKeys(value, ARM_KEYS, ['probability', 'benefit', 'prematureHarm', 'actionCost', 'availability', 'durationMs'])) return false;
  if (!isInterval(value.probability) || !isInterval(value.availability)) return false;
  if (!isUnit(value.benefit) || !isUnit(value.prematureHarm) || !isUnit(value.actionCost)) return false;
  if (typeof value.durationMs !== 'number' || !Number.isFinite(value.durationMs) || value.durationMs < 0) return false;
  return value.delayMs === undefined
    || (typeof value.delayMs === 'number' && Number.isSafeInteger(value.delayMs) && value.delayMs > 0);
}

export function isInterventionValue(value: unknown): value is InterventionValue {
  if (!isRecord(value) || !hasExactKeys(value, new Set(['schemaVersion', 'arms']), ['schemaVersion', 'arms'])) return false;
  if (value.schemaVersion !== 1 || !isRecord(value.arms)) return false;
  const arms = value.arms;
  if (!hasExactKeys(arms, new Set(INTERVENTION_ACTIONS), INTERVENTION_ACTIONS)) return false;
  return INTERVENTION_ACTIONS.every((action) => isArm(arms[action]));
}

export function isDecisionEvidence(value: unknown): value is DecisionEvidence {
  if (!isRecord(value) || !hasExactKeys(value, EVIDENCE_KEYS, ['producer', 'payloadSha256'])) return false;
  if (typeof value.producer !== 'string' || value.producer.length === 0 || value.producer.length > 256) return false;
  if (typeof value.payloadSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.payloadSha256)) return false;
  for (const key of ['observedAt', 'deadlineAt', 'freshnessMs'] as const) {
    const field = value[key];
    if (field !== undefined && (typeof field !== 'number' || !Number.isFinite(field) || field < 0)) return false;
  }
  if (value.sourceQuality !== undefined && !isInterval(value.sourceQuality)) return false;
  if (value.independentSources !== undefined && (!Number.isSafeInteger(value.independentSources) || (value.independentSources as number) < 0)) return false;
  return ['explicitRequest', 'authorized', 'preconditionsMet', 'cancelled', 'competitionClear'].every((key) => value[key] === undefined || typeof value[key] === 'boolean');
}

function cloneValue(value: InterventionValue): InterventionValue {
  return {
    schemaVersion: 1,
    arms: Object.fromEntries(INTERVENTION_ACTIONS.map((action) => [action, { ...value.arms[action], probability: { ...value.arms[action].probability }, availability: { ...value.arms[action].availability } }])) as Record<DecisionAction, InterventionValueArm>,
  };
}

function cloneEvidence(evidence: DecisionEvidence | undefined): DecisionEvidence | undefined {
  if (!evidence) return undefined;
  return { ...evidence, ...(evidence.sourceQuality ? { sourceQuality: { ...evidence.sourceQuality } } : {}) };
}

function canonicalDecisionPayload(value: unknown, ancestors = new WeakSet<object>()): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('decision payload numbers must be finite');
    return Object.is(value, -0) ? '-0' : String(value);
  }
  if (typeof value !== 'object') throw new TypeError('decision payload must be JSON-compatible');
  if (ancestors.has(value)) throw new TypeError('decision payload must not be cyclic');
  ancestors.add(value);
  try {
    if (Array.isArray(value)) return `[${value.map((entry) => canonicalDecisionPayload(entry, ancestors)).join(',')}]`;
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw new TypeError('decision payload must contain only plain objects');
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalDecisionPayload((value as Record<string, unknown>)[key], ancestors)}`).join(',')}}`;
  } finally {
    ancestors.delete(value);
  }
}

export function hashDecisionPayload(payload: unknown): string {
  return createHash('sha256').update(canonicalDecisionPayload(payload)).digest('hex');
}

export function evaluateInterventionValue(value: InterventionValue, options: InterventionValueGateOptions = {}): InterventionDecisionAudit {
  if (!isInterventionValue(value)) throw new TypeError('invalid intervention value');
  if (options.evidence !== undefined && !isDecisionEvidence(options.evidence)) throw new TypeError('invalid decision evidence');
  const now = options.now ?? Date.now();
  if (!Number.isFinite(now) || now < 0) throw new TypeError('invalid intervention gate clock');
  if (options.payloadSha256 !== undefined && !/^[a-f0-9]{64}$/.test(options.payloadSha256)) throw new TypeError('invalid decision payload hash');
  const margin = typeof options.margin === 'number' && Number.isFinite(options.margin)
    ? Math.max(0, Math.min(1, options.margin))
    : 0.02;
  const maxDeferMs = typeof options.maxDeferMs === 'number' && Number.isSafeInteger(options.maxDeferMs) && options.maxDeferMs > 0
    ? options.maxDeferMs
    : 2_147_483_647;
  const evidence = options.evidence;
  const observedAge = evidence?.observedAt === undefined ? undefined : now - evidence.observedAt;
  const slackMs = evidence?.deadlineAt === undefined ? undefined : evidence.deadlineAt - now;
  const executionBlockers: string[] = [];
  if (options.requireExecutionEvidence === true) {
    if (evidence === undefined) executionBlockers.push('EVIDENCE_MISSING');
    else {
      if (evidence.authorized !== true) executionBlockers.push('NOT_AUTHORIZED');
      if (evidence.preconditionsMet !== true) executionBlockers.push('PRECONDITIONS_UNVERIFIED');
      if (evidence.cancelled !== false) executionBlockers.push('CANCELLED');
      if (evidence.competitionClear !== true) executionBlockers.push('COMPETITION_UNVERIFIED');
      if (evidence.observedAt === undefined) executionBlockers.push('OBSERVATION_TIME_MISSING');
      if (evidence.freshnessMs === undefined) executionBlockers.push('FRESHNESS_BOUND_MISSING');
      if (observedAge !== undefined && observedAge < 0) executionBlockers.push('FUTURE_EVIDENCE');
      if (observedAge !== undefined && evidence.freshnessMs !== undefined && observedAge > evidence.freshnessMs) {
        executionBlockers.push('STALE_EVIDENCE');
      }
    }
  }
  if (evidence !== undefined && options.payloadSha256 !== undefined && evidence.payloadSha256 !== options.payloadSha256) {
    executionBlockers.push('PAYLOAD_MISMATCH');
  }
  const executionFeasible = executionBlockers.length === 0;
  const scores = {} as Record<DecisionAction, number>;
  const selectable = {} as Record<DecisionAction, boolean>;
  const effectiveAvailability = {} as Record<DecisionAction, Interval01>;

  for (const action of INTERVENTION_ACTIONS) {
    const arm = value.arms[action];
    const delayMs = action === 'defer' ? arm.delayMs ?? 1 : 0;
    const plannedStart = now + delayMs;
    const deadlineFeasible = slackMs === undefined || plannedStart + arm.durationMs <= evidence!.deadlineAt!;
    const fresh = action !== 'execute'
      || evidence === undefined
      || (observedAge !== undefined && evidence.freshnessMs !== undefined && observedAge >= 0 && observedAge <= evidence.freshnessMs);
    const availability = deadlineFeasible && fresh && (action !== 'execute' || executionFeasible)
      ? arm.availability
      : { low: 0, high: 0 };
    effectiveAvailability[action] = { ...availability };
    const conditionalUtility = arm.probability.low * arm.benefit - arm.prematureHarm;
    // Benefit is nonnegative. Minimize over both interval endpoints: when the
    // conditional return is negative, more availability increases the loss.
    scores[action] = (conditionalUtility < 0 ? availability.high : availability.low) * conditionalUtility - arm.actionCost;
    selectable[action] = action === 'defer'
      ? deadlineFeasible && delayMs > 0
      : action === 'execute'
        ? deadlineFeasible && fresh && executionFeasible
        : true;
  }

  const ordered: DecisionAction[] = ['defer', 'dismiss', 'ask-user', 'execute'];
  let winner: DecisionAction = 'ask-user';
  let bestNonExecute = -Number.POSITIVE_INFINITY;
  for (const action of ordered) {
    if (!selectable[action]) continue;
    if (action === 'execute') continue;
    if (scores[action] > bestNonExecute) {
      bestNonExecute = scores[action];
      winner = action;
    }
  }
  const maxOther = Math.max(...INTERVENTION_ACTIONS.filter((action) => action !== 'execute').map((action) => selectable[action] ? scores[action] : -Number.POSITIVE_INFINITY));
  if (selectable.execute && scores.execute > 0 && scores.execute >= maxOther + margin) winner = 'execute';

  let deferMs: number | undefined;
  if (winner === 'defer') {
    const arm = value.arms.defer;
    deferMs = Math.min(arm.delayMs ?? 1, maxDeferMs);
    if (slackMs !== undefined) deferMs = Math.min(deferMs, Math.max(0, slackMs - arm.durationMs));
    if (deferMs <= 0) winner = 'ask-user';
    else deferMs = Math.max(1, Math.floor(deferMs));
  }

  return {
    schemaVersion: 1,
    value: cloneValue(value),
    evidence: cloneEvidence(evidence),
    now,
    ...(slackMs === undefined ? {} : { slackMs }),
    margin,
    scores,
    selectable,
    effectiveAvailability,
    executionBlockers,
    winner,
    ...(deferMs === undefined ? {} : { deferMs }),
  };
}
