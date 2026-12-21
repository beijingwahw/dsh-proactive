import { isDeepStrictEqual } from 'node:util';
import { WorldModel } from '../world-model.js';

const weekMs = 7 * 86400000;
const arms = ['world', 'frozen', 'reset', 'shuffled', 'shallow', 'pooled'] as const;
type Arm = typeof arms[number];
export function isWorldReadArm(arm: string): arm is Arm {
  return arms.some(name => name === arm);
}
type Demand = boolean | null;
interface CompletedWeek {
  id: string;
  week: number;
  start: number;
  end: number;
  previousDemand: Demand;
  demand: boolean;
  replaced: boolean;
}
interface ReadDecision {
  index: number;
  at: number;
  train: number;
  horizon: number;
  previousDemand: Demand;
  readCost: number;
  waitPremium: number;
}
const group = (previous: Demand) => previous === null ? 'unavailable' : previous ? 'active' : 'quiet';
const mass = (cells: number[]) => cells.reduce((sum, count) => sum + count, 0);
const natural = (x: number) => Number.isSafeInteger(x) && x >= 0;
const knownOrMissing = (v: Demand) => v === null || typeof v === 'boolean';

/** One tenant and release pair per study instance. An at-risk window closes at the next cutoff. */
export class WorldReadPolicy {
  private rows: CompletedWeek[] = [];
  modelUpdates = 0;

  constructor(private readonly arm: Arm) {
    if (!isWorldReadArm(arm)) throw Error('unrecognized release policy');
  }

  observe(row: CompletedWeek) {
    if (typeof row.id !== 'string' || !row.id.trim() || row.id.length > 200 ||
        !natural(row.week) || !natural(row.start) || !natural(row.end) || row.end - row.start !== weekMs ||
        !knownOrMissing(row.previousDemand) || typeof row.demand !== 'boolean' || typeof row.replaced !== 'boolean') {
      throw Error('invalid completed release window');
    }
    const duplicate = this.rows.find(r => r.id === row.id);
    if (duplicate) {
      if (!isDeepStrictEqual(duplicate, row)) throw Error('conflicting release evidence');
      return;
    }
    const last = this.rows.at(-1);
    if (last && (last.week >= row.week || last.end > row.start)) throw Error('ambiguous release window');
    if (this.rows.length >= 256) throw Error('release study window capacity reached');
    this.rows.push({ ...row });
  }

  forecast(decision: ReadDecision) {
    const { at, index, train, horizon, previousDemand, readCost, waitPremium } = decision;
    if (![at, index, train].every(natural) || !Number.isInteger(horizon) || horizon < 1 || horizon > 8 ||
        !knownOrMissing(previousDemand) || ![readCost, waitPremium].every(p => Number.isFinite(p) && p >= 0)) {
      throw Error('invalid release decision');
    }
    const eligible = this.rows.filter(r => r.end <= at && r.week < index &&
      (index < train || (this.arm !== 'reset' && (this.arm !== 'frozen' || r.week < train))));
    const slots = eligible.map(slot => ({ slot, outcome: slot }));
    if (this.arm === 'shuffled') {
      const first = eligible.findIndex(row => row.week >= train);
      if (first >= 0) {
        for (let start = first; start + 4 <= slots.length; start += 4) {
          for (let j = 0; j < 4; j++) slots[start + j].outcome = eligible[start + 3 - j];
        }
      }
    }

    const model = new WorldModel();
    const selected = slots.slice(-32);
    for (const { slot, outcome } of selected) {
      for (const context of ['all', group(slot.previousDemand)]) {
        model.observeScopeWindow({ id: slot.id + '/' + context, context, windowStart: slot.start,
          windowEnd: slot.end, observedAt: Math.max(slot.end, outcome.end),
          changes: { demand: outcome.demand, replacement: outcome.replaced } });
        this.modelUpdates++;
      }
    }
    const counts = (context: string) => {
      const { joint } = model.forecastScopeWindow(context, ['demand', 'replacement'], weekMs, at, 'joint-pair.v1');
      if (joint?.version !== 'joint-pair.v1') throw Error('missing joint release forecast');
      return joint.counts;
    };
    const pool = counts('all'), currentGroup = group(previousDemand);
    const current = counts(currentGroup), quiet = counts('quiet');
    const prior = pool.map(k => (k + 0.5) / (mass(pool) + 2));
    const posterior = (cells: number[]) => this.arm === 'pooled' ? prior :
      cells.map((k, i) => (k + 3 * prior[i]) / (mass(cells) + 3));
    const now = posterior(current), later = posterior(quiet);
    const oneWeek = now[2] + now[3], quietDemand = later[2] + later[3];
    let futureDemand = 0, futureCost = 0;
    for (let step = 1; step < horizon; step++) {
      futureDemand = quietDemand + later[0] * futureDemand;
      futureCost = Math.min(readCost, quietDemand * (readCost + waitPremium) + later[0] * futureCost);
    }
    const demandWithin = oneWeek + now[0] * futureDemand;
    const waitCost = oneWeek * (readCost + waitPremium) + (this.arm === 'shallow' ? 0 : now[0] * futureCost);
    return { oneWeek, demandWithin, readCost, waitCost, wantRead: waitCost > readCost + 1e-12,
      evidence: { pool, current, quiet, group: currentGroup, sources: selected.map(r => [r.slot.id, r.outcome.id]) } };
  }
}
