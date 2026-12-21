import { DirectionMemory, type DirectionPrior } from './file-paired-direction.js';
import { FILE_ACTION_GRID, fileActionDistribution, validateFileActionDraw } from './file-action-sampling.js';
import { FILE_INFORMATION_COST, VALID_CONFIG_CHANGE_CONTRACT } from './file-change-contract.js';

const roles = ['s0', 's1'];
const threshold = (k: number) => fileActionDistribution(roles, roles[k]).actionDistribution.thresholds.s0;
const high = threshold(0), low = threshold(1);
const unit = VALID_CONFIG_CHANGE_CONTRACT.benefit + VALID_CONFIG_CHANGE_CONTRACT.failedGoal;

export type PathMode = 'guard' | 'free';

/**
 * Only for an immutable two-file window. Preserve the exact evidence stream
 * of the learner without inspection. The executed task has its own verdict.
 * The extra observation can rescue that task but cannot change the learner.
 */
export class ReferencePath {
  private readonly baseline: DirectionMemory;
  private spent = 0;
  private pending?: { first: number; inspect: boolean };

  constructor(prior: DirectionPrior, private readonly mode: PathMode) {
    if (mode !== 'guard' && mode !== 'free') throw Error('invalid path mode');
    this.baseline = new DirectionMemory(prior, 'free');
  }

  plan(tape: { order: number; coin: number }) {
    const base = this.baseline.plan(tape);
    const { first, joint } = base;
    // Only (first=false, other=true) and a draw in [low, high)
    // can increase hits. No downstream or model accuracy bonus.
    const gross = base.plan ? unit * (high - low) / FILE_ACTION_GRID * joint[1 + first] : null;
    const inspect = this.mode === 'guard' && gross !== null && gross > FILE_INFORMATION_COST && this.spent < 16;
    const choice = inspect ? first + 1 : 0;
    const probabilities = base.candidates.map((_, j) => Number(j === choice));
    this.pending = { first, inspect };
    return { version: 'paired-reference-path.v1', mode: this.mode, index: base.index, base,
      first, gross, price: FILE_INFORMATION_COST, remaining: 16 - this.spent,
      candidates: base.candidates.slice(), choice, probabilities };
  }

  settle(chosen: number, hit: boolean, inspected: boolean | null, draw: number) {
    validateFileActionDraw(draw);
    const p = this.pending;
    if (!p || typeof hit !== 'boolean' || (p.inspect ? typeof inspected !== 'boolean' : inspected !== null))
      throw Error('missing path evidence');
    const actual = p.first ^ Number(draw >= (inspected === false ? low : high));
    if (chosen !== actual || (p.first === actual && p.inspect && inspected !== hit))
      throw Error('inconsistent path evidence');
    const reference = p.first ^ Number(draw >= high);
    const source = reference === actual ? 'action' : 'inspection';
    const label = source === 'action' ? hit : inspected;
    if (label === null || (source === 'inspection' && (reference !== p.first || label !== false)))
      throw Error('unobserved reference outcome');
    const baseline = this.baseline.settle(reference, label, null);
    this.spent += Number(p.inspect);
    this.pending = undefined;
    return { reference, source, label, spent: this.spent, baseline };
  }
}
