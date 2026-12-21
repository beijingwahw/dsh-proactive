import { createHash } from 'node:crypto';
import { validateFileActionDraw } from '../../../../src/runtime/file-action-sampling.js';
import { type AllocationFact, quoteInspection } from '../../../../src/runtime/file-inspection-allocation.js';
import { collectInspection, designInspection, inspectionSample, posterior } from '../../../../src/runtime/file-inspection-design.js';
import { planJointInspection } from '../../../../src/runtime/file-inspection-joint.js';
import { withConsensusRegimes } from '../../../../src/runtime/file-paired-schedule-prior.js';
import { type DirectionPrior } from '../../../../src/runtime/file-paired-direction.js';

export const modes = ['joint', 'myopic', 'single', 'blind', 'hold'] as const;
export type TrialMode = typeof modes[number];
const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');

export class InspectionTrial {
  private readonly model: string;
  private readonly cells: number[][];
  private direct: number[][];
  private memory: number[][];
  private index = 0;
  private reads = 0;
  private pending?: ReturnType<InspectionTrial['plan']>;

  constructor(prior: DirectionPrior, private readonly mode: TrialMode, private readonly size: number) {
    if (!modes.includes(mode) || !Number.isSafeInteger(size) || size < 1 || size > 8)
      throw Error('invalid joint trial');
    withConsensusRegimes(prior);
    this.cells = structuredClone(prior.cells);
    this.model = hash([prior.corpus, this.cells]);
    this.direct = Array.from({ length: size }, () => this.cells.map(() => 1 / this.cells.length));
    this.memory = structuredClone(this.direct);
  }

  plan(orders: number[], coin: number) {
    validateFileActionDraw(coin);
    const i = this.index;
    if (this.pending || i >= 96 || !Array.isArray(orders) || orders.length !== this.size ||
        !Array.from(orders).every(x => x === 0 || (i < 32 && x === 1))) throw Error('invalid joint admission');
    const phase = i < 32 ? 'train' : i < 48 ? 'collect' : 'test';
    const start = i < 32 ? 0 : (i - 32) % this.size;
    const mode = this.mode;
    const states = this.memory.map((weights, j) => ({
      cells: this.cells, weights: i >= 48 && mode === 'blind' ? this.direct[j] : weights,
    }));
    const future = mode !== 'myopic' && mode !== 'hold' && i < 95;
    const joint = phase === 'test' ? planJointInspection(states, future ? 2 : 1,
      mode === 'joint' || mode === 'myopic', start) : null;
    const choice = joint?.candidates[joint.chosen];
    const first = this.direct.map((w, j) => {
      if (choice) return choice.actions[j] % 2;
      const q = quoteInspection(this.cells, w, orders[j]).joint;
      return i < 32 ? orders[j] : Number(q[1] > q[2] + 1e-12);
    });
    const quotes = states.map((s, j) => quoteInspection(this.cells, s.weights, first[j]));
    const design = phase === 'collect' ? designInspection(this.cells, this.memory.map((allocation, j) =>
      ({ allocation, direct: this.direct[j] })), first) : null;
    const collection = design ? collectInspection(design.map(x => x.moving), start, coin) : null;
    const selected = choice ? choice.selected : collection?.selected ?? null;
    const readProbabilities = collection?.probabilities ?? [null, ...first.map((_, j) => j)].map(j => Number(j === selected));
    const plan = { version: 'joint-trial.v1' as const, index: i, phase, model: this.model, mode,
      orders: orders.slice(), coin, remaining: 64 - this.reads, quotes, design, collection, joint, selected,
      ordering: first.map(f => i < 32 ? [.5, .5] : [1 - f, f]), readProbabilities };
    this.pending = structuredClone(plan);
    return plan;
  }

  settle(facts: AllocationFact[]) {
    const p = this.pending;
    if (!p || !Array.isArray(facts) || facts.length !== this.size) throw Error('missing joint outcomes');
    const samples = Array.from(facts, (f, j) => inspectionSample(f, p.quotes[j].first, j === p.selected));
    const test = this.index >= 48;
    const allow = !test || this.mode === 'joint' || this.mode === 'myopic';
    const direct = samples.map(s => ({ ...s, disclosed: null }));
    if (!test || this.mode !== 'hold') {
      const next = this.memory.map((w, j) => posterior(this.cells, w, allow ? samples[j] : direct[j]));
      const ref = this.direct.map((w, j) => posterior(this.cells, w, direct[j]));
      this.memory = next;
      this.direct = ref;
    }
    this.reads += Number(p.selected !== null);
    this.pending = undefined;
    return { cursor: ++this.index, reads: this.reads, samples, weights: hash(this.memory), directWeights: hash(this.direct) };
  }
}
