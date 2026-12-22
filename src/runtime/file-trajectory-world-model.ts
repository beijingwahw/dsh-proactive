import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import type { ScopeWindowEvidence } from '../scope-window.js';
import type { FileTrajectoryEvent, FileTrajectoryExport, FileTrajectoryReceipt } from './file-trajectory-bridge.js';
import { ADAPTIVE_SIGNAL } from './file-adaptive-window-budget.js';
import { DIRECTED_QUERY, DOWNSTREAM_QUERY, forecastSignalWindow, matchesSignalResponse, matchesTrialQuery, planSignalRead,
  AGE_GUARD, RENEWING_CHANNEL, SIGNAL_GUARD, SIGNAL_TRIAL, SIGNAL_RELEASE_TRIAL, FORECAST_RELEASE_TRIAL,
  isReleaseTrial, type ReleaseTrial, type SignalAllocation, type SignalGuard, type SignalWindow } from './file-adaptive-signal.js';
import { advanceMemory, coldMemory, persistenceReceipt } from './file-signal-persistence.js';
import { acceptsFileConfiguration, FILE_CHANGE_CONTRACT, FILE_INFORMATION_COST, VALID_CONFIG_CHANGE_CONTRACT, fileDigest } from './file-change-contract.js';
import { readFileActionDraw, sampleFileAction, type FileActionEntropyIdentity } from './file-action-sampling.js';
import { operationBinding, operationId, OperationLedger, type OperationRecord } from './operation-ledger.js';
import { learnModel, type LearnedModel, type TabularMDP } from '../core/world-model-learning.js';

const ZERO = '0'.repeat(64);
const HASH = /^[0-9a-f]{64}$/;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const canonical = (value: unknown): string => {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') return finite(value) ? (Object.is(value, -0) ? '-0' : String(value)) : 'null';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value !== 'object') return 'null';
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).sort().map(key => `${JSON.stringify(key)}:${canonical(object[key])}`).join(',')}}`;
};
const digest = (value: unknown): string => createHash('sha256').update(canonical(value)).digest('hex');
const clone = <T>(value: T): T => structuredClone(value);

export interface FileTrajectoryWorldModelSplit {
  /** Latest admitted training observation. */
  trainUntil: number;
  /** Earliest admitted evaluation decision, including the pre-query plan. */
  evalFrom: number;
}

export interface FileTrajectoryWorldTransition {
  eventId: string;
  taskId: string;
  phase: 'train' | 'eval';
  at: number;
  observedAt: number;
  state: string;
  action: string;
  nextState: string;
  reward: number;
}

export interface FileTrajectoryWorldModelSnapshot {
  version: 'file-trajectory-world-model.v1';
  tenantId: string;
  split: FileTrajectoryWorldModelSplit;
  prior: number;
  states: string[];
  actions: string[];
  trainingEventIds: string[];
  transitions: FileTrajectoryWorldTransition[];
  transitionsDigest: string;
  supportedStateActions: Array<{ state: string; action: string }>;
  model: LearnedModel;
}

export interface FileTrajectoryWorldModelScore {
  identifiable: boolean;
  reason?: 'invalid-export' | 'invalid-evidence' | 'tenant-mismatch' | 'time-split-violation' | 'insufficient-training' | 'unknown-state' | 'unknown-action' | 'unsupported-state-action' | 'unknown-next-state' | 'no-evaluation';
  samples: number;
  /** Offline replay cannot certify when a model forecast was made. */
  predictionSource?: 'offline-replay' | 'supplied-forecast';
  /** Rows without an independently usable observation are excluded, never imputed. */
  excludedEvidence?: number;
  support?: { states: string[]; actions: string[]; minPredictedProbability: number };
  brier?: number;
  logLoss?: number;
  transitionAccuracy?: number;
  rewardBrier?: number;
  transitions?: FileTrajectoryWorldTransition[];
}

export interface FileTrajectoryForecast {
  tenantId: string;
  taskId: string;
  decisionId: string;
  decisionDigest: string;
  trainingDigest: string;
  state: string;
  action: string;
  nextStateProbabilities: Record<string, number>;
  reward: number;
}

const validTime = (at: unknown): at is number => Number.isSafeInteger(at) && Number(at) >= 0;
const text = (s: unknown): s is string => typeof s === 'string' && s.length > 0;
const probability = (p: unknown): p is number => finite(p) && p >= 0 && p <= 1;
const configMetric = VALID_CONFIG_CHANGE_CONTRACT.version;
const byteMetric = FILE_CHANGE_CONTRACT.version;
type Metric = typeof configMetric | typeof byteMetric;

function operationKey(tenantId: string, taskId: string, metric: Metric, inspection = false) {
  const config = metric === configMetric;
  const occurrence = inspection ? (config ? 'inspect-config-v1' : 'inspect-byte-change-v1')
    : (config ? 'verify-valid-config-v1' : 'verify-window-v1');
  return operationId({ tenantId, instanceId: taskId, occurrence });
}

function eventKey(tenantId: string, taskId: string, operation: string) {
  return 'file-event.' + digest([tenantId, taskId, operation]).slice(0, 32);
}

function verifyExport(exported: FileTrajectoryExport): boolean {
  if (!exported || exported.version !== 'file-trajectory-export.v1' || exported.cursorSource !== 'record-ordinal'
    || !text(exported.tenantId) || !Array.isArray(exported.events)) return false;
  let previous = ZERO;
  const taskIds = new Set<string>(), decisionIds = new Set<string>();
  for (const [index, event] of exported.events.entries()) {
    if (!event || !event.receipt || event.originalReceipt === null || event.queryReceipt === null || event.version !== 'file-trajectory-event.v1' || event.stage !== 'settlement'
      || event.tenantId !== exported.tenantId || !text(event.taskId) || !/^[a-zA-Z0-9._-]{1,96}$/.test(event.taskId)
      || taskIds.has(event.taskId) || event.eventId !== eventKey(event.tenantId, event.taskId, event.operationId)) return false;
    taskIds.add(event.taskId);
    for (const { id } of [event.receipt, event.originalReceipt, event.queryReceipt].filter(r => r !== undefined)) {
      if (!text(id) || decisionIds.has(id)) return false;
      decisionIds.add(id);
    }
    const { hash, ...body } = event;
    if (event.sequence !== index + 1 || event.previousHash !== previous || digest(body) !== hash) return false;
    previous = hash;
  }
  return exported.head === previous;
}

function stateOf(digests: Record<string, string>, scopes: readonly string[]): string {
  return 'files:' + digest(scopes.map(scope => [scope, digests[scope]]));
}

function exactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function validLaw(receipt: FileTrajectoryReceipt) {
  const { candidates, behaviorProbabilities: law, chosenModel } = receipt;
  return Array.isArray(candidates) && candidates.includes(chosenModel)
    && new Set(candidates).size === candidates.length && exactKeys(law, candidates)
    && candidates.every(scope => probability(law[scope])) && law[chosenModel] > 0
    && Math.abs(Object.values(law).reduce((sum, p) => sum + p, 0) - 1) <= 1e-12;
}

function validAction(receipt: FileTrajectoryReceipt, stage: 'prior' | 'action'): boolean {
  const { candidates, context, predictions } = receipt;
  if (!text(receipt.id) || receipt.taskType !== 'verified-file-change' || !text(receipt.policyVersion)
    || !validTime(receipt.at) || !validLaw(receipt) || !candidates || candidates.length < 2 || candidates.length > 16
    || !exactKeys(predictions, candidates) || !exactKeys(context.baselineDigests, candidates)
    || !candidates.every(s => text(s) && /^[a-z][a-z0-9_-]{0,31}$/.test(s) && probability(predictions[s]))) return false;
  const baseline = context.baselineDigests;
  if (!candidates.every(s => text(baseline[s]) && HASH.test(baseline[s]))) return false;
  if (context.actionSampling === undefined) return context.actionRandomization === undefined && context.actionDistribution === undefined;
  if (context.actionSampling === 'observed-best-48.v1') return stage === 'action' && receipt.behaviorProbabilities![receipt.chosenModel] === 1;
  if (context.actionSampling !== 'epsilon-uniform-48.v1') return false;
  const draw = readFileActionDraw(context.actionRandomization, context.actionEntropy as FileActionEntropyIdentity | undefined, stage);
  const { chosen, probabilities, actionDistribution } = sampleFileAction(candidates, receipt.chosenModel, draw.numerator, receipt.behaviorProbabilities!);
  return receipt.chosenModel === chosen && equal(probabilities, receipt.behaviorProbabilities)
    && equal(actionDistribution, context.actionDistribution);
}

type Operations = ReadonlyMap<string, OperationRecord>;

const reportedStates = new Map([
  ['handler-returned-success', 'tool-completed'], ['issuer-reported-completion', 'tool-completed'],
  ['handler-confirmed-effect', 'effect-confirmed'], ['issuer-reported-effect-committed', 'effect-confirmed'],
  ['process-restarted-during-execution', 'outcome-unknown'], ['handler-threw', 'outcome-unknown'],
  ['issuer-threw-without-nonexecution-proof', 'outcome-unknown'],
]);

function validAttempt(record: OperationRecord, ids: string[] | undefined, receipt: FileTrajectoryReceipt,
  scope: string, event: FileTrajectoryEvent, latest: number, inspection: boolean): boolean {
  const tool = inspection ? 'file_change_inspection' : 'file_change_manifest';
  const binding = operationBinding(tool, { decisionId: receipt.id, scope, taskId: event.taskId });
  const { attempts, reconciled } = record;
  const { windowEnd, deadlineAt } = event.evidence.raw.task;
  // OperationLedger.restore verifies unique attempts, clocks and aggregate
  // state. A durable query can prove an effect after an uncertain attempt.
  return record.binding === binding && attempts.length === 1 && equal(ids, [attempts[0].id])
    && attempts[0].startedAt >= Math.max(windowEnd + (inspection ? 0 : event.evidence.raw.task.dispatchDelayMs ?? 0), receipt.at)
    && attempts[0].startedAt <= Math.min(latest, deadlineAt)
    && (!attempts[0].evidence || !reportedStates.has(attempts[0].evidence) || reportedStates.get(attempts[0].evidence) === attempts[0].state)
    && (!reconciled || (reconciled.receiptId === receipt.id && reconciled.at >= attempts[0].updatedAt
      && ['effect-confirmed', 'goal-verified'].includes(reconciled.state)))
    && (!reconciled || ['tool-completed', 'effect-confirmed', 'outcome-unknown'].includes(attempts[0].state));
}

function validInformation(event: FileTrajectoryEvent, operations: Operations, metric: Metric, attempted: boolean) {
  const { tenantId, taskId, originalReceipt: prior, receipt: action, queryReceipt: q, evidence } = event;
  const { raw } = evidence, { task, query } = raw;
  const ctx = action.context, first = prior ?? action;
  const id = operationKey(tenantId, taskId, metric, true), op = operations.get(id);
  if (first.at > task.windowStart || first.nodeId !== taskId || !validAction(first, 'prior')) return false;
  if (prior) {
    const prefix = metric === configMetric ? 'file-information.v1/' : 'file-byte-change-information.v1/';
    if (!q || q.taskType !== 'file-information-choice' || !text(q.policyVersion)
      || !['always', 'none', 'value', 'randomized'].includes(String(ctx.informationPolicy))
      || q.policyVersion.split('/').slice(0, 2).join('/') !== prefix + ctx.informationPolicy
      || !equal(q.context.priorPredictions, first.predictions)
      || (q.chosenModel === 'none' && !equal(action.predictions, first.predictions))
      || (q.chosenModel === 'none' && first.context.acquisitionRule === ADAPTIVE_SIGNAL
        && (ctx.actionLawSource !== undefined || !equal(action.behaviorProbabilities, first.behaviorProbabilities)
          || !equal(ctx.actionDistribution, first.context.actionDistribution)))
      || !equal(q.budget, action.budget) || !equal(first.budget, action.budget)
      || prior.policyVersion !== action.policyVersion || !equal(prior.candidates, action.candidates)
      || !['metric', 'predictionTarget', 'mode', 'phase', 'windowStart', 'windowEnd', 'deadlineAt', 'dispatchDelayMs', 'baselineDigests',
        'resourceBudget', 'informationPolicy', 'rawPredictions', 'conditionalPredictions', 'actionEntropy', 'informationEntropy',
        'signalTrial', 'signalAllocation']
        .every(k => equal(prior.context[k], ctx[k]))
      || ctx.priorDecisionId !== first.id || ctx.informationDecisionId !== q.id
      || action.at < task.windowEnd || action.at > task.deadlineAt || !validAction(action, 'action')) return false;
  } else if (ctx.priorDecisionId !== undefined || ctx.informationDecisionId !== undefined || (attempted && q)) return false;
  if (Boolean(q) !== (ctx.informationPolicy !== undefined)) return false;
  if (q && (q.nodeId !== taskId || !text(q.policyVersion) || !validLaw(q) || !validTime(q.at)
    || !q.candidates?.includes('none') || q.candidates.some(k => k !== 'none' && !first.candidates!.some(s => k === 'inspect:' + s))
    || q.at < first.at || q.at > task.windowStart || q.context.parentDecisionId !== first.id
    || q.context.unit !== FILE_CHANGE_CONTRACT.unit || q.context.quotedCost !== FILE_INFORMATION_COST
    || !equal(q.context.resourceBudget, ctx.resourceBudget))) return false;
  if (!op) return !query && ctx.observedRevision == null && evidence.queryOperationId === undefined
    && evidence.queryAttemptIds === undefined && evidence.queryAttemptCount === undefined && evidence.queryState === undefined
    && (!q || q.chosenModel === 'none' || (!attempted && !prior));
  if (!q || !q.chosenModel.startsWith('inspect:') || evidence.queryOperationId !== id
    || evidence.queryAttemptCount !== 1 || evidence.queryState !== op.state) return false;
  const scope = q.chosenModel.slice('inspect:'.length);
  const read = query?.observation;
  if (!first.candidates!.includes(scope) || !validAttempt(op, evidence.queryAttemptIds, q, scope, event, read?.at ?? task.deadlineAt, true)) return false;
  if (!query || !read) return !attempted && !prior && !query && op.state !== 'effect-confirmed';
  const config = metric === configMetric;
  const signal = ctx.acquisitionRule === ADAPTIVE_SIGNAL;
  // acquireInformation may have persisted a paid read before finalizeAction.
  // There is then no response to compare yet. The query replay below still
  // verifies the original decision and plan, and this read must be reconciled.
  const pendingRead = signal && !prior && !attempted && !config && ctx.phase === 'eval'
    && ctx.observedRevision == null && (isAllocation(ctx.signalAllocation)
      || (ctx.adaptiveWindow as SignalWindow | undefined)?.guard !== undefined);
  if (signal && !pendingRead && (config || !prior || ctx.phase !== 'eval' || ctx.predictionComposition !== ADAPTIVE_SIGNAL
    || !equal(prior.context.adaptiveWindow, ctx.adaptiveWindow)
    || prior.context.acquisitionRule !== ADAPTIVE_SIGNAL || prior.context.predictionComposition !== ADAPTIVE_SIGNAL
    || !equal(ctx.policyDefinitionHash, prior.context.policyDefinitionHash)
    || (!hasSignalTag(action, ADAPTIVE_SIGNAL)
      && !(text(ctx.policyDefinitionHash) && HASH.test(ctx.policyDefinitionHash)))
    || q.policyVersion !== 'file-byte-change-information.v1/value/joint-pair.v1/' + ADAPTIVE_SIGNAL + '/' + prior.policyVersion
    || !matchesSignalResponse(first.candidates!, ctx.adaptiveWindow as SignalWindow,
      q.context.windowPlan as Parameters<typeof matchesSignalResponse>[2], prior.id, scope, read.qualifies, action.predictions,
      prior.context.signalTrial)))
    return false;
  if (signal && !pendingRead && (ctx.adaptiveWindow as SignalWindow).persistence) {
    const plan = q.context.windowPlan as Parameters<typeof matchesSignalResponse>[2];
    const response = plan.options.find(row => row.probe === scope)?.responses[Number(read.qualifies)];
    const guard = (ctx.adaptiveWindow as SignalWindow).guard;
    const audit = guard?.version === AGE_GUARD && guard.reason === 'scheduled-audit';
    if (!response || (audit
      ? ctx.actionLawSource !== first.id || !equal(ctx.actionDistribution, first.context.actionDistribution)
        || !equal(action.behaviorProbabilities, first.behaviorProbabilities)
      : ctx.actionLawSource !== undefined || response.action !== (ctx.actionDistribution as { preferred?: string } | undefined)?.preferred))
      return false;
  }
  return op.state === 'effect-confirmed' && op.reconciled?.state === 'effect-confirmed'
    && query.operationId === id && query.decisionId === q.id && read.taskId === taskId
    && read.scope === scope && read.operationId === id && read.decisionId === q.id
    && read.version === (config ? 'file-inspection.v1' : 'file-byte-change-inspection.v1')
    && validTime(read.at) && read.at >= task.windowEnd && read.at <= op.reconciled.at
    && read.digest === fileDigest(read.bytes)
    && read.qualifies === (read.bytes !== raw.baseline[scope] && (!config || acceptsFileConfiguration(read.bytes)))
    && (!prior || (op.reconciled.at <= action.at && (signal || action.predictions[scope] === Number(read.qualifies))
      && equal(ctx.observedRevision, { scope, at: read.at, digest: read.digest, qualifies: read.qualifies })));
}

// Undefined denotes contradictory evidence. Null denotes an actual missing
// label or a not-yet-attempted task. Neither supplies an imputed reward.
function transitionOf(event: FileTrajectoryEvent, operations: Operations, metric: Metric): FileTrajectoryWorldTransition | null | undefined {
  const { tenantId, taskId, receipt, evidence, attemptIds, outcome } = event;
  const { raw, verdict } = evidence, { task, observation } = raw;
  const { context, candidates, chosenModel: action } = receipt;
  const op = operations.get(event.operationId);
  const delay = task.dispatchDelayMs ?? 0;
  if (context.dispatchDelayMs !== task.dispatchDelayMs || !validTime(delay) || delay > task.deadlineAt - task.windowEnd
    || context.acquisitionRule === ADAPTIVE_SIGNAL && !delay
    || task.dispatchDelayMs !== undefined && (!delay || receipt.at >= task.windowEnd + delay)) return;
  if (event.operationId !== operationKey(tenantId, taskId, metric) || receipt.id !== event.decisionId
    || receipt.nodeId !== taskId || receipt.policyVersion !== event.policyVersion
    || !['train', 'eval'].includes(task.phase) || ![task.windowStart, task.windowEnd, task.deadlineAt].every(validTime)
    || task.windowEnd - task.windowStart !== 1000 || task.deadlineAt < task.windowEnd || task.deadlineAt - task.windowEnd > 1000
    || !['phase', 'windowStart', 'windowEnd', 'deadlineAt'].every(k => context[k] === task[k as keyof typeof task])
    || task.deadlineAt !== evidence.deadlineAt || !candidates || !exactKeys(raw.baseline, candidates)
    || digest(raw.baseline) !== evidence.baselineDigest || !validInformation(event, operations, metric, !!op)) return;
  const baseline = context.baselineDigests as Record<string, string>;
  if (candidates.some(s => fileDigest(raw.baseline[s]) !== baseline[s])) return;
  if (!op && !equal(attemptIds, [])) return;
  if (op) {
    const contract = metric === configMetric ? VALID_CONFIG_CHANGE_CONTRACT : FILE_CHANGE_CONTRACT;
    const budget = context.resourceBudget as Record<string, unknown>;
    const inspections = budget?.informationAttempts ?? 0, reads = budget?.resultQueries ?? 0;
    if (context.predictionTarget !== contract.predictionTarget || budget?.unit !== contract.unit || budget.modelTokens !== 0
      || budget.actionAttempts !== 1 || !(inspections === 0 || inspections === 1) || (evidence.queryAttemptCount ?? 0) > inspections
      || !validTime(reads) || reads > 3 || !Array.isArray(evidence.resultQueryDigests) || evidence.resultQueryDigests.length > reads
      || evidence.resultQueryDigests.some(key => !HASH.test(key)) || new Set(evidence.resultQueryDigests).size !== evidence.resultQueryDigests.length
      || budget.total !== contract.maxTaskCredits + delay * contract.waitPerMs + inspections * FILE_INFORMATION_COST + reads * contract.verification
      || !equal(receipt.budget, { tokens: 0, cost: null, wallClockMs: task.deadlineAt - task.windowStart })) return;
  }
  if (op && !validAttempt(op, attemptIds, receipt, action, event, observation?.at ?? task.deadlineAt, false)) return;
  if (!observation) {
    if (verdict || evidence.artifactDigest || evidence.observationDigest || op?.state === 'goal-verified'
      || !['outcome-unknown', 'infrastructure-failure', 'capability-failure'].includes(outcome)) return;
    return null;
  }
  const { at, files, artifact } = observation;
  if (!validTime(at) || at < task.windowEnd || at < receipt.at
    || !exactKeys(files, candidates) || digest(observation) !== evidence.observationDigest) return;
  const next = Object.fromEntries(candidates.map(s => [s, fileDigest(files[s])]));
  if (artifact === null) {
    if (evidence.artifactDigest !== undefined || op?.state === 'goal-verified' || verdict?.goalAchieved !== null
      || verdict.status !== (op ? 'result-missing' : 'not-executed')
      || !['result-missing', 'not-executed', 'outcome-unknown', 'manual-confirmed'].includes(outcome)) return;
    return null;
  }
  if (!op || typeof artifact !== 'string' || Buffer.byteLength(artifact) > 65536 || digest(artifact) !== evidence.artifactDigest
    || !['tool-completed', 'effect-confirmed', 'goal-verified'].includes(op.state)
    || !['tool-completed', 'effect-confirmed', 'goal-verified', 'outcome-unknown'].includes(op.attempts[0].state)
    || op.attempts[0].updatedAt > at || op.reconciled && op.reconciled.at < at) return;

  // A present but unusable manifest or late completion is a measured failure.
  // Invalid configuration bytes are legitimate states even on config tasks.
  let manifest;
  try { manifest = JSON.parse(artifact); } catch { /* an invalid manifest gives zero reward */ }
  const success = Boolean(manifest?.version === metric && manifest.taskId === taskId && manifest.decisionId === receipt.id
    && manifest.operationId === event.operationId && manifest.scope === action && manifest.digest === next[action]
    && at <= task.deadlineAt && next[action] !== baseline[action]
    && (metric === byteMetric || acceptsFileConfiguration(files[action])));
  if (verdict?.goalAchieved !== success || verdict.status !== (success ? 'goal-achieved' : 'goal-not-achieved')
    || (op.state === 'goal-verified' && !success)
    || (outcome !== 'manual-confirmed' && (success ? outcome !== 'goal-verified'
      : !['tool-completed', 'capability-failure', 'infrastructure-failure'].includes(outcome)))) return;
  return {
    eventId: event.eventId, taskId, phase: task.phase, at: receipt.at, observedAt: at,
    state: stateOf(baseline, candidates), action, nextState: stateOf(next, candidates), reward: Number(success),
  };
}

// A host entropy source ID may itself contain slashes and policy-like names.
// The signal policy tags always occur before the first entropy identifier.
function hasSignalTag(d: FileTrajectoryReceipt, tag: string) {
  return d.policyVersion.split(/\/(?:action-)?entropy\./, 1)[0].split('/').includes(tag);
}

function usesRenewal(event: FileTrajectoryEvent) {
  return [event.originalReceipt, event.receipt, event.queryReceipt].some(d => d && (
    hasSignalTag(d, RENEWING_CHANNEL)
    || (d.context.adaptiveWindow as SignalWindow | undefined)?.persistence !== undefined));
}

function usesGuard(event: FileTrajectoryEvent) {
  return [event.originalReceipt, event.receipt, event.queryReceipt].some(d => d && (
    hasSignalTag(d, SIGNAL_GUARD) || hasSignalTag(d, AGE_GUARD)
    || (d.context.adaptiveWindow as SignalWindow | undefined)?.guard !== undefined
    || (d.context.adaptiveWindow as SignalWindow | undefined)?.pairedSource !== undefined
    || (d.context.adaptiveWindow as SignalWindow | undefined)?.hull !== undefined
    || (d.context.adaptiveWindow as SignalWindow | undefined)?.releaseVersion !== undefined
    || (d.context.adaptiveWindow as SignalWindow | undefined)?.releaseForecast !== undefined
    || (d.context.windowPlan as { release?: unknown } | undefined)?.release !== undefined
    || (d.context.windowPlan as { nominalQuery?: string } | undefined)?.nominalQuery !== undefined));
}

function isAllocation(value: unknown): value is SignalAllocation {
  return value === DIRECTED_QUERY || value === DOWNSTREAM_QUERY;
}

function usesDirected(event: FileTrajectoryEvent) {
  return [event.originalReceipt, event.receipt, event.queryReceipt].some(d => d && (
    hasSignalTag(d, DIRECTED_QUERY) || hasSignalTag(d, DOWNSTREAM_QUERY) || d.context.signalAllocation !== undefined
    || (d.context.adaptiveWindow as SignalWindow | undefined)?.directedAdvantages !== undefined
    || (d.context.adaptiveWindow as SignalWindow | undefined)?.downstream !== undefined
    || (d.context.windowPlan as { directed?: unknown } | undefined)?.directed !== undefined));
}

function validSignalPrice(d: FileTrajectoryReceipt, delay: number, reads: number) {
  const c = FILE_CHANGE_CONTRACT;
  return equal(d.context.expectedNetValue, Object.fromEntries(d.candidates!.map(scope => {
    const p = d.predictions[scope]!;
    return [scope, c.benefit * p - c.reasoning - (1000 + delay) * c.waitPerMs
      - c.action - c.verification - c.failedGoal * (1 - p) - reads * FILE_INFORMATION_COST];
  })));
}

function validTrialAssignment(event: FileTrajectoryEvent, index: number, rebuilt?: SignalWindow) {
  // A reconstructed prefix can verify a paid read before action finalization.
  // Legacy paired trials still require their explicit pre-query receipt.
  const prior = event.originalReceipt ?? (rebuilt ? event.receipt : undefined);
  const query = event.queryReceipt;
  if (!prior?.candidates || !query) return false;
  const c = prior.context;
  const version = rebuilt?.releaseVersion ?? (rebuilt?.guard ? SIGNAL_RELEASE_TRIAL : SIGNAL_TRIAL);
  return c.signalTrial === version && c.acquisitionRule === ADAPTIVE_SIGNAL
    && (c.informationPolicy === 'none' || c.informationPolicy === 'value')
    && matchesTrialQuery(prior.candidates, rebuilt ?? c.adaptiveWindow as SignalWindow, prior.id, index,
      c.informationPolicy === 'value', c.informationEntropy, query);
}

// A valid export may stop before the requested horizon, including between a
// paid inspection and dispatch. Count actual ledger attempts, never purchases
// recommended by a plan, and never infer the horizon from the export length.
function activeQueryReplay(policy: SignalGuard | SignalAllocation, release: ReleaseTrial | undefined) {
  const allocation = isAllocation(policy) ? policy : undefined;
  const directed = allocation !== undefined;
  const assignment = release ?? (directed ? SIGNAL_TRIAL : undefined);
  const family = [byteMetric, 'full', ADAPTIVE_SIGNAL, ''].join('/');
  const versionPrefix = family + [RENEWING_CHANNEL, ...(directed ? [SIGNAL_TRIAL] : []),
    policy, ...(release ? [release] : []), 'joint-pair.v1', ''].join('/');
  const records: ScopeWindowEvidence[] = [];
  const history: Array<Parameters<typeof forecastSignalWindow>[1][number]> = [];
  const revisions = new Map<string, { information: unknown; hash: unknown }>();
  const tariff = FILE_CHANGE_CONTRACT;
  let scopes: string[] | undefined, delay: number | undefined, limit: number | undefined;
  let spent = 0, nextTasks: number | undefined;
  return (event: FileTrajectoryEvent, settled: boolean, evalIndex: number) => {
    const { receipt: action, queryReceipt: query, evidence } = event;
    const { raw, verdict } = evidence, { baseline, task, observation } = raw;
    const prior = event.originalReceipt ?? action;
    const c = prior.context;
    scopes ??= prior.candidates ?? undefined;
    if (policy === AGE_GUARD || delay === undefined) delay = task.dispatchDelayMs;
    limit ??= (c.informationAllowance as { limit?: number } | undefined)?.limit;
    if (!query || !scopes || scopes.length !== 2 || !equal(scopes, prior.candidates)
      || !delay || delay !== task.dispatchDelayMs || !validTime(limit) || limit > 128 || spent > limit
      || !equal(evidence.resultQueryDigests, []) || c.metric !== byteMetric || c.mode !== 'full'
      || c.actionSampling !== 'epsilon-uniform-48.v1' || c.predictionTarget !== tariff.predictionTarget
      || c.informationAccess !== undefined || c.dispatchPolicy !== undefined
      || query.context.signalAllocation !== undefined || query.context.signalTrial !== undefined
      || query.context.adaptiveWindow !== undefined || c.windowPlan !== undefined || action.context.windowPlan !== undefined
      || (!assignment && (c.informationEntropy !== undefined || query.context.randomization !== undefined))
      || (history.length > 0 && (!equal(c.informationEntropy, history[0].decision.context.informationEntropy)
        || !equal(c.actionEntropy, history[0].decision.context.actionEntropy)))
      || (c.informationEntropy !== undefined && (c.informationEntropy as { sourceId: string }).sourceId
        === (c.actionEntropy as FileActionEntropyIdentity | undefined)?.sourceId)) return false;

    const remainingReads = limit - spent;
    const allowance = { version: 'file-information-budget.v1', limit, spent, remaining: remainingReads };
    const budget = { unit: tariff.unit, modelTokens: 0, actionAttempts: 1, informationAttempts: Number(remainingReads > 0),
      total: tariff.maxTaskCredits + delay * tariff.waitPerMs + (remainingReads ? FILE_INFORMATION_COST : 0) };
    const attempts = evidence.queryAttemptCount ?? 0;
    if (attempts > budget.informationAttempts || action.context.actionSampling !== c.actionSampling
      || action.context.dispatchPolicy !== undefined || ![prior, action, query].every(d =>
      equal(d.context.informationAllowance, allowance) && equal(d.context.resourceBudget, budget)
      && equal(d.budget, { tokens: 0, cost: null, wallClockMs: task.deadlineAt - task.windowStart }))
      || query.taskType !== 'file-information-choice' || query.context.metric !== byteMetric
      || query.context.observationTarget !== 'byte-difference-from-frozen-baseline'
      || !equal(query.context.priorPredictions, prior.predictions))
      return false;

    // Match the complete version, including opaque entropy source IDs. A
    // rotation to a registered name can pause queries, but cannot change
    // the allocation rule in the middle of an existing trajectory.
    const entropy = c.informationEntropy as FileActionEntropyIdentity | undefined;
    const actionEntropy = c.actionEntropy as FileActionEntropyIdentity | undefined;
    const suffix = ['query-budget.' + limit, ...(entropy ? ['entropy.' + entropy.sourceId] : []),
      'epsilon-uniform-48.v1', ...(actionEntropy ? ['action-entropy.' + actionEntropy.sourceId] : [])].join('/');
    const queryBase = 'file-byte-change-information.v1/' + c.informationPolicy + '/joint-pair.v1/' + ADAPTIVE_SIGNAL + '/';
    if (task.phase === 'train') {
      if (nextTasks !== undefined || usesGuard(event) || usesDirected(event) || c.adaptiveWindow !== undefined
        || c.signalTrial !== undefined || hasSignalTag(prior, SIGNAL_TRIAL) || hasSignalTag(query, SIGNAL_TRIAL)
        || hasSignalTag(prior, SIGNAL_RELEASE_TRIAL) || hasSignalTag(query, SIGNAL_RELEASE_TRIAL)
        || hasSignalTag(prior, FORECAST_RELEASE_TRIAL) || hasSignalTag(query, FORECAST_RELEASE_TRIAL)
        || c.informationPolicy !== 'none' || query.chosenModel !== 'none'
        || c.policyDefinitionHash !== undefined || query.context.windowPlan !== undefined
        || query.policyVersion !== queryBase + suffix
        || prior.policyVersion !== family + 'joint-pair.v1/task-window.v1/' + suffix + '/common-training.v1') return false;
    } else {
      const remainingTasks = c.remainingTasks;
      const known = revisions.get(prior.policyVersion);
      if (!['none','value'].includes(String(c.informationPolicy)) || c.policyDefinitionHash !== action.context.policyDefinitionHash
        || c.policyDefinitionHash !== undefined && !(text(c.policyDefinitionHash) && HASH.test(c.policyDefinitionHash))
        || query.policyVersion !== queryBase + prior.policyVersion
        || ![c,action.context].every(ctx => ctx.acquisitionRule === ADAPTIVE_SIGNAL
          && ctx.predictionComposition === ADAPTIVE_SIGNAL && ctx.mode === 'full')
        || !validTime(remainingTasks) || remainingTasks < 1 || remainingTasks + event.sequence - 1 > 128
        || (nextTasks !== undefined && remainingTasks !== nextTasks) || action.context.remainingTasks !== remainingTasks
        || c.signalTrial !== assignment
        || release !== SIGNAL_RELEASE_TRIAL && hasSignalTag(prior, SIGNAL_RELEASE_TRIAL)
        || release !== FORECAST_RELEASE_TRIAL && hasSignalTag(prior, FORECAST_RELEASE_TRIAL)
        || !directed && hasSignalTag(prior, SIGNAL_TRIAL)
        || c.signalAllocation !== allocation || prior.policyVersion !== action.policyVersion
        || (policy !== AGE_GUARD && hasSignalTag(prior, AGE_GUARD))
        || (policy !== SIGNAL_GUARD && hasSignalTag(prior, SIGNAL_GUARD))
        || (policy !== DIRECTED_QUERY && hasSignalTag(prior, DIRECTED_QUERY))
        || (policy !== DOWNSTREAM_QUERY && hasSignalTag(prior, DOWNSTREAM_QUERY))
        || (known && (known.information !== c.informationPolicy
          || known.hash !== undefined && known.hash !== c.policyDefinitionHash))
        || ((c.policyDefinitionHash === undefined || prior.policyVersion.startsWith(family))
          && (prior.policyVersion !== versionPrefix + 'task-window.v1/' + suffix || c.informationPolicy !== 'value')))
        return false;
      revisions.set(prior.policyVersion, { information: c.informationPolicy, hash: c.policyDefinitionHash });
      const expected = forecastSignalWindow({ scopes, mode: 'full', staticArm: scopes[0], records,
        before: task.windowStart, remainingTasks, remainingReads }, history, undefined, delay, RENEWING_CHANNEL,
        isAllocation(policy) ? undefined : policy, allocation, assignment);
      if (!equal(c.adaptiveWindow, expected) || !equal(action.context.adaptiveWindow, expected)
        || !validSignalPrice(prior, delay, 0) || (event.originalReceipt && !validSignalPrice(action, delay, attempts))
        || !equal(prior.predictions, expected.predictions) || !equal(c.rawPredictions, expected.predictions)
        || (c.actionDistribution as { preferred?: string } | undefined)?.preferred !== expected.preferred) return false;
      if (assignment) {
        if (!validTrialAssignment(event, evalIndex, expected)) return false;
      } else {
        const plan = planSignalRead(scopes, expected, c.informationPolicy === 'value', prior.id);
        if (query.chosenModel !== plan.selected || !equal(query.candidates, plan.candidates)
          || !equal(query.behaviorProbabilities, plan.probabilities) || !equal(query.predictions, plan.predictions)
          || !equal(query.context.predictedGain, plan.predictedGain) || !equal(query.context.windowPlan, plan.windowPlan))
          return false;
      }
      nextTasks = remainingTasks - 1;
    }

    // Only now admit this task's measurements. A missing goal advances the
    // channel clock but contributes neither a truth pair nor a world label.
    if (observation) {
      const changes = Object.fromEntries(scopes.map(s => [s, baseline[s] !== observation.files[s]]));
      if (!equal(verdict?.changed, changes) || verdict?.costs.information !== attempts * FILE_INFORMATION_COST)
        return false;
      if (settled) records.push({ id: prior.id + '/window', context: 'file-task/1000',
        windowStart: task.windowStart, windowEnd: task.windowEnd, observedAt: observation.at, changes });
    }
    history.push({ task: { ...task, id: event.taskId }, baseline, decision: action, observation, verdict,
      applied: settled, ...(raw.query ? { information: { policy: 'value' as const, decision: query,
        operationId: raw.query.operationId, attempts, observation: raw.query.observation } } : {}) });
    spent += attempts;
    return true;
  };
}

function selectedEvents(exported: FileTrajectoryExport, split: FileTrajectoryWorldModelSplit, expectedMetric?: Metric) {
  const train: FileTrajectoryWorldTransition[] = [], evaluation: FileTrajectoryWorldTransition[] = [];
  let excludedEvidence = 0, metric = expectedMetric;
  const failure = (reason: 'invalid-evidence' | 'time-split-violation') => ({ reason, excludedEvidence });
  try {
    // Validate in a disposable ledger. Restore converts live attempts into
    // unknown ones, without mutating or replaying any exported operation.
    const ledger = new OperationLedger();
    ledger.restore(exported.operations);
    const operations = new Map(ledger.list().map(op => [op.id, op]));
    let previous: FileTrajectoryEvent | undefined;
    let evalIndex = 0;
    const program = exported.events.find(e => e.receipt.context.phase === 'eval')?.receipt.context;
    const trialVersion = program?.signalTrial;
    const release = isReleaseTrial(trialVersion) ? trialVersion : undefined;
    if (exported.events.some(e => [SIGNAL_RELEASE_TRIAL, FORECAST_RELEASE_TRIAL].some(tag =>
      tag !== release && (e.receipt.context.signalTrial === tag || hasSignalTag(e.receipt, tag))))) return failure('invalid-evidence');
    const trial = exported.events.some(e => e.receipt.context.signalTrial !== undefined
      || hasSignalTag(e.receipt, SIGNAL_TRIAL));
    const guarded = exported.events.some(usesGuard), directed = exported.events.some(usesDirected);
    if ((guarded && (trial && !release || directed)) || (directed && !trial)
      || ((guarded || directed) && exported.events.length > 128)) return failure('invalid-evidence');
    // Evaluation carries the allocation identity even when no draw is due.
    // Derive it once and replay every receipt under that same version.
    const policy = directed ? program?.signalAllocation
      : guarded ? (program?.adaptiveWindow as SignalWindow | undefined)?.guard?.version : undefined;
    if (release && (!trial || !guarded || release === FORECAST_RELEASE_TRIAL && policy !== SIGNAL_GUARD))
      return failure('invalid-evidence');
    if (directed && !isAllocation(policy)) return failure('invalid-evidence');
    if (guarded && policy !== SIGNAL_GUARD && policy !== AGE_GUARD) return failure('invalid-evidence');
    const replay = isAllocation(policy) || policy === SIGNAL_GUARD || policy === AGE_GUARD
      ? activeQueryReplay(policy, release) : undefined;
    // The scheduled and delayed-release filters are not append-only.
    // activeQueryReplay rebuilds the eligible prefix for each decision.
    let memory = !release && policy !== AGE_GUARD && (replay || exported.events.some(usesRenewal)) ? coldMemory() : undefined;
    let sources: string[] | undefined;
    for (const event of exported.events) {
      const current = event.receipt.context.metric;
      if ((current !== configMetric && current !== byteMetric) || (metric && current !== metric)) return failure('invalid-evidence');
      metric = current;
      const row = transitionOf(event, operations, current);
      if (row === undefined) return failure('invalid-evidence');
      const { task, observation, baseline } = event.evidence.raw;
      const prior = previous?.evidence.raw.observation;
      const firstAt = (event.originalReceipt ?? event.receipt).at;
      if (previous && (!prior || prior.at > firstAt || !equal(prior.files, baseline))) return failure('invalid-evidence');
      if (task.phase === 'train' ? (observation?.at ?? event.receipt.at) > split.trainUntil : firstAt < split.evalFrom)
        return failure('time-split-violation');
      if (replay && !replay(event, row !== null, evalIndex)) return failure('invalid-evidence');
      if (trial) {
        if (task.phase === 'eval') {
          if (!replay && !validTrialAssignment(event, evalIndex)) return failure('invalid-evidence');
          evalIndex++;
        } else if (evalIndex || event.receipt.context.signalTrial !== undefined
          || event.queryReceipt?.context.randomization !== undefined)
          return failure('invalid-evidence');
      }
      if (memory && task.phase === 'train') {
        if (memory.windows || usesRenewal(event) || event.evidence.raw.query || event.evidence.queryAttemptCount)
          return failure('invalid-evidence');
      } else if (memory) {
        // Compare both frozen forecasts before admitting the current pair.
        // transitionOf already checked the read, final files and verdict.
        const { receipt: action, queryReceipt: query } = event;
        // An unprepared task exports only its original decision.
        const before = event.originalReceipt ?? action;
        if (current !== byteMetric || !before.candidates || before.candidates.length !== 2 || !query
          || !['none', 'value'].includes(String(before.context.informationPolicy)))
          return failure('invalid-evidence');
        sources ??= before.candidates;
        const expected = persistenceReceipt(memory);
        const hash = before.context.policyDefinitionHash;
        if (!equal(sources, before.candidates) || hash !== action.context.policyDefinitionHash
          || (hash !== undefined && !(text(hash) && HASH.test(hash)))
          || (hash === undefined && !hasSignalTag(before, RENEWING_CHANNEL))
          || query.policyVersion !== 'file-byte-change-information.v1/' + before.context.informationPolicy
            + '/joint-pair.v1/' + ADAPTIVE_SIGNAL + '/' + before.policyVersion
          || ![before, action].every(({ context: c }) => {
            const w = c.adaptiveWindow as SignalWindow | undefined;
            return c.mode === 'full' && c.acquisitionRule === ADAPTIVE_SIGNAL && c.predictionComposition === ADAPTIVE_SIGNAL
              && w?.version === ADAPTIVE_SIGNAL && w.mode === 'full' && w.signalLearning === 'active'
              && equal(w.persistence, expected);
          })) return failure('invalid-evidence');
        const read = event.evidence.raw.query?.observation;
        memory = advanceMemory(memory, read && observation && observation.at <= task.deadlineAt
          && event.evidence.verdict?.goalAchieved != null ? {
            source: sources.indexOf(read.scope), truth: Number(observation.files[read.scope] !== baseline[read.scope]),
            signal: Number(read.qualifies),
          } : undefined);
      }
      previous = event;
      if (row === null) excludedEvidence++;
      else (row.phase === 'train' ? train : evaluation).push(row);
    }
  } catch {
    // The ledger, action draw and canonical byte codecs reject malformed input.
    return failure('invalid-evidence');
  }
  return { train, evaluation, excludedEvidence };
}

function validSplit(split: FileTrajectoryWorldModelSplit) {
  return split && validTime(split.trainUntil) && validTime(split.evalFrom) && split.trainUntil <= split.evalFrom;
}

// v1 omitted a dedicated metric field. Recover the original objective from
// the tenant/task/occurrence-bound event ID, preserving all v1 state hashes.
function trainingMetric(snapshot: FileTrajectoryWorldModelSnapshot): Metric {
  const first = snapshot.transitions[0];
  for (const metric of [configMetric, byteMetric]) {
    if (eventKey(snapshot.tenantId, first.taskId, operationKey(snapshot.tenantId, first.taskId, metric)) === first.eventId) return metric;
  }
  throw Error('file-trajectory-world-model invalid training identity');
}

function supportOf(rows: FileTrajectoryWorldTransition[]) {
  const states = [...new Set(rows.flatMap(row => [row.state, row.nextState]))].sort();
  const actions = [...new Set(rows.map(row => row.action))].sort();
  const supportedStateActions = [...new Set(rows.map(row => row.state + '\0' + row.action))]
    .map(key => { const [state, action] = key.split('\0'); return { state, action }; })
    .sort((left, right) => (left.state + '\0' + left.action).localeCompare(right.state + '\0' + right.action));
  return { states, actions, supportedStateActions };
}

function fitModel(states: readonly string[], actions: readonly string[], transitions: readonly FileTrajectoryWorldTransition[], prior: number): LearnedModel {
  const stateIndex = new Map(states.map((state, index) => [state, index]));
  const actionIndex = new Map(actions.map((action, index) => [action, index]));
  const mdp: TabularMDP = {
    name: 'file-trajectory-world-model.v1', states: [...states], actions: [...actions],
    transitions: states.map(() => actions.map(() => states.map(() => 0))),
    rewards: states.map(() => actions.map(() => 0)), gamma: 0.9, start: 0, terminals: [],
  };
  const episodes = transitions.map(transition => {
    const state = stateIndex.get(transition.state), action = actionIndex.get(transition.action), nextState = stateIndex.get(transition.nextState);
    if (state === undefined || action === undefined || nextState === undefined) throw new Error('file-trajectory-world-model transition references unknown support');
    return [{ state, action, reward: transition.reward, nextState, terminal: false }];
  });
  // With zero smoothing an unobserved (state, action) has no distribution.
  // Keep an all-zero sentinel in the dense table and refuse support below.
  const model = learnModel(mdp, episodes, prior);
  for (const [s, row] of model.T_hat.entries()) for (const [a, p] of row.entries()) {
    if (prior === 0 && !model.Nsa[s][a]) p.fill(0);
    else if (!p.every(probability) || Math.abs(p.reduce((sum, x) => sum + x, 0) - 1) > 1e-12)
      throw Error('file-trajectory-world-model invalid transition model');
  }
  return model;
}

/** Observational model over byte inventories. No policy effect is inferred
 * from the relationship between a chosen file and its next revision. */
export class FileTrajectoryWorldModel {
  private fitted?: FileTrajectoryWorldModelSnapshot;

  constructor(private readonly options: { prior?: number; minTrainingSamples?: number } = {}) {}

  fit(exported: FileTrajectoryExport, split: FileTrajectoryWorldModelSplit): FileTrajectoryWorldModelSnapshot {
    if (!verifyExport(exported)) throw Error('file-trajectory-world-model invalid export');
    if (!validSplit(split)) throw Error('file-trajectory-world-model invalid time split');
    const selected = selectedEvents(exported, split);
    if ('reason' in selected) throw Error('file-trajectory-world-model ' + selected.reason.replaceAll('-', ' '));
    const minimum = this.options.minTrainingSamples ?? 2, prior = this.options.prior ?? 1;
    if (!Number.isSafeInteger(minimum) || minimum < 1 || selected.train.length < minimum)
      throw Error('file-trajectory-world-model insufficient training transitions');
    const support = supportOf(selected.train);
    const model = fitModel(support.states, support.actions, selected.train, prior);
    this.fitted = {
      version: 'file-trajectory-world-model.v1', tenantId: exported.tenantId, split: clone(split), prior, ...support,
      trainingEventIds: selected.train.map(row => row.eventId), transitions: selected.train,
      transitionsDigest: digest(selected.train), model,
    };
    return clone(this.fitted);
  }

  /** Call after prepareAction and persist the returned prediction before
   * dispatch. This method cannot inspect an observation or a settlement. */
  predict(tenantId: string, receipt: FileTrajectoryReceipt): FileTrajectoryForecast {
    const fitted = this.fitted;
    if (!fitted) throw Error('insufficient-training');
    if (tenantId !== fitted.tenantId) throw Error('tenant-mismatch');
    const { context, candidates, nodeId, chosenModel: action } = receipt;
    const finalized = context.informationPolicy !== undefined;
    if (!text(nodeId) || !candidates || context.phase !== 'eval' || context.metric !== trainingMetric(fitted)
      || !validAction(receipt, finalized ? 'action' : 'prior') || fitted.transitions.some(t => t.taskId === nodeId)
      || (finalized && (!text(context.priorDecisionId) || !text(context.informationDecisionId)))) throw Error('invalid-evidence');
    if (!validTime(context.windowStart) || !validTime(context.windowEnd) || !validTime(context.deadlineAt)
      || context.windowStart < fitted.split.evalFrom || receipt.at < fitted.split.evalFrom
      || (finalized ? receipt.at < context.windowEnd || receipt.at > context.deadlineAt : receipt.at > context.windowStart))
      throw Error('time-split-violation');
    const state = stateOf(context.baselineDigests as Record<string, string>, candidates);
    const s = fitted.states.indexOf(state), a = fitted.actions.indexOf(action);
    if (s < 0) throw Error('unknown-state');
    if (a < 0) throw Error('unknown-action');
    if (fitted.model.Nsa[s][a] === 0) throw Error('unsupported-state-action');
    return {
      tenantId, taskId: nodeId, decisionId: receipt.id, decisionDigest: digest(receipt),
      trainingDigest: fitted.transitionsDigest, state, action,
      nextStateProbabilities: Object.fromEntries(fitted.states.map((name, i) => [name, fitted.model.T_hat[s][a][i]])),
      reward: fitted.model.r_hat[s][a],
    };
  }

  score(exported: FileTrajectoryExport, forecasts?: readonly FileTrajectoryForecast[]): FileTrajectoryWorldModelScore {
    const fitted = this.fitted;
    if (!fitted) return { identifiable: false, reason: 'insufficient-training', samples: 0 };
    if (!verifyExport(exported)) return { identifiable: false, reason: 'invalid-export', samples: 0 };
    if (exported.tenantId !== fitted.tenantId) return { identifiable: false, reason: 'tenant-mismatch', samples: 0 };
    const selected = selectedEvents(exported, fitted.split, trainingMetric(fitted));
    const { excludedEvidence } = selected;
    const reject = (reason: FileTrajectoryWorldModelScore['reason']): FileTrajectoryWorldModelScore =>
      ({ identifiable: false, reason, samples: 0, excludedEvidence });
    if ('reason' in selected) return reject(selected.reason);
    const { evaluation } = selected;
    const usedTasks = new Set(fitted.transitions.map(row => row.taskId));
    if (exported.events.some(e => e.receipt.context.phase === 'eval' && usedTasks.has(e.taskId))
      || (exported.events.some(e => e.receipt.context.phase === 'train') && !equal(selected.train, fitted.transitions)))
      return reject('invalid-evidence');
    if (!evaluation.length) return reject('no-evaluation');
    if (forecasts !== undefined && (!Array.isArray(forecasts) || forecasts.length !== evaluation.length)) return reject('invalid-evidence');
    const events = new Map(exported.events.map(e => [e.eventId, e]));
    let brier = 0, logLoss = 0, correct = 0, rewardBrier = 0, minPredictedProbability = 1;
    for (const [i, row] of evaluation.entries()) {
      const { receipt } = events.get(row.eventId)!;
      let reference;
      try { reference = this.predict(exported.tenantId, receipt); }
      catch (err) {
        if (err instanceof Error) switch (err.message) {
          case 'unknown-state': case 'unknown-action': case 'unsupported-state-action': return reject(err.message);
        }
        return reject('invalid-evidence');
      }
      // Replay is a consistency check. When a pre-action prediction is
      // supplied, score that exact row and never fill in a missing entry.
      if (forecasts !== undefined && !equal(forecasts[i], reference)) return reject('invalid-evidence');
      const forecast = forecasts === undefined ? reference : forecasts[i];
      const prob = forecast.nextStateProbabilities;
      if (!Object.hasOwn(prob, row.nextState)) return reject('unknown-next-state');
      minPredictedProbability = Math.min(minPredictedProbability, prob[row.nextState]);
      for (const state of fitted.states) brier += (prob[state] - Number(state === row.nextState)) ** 2;
      logLoss -= Math.log(Math.max(prob[row.nextState], Number.EPSILON));
      const best = fitted.states.reduce((a, b) => prob[b] > prob[a] ? b : a);
      correct += Number(best === row.nextState);
      rewardBrier += (forecast.reward - row.reward) ** 2;
    }
    const samples = evaluation.length;
    return {
      identifiable: true, samples, excludedEvidence, predictionSource: forecasts === undefined ? 'offline-replay' : 'supplied-forecast',
      support: { states: [...fitted.states], actions: [...fitted.actions], minPredictedProbability },
      brier: brier / samples, logLoss: logLoss / samples, transitionAccuracy: correct / samples,
      rewardBrier: rewardBrier / samples, transitions: evaluation,
    };
  }

  snapshot(): FileTrajectoryWorldModelSnapshot {
    if (!this.fitted) throw Error('file-trajectory-world-model is not fitted');
    return clone(this.fitted);
  }

  static restore(snapshot: FileTrajectoryWorldModelSnapshot): FileTrajectoryWorldModel {
    if (!snapshot || snapshot.version !== 'file-trajectory-world-model.v1' || !text(snapshot.tenantId)
      || !validSplit(snapshot.split) || !finite(snapshot.prior) || snapshot.prior < 0
      || !Array.isArray(snapshot.transitions) || !snapshot.transitions.length || !snapshot.transitions[0]
      || snapshot.transitionsDigest !== digest(snapshot.transitions)
      || !equal(snapshot.trainingEventIds, snapshot.transitions.map(t => t?.eventId)))
      throw Error('file-trajectory-world-model invalid transition evidence');
    const metric = trainingMetric(snapshot), tasks = new Set<string>();
    let last = 0;
    for (const t of snapshot.transitions) {
      if (!t || !text(t.taskId) || tasks.has(t.taskId) || t.phase !== 'train' || ![0, 1].includes(t.reward)
        || !validTime(t.at) || !validTime(t.observedAt) || t.at < last || t.observedAt < t.at || t.observedAt > snapshot.split.trainUntil
        || !/^[a-z][a-z0-9_-]{0,31}$/.test(t.action) || ![t.state, t.nextState].every(s => /^files:[a-f0-9]{64}$/.test(s))
        || eventKey(snapshot.tenantId, t.taskId, operationKey(snapshot.tenantId, t.taskId, metric)) !== t.eventId)
        throw Error('file-trajectory-world-model invalid training identity or time');
      tasks.add(t.taskId);
      last = t.observedAt;
    }
    const support = supportOf(snapshot.transitions);
    if (!equal(support.states, snapshot.states) || !equal(support.actions, snapshot.actions)
      || !equal(support.supportedStateActions, snapshot.supportedStateActions))
      throw Error('file-trajectory-world-model support mismatch');
    const recomputed = fitModel(snapshot.states, snapshot.actions, snapshot.transitions, snapshot.prior);
    if (!equal(recomputed, snapshot.model)) throw Error('file-trajectory-world-model model does not match training transitions');
    const model = new FileTrajectoryWorldModel({ prior: snapshot.prior });
    model.fitted = clone(snapshot);
    return model;
  }
}

