import { guardAdvantages } from './score-guarded-query.mjs';

export const guardRule = 'guarded-query.v1';
const quantize = score => Math.round(score * 1e9);
const uniform = [.25, .25, .25, .25];
const sources = [0, 1];
const choices = [0, 1, 2]; // retain quota, inspect first, inspect second

// Only the receipt comparison has a tolerance. Rank witnesses and choices
// on the declared grid while reporting the unrounded extrema themselves.
export function guardDecision(input) {
  const advantages = guardAdvantages(input);
  const [a, b] = input.memory.sources.map(node => node?.rates ?? uniform);
  const weights = Array.from({ length: 16 }, (_, k) => a[k >> 2] * b[k & 3]);
  if (weights.some(p => !Number.isFinite(p) || p < 0)
    || Math.abs(weights.reduce((sum, p) => sum + p, 0) - 1) > 1e-12
    || !Array.isArray(advantages) || advantages.length !== 16
    || weights.some((_, k) => !Array.isArray(advantages[k]) || advantages[k].length !== 2
      || sources.some(i => !Number.isFinite(advantages[k][i]))))
    throw RangeError('invalid guarded query scenarios');
  const plausible = weights.flatMap((p, k) => p >= .05 / 16 - 1e-12 ? [k] : []);
  const means = sources.map(i => weights.reduce((sum, p, k) => sum + p * advantages[k][i], 0));
  const floor = sources.map(i => Math.min(...plausible.map(k => advantages[k][i])));
  const worst = sources.map(i => plausible.find(k => quantize(advantages[k][i]) === quantize(floor[i])));

  // Every alternative must face the same pair of source rates as the
  // decision being scored. Retaining the quota has zero incremental return.
  const losses = advantages.map(([first, second]) => {
    const best = Math.max(0, first, second);
    return [best, best - first, best - second];
  });
  const regret = choices.map(i => Math.max(...plausible.map(k => losses[k][i])));
  const rival = choices.map(i => plausible.find(k => quantize(losses[k][i]) === quantize(regret[i])));
  const safe = floor.map(x => quantize(x) > 0);
  const [probe] = [...sources].sort((i, j) =>
    Number(safe[j]) - Number(safe[i])
    || quantize(regret[i + 1]) - quantize(regret[j + 1])
    || quantize(means[j]) - quantize(means[i])
    || i - j);
  return { version: guardRule, advantages, plausible, means, floor, regret, worst, rival,
    probe, buy: input.slots > 0 && safe[probe] };
}

const fields = ['version', 'advantages', 'plausible', 'means', 'floor', 'regret', 'worst', 'rival', 'probe', 'buy'];
const exact = (x, y) => x === y;
const near = (x, y) => Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= 1e-9;
const array = (actual, expected, compare) => Array.isArray(actual) && Array.isArray(expected)
  && actual.length === expected.length && Reflect.ownKeys(actual).length === expected.length + 1
  && expected.every((value, i) => Object.hasOwn(actual, i) && compare(actual[i], value));

export function matchesGuard(actual, expected) {
  return actual !== null && typeof actual === 'object' && !Array.isArray(actual)
    && Reflect.ownKeys(actual).length === fields.length && fields.every(k => Object.hasOwn(actual, k))
    && expected?.version === guardRule && actual.version === guardRule
    && actual.buy === expected.buy && actual.probe === expected.probe
    && ['plausible', 'worst', 'rival'].every(k => array(actual[k], expected[k], exact))
    && ['means', 'floor', 'regret'].every(k => array(actual[k], expected[k], near))
    && array(actual.advantages, expected.advantages, (row, target) => array(row, target, near));
}
