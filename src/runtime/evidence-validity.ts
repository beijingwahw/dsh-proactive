import { isDeepStrictEqual } from 'node:util';
import { logBeta } from '../core/evidence.js';
import type { ActiveInformationValidity } from './active-information-value.js';

/**
 * Each source/context pair is a separate study. Bucket boundaries and study
 * risk must be set before sampling. A study needs one prospective check per
 * independent item, assigned to a bucket before its validity is known.
 * Conditional on the history, the probability of validity must be stable
 * within that bucket. Drift, unreported checks or selective verification
 * break this assumption. The model cannot confer permission or extend TTLs.
 */
export interface EvidenceValidityConfig {
  version: 'evidence-validity.v1';
  /** Inclusive upper endpoints [0,b0], (b0,b1], ... in milliseconds. */
  ageBucketsMs: readonly number[];
  minimumObservations: number;
  /** Error budget per predeclared source/context pair, shared across ages. */
  alpha: number;
}

export interface EvidenceValidityObservation {
  /** Stable identity of the check, reused for delivery retries and settlement. */
  id: string;
  context: string;
  source: string;
  acquiredAt: number;
  checkedAt: number;
  /** First time this pending notice or verified result was available. */
  receivedAt: number;
  /** null reserves a check with no verified answer yet. */
  valid: boolean | null;
}

type Availability = 'age-out-of-range' | 'insufficient-validity-evidence' | 'unresolved-validity-check';
interface EvidenceCounts {
  context: string;
  source: string;
  asOf: number;
  ageMs: number;
  bucketMs: number | null;
  bucketAlpha: number;
  observations: number;
  pending: number;
  valid: number;
  expired: number;
}
export type EvidenceValidityEstimate = EvidenceCounts & (
  | { identified: true; survival: number; lower: number; upper: number }
  | { identified: false; reason: Availability; survival: null; lower: null; upper: null }
);

/** Convert an independently estimated freshness interval into the exact
 * immutable shape accepted by active-information pricing. The evidence digest
 * is supplied by the host from the same observation that produced the quote.
 */
export function toActiveInformationValidity(estimate: EvidenceValidityEstimate, evidenceDigest: string): ActiveInformationValidity {
  if (!estimate || !label(estimate.context) || !label(estimate.source) || !time(estimate.asOf) || !time(estimate.ageMs)
    || typeof estimate.identified !== 'boolean'
    || typeof evidenceDigest !== 'string' || !/^[a-f0-9]{64}$/.test(evidenceDigest)) {
    throw new TypeError('invalid active information validity binding');
  }
  if (!estimate.identified) {
    if (estimate.lower !== null || estimate.upper !== null) throw new TypeError('unexpected validity bounds');
    return { version: 'evidence-validity-estimate.v1', context: estimate.context, source: estimate.source,
      asOf: estimate.asOf, ageMs: estimate.ageMs, evidenceDigest, identified: false, lower: null, upper: null };
  }
  if (!Number.isFinite(estimate.lower) || !Number.isFinite(estimate.upper)
    || estimate.lower < 0 || estimate.upper > 1 || estimate.lower > estimate.upper) {
    throw new TypeError('invalid active information validity interval');
  }
  return { version: 'evidence-validity-estimate.v1', context: estimate.context, source: estimate.source,
    asOf: estimate.asOf, ageMs: estimate.ageMs, evidenceDigest, identified: true,
    lower: estimate.lower, upper: estimate.upper };
}

export interface EvidenceValiditySnapshot {
  version: 'evidence-validity-state.v1';
  config: EvidenceValidityConfig;
  observations: EvidenceValidityObservation[];
}

export interface EvidenceAcquisitionRequest {
  context: string;
  source: string;
  asOf: number;
  ageAtUseMs: number;
  /** Increment over the same no-query policy, before the query fee. */
  grossDecisionGain: number;
  /** Defaults to zero only for an unusable answer discarded without harm. */
  expiredDecisionGain?: number;
  acquisitionCost: number;
}

export interface EvidenceAcquisitionQuote extends EvidenceAcquisitionRequest {
  version: 'evidence-acquisition-quote.v1';
  expiredDecisionGain: number;
  estimate: EvidenceValidityEstimate;
  /** Posterior mean gain before the fee. */
  expectedGain: number | null;
  /** Worst-case net gain over this validity interval for the supplied gains. */
  netGain: number | null;
  selected: boolean;
  reason: 'selected' | 'nonpositive-risk-adjusted-value' | Availability;
}

const MAX_OBSERVATIONS = 100_000;
const label = (x: string, max = 128) => typeof x === 'string' && x.length <= max && /^[a-zA-Z0-9._:/-]+$/.test(x);
const time = (x: number) => Number.isSafeInteger(x) && x >= 0;

function fields(value: object, required: readonly string[], optional: readonly string[] = []) {
  return !!value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype
    && required.every(key => Object.hasOwn(value, key))
    && Reflect.ownKeys(value).every(key => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
      return descriptor.enumerable && 'value' in descriptor && typeof key === 'string'
        && (required.includes(key) || optional.includes(key));
    });
}

function validateConfig(c: EvidenceValidityConfig) {
  if (!fields(c, ['version', 'ageBucketsMs', 'minimumObservations', 'alpha'])
    || c.version !== 'evidence-validity.v1' || !Array.isArray(c.ageBucketsMs)
    || !c.ageBucketsMs.length || c.ageBucketsMs.length > 32
    || Array.from(c.ageBucketsMs).some((x, i) => !time(x) || x <= (c.ageBucketsMs[i - 1] ?? 0))
    || !Number.isSafeInteger(c.minimumObservations) || c.minimumObservations < 1 || c.minimumObservations > 10_000
    || !Number.isFinite(c.alpha) || c.alpha <= 0 || c.alpha >= 1 || !Number.isFinite(Math.log(c.alpha / c.ageBucketsMs.length))) {
    throw new TypeError('invalid evidence validity configuration');
  }
}

function validateObservation(o: EvidenceValidityObservation) {
  if (!fields(o, ['id', 'context', 'source', 'acquiredAt', 'checkedAt', 'receivedAt', 'valid'])
    || !label(o.id, 256) || !label(o.context) || !label(o.source)
    || !time(o.acquiredAt) || !time(o.checkedAt) || o.checkedAt < o.acquiredAt
    || !time(o.receivedAt) || o.receivedAt < o.checkedAt || !(o.valid === null || typeof o.valid === 'boolean')) {
    throw new TypeError('invalid evidence validity observation');
  }
}

// Invert the uniform Beta mixture likelihood ratio at 1/alpha. For a fixed
// conditional Bernoulli p this ratio is a nonnegative martingale. A separate
// alpha allocation for each age bucket allows repeated looks at the same data.
// Keep the *outside* endpoint after bisection to avoid rounding inward.
function interval(s: number, f: number, alpha: number) {
  const target = logBeta(s + 1, f + 1) + Math.log(alpha);
  const mode = s / (s + f);
  function boundary(edge: number) {
    let outside = edge, inside = mode;
    for (let i = 0; i < 60; i++) {
      const p = (inside + outside) / 2;
      if (p === inside || p === outside) break;
      const logLikelihood = s * Math.log(p) + f * Math.log1p(-p);
      if (logLikelihood < target) outside = p;
      else inside = p;
    }
    return outside;
  }
  return { lower: s ? boundary(0) : 0, upper: f ? boundary(1) : 1 };
}

type Check = { pending?: EvidenceValidityObservation; result?: EvidenceValidityObservation };

export class EvidenceValidityModel {
  readonly config: Readonly<EvidenceValidityConfig>;
  private checks = new Map<string, Check>();

  constructor(config: EvidenceValidityConfig = {
    version: 'evidence-validity.v1',
    ageBucketsMs: [60_000, 300_000, 1_800_000, 7_200_000, 86_400_000],
    minimumObservations: 4,
    alpha: .05,
  }) {
    validateConfig(config);
    this.config = Object.freeze({ ...config, ageBucketsMs: Object.freeze([...config.ageBucketsMs]) });
  }

  /** Out-of-order delivery is allowed. The first visibility timestamps stay fixed. */
  observe(o: EvidenceValidityObservation): void {
    validateObservation(o);
    const entry = this.checks.get(o.id) ?? {};
    const slot = o.valid === null ? 'pending' : 'result';
    if (entry[slot]) {
      if (!isDeepStrictEqual(entry[slot], o)) throw new Error('evidence validity identity conflict');
      return;
    }
    const other = entry.result ?? entry.pending;
    if (other && (other.source !== o.source || other.context !== o.context || other.acquiredAt !== o.acquiredAt
        || other.checkedAt !== o.checkedAt || (entry.result ? o.receivedAt > other.receivedAt : o.receivedAt < other.receivedAt))) {
      throw new Error('inconsistent evidence validity settlement');
    }
    if (!other && this.checks.size >= MAX_OBSERVATIONS) throw new Error('evidence validity observation capacity exceeded');
    entry[slot] = { ...o };
    this.checks.set(o.id, entry);
  }

  /** Only evidence strictly before asOf counts. Never interpolate across sources or extrapolate past the last age. */
  estimate(context: string, ageMs: number, asOf: number, source: string): EvidenceValidityEstimate {
    if (!label(context) || !label(source) || !time(ageMs) || !time(asOf)) throw new TypeError('invalid evidence validity query');
    const edges = this.config.ageBucketsMs;
    const bucket = edges.findIndex(edge => ageMs <= edge);
    const bucketMs = edges[bucket] ?? null;
    const bucketAlpha = this.config.alpha / edges.length;
    let valid = 0, expired = 0, pending = 0;
    if (bucketMs !== null) {
      const start = edges[bucket - 1] ?? -1;
      for (const check of this.checks.values()) {
        const row = check.result && check.result.receivedAt < asOf ? check.result : check.pending;
        if (!row || row.receivedAt >= asOf || row.context !== context || row.source !== source) continue;
        const age = row.checkedAt - row.acquiredAt;
        if (age <= start || age > bucketMs) continue;
        if (row.valid === null) pending++;
        else if (row.valid) valid++;
        else expired++;
      }
    }
    const observations = valid + expired;
    const counts = { context, ageMs, asOf, source, bucketMs, bucketAlpha, observations, valid, expired, pending };
    if (bucketMs === null || pending || observations < this.config.minimumObservations) {
      return { ...counts, identified: false, survival: null, lower: null, upper: null,
        reason: bucketMs === null ? 'age-out-of-range' : pending ? 'unresolved-validity-check' : 'insufficient-validity-evidence' };
    }
    return { ...counts, identified: true, survival: (valid + 1) / (observations + 2), ...interval(valid, expired, bucketAlpha) };
  }

  quote(input: EvidenceAcquisitionRequest): EvidenceAcquisitionQuote {
    if (!fields(input, ['context', 'source', 'asOf', 'ageAtUseMs', 'grossDecisionGain', 'acquisitionCost'], ['expiredDecisionGain'])
      || !Number.isFinite(input.grossDecisionGain)
      || (input.expiredDecisionGain !== undefined && !Number.isFinite(input.expiredDecisionGain))
      || !Number.isFinite(input.acquisitionCost) || input.acquisitionCost < 0) {
      throw new TypeError('invalid evidence acquisition quote');
    }
    const estimate = this.estimate(input.context, input.ageAtUseMs, input.asOf, input.source);
    const expiredDecisionGain = input.expiredDecisionGain ?? 0;
    const quote = { version: 'evidence-acquisition-quote.v1' as const, ...input, expiredDecisionGain, estimate };
    if (!estimate.identified) {
      return { ...quote, expectedGain: null, netGain: null, selected: false, reason: estimate.reason };
    }
    const gain = (p: number) => input.grossDecisionGain * p + expiredDecisionGain * (1 - p);
    const expectedGain = gain(estimate.survival);
    const netGain = Math.min(gain(estimate.lower), gain(estimate.upper)) - input.acquisitionCost;
    if (!Number.isFinite(expectedGain) || !Number.isFinite(netGain)) throw new RangeError('invalid evidence acquisition value');
    const selected = netGain > 0;
    return { ...quote, expectedGain, netGain, selected, reason: selected ? 'selected' : 'nonpositive-risk-adjusted-value' };
  }

  snapshot(): EvidenceValiditySnapshot {
    return { version: 'evidence-validity-state.v1', config: structuredClone(this.config), observations: this.exportObservations() };
  }

  restore(snapshot: EvidenceValiditySnapshot): void {
    if (!fields(snapshot, ['version', 'config', 'observations']) || snapshot.version !== 'evidence-validity-state.v1'
      || !isDeepStrictEqual(snapshot.config, this.config) || !Array.isArray(snapshot.observations)
      || snapshot.observations.length > MAX_OBSERVATIONS * 2) {
      throw new TypeError('incompatible evidence validity snapshot');
    }
    const next = new EvidenceValidityModel(this.config);
    for (const observation of snapshot.observations) next.observe(observation);
    if (!isDeepStrictEqual(next.exportObservations(), snapshot.observations)) throw new Error('noncanonical evidence validity history');
    this.checks = next.checks;
  }

  exportObservations(): EvidenceValidityObservation[] {
    const rows: EvidenceValidityObservation[] = [];
    for (const { pending, result } of this.checks.values()) {
      if (pending) rows.push({ ...pending });
      if (result) rows.push({ ...result });
    }
    return rows.sort((a, b) => a.receivedAt - b.receivedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
}

