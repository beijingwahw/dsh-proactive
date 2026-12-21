import { createHash } from 'node:crypto';
import { validateFileActionDraw } from './file-action-sampling.js';
import { type AllocationFact, quoteInspection } from './file-inspection-allocation.js';
import { collectInspection, designInspection, inspectionSample, posterior } from './file-inspection-design.js';
import { planJointInspection } from './file-inspection-joint.js';
import { withConsensusRegimes } from './file-paired-schedule-prior.js';
import { type DirectionPrior } from './file-paired-direction.js';

export const modes = ['agree', 'disagree', 'shadow', 'joint', 'myopic', 'single', 'blind', 'hold', 'frozen', 'static', 'reset', 'shuffle'] as const;
export type TrialMode = typeof modes[number];
const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');

export class InspectionTrial {
  private readonly model: string;
  private readonly cells: number[][];
  private direct: number[][];
  private memory: number[][];
  private trained?: number[][];
  private readonly collection: ReturnType<typeof inspectionSample>[][] = [];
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
    const test = phase === 'test';
    const fixed = ['hold', 'frozen', 'static', 'reset'].includes(mode);
    const states = this.memory.map((weights, j) => ({
      cells: this.cells, weights: test && mode === 'blind' ? this.direct[j] : weights,
    }));
    // Both proposals see the exact same pre-action belief. They differ
    // only in what they expect to see and learn after a paid inspection.
    const horizon = mode === 'myopic' || fixed || i === 95 ? 1 : 2;
    const joint = test ? planJointInspection(states, horizon,
      !fixed && mode !== 'single' && mode !== 'blind', start) : null;
    const comparison = test && ['agree', 'disagree', 'shadow', 'joint', 'shuffle'].includes(mode) ?
      planJointInspection(states, horizon, false, start) : null;
    const common = !!comparison && joint!.chosen === comparison.chosen;
    const writePair = !test || mode === 'joint' || mode === 'myopic' ||
      ((mode === 'agree' || mode === 'shuffle') && common) || (mode === 'disagree' && !common);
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
    const plan = { version: 'agreement-trial.v1' as const, index: i, phase, model: this.model, mode,
      orders: orders.slice(), coin, remaining: 64 - this.reads, quotes, design, collection, joint, selected, writePair,
      comparison: comparison ? { chosen: comparison.chosen, value: comparison.candidates[comparison.chosen].value } : null,
      ordering: first.map(f => i < 32 ? [.5, .5] : [1 - f, f]), readProbabilities };
    this.pending = structuredClone(plan);
    return plan;
  }

  settle(facts: AllocationFact[]) {
    const p = this.pending;
    if (!p || !Array.isArray(facts) || facts.length !== this.size) throw Error('missing joint outcomes');
    const samples = Array.from(facts, (f, j) => inspectionSample(f, p.quotes[j].first, j === p.selected));
    const test = this.index >= 48;
    const direct = samples.map(s => ({ ...s, disclosed: null }));
    if (this.index === 32) this.trained = this.memory;
    if (!test || !['hold', 'frozen', 'static'].includes(this.mode)) {
      let next = this.memory.map((w, j) => posterior(this.cells, w, p.writePair ? samples[j] : direct[j]));
      const ref = this.direct.map((w, j) => posterior(this.cells, w, direct[j]));
      if (p.phase === 'collect' && this.mode === 'shuffle') this.collection.push(structuredClone(samples));
      if (this.index === 47) {
        if (this.mode === 'frozen') next = this.trained!;
        if (this.mode === 'shuffle') {
          for (const hit of [true, false]) {
            const pairs = this.collection.flat().filter(s => s.hit === hit && s.disclosed !== null);
            const labels = pairs.map(s => s.disclosed);
            pairs.forEach((s, k) => { s.disclosed = labels[(k + 1) % labels.length]; });
          }
          next = this.collection.reduce((w, day) =>
            w.map((v, j) => posterior(this.cells, v, day[j])), this.trained!);
        }
      }
      if (this.index >= 47 && (this.mode === 'reset' || this.mode === 'static'))
        next = next.map(() => this.cells.map(() => 1 / this.cells.length));
      this.memory = next;
      this.direct = ref;
    }
    this.reads += Number(p.selected !== null);
    this.pending = undefined;
    return { cursor: ++this.index, reads: this.reads, samples, weights: hash(this.memory), directWeights: hash(this.direct) };
  }
}
