import { isDeepStrictEqual } from 'node:util';
import { FILE_ACTION_GRID } from './file-action-sampling.js';
import { VALID_CONFIG_CHANGE_CONTRACT, FILE_INFORMATION_COST } from './file-change-contract.js';
import type { AllocationFact } from './file-inspection-allocation.js';
import { inspectionSample } from './file-inspection-design.js';

export type FrozenAllocation = { first: number[]; choice: number };
const value = 10 * (VALID_CONFIG_CHANGE_CONTRACT.benefit + VALID_CONFIG_CHANGE_CONTRACT.failedGoal);
const price = 10 * FILE_INFORMATION_COST;
const lo = Math.floor(FILE_ACTION_GRID / 20);
const hi = Math.floor(19 * FILE_ACTION_GRID / 20);
const bit = (state: number, role: number) => !!(state & (2 >> role));
const worlds = [0, 1, 2, 3];

function valid(a: FrozenAllocation, n: number) {
  return a && Array.isArray(a.first) && a.first.length === n && Array.from(a.first).every(x => x === 0 || x === 1)
    && Number.isInteger(a.choice) && a.choice >= 0 && a.choice < n;
}

function hit(a: FrozenAllocation, j: number, state: number, draw: number) {
  const first = a.first[j];
  const cut = j === a.choice && !bit(state, first) ? lo : hi;
  return Number(bit(state, first ^ Number(draw >= cut)));
}

// One mandatory read under either choice, so daily fees cancel. Amounts in
// tenths of a credit. Unobserved file values may be arbitrarily dependent.
function lower(a: FrozenAllocation, b: FrozenAllocation, facts?: AllocationFact[]) {
  return a.first.reduce((sum, role, j) => {
    const fact = facts?.[j];
    if (facts) {
      if (!fact) throw Error('missing disclosure');
      inspectionSample(fact, role, j === a.choice);
    }
    const draws = fact ? [fact.draw] : [0, lo, hi];
    const compatible = worlds.filter(state => !fact ||
      (bit(state, fact.chosen) === fact.hit &&
        (fact.inspected === null || bit(state, role) === fact.inspected)));
    if (!compatible.length) throw Error('inconsistent disclosure');
    return sum + value * Math.min(...compatible.flatMap(state =>
      draws.map(draw => hit(a, j, state, draw) - hit(b, j, state, draw))));
  }, 0);
}

type Admission = { index: number; before: number; reserve: number; allowed: boolean; selected: FrozenAllocation };

/** Fixed, exogenous revisions and common draws only. Both policies must be
 * frozen before the first future day. The host supplies the actual read count
 * and authenticates each fact against the admitted action. This controls a
 * prefix of logical scores, excluding meter charges and external effects. */
export class InspectionExposure {
  private cursor = 64;
  private floor: number;
  private readonly reserve: number;
  private pending?: Admission;
  private readonly baseline: FrozenAllocation;
  private readonly proposal: FrozenAllocation;

  constructor(baseline: FrozenAllocation, proposal: FrozenAllocation, reads: number, private readonly limit: number) {
    const n = baseline?.first?.length;
    if (!n || n > 8 || !valid(baseline, n) || !valid(proposal, n) ||
      !Number.isInteger(reads) || reads < 0 || reads > 2 ||
      !Number.isSafeInteger(limit) || limit < price * reads) throw Error('invalid exposure contract');
    this.baseline = structuredClone(baseline);
    this.proposal = structuredClone(proposal);
    this.floor = -price * reads || 0;
    this.reserve = Math.max(0, -lower(proposal, baseline));
  }

  plan(index: number): Admission {
    if (index !== this.cursor || index >= 96) throw Error('out of order allocation');
    if (!this.pending) {
      const allowed = this.floor - this.reserve >= -this.limit;
      this.pending = { index, before: this.floor, reserve: this.reserve, allowed,
        selected: allowed ? this.proposal : this.baseline };
    }
    return structuredClone(this.pending);
  }

  settle(admission: Admission, facts: AllocationFact[]) {
    if (!this.pending || !isDeepStrictEqual(admission, this.pending) ||
      !Array.isArray(facts) || facts.length !== this.baseline.first.length) throw Error('unbound exposure');
    const delta = lower(this.pending.selected, this.baseline, facts);
    if (this.floor + delta < -this.limit) throw Error('loss limit violated');
    this.floor += delta;
    this.pending = undefined;
    return { cursor: ++this.cursor, delta, floor: this.floor };
  }
}
