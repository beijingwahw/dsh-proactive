import { createHash } from 'node:crypto';
import { validateFileActionDraw } from './file-action-sampling.js';
import { type AllocationFact, quoteInspection } from './file-inspection-allocation.js';
import { collectInspection, designInspection, inspectionSample, posterior } from './file-inspection-design.js';
import { inspectionMenu, sampleMenu } from './file-inspection-regret.js';
import { withConsensusRegimes } from './file-paired-schedule-prior.js';
import { type DirectionPrior } from './file-paired-direction.js';

export const modes = ['behavior','minimax','paired','direct','pure','average','shuffle','train','static','reset','myopic'] as const;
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
      throw Error('invalid regret trial');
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
        !Array.from(orders).every(x => x === 0 || (i < 32 && x === 1))) throw Error('invalid regret admission');
    const phase = i < 32 ? 'train' : i < 48 ? 'collect' : 'test';
    const start = i < 32 ? 0 : (i - 32) % this.size;
    const mode = this.mode;
    const test = phase === 'test';
    const active = this.memory.map(weights => ({ cells: this.cells, weights }));
    const baseline = this.direct.map(weights => ({ cells: this.cells, weights }));
    const menu = test ? inspectionMenu(baseline, active, start) : null;
    const strategy = mode === 'shuffle' ? 'minimax' :
      (mode === 'train' || mode === 'myopic' || mode === 'static' || mode === 'reset') ? 'paired' : mode;
    const lottery = menu ? sampleMenu(menu, strategy, coin) : null;
    const pick = menu && lottery ? menu.table[lottery.choice] : null;
    const first = this.direct.map((w, j) => {
      if (pick) return pick.actions[j] % 2;
      const q = quoteInspection(this.cells, w, orders[j]).joint;
      return i < 32 ? orders[j] : Number(q[1] > q[2] + 1e-12);
    });
    const quotes = this.memory.map((weights, j) => {
      const mass = !test || strategy === 'paired' ? weights : strategy === 'direct' ? this.direct[j] :
        weights.map((x,k) => (x + this.direct[j][k]) / 2);
      return quoteInspection(this.cells, mass, first[j]);
    });
    const design = phase === 'collect' ? designInspection(this.cells, this.memory.map((allocation, j) =>
      ({ allocation, direct: this.direct[j] })), first) : null;
    const collection = design ? collectInspection(design.map(x => x.moving), start, coin) : null;
    const paid = pick?.actions.findIndex(a => a >= 2) ?? -1;
    const selected = paid >= 0 ? paid : collection?.selected ?? null;
    const readProbabilities = collection?.probabilities ?? [null, ...first.map((_, j) => j)].map(j =>
      menu && lottery ? menu.table.reduce((v,c,i) =>
        v + (c.actions.findIndex(a => a >= 2) === (j ?? -1) ? lottery.probabilities[i] : 0), 0) : Number(j === null));
    const ordering = first.map((f,j) => {
      if (!menu || !lottery) return i < 32 ? [.5, .5] : [1-f, f];
      const right = menu.table.reduce((v,c,i) => v + (c.actions[j]%2)*lottery.probabilities[i], 0);
      return [1-right, right];
    });
    const plan = { version: 'regret-trial.v1' as const, index:i, phase, model:this.model, mode,
      orders:orders.slice(), coin, remaining:64-this.reads, quotes, design, collection, menu, lottery, selected,
      ordering, readProbabilities };
    this.pending = structuredClone(plan);
    return plan;
  }

  settle(facts: AllocationFact[]) {
    const p = this.pending;
    if (!p || !Array.isArray(facts) || facts.length !== this.size) throw Error('missing regret outcomes');
    const samples = Array.from(facts, (f, j) => inspectionSample(f, p.quotes[j].first, j === p.selected));
    const test = this.index >= 48;
    const direct = samples.map(s => ({ ...s, disclosed: null }));
    if (this.index === 32) this.trained = this.memory;
    if (!test || this.mode === 'myopic' || this.mode === 'reset') {
      let next = this.memory.map((w, j) => posterior(this.cells, w, samples[j]));
      const ref = this.direct.map((w, j) => posterior(this.cells, w, direct[j]));
      if (p.phase === 'collect' && this.mode === 'shuffle') this.collection.push(structuredClone(samples));
      if (this.index === 47) {
        if (this.mode === 'train') next = this.trained!;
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
