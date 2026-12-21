import { createHash } from 'node:crypto';
import type { DecisionAction } from '../decision-engine.js';

export interface NumericBound {
  low: number;
  high: number;
}

export interface CounterfactualActionEstimate {
  /** Expected task utility; bounds may be negative. */
  utility: NumericBound;
  /** User-visible interruption cost in [0,1]. */
  interruptionCost: NumericBound;
  /** Hard/soft safety risk in [0,1]. */
  safetyRisk: NumericBound;
  /** Expected trust change in [-1,1]. */
  trustDelta: NumericBound;
  latencyMs: number;
}

export interface TrustPosterior {
  contextKey: string;
  interruptionTrials: number;
  interruptionAcceptances: number;
  safetyTrials: number;
  safetySuccesses: number;
  trustScore: number;
  lastUpdatedAt: number;
}

export interface CounterfactualTrustInput {
  contextKey: string;
  baseAction: DecisionAction;
  executionApproved: boolean;
  estimates: Partial<Record<DecisionAction, CounterfactualActionEstimate>>;
  now: number;
}

export interface CounterfactualTrustResult {
  action: DecisionAction;
  baseAction: DecisionAction;
  downgraded: boolean;
  reason: string;
  confidence: number;
  scores: Partial<Record<DecisionAction, number>>;
  eligible: Partial<Record<DecisionAction, boolean>>;
  trust: TrustPosterior;
  inputHash: string;
  auditId: number;
  at: number;
}

export interface TrustOutcome {
  contextKey: string;
  action: DecisionAction;
  utility: number;
  interruptionCost: number;
  safetyViolation: boolean;
  trustDelta: number;
  at: number;
}

export interface CounterfactualTrustConfig {
  trustFloor?: number;
  interruptionWeight?: number;
  riskAversion?: number;
  trustWeight?: number;
  minSamples?: number;
  maxAuditEntries?: number;
  now?: () => number;
}

const ACTION_RANK: Record<DecisionAction, number> = { dismiss: 0, defer: 1, 'ask-user': 2, execute: 3 };
const ACTION_ORDER: DecisionAction[] = ['dismiss', 'defer', 'ask-user', 'execute'];
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateBound(value: unknown, label: string, low: number, high: number): asserts value is NumericBound {
  if (!isRecord(value) || typeof value.low !== 'number' || typeof value.high !== 'number'
    || !Number.isFinite(value.low) || !Number.isFinite(value.high) || value.low > value.high
    || value.low < low || value.high > high) {
    throw new TypeError(`${label} must be a finite ordered bound in [${low},${high}]`);
  }
}

function validateEstimate(value: unknown, label: string): asserts value is CounterfactualActionEstimate {
  if (!isRecord(value)) throw new TypeError(`${label} is missing`);
  validateBound(value.utility, `${label}.utility`, -10, 10);
  validateBound(value.interruptionCost, `${label}.interruptionCost`, 0, 1);
  validateBound(value.safetyRisk, `${label}.safetyRisk`, 0, 1);
  validateBound(value.trustDelta, `${label}.trustDelta`, -1, 1);
  if (typeof value.latencyMs !== 'number' || !Number.isFinite(value.latencyMs) || value.latencyMs < 0) {
    throw new TypeError(`${label}.latencyMs must be finite and nonnegative`);
  }
}

export class CounterfactualTrustArbitrator {
  private readonly config: Required<Omit<CounterfactualTrustConfig, 'now'>> & { now: () => number };
  private readonly trust = new Map<string, TrustPosterior>();
  private readonly audit: CounterfactualTrustResult[] = [];
  private auditSequence = 0;

  constructor(config: CounterfactualTrustConfig = {}) {
    const trustFloor = config.trustFloor ?? 0.35;
    const interruptionWeight = config.interruptionWeight ?? 1;
    const riskAversion = config.riskAversion ?? 2;
    const trustWeight = config.trustWeight ?? 0.5;
    const minSamples = config.minSamples ?? 5;
    const maxAuditEntries = config.maxAuditEntries ?? 256;
    if (!Number.isFinite(trustFloor) || trustFloor < 0 || trustFloor > 1) throw new TypeError('invalid trustFloor');
    if (!Number.isFinite(interruptionWeight) || interruptionWeight < 0) throw new TypeError('invalid interruptionWeight');
    if (!Number.isFinite(riskAversion) || riskAversion < 0) throw new TypeError('invalid riskAversion');
    if (!Number.isFinite(trustWeight) || trustWeight < 0) throw new TypeError('invalid trustWeight');
    if (!Number.isSafeInteger(minSamples) || minSamples < 1) throw new TypeError('invalid minSamples');
    if (!Number.isSafeInteger(maxAuditEntries) || maxAuditEntries < 1) throw new TypeError('invalid maxAuditEntries');
    this.config = { trustFloor, interruptionWeight, riskAversion, trustWeight, minSamples, maxAuditEntries, now: config.now ?? Date.now };
  }

  getTrust(contextKey: string): TrustPosterior {
    const existing = this.trust.get(contextKey);
    if (existing) return { ...existing };
    const created: TrustPosterior = {
      contextKey,
      interruptionTrials: 1,
      interruptionAcceptances: 1,
      safetyTrials: 1,
      safetySuccesses: 1,
      trustScore: 0.5,
      lastUpdatedAt: this.config.now(),
    };
    this.trust.set(contextKey, created);
    return { ...created };
  }

  recordOutcome(outcome: TrustOutcome): TrustPosterior {
    if (!outcome || typeof outcome.contextKey !== 'string' || outcome.contextKey.length === 0) throw new TypeError('invalid outcome context');
    if (!ACTION_ORDER.includes(outcome.action)) throw new TypeError('invalid outcome action');
    if (!Number.isFinite(outcome.utility) || !Number.isFinite(outcome.interruptionCost) || outcome.interruptionCost < 0 || outcome.interruptionCost > 1
      || typeof outcome.safetyViolation !== 'boolean' || !Number.isFinite(outcome.trustDelta) || outcome.trustDelta < -1 || outcome.trustDelta > 1
      || !Number.isFinite(outcome.at)) {
      throw new TypeError('invalid outcome metrics');
    }
    const current = this.getTrust(outcome.contextKey);
    const interruptionObserved = outcome.action === 'ask-user';
    const interruptionTrials = current.interruptionTrials + (interruptionObserved ? 1 : 0);
    const interruptionAcceptances = current.interruptionAcceptances + (interruptionObserved && outcome.interruptionCost <= 0.35 ? 1 : 0);
    const safetyTrials = current.safetyTrials + 1;
    const safetySuccesses = current.safetySuccesses + (outcome.safetyViolation ? 0 : 1);
    const trustTarget = clamp((outcome.trustDelta + 1) / 2, 0, 1);
    const trustScore = clamp(current.trustScore * 0.9 + trustTarget * 0.1, 0, 1);
    const updated: TrustPosterior = {
      ...current,
      interruptionTrials,
      interruptionAcceptances,
      safetyTrials,
      safetySuccesses,
      trustScore,
      lastUpdatedAt: outcome.at,
    };
    this.trust.set(outcome.contextKey, updated);
    return { ...updated };
  }

  arbitrate(input: CounterfactualTrustInput): CounterfactualTrustResult {
    if (!input || typeof input.contextKey !== 'string' || input.contextKey.length === 0) throw new TypeError('invalid arbitration context');
    if (!ACTION_ORDER.includes(input.baseAction)) throw new TypeError('invalid base action');
    if (typeof input.executionApproved !== 'boolean') throw new TypeError('invalid execution approval');
    if (!Number.isFinite(input.now)) throw new TypeError('invalid arbitration clock');
    if (!isRecord(input.estimates)) throw new TypeError('invalid estimates');
    for (const [action, estimate] of Object.entries(input.estimates)) {
      if (!ACTION_ORDER.includes(action as DecisionAction)) throw new TypeError(`unknown action estimate: ${action}`);
      validateEstimate(estimate, action);
    }

    const trust = this.getTrust(input.contextKey);
    const trustDeficit = Math.max(0, this.config.trustFloor - trust.trustScore);
    const interruptionWeight = this.config.interruptionWeight * (1 + trustDeficit * 3);
    const riskAversion = this.config.riskAversion * (1 + trustDeficit * 3);
    const baseRank = ACTION_RANK[input.baseAction];
    const scores: Partial<Record<DecisionAction, number>> = {};
    const eligible: Partial<Record<DecisionAction, boolean>> = {};

    for (const action of ACTION_ORDER) {
      const estimate = input.estimates[action];
      const permittedRank = ACTION_RANK[action] <= baseRank;
      const permittedExecution = action !== 'execute' || input.executionApproved;
      const enoughEvidence = trust.interruptionTrials + trust.safetyTrials >= this.config.minSamples * 2;
      const trustFloorBlocksInterruption = action === 'ask-user' && estimate !== undefined && trust.trustScore < this.config.trustFloor && estimate.utility.low <= 0;
      eligible[action] = permittedRank && permittedExecution && estimate !== undefined && !trustFloorBlocksInterruption;
      if (!eligible[action] || estimate === undefined) continue;
      const utilityLcb = estimate.utility.low;
      const interruptionUcb = estimate.interruptionCost.high;
      const safetyRiskUcb = estimate.safetyRisk.high;
      const trustDeltaLcb = estimate.trustDelta.low;
      const confidenceShrink = enoughEvidence ? 1 : 0.5;
      scores[action] = confidenceShrink * (
        utilityLcb
        - interruptionWeight * interruptionUcb
        - riskAversion * safetyRiskUcb
        + this.config.trustWeight * trustDeltaLcb
      );
    }

    const candidates = ACTION_ORDER.filter((action) => eligible[action] && scores[action] !== undefined);
    let action: DecisionAction;
    let reason: string;
    if (candidates.length === 0) {
      action = input.baseAction === 'execute' || input.baseAction === 'ask-user' ? 'defer' : input.baseAction;
      reason = 'FAIL_CLOSED_MISSING_OR_INELIGIBLE_ESTIMATES';
    } else {
      action = candidates.reduce((best, candidate) => {
        const scoreDelta = scores[candidate]! - scores[best]!;
        if (scoreDelta > 0) return candidate;
        if (scoreDelta < 0) return best;
        return ACTION_RANK[candidate] < ACTION_RANK[best] ? candidate : best;
      }, candidates[0]);
      reason = trust.trustScore < this.config.trustFloor
        ? 'TRUST_FLOOR_CONSERVATIVE_ARBITRATION'
        : 'LONG_TERM_COUNTERFACTUAL_VALUE';
    }

    const inputHash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const result: CounterfactualTrustResult = {
      action,
      baseAction: input.baseAction,
      downgraded: action !== input.baseAction,
      reason,
      confidence: clamp(0.5 + (scores[action] ?? 0), 0, 1),
      scores,
      eligible,
      trust: { ...trust },
      inputHash,
      auditId: ++this.auditSequence,
      at: input.now,
    };
    this.audit.push(result);
    if (this.audit.length > this.config.maxAuditEntries) this.audit.shift();
    return { ...result, scores: { ...scores }, eligible: { ...eligible }, trust: { ...result.trust } };
  }

  getAudit(): CounterfactualTrustResult[] {
    return structuredClone(this.audit);
  }

  getStatus(): { contexts: number; auditEntries: number; now: number } {
    return { contexts: this.trust.size, auditEntries: this.audit.length, now: this.config.now() };
  }
}
