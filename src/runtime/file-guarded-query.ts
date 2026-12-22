import { actionModel, advance, predictive, risks, rowsOf, type Filter } from './file-adaptive-window-budget.js';
import { advanceMemory, signalProbabilities, type SignalMemory, type SignalPair } from './file-signal-persistence.js';
import { FILE_INFORMATION_COST as fee } from './file-change-contract.js';

export const SIGNAL_GUARD = 'guarded-query.v1' as const;
export const AGE_GUARD = 'age-guarded-query.v1' as const;
export type SignalGuard = typeof SIGNAL_GUARD | typeof AGE_GUARD;

const indices = [0, 1] as const;
const scenarios = Array.from({ length: 16 }, (_, k) => k);
const rate = (k: number, probe: number) => probe ? k % 4 : k >> 2;
const zero = () => scenarios.map((): number => 0);
const rank = (v: number) => Math.round(v * 1e9);
const weight = (m: SignalMemory, k: number) => m.sources[0].rates[k >> 2] * m.sources[1].rates[k % 4];
const mean = (m: SignalMemory, v: number[]) => v.reduce((sum, x, k) => sum + x * weight(m, k), 0);
const likelihood = (p: number, bit: number) => bit ? p : 1 - p;

// Keep each hypothesis fixed through the rollout. Minimize only after
// integrating over observations and subsequent common policy decisions.
function decide(memory: SignalMemory, advantages: number[][], slots: number) {
  const plausible = scenarios.filter(k => weight(memory, k) >= .05 / 16 - 1e-12);
  if (!plausible.length || advantages.some(row => !row.every(Number.isFinite)))
    throw Error('unavailable signal scenarios');
  const means = indices.map(i => mean(memory, advantages.map(row => row[i])));
  const floor = indices.map(i => Math.min(...plausible.map(k => advantages[k][i])));
  const worst = indices.map(i => plausible.find(k => rank(advantages[k][i]) === rank(floor[i]))!);
  const loss = advantages.map(([a, b]) => {
    const best = Math.max(0, a, b);
    return [best, best - a, best - b];
  });
  const regret = [0, 1, 2].map(i => Math.max(...plausible.map(k => loss[k][i])));
  const rival = regret.map((v, i) => plausible.find(k => rank(loss[k][i]) === rank(v))!);
  const eligible = floor.map(v => rank(v) > 0);
  const probe = eligible[0] !== eligible[1] ? Number(eligible[1])
    : rank(regret[1]) !== rank(regret[2]) ? Number(rank(regret[2]) < rank(regret[1]))
    : Number(rank(means[1]) > rank(means[0]));
  return { version: SIGNAL_GUARD, advantages, plausible, means, floor, regret, worst, rival,
    probe, buy: slots > 0 && eligible[probe] };
}

// A shared continuation policy cannot observe the hidden rates. Only the
// likelihood of each observation differs across the 4 x 4 scenarios.
export function guardedQuery(scopes: string[], filter: Filter, memory: SignalMemory, slots: number, remaining: number) {
  return decide(memory, queryAdvantages(scopes, filter, memory, slots, remaining), slots);
}

function terminalCache() {
  return { predictions: new Map<Filter, number[]>(), worlds: new Map<Filter, Filter[]>(),
    calendars: new Map<Filter, number[][]>() };
}

// Every visible channel at a fixed successor date has the same terminal
// tree. Never share channel posteriors, response rules or quota decisions.
export function successorGuard(scopes: string[], remaining: number) {
  const cache = terminalCache();
  return (filter: Filter, memory: SignalMemory, slots: number) =>
    decide(memory, evaluate(scopes, filter, memory, slots, remaining, cache), slots);
}

export function queryAdvantages(scopes: string[], filter: Filter, memory: SignalMemory, slots: number, remaining: number) {
  return evaluate(scopes, filter, memory, slots, remaining, terminalCache());
}

function evaluate(scopes: string[], filter: Filter, memory: SignalMemory, slots: number, remaining: number,
  { predictions, worlds, calendars }: ReturnType<typeof terminalCache>) {
  if (!slots) return scenarios.map(() => [0, 0]);
  const { uplift } = actionModel(scopes);
  const posterior = new Map<SignalMemory, SignalMemory[]>();
  const channels = new Map<SignalMemory, ReturnType<typeof laws>[]>();
  const weights = new Map<SignalMemory, number[]>();
  const decays: number[][] = [];
  function step(m: SignalMemory, pair?: SignalPair) {
    let next = posterior.get(m);
    if (!next) posterior.set(m, next = []);
    const j = pair ? 1 + pair.source * 4 + pair.truth * 2 + pair.signal : 0;
    return next[j] ??= advanceMemory(m, pair);
  }
  function laws(m: SignalMemory, lag: number) {
    const mixed = signalProbabilities(m, lag);
    const keep = decays[lag] ??= risks.map(h => (1 - h) ** lag);
    return m.sources.map((src, i) => ({
      mixed: mixed[i],
      fixed: keep.map((survival, j) => [
        .25 + src.offsets[j][0] / src.rates[j] * survival,
        .75 + src.offsets[j][1] / src.rates[j] * survival,
      ]),
    }));
  }
  function channel(m: SignalMemory, lag = 0) {
    let cache = channels.get(m);
    if (!cache) channels.set(m, cache = []);
    return cache[lag] ??= laws(m, lag);
  }
  // Singleton masses suffice for the premium over the common blind action.
  // At the root use the actual conditional tie rule of the action sampler.
  function price(a: number, b: number, law: ReturnType<typeof laws>, probe: number,
    values: number[], root?: number[]) {
    const { mixed, fixed } = law[probe];
    const blindB = Number(root ? b > a : b - a > 1e-12);
    const aRow = 1 - probe, bRow = probe;
    values.fill(-fee);
    for (const z of indices) {
      const x = a * likelihood(mixed[aRow], z), y = b * likelihood(mixed[bRow], z);
      const both = root ? root[3] * likelihood(mixed[1], z) : 0;
      const mass = root ? root[0] * likelihood(mixed[0], z) + y + x + both : 1;
      const switchToA = blindB - Number(root ? (y + both) / mass > (x + both) / mass + 1e-12 : y - x > 1e-12);
      for (let j = 0; j < fixed.length; j++) {
        const row = fixed[j];
        values[j] += switchToA * uplift * (a * likelihood(row[aRow], z) - b * likelihood(row[bRow], z));
      }
    }
  }
  function calendar(f: Filter) {
    const cached = calendars.get(f);
    if (cached) return cached;
    const rows = Array.from({ length: remaining - 2 }, () => [.25, .25]);
    for (const [j, h] of risks.entries()) {
      const offset = [2, 1].map(y => rowsOf(f).reduce((sum, r, i) =>
        sum + r.weights[j] * ((r.counts[y] + .5) / (i + 2) - .25), 0));
      for (const row of rows) for (const i of indices) {
        row[i] += offset[i];
        offset[i] *= 1 - h;
      }
    }
    calendars.set(f, rows);
    return rows;
  }
  function tail(f: Filter, m: SignalMemory, k: number) {
    const sum = zero();
    if (!k || remaining <= 2) return sum;
    let joint = weights.get(m);
    if (!joint) weights.set(m, joint = scenarios.map(j => weight(m, j)));
    const dates: { lag: number; score: number; probe: number; values: number[] }[] = [];
    const rows = calendar(f), left = Array<number>(risks.length), right = Array<number>(risks.length);
    for (let lag = 0; lag < rows.length; lag++) {
      const [a, b] = rows[lag], law = channel(m, lag);
      price(a, b, law, 0, left);
      price(a, b, law, 1, right);
      // Each probe only depends on its own four rates. Preserve the original
      // 16-term summation order for both scores, including near rank ties.
      let x = 0, y = 0;
      for (let j = 0; j < joint.length; j++) {
        x += left[rate(j, 0)] * joint[j];
        y += right[rate(j, 1)] * joint[j];
      }
      const leftScore = rank(x), rightScore = rank(y);
      const probe = Number(rightScore > leftScore), score = probe ? rightScore : leftScore;
      if (score > 0) dates.push({ lag, score, probe, values: (probe ? right : left).slice() });
    }
    dates.sort((a, b) => b.score - a.score || a.lag - b.lag);
    for (const day of dates.slice(0, k)) for (const j of scenarios) sum[j] += day.values[rate(j, day.probe)];
    return sum;
  }
  function paths(f: Filter, m: SignalMemory, k: number, root: boolean): number[][] {
    const p = predictions.get(f) ?? predictive(f);
    predictions.set(f, p);
    const law = channel(m), values = Array<number>(risks.length);
    const choices = [zero(), ...indices.map(i => {
      price(p[2], p[1], law, i, values, root ? p : undefined);
      return scenarios.map(j => values[rate(j, i)]);
    })];
    if (root && remaining === 1 || !root && remaining === 2) return choices;
    const children = worlds.get(f) ?? p.map((_, y) => advance(f, y));
    worlds.set(f, children);
    const next = root ? tomorrow : tail;
    for (const [y, child] of children.entries()) {
      const skip = next(child, step(m), k);
      for (const j of scenarios) choices[0][j] += p[y] * skip[j];
      if (k === 1) continue;
      for (const i of indices) {
        const truth = i ? y & 1 : y >> 1;
        const responses = indices.map(signal => next(child, step(m, { source: i, truth, signal }), k - 1));
        const fixed = law[i].fixed;
        for (const j of scenarios) {
          const positive = fixed[rate(j, i)][truth];
          choices[i + 1][j] += p[y] * ((1 - positive) * responses[0][j] + positive * responses[1][j]);
        }
      }
    }
    return choices;
  }
  function tomorrow(f: Filter, m: SignalMemory, k: number): number[] {
    const choices = paths(f, m, k, false);
    return choices.reduce((a, b) => rank(mean(m, b)) > rank(mean(m, a)) ? b : a);
  }
  const [skip, first, second] = paths(filter, memory, slots, true);
  return scenarios.map(j => [first[j] - skip[j], second[j] - skip[j]]);
}
