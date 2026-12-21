/**
 * Host-verifiable value of an information acquisition.
 *
 * The value is defined at the frozen decision context. Every branch carries
 * the downstream action and a bounded net return after that action's real
 * execution, waiting, failure and verification costs. The acquisition fee is
 * charged once outside the branch mixture. Unknown branch probabilities are
 * left unidentified and are never replaced with a uniform distribution.
 */

export interface ActiveInformationInterval {
  low: number;
  high: number;
}

export interface ActiveInformationBranch {
  id: string;
  probability: number | null;
  probabilitySource: string;
  evidenceDigest: string;
  action: string;
  /** Net return in declared work-credit units, including downstream costs. */
  downstreamNetReturn: ActiveInformationInterval;
}

/** Frozen freshness evidence shared by all branches in this context. */
export interface ActiveInformationValidity {
  version: 'evidence-validity-estimate.v1';
  context: string;
  source: string;
  asOf: number;
  ageMs: number;
  evidenceDigest: string;
  identified: boolean;
  lower: number | null;
  upper: number | null;
}

export interface ActiveInformationValueInput {
  version: 'active-information-value.v1';
  contextDigest: string;
  candidates: string[];
  /** Frozen behavior probability of the acquisition action. */
  acquisitionPropensity: number | null;
  acquisitionSource: string;
  acquisitionCost: number;
  baseline: {
    action: string;
    downstreamNetReturn: ActiveInformationInterval;
  };
  branches: ActiveInformationBranch[];
  validity?: ActiveInformationValidity;
  /** With validity, branches are conditional on valid evidence. Omission
   * means expiry is observable and the controller resumes the same baseline. */
  expiredDecisionDelta?: ActiveInformationInterval;
  /** Required strict lower-bound advantage before selection. */
  margin?: number;
}

export type ActiveInformationValueResult =
  | {
      version: 'active-information-value-result.v1';
      status: 'identified';
      reason: 'positive-risk-adjusted-value' | 'nonpositive-risk-adjusted-value';
      selected: boolean;
      /** Only a point-valued quote identifies an expectation. */
      expectedDelta: number | null;
      lowerDelta: number;
      upperDelta: number;
      acquisitionCost: number;
      branchMass: number;
      branchCount: number;
    }
  | {
      version: 'active-information-value-result.v1';
      status: 'unidentifiable';
      reason: 'unknown-acquisition-propensity' | 'unknown-branch-probability' | 'invalid-branch-support' | 'unknown-evidence-validity';
      selected: false;
      expectedDelta: null;
      lowerDelta: null;
      upperDelta: null;
      acquisitionCost: number;
      branchMass: number;
      branchCount: number;
    };

const HASH = /^[a-f0-9]{64}$/;
const text = (value: unknown, label: string, max = 256): string => {
  if (typeof value !== 'string' || value.length === 0 || value.length > max || /[\0-\r]/.test(value)) {
    throw new TypeError(`active information invalid ${label}`);
  }
  return value;
};
const finite = (value: unknown, label: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(`active information invalid ${label}`);
  return value;
};
const probability = (value: unknown, label: string, allowNull = false): number | null => {
  if (value === null && allowNull) return null;
  const number = finite(value, label);
  if (number < 0 || number > 1) throw new RangeError(`active information invalid ${label}`);
  return number;
};
const interval = (value: unknown, label: string): ActiveInformationInterval => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`active information invalid ${label}`);
  const row = value as Record<string, unknown>;
  const low = finite(row.low, `${label}.low`);
  const high = finite(row.high, `${label}.high`);
  if (low > high) throw new RangeError(`active information invalid ${label} bounds`);
  return { low, high };
};

function validateValidity(value: unknown, branchDigests: Set<string>): ActiveInformationValidity | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('active information invalid evidence validity');
  const row = value as Record<string, unknown>;
  if (row.version !== 'evidence-validity-estimate.v1') throw new TypeError('active information validity version mismatch');
  const context = text(row.context, 'validity context');
  const source = text(row.source, 'validity source');
  const asOf = finite(row.asOf, 'validity as-of');
  const ageMs = finite(row.ageMs, 'validity age');
  if (!Number.isSafeInteger(asOf) || asOf < 0 || !Number.isSafeInteger(ageMs) || ageMs < 0) throw new TypeError('active information invalid validity time');
  const evidenceDigest = text(row.evidenceDigest, 'validity evidence digest');
  if (!HASH.test(evidenceDigest) || !branchDigests.has(evidenceDigest)) throw new TypeError('active information validity evidence is not bound to a branch');
  if (typeof row.identified !== 'boolean') throw new TypeError('active information invalid validity identification');
  if (!row.identified) {
    if (row.lower !== null || row.upper !== null) throw new TypeError('unidentified validity cannot carry bounds');
    return { version: 'evidence-validity-estimate.v1', context, source, asOf, ageMs, evidenceDigest, identified: false, lower: null, upper: null };
  }
  const lower = probability(row.lower, 'validity lower');
  const upper = probability(row.upper, 'validity upper');
  if (lower === null || upper === null || lower > upper) throw new RangeError('active information invalid validity interval');
  return { version: 'evidence-validity-estimate.v1', context, source, asOf, ageMs, evidenceDigest, identified: true, lower, upper };
}

function validateInput(input: ActiveInformationValueInput): {
  candidates: Set<string>;
  margin: number;
  propensity: number | null;
  branches: ActiveInformationBranch[];
  baseline: ActiveInformationInterval;
  validity?: ActiveInformationValidity;
} {
  if (!input || input.version !== 'active-information-value.v1') throw new TypeError('active information version mismatch');
  const contextDigest = text(input.contextDigest, 'context digest');
  if (!HASH.test(contextDigest)) throw new TypeError('active information invalid context digest');
  if (!Array.isArray(input.candidates) || input.candidates.length < 2 || input.candidates.length > 4096) {
    throw new TypeError('active information invalid candidates');
  }
  const candidates = new Set(Array.from(input.candidates, value => text(value, 'candidate')));
  if (candidates.size !== input.candidates.length) throw new Error('active information duplicate candidates');
  const acquisitionSource = text(input.acquisitionSource, 'acquisition source');
  const acquisitionCost = finite(input.acquisitionCost, 'acquisition cost');
  if (acquisitionCost < 0) throw new RangeError('active information negative acquisition cost');
  const propensity = probability(input.acquisitionPropensity, 'acquisition propensity', true);
  if (!input.baseline || !candidates.has(text(input.baseline.action, 'baseline action'))) {
    throw new Error('active information baseline action outside candidates');
  }
  const baseline = interval(input.baseline.downstreamNetReturn, 'baseline return');
  if (!Array.isArray(input.branches) || input.branches.length === 0 || input.branches.length > 4096) {
    throw new TypeError('active information invalid branches');
  }
  const ids = new Set<string>();
  const branches = Array.from(input.branches, branch => {
    if (!branch || typeof branch !== 'object') throw new TypeError('active information invalid branch');
    const id = text(branch.id, 'branch id');
    if (ids.has(id)) throw new Error('active information duplicate branch id');
    ids.add(id);
    const action = text(branch.action, 'branch action');
    if (!candidates.has(action)) throw new Error('active information branch action outside candidates');
    const source = text(branch.probabilitySource, 'probability source');
    const digest = text(branch.evidenceDigest, 'evidence digest');
    if (!HASH.test(digest)) throw new TypeError('active information invalid branch evidence digest');
    return {
      id,
      probability: probability(branch.probability, 'branch probability', true),
      probabilitySource: source,
      evidenceDigest: digest,
      action,
      downstreamNetReturn: interval(branch.downstreamNetReturn, 'branch return'),
    };
  });
  const margin = input.margin === undefined ? 0 : finite(input.margin, 'margin');
  if (margin < 0) throw new RangeError('active information negative margin');
  const validity = validateValidity(input.validity, new Set(branches.map(branch => branch.evidenceDigest)));
  if (validity && (validity.context !== contextDigest || validity.source !== acquisitionSource
    || branches.some(b => b.probabilitySource !== validity.source || b.evidenceDigest !== validity.evidenceDigest))) {
    throw new Error('active information validity does not match the acquisition context');
  }
  if (input.expiredDecisionDelta !== undefined && !validity) throw new Error('missing validity for expiry loss');
  return { candidates, margin, propensity, branches, baseline, validity };
}

/**
 * Compute an incremental information value with an explicit lower bound.
 * `downstreamNetReturn` is already net of action/wait/failure/verification
 * costs. The acquisition cost is subtracted once. A null probability produces
 * an unidentifiable result, preserving the original support defect.
 */
function quote(input: ActiveInformationValueInput, planning: boolean): ActiveInformationValueResult {
  const { margin, propensity, branches, baseline, validity } = validateInput(input);
  const expired = input.expiredDecisionDelta === undefined ? { low: 0, high: 0 }
    : interval(input.expiredDecisionDelta, 'expired decision delta');
  const branchMass = branches.reduce((sum, branch) => sum + (branch.probability ?? 0), 0);
  const base = {
    version: 'active-information-value-result.v1' as const,
    selected: false as const,
    acquisitionCost: input.acquisitionCost,
    branchMass,
    branchCount: branches.length,
  };
  if (!planning && (propensity === null || propensity === 0)) {
    return { ...base, status: 'unidentifiable', reason: 'unknown-acquisition-propensity', expectedDelta: null, lowerDelta: null, upperDelta: null };
  }
  if (validity && !validity.identified) {
    return { ...base, status: 'unidentifiable', reason: 'unknown-evidence-validity', expectedDelta: null, lowerDelta: null, upperDelta: null };
  }
  if (branches.some((branch) => branch.probability === null)) {
    return { ...base, status: 'unidentifiable', reason: 'unknown-branch-probability', expectedDelta: null, lowerDelta: null, upperDelta: null };
  }
  if (!Number.isFinite(branchMass) || Math.abs(branchMass - 1) > 1e-12) {
    return { ...base, status: 'unidentifiable', reason: 'invalid-branch-support', expectedDelta: null, lowerDelta: null, upperDelta: null };
  }
  const lowerPost = branches.reduce((sum, branch) => sum + branch.probability! * branch.downstreamNetReturn.low, 0);
  const upperPost = branches.reduce((sum, branch) => sum + branch.probability! * branch.downstreamNetReturn.high, 0);
  // Same downstream policy in every possible observation has zero decision
  // value. Conditioning its reported payoffs cannot create incremental reward.
  const changed = branches.some(branch => branch.probability! > 0 && branch.action !== input.baseline.action);
  // Mix paired differences. A discarded read returns to the very same
  // baseline, even when that baseline has a wide uncertainty interval.
  const mass = validity ? [validity.lower!, validity.upper!] : [1];
  const goodLow = changed ? lowerPost - baseline.high : 0;
  const goodHigh = changed ? upperPost - baseline.low : 0;
  const lowerDelta = finite(Math.min(...mass.map(p => p * goodLow + (1 - p) * expired.low))
    - input.acquisitionCost, 'lower delta');
  const upperDelta = finite(Math.max(...mass.map(p => p * goodHigh + (1 - p) * expired.high))
    - input.acquisitionCost, 'upper delta');
  const expectedDelta = lowerDelta === upperDelta ? lowerDelta : null;
  const selected = lowerDelta > margin;
  return {
    ...base,
    status: 'identified',
    reason: selected ? 'positive-risk-adjusted-value' : 'nonpositive-risk-adjusted-value',
    selected,
    expectedDelta,
    lowerDelta,
    upperDelta,
  };
}

/** Before assignment, the conditional model can price an option without
 * pretending the behavior policy has already randomized or purchased it. */
export function priceActiveInformation(input: Omit<ActiveInformationValueInput, 'acquisitionPropensity'>) {
  return quote({ ...input, acquisitionPropensity: null }, true);
}

export function evaluateActiveInformationValue(input: ActiveInformationValueInput): ActiveInformationValueResult {
  return quote(input, false);
}

/** Bounds for an unobservable error. No independence assumption between
 * correctness of the signal and which terminal state actually occurred.
 * Each gain already compares the executed action law to the blind law. */
export function boundSignalGain(
  validity: ActiveInformationValidity,
  states: readonly { mass: number; correct: number; incorrect: number }[],
  cost: number,
): ActiveInformationInterval | null {
  if (!validity || !Array.isArray(states) || !states.length || states.length > 4096
    || finite(cost, 'signal cost') < 0) throw new TypeError('invalid signal bound input');
  const v = validateValidity(validity, new Set([validity.evidenceDigest]))!;
  const rows = Array.from(states, row => ({
    mass: probability(row.mass, 'state mass')!,
    base: finite(row.incorrect, 'incorrect signal gain'),
    slope: finite(finite(row.correct, 'correct signal gain') - row.incorrect, 'signal gain slope'),
  }));
  if (Math.abs(rows.reduce((s, r) => s + r.mass, 0) - 1) > 1e-12) throw new RangeError('invalid state support');
  if (!v.identified) return null;
  // Let x_y be joint mass of state y and agreement. Optimize the linear
  // payoff over 0 <= x_y <= mass_y and lower <= sum(x_y) <= upper.
  // The unconstrained optimum fills favorable slopes. Clamp its mass, then
  // exchange arguments give the optimal allocation in slope order.
  function extremum(sign: 1 | -1) {
    const free = rows.reduce((s, r) => s + (sign * r.slope < 0 ? r.mass : 0), 0);
    let left = Math.max(v.lower!, Math.min(v.upper!, free));
    let gain = -cost;
    for (const r of rows.slice().sort((a, b) => sign * (a.slope - b.slope))) {
      const take = Math.min(left, r.mass);
      gain += r.mass * r.base + take * r.slope;
      left -= take;
    }
    return finite(gain, 'signal bound');
  }
  const low = extremum(1), high = extremum(-1);
  return { low: Math.min(low, high), high: Math.max(low, high) };
}

