// Reconstruct the distribution before the pair starts. Neither a realized
// early bit nor a terminal label is an input to the assignment.
import { guardAdvantages } from './score-guarded-query.mjs';
import { downstreamRule, matchesDownstream } from './score-downstream-query.mjs';

export const directedRule = 'directed-query.v1';
const uniform = [.25, .25, .25, .25];
const actions = [0, 1, 2];
const rank = x => Math.round(x * 1e9);

// Local ablation at exactly the same eligible histories, with the same
// fallback policy and support. Remove the information denominator for v1,
// or the next-decision gain for the downstream rule.
export function regretOnly({ reason, regret, baseline, downstream }) {
  if (downstream) return reason === 'last-read' ? baseline.slice() : maximizePaid(baseline, downstream.immediate);
  if (reason === 'last-read' || reason === 'no-decision-information' || rank(regret[1]) === rank(regret[2]))
    return baseline.slice();
  const winner = rank(regret[1]) < rank(regret[2]) ? 1 : 2;
  return actions.map(i => i === 0 ? baseline[0] : i === winner ? 14 - baseline[0] : 2);
}

// Enumerate supported splits. In the downstream experiment the ablation
// uses today's immediate premium alone, with the same skip mass and floors.
function maximizePaid(baseline, utility) {
  const [a, b] = utility.map(rank);
  const value = counts => counts[1] * a + counts[2] * b;
  let best = baseline.slice();
  for (let first = 2; first <= 14 - baseline[0]; first++) {
    const counts = [baseline[0], first, 16 - baseline[0] - first];
    if (value(counts) > value(best)) best = counts;
  }
  return best;
}

// A suffix can require many re-plans. The fixed-rate winner diagnostics
// are not inputs to the downstream law or its immediate-only control.
export function downstreamAllocation(recommend, slots, utility) {
  const baseline = actions.map(j => j === recommend + 1 ? 8 : 4);
  return slots === 1 ? baseline : maximizePaid(baseline, utility);
}

// Conditional on the public terminal cell, group the fixed-rate forecasts
// by which action would win. Information is the average Bernoulli divergence
// of these groups from the unconditional forecast for the same cell.
function informationAt(source, memory, hazards, cells, weights, winners) {
  const node = memory.sources[source];
  if (!node || winners.every(x => x === winners[0])) return 0;
  const groups = actions.map(() => [0, 0, 0, 0]);
  for (const [k, winner] of winners.entries()) {
    const h = source ? k & 3 : k >> 2;
    groups[winner][h] += weights[k];
  }
  let result = 0;
  for (const [y, mass] of cells.entries()) {
    const truth = source ? y & 1 : y >> 1;
    const one = hazards.map((h, j) => (truth ? .75 : .25)
      + node.conditional[j][truth] * (1 - h) ** (memory.windows - node.at));
    const marginal = one.reduce((s, p, j) => s + p * node.rates[j], 0);
    for (const group of groups) {
      const chance = group.reduce((s, w) => s + w, 0);
      if (!chance) continue;
      const p = group.reduce((s, w, j) => s + w * one[j], 0) / chance;
      const kl = p * Math.log(p / marginal) + (1 - p) * Math.log((1 - p) / (1 - marginal));
      result += mass * chance * kl;
    }
  }
  return Math.max(0, result);
}

// Keep the skip probability and support fixed. Common factors of 16 and
// 1e9 cancel when comparing two information ratios by cross multiplication.
function allocate(slots, baseline, regret, information) {
  const fixed = x => BigInt(Math.max(0, rank(x)));
  const r = regret.map(fixed), i = information.map(fixed);
  if (slots === 1) return { allocation: baseline.slice(), reason: 'last-read' };
  if (i[1] === 0n && i[2] === 0n)
    return { allocation: baseline.slice(), reason: 'no-decision-information' };
  let best;
  const paid = 16 - baseline[0];
  for (let a = 2; a <= paid - 2; a++) {
    const n = [baseline[0], a, paid - a];
    const dot = v => n.reduce((s, count, j) => s + BigInt(count) * v[j], 0n);
    const loss = dot(r), numerator = loss * loss, denominator = dot(i);
    const distance = Math.abs(a - baseline[1]);
    const diff = best ? numerator * best.denominator - best.numerator * denominator : -1n;
    if (diff < 0n || (diff === 0n && (distance < best.distance
      || (distance === best.distance && a > best.n[1])))) {
      best = { n, numerator, denominator, distance };
    }
  }
  return { allocation: best.n, reason: best.distance ? 'redirected' : 'unchanged' };
}

export function directedDesign({ prefix, extend, hazards, slots, remaining, shift, memory, recommend, downstream }) {
  if (slots < 1 || remaining < 2 || ![-1, 0, 1].includes(recommend))
    throw RangeError('ineligible directed query');
  const advantages = guardAdvantages({ prefix, extend, hazards, slots, remaining, shift, memory });
  const [a, b] = memory.sources.map(node => node?.rates ?? uniform);
  const weights = advantages.map((_, k) => a[k >> 2] * b[k & 3]);
  const regret = [0, 0, 0];
  const winners = advantages.map(([left, right], k) => {
    const values = [0, left, right];
    const optimal = Math.max(...values);
    for (const j of actions) regret[j] += weights[k] * (optimal - values[j]);
    const ranks = values.map(rank);
    return ranks.indexOf(Math.max(...ranks));
  });
  const information = [0, ...[0, 1].map(source =>
    informationAt(source, memory, hazards, prefix.cells, weights, winners))];
  if (![...information, ...regret].every(Number.isFinite)) throw RangeError('invalid directed query values');
  const baseline = actions.map(j => j === recommend + 1 ? 8 : 4);
  if (downstream) {
    if (downstream.version !== downstreamRule || Math.abs(downstream.held[0] - downstream.held[1]) > 1e-9)
      throw RangeError('unmatched omitted-rule value');
    const allocation = downstreamAllocation(recommend, slots, downstream.total);
    const reason = slots === 1 ? 'last-read' : allocation[1] === baseline[1] ? 'unchanged' : 'redirected';
    return { version: downstreamRule, advantages, winners, regret, information, baseline, downstream, allocation, reason };
  }
  const { allocation, reason } = allocate(slots, baseline, regret, information);
  return { version: directedRule, advantages, winners, regret, information, baseline, allocation, reason };
}

const near = (x, y) => Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= 1e-9;
const exact = (x, y) => Number.isInteger(x) && x === y;
const sequence = (x, y, length, check) => Array.isArray(x) && Array.isArray(y)
  && x.length === length && y.length === length && Object.keys(x).length === length
  && Array.from({ length }, (_, j) => j).every(j => Object.hasOwn(x, j) && check(x[j], y[j]));
const fields = ['version', 'advantages', 'winners', 'regret', 'information', 'baseline', 'allocation', 'reason'];

export function matchesDirected(actual, expected) {
  const downstream = expected?.version === downstreamRule;
  return actual != null && expected != null && typeof actual === 'object' && !Array.isArray(actual)
    && Object.keys(actual).length === fields.length + Number(downstream) && fields.every(k => Object.hasOwn(actual, k))
    && (downstream ? Object.hasOwn(actual, 'downstream') && matchesDownstream(actual.downstream, expected.downstream)
      : expected.version === directedRule)
    && actual.version === expected.version && actual.reason === expected.reason
    && sequence(actual.advantages, expected.advantages, 16, (x, y) => sequence(x, y, 2, near))
    && sequence(actual.winners, expected.winners, 16, exact)
    && sequence(actual.regret, expected.regret, 3, (x, y) => near(x, y) && rank(x) === rank(y))
    && sequence(actual.information, expected.information, 3, near)
    && sequence(actual.baseline, expected.baseline, 3, exact)
    && sequence(actual.allocation, expected.allocation, 3, exact);
}
