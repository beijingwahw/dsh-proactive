import type { persistenceReceipt } from './file-signal-persistence.js';
import { DOWNSTREAM_QUERY, type DownstreamValue } from './file-downstream-query.js';

export const DIRECTED_QUERY = 'directed-query.v1' as const;
export type SignalAllocation = typeof DIRECTED_QUERY | typeof DOWNSTREAM_QUERY;

const choices = [0, 1, 2] as const;
const rank = (x: number) => Math.round(x * 1e9);
const binaryEntropy = (p: number) => p === 0 || p === 1 ? 0 : -p * Math.log(p) - (1 - p) * Math.log1p(-p);
type Source = ReturnType<typeof persistenceReceipt>['sources'][number];

// The target is which query would win in today's comparison if the fixed
// hazard pair were known. Its definition is frozen before observing Z or Y.
// Conditional on Y, how much can Z distinguish these decisions? Terminal
// labels are free in all arms, so their entropy earns no acquisition credit.
function relevance(i: number, source: Source, cells: number[], weights: number[], winners: number[]) {
  const mass = [0, 0, 0];
  const positive = [[0, 0, 0], [0, 0, 0]];
  for (const [k, w] of weights.entries()) {
    const c = winners[k], conditional = source.controls.fixed[i === 0 ? k >> 2 : k & 3];
    mass[c] += w;
    positive[0][c] += w * conditional[0];
    positive[1][c] += w * conditional[1];
  }
  const information = positive.map(row => {
    const marginal = row.reduce((s, v) => s + v, 0);
    return binaryEntropy(marginal) - mass.reduce((s, w, c) =>
      w > 0 ? s + w * binaryEntropy(row[c] / w) : s, 0);
  });
  const bit = (y: number) => i === 0 ? y >> 1 : y & 1;
  return Math.max(0, cells.reduce((s, p, y) => s + p * information[bit(y)], 0));
}

// Counts in sixteenths make the distribution exactly representable by the
// existing 48-bit sampler. Compare ratios by cross-products after rounding
// the inputs, never by dividing two near-zero floating-point numbers.
function allocate(baseline: number[], regret: number[], information: number[], slots: number) {
  const r = regret.map(v => BigInt(rank(v))), g = information.map(v => BigInt(rank(v)));
  if (slots === 1 || g.every(v => v === 0n))
    return { allocation: baseline.slice(), reason: slots === 1 ? 'last-read' : 'no-decision-information' };
  const dot = (n: number[], v: bigint[]) => n.reduce((sum, count, i) => sum + BigInt(count) * v[i], 0n);
  const score = (n: number[]) => ({
    loss: dot(n, r) ** 2n, information: dot(n, g), deviation: Math.abs(n[1] - baseline[1]),
  });
  let allocation = baseline.slice(), best = score(allocation);
  const paid = 16 - baseline[0];
  for (let a = 2; a <= paid - 2; a++) {
    const n = [baseline[0], a, paid - a], candidate = score(n);
    const delta = candidate.loss * best.information - best.loss * candidate.information;
    if (delta < 0n || delta === 0n && (candidate.deviation < best.deviation
      || candidate.deviation === best.deviation && a > allocation[1])) {
      allocation = n;
      best = candidate;
    }
  }
  return { allocation, reason: best.deviation ? 'redirected' : 'unchanged' };
}

// Both paid options spend the same quota. At a fixed history, tomorrow's
// omitted rule has the same expected value under either purchase. Therefore
// ranking immediate + gain ranks the full two-task premium exactly within
// this model. No entropy bonus or long-horizon quote is added a second time.
function allocateDownstream(baseline: number[], forecast: DownstreamValue, slots: number) {
  const [a, b] = forecast.total.map(rank);
  if (forecast.version !== DOWNSTREAM_QUERY || ![a, b].every(Number.isSafeInteger)
    || Math.abs(forecast.held[0] - forecast.held[1]) > 1e-9) throw Error('invalid downstream comparison');
  if (slots === 1 || a === b)
    return { allocation: baseline.slice(), reason: slots === 1 ? 'last-read' : 'unchanged' };
  const allocation = [baseline[0], 2, 2];
  allocation[a > b ? 1 : 2] += 12 - baseline[0];
  return { allocation, reason: allocation[1] === baseline[1] ? 'unchanged' : 'redirected' };
}

export function directQuery(cells: number[], memory: ReturnType<typeof persistenceReceipt>,
  advantages: number[][], slots: number, recommendedIndex: number, downstream?: DownstreamValue) {
  if (!choices.some(c => c === recommendedIndex) || !Number.isSafeInteger(slots) || slots < 1
    || advantages.length !== 16 || !advantages.every(row => row.length === 2 && row.every(Number.isFinite)))
    throw Error('missing directed query scenarios');
  const weights = advantages.map((_, k) => memory.sources[0].rates[k >> 2] * memory.sources[1].rates[k & 3]);
  const values = advantages.map(([a, b]) => [0, a, b]);
  const winners = values.map(row => choices.reduce((winner, c) =>
    rank(row[c]) > rank(row[winner]) ? c : winner));
  const regret = choices.map(c => values.reduce((s, row, k) => s + weights[k] * (Math.max(...row) - row[c]), 0));
  const information = [0, ...memory.sources.map((source, i) => relevance(i, source, cells, weights, winners))];
  if (![...regret, ...information].every(v => Number.isFinite(v) && v >= 0)
    || weights.some(w => !(w >= 0)) || Math.abs(weights.reduce((s, w) => s + w, 0) - 1) > 1e-12)
    throw Error('invalid directed query distribution');
  const baseline = choices.map(c => c === recommendedIndex ? 8 : 4);
  if (downstream) return { version: DOWNSTREAM_QUERY, advantages, winners, regret, information, baseline, downstream,
    ...allocateDownstream(baseline, downstream, slots) };
  return { version: DIRECTED_QUERY, advantages, winners, regret, information, baseline,
    ...allocate(baseline, regret, information, slots) };
}
