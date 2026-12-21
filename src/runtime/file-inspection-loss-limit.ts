import { isDeepStrictEqual } from 'node:util';
import { fileActionDistribution, FILE_ACTION_GRID, validateFileActionDraw } from './file-action-sampling.js';
import { FILE_INFORMATION_COST, VALID_CONFIG_CHANGE_CONTRACT } from './file-change-contract.js';
import type { AllocationFact } from './file-inspection-allocation.js';

const roles = ['s0','s1'];
const high = FILE_ACTION_GRID * fileActionDistribution(roles,'s0').probabilities.s0;
const low = FILE_ACTION_GRID * fileActionDistribution(roles,'s1').probabilities.s0;
const unit = 10 * (VALID_CONFIG_CHANGE_CONTRACT.benefit + VALID_CONFIG_CHANGE_CONTRACT.failedGoal);
const fee = 10 * FILE_INFORMATION_COST;
type Slot = number | null;
type Request = { index:number; first:number[]; baseline:Slot; proposed:Slot };
type Decision = Request & { selected:Slot; probabilities:number[]; reserved:number; before:number };

/** Fixed archived tasks with one optional read, identical native draws, orders
 * and action-independent reference histories. Amounts in tenths of a logical
 * credit. No claim for live tools, CPU, or policies learning from test pairs.
 * Host must supply verified facts for the decision returned by plan(). */
export class InspectionLossLimit {
  private next = 48;
  private floor = 0;
  private pending?: Decision;

  constructor(private readonly size:number, private readonly allowance:number) {
    if (!Number.isInteger(size) || size < 1 || size > 64 ||
        !Number.isSafeInteger(allowance) || allowance < 0 || allowance > 48*(unit+fee))
      throw Error('invalid loss limit');
  }

  plan(request: Request): Decision {
    if (this.pending || request.index !== this.next || this.next >= 96) throw Error('out of order inspection');
    const {first, proposed:a, baseline:b} = request;
    const valid = (x:Slot) => x === null || (Number.isInteger(x) && x >= 0 && x < this.size);
    if (!valid(a) || !valid(b) || !Array.isArray(first) || first.length !== this.size ||
        !Array.from(first).every(v=>v===0 || v===1)) throw Error('invalid comparison');
    // If b reads, the baseline could rescue exactly one task. The alternative
    // can lose its read price but cannot undo a direct success.
    const need = a===b ? 0 : unit*Number(b!==null) + fee*(Number(a!==null)-Number(b!==null));
    const allowed = this.floor - need >= -this.allowance;
    const selected = allowed ? a : b;
    const probabilities = Array.from({length:this.size+1},(_,j)=>Number(j===(selected===null?0:selected+1)));
    const decision = {index:this.next, first:first.slice(), baseline:b, proposed:a, selected,
      probabilities, reserved:allowed?need:0, before:this.floor};
    this.pending = structuredClone(decision);
    return decision;
  }

  settle(decision:Decision, facts:AllocationFact[]) {
    if (!this.pending || !isDeepStrictEqual(decision,this.pending) ||
        !Array.isArray(facts) || facts.length!==this.size) throw Error('unbound inspection');
    const {first,selected:a,baseline:b} = this.pending;
    let rescued = false, possible = false;
    for (const [j,f] of facts.entries()) {
      const {chosen,draw,hit,inspected} = f;
      validateFileActionDraw(draw);
      if (typeof hit!=='boolean' || (j===a ? typeof inspected!=='boolean' : inspected!==null) ||
          chosen!==(first[j]^Number(draw>=(inspected===false?low:high))) ||
          (j===a && chosen===first[j] && inspected!==hit)) throw Error('inconsistent inspection evidence');
      if (draw<low || draw>=high) continue;
      if (j===a && inspected===false && hit) rescued=true;
      // b was not probed on a disagreement. Direct failure leaves the other
      // label unknown, so charge its full possible rescue even if unlikely.
      if (j===b && !hit) possible=true;
    }
    const delta = a===b ? 0 : unit*(Number(rescued)-Number(possible)) -
      fee*(Number(a!==null)-Number(b!==null));
    if (delta < -this.pending.reserved || this.floor+delta < -this.allowance)
      throw Error('inspection loss invariant failed');
    this.floor += delta;
    this.pending = undefined;
    return {cursor:++this.next, delta, floor:this.floor};
  }
}
