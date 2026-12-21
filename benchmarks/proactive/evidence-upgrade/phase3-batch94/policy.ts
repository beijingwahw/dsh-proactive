import {selectTransportReview} from './transported-release-review.js';
import {SKIP_REVIEW} from './selective-release-review.js';

interface PriceInput {
  p: number;
  price: number;
  q: number;
  theta0: number;
  theta1: number;
  horizon: number;
}

function validatePriceInput({p, price, q, theta0, theta1, horizon}: PriceInput): void {
  if (![p, q, theta0, theta1].every(v => Number.isFinite(v) && v >= 0 && v <= 1)
      || !Number.isFinite(price) || price < 0 || !Number.isSafeInteger(horizon) || horizon < 0 || horizon > 12)
    throw new RangeError('invalid observation model or review horizon');
}

/** Compare buying now and skipping now under the same finite-horizon observation process. */
export function priceObservation(input: PriceInput) {
  validatePriceInput(input);
  const {p, price, q, theta0, theta1, horizon} = input;
  const memo = Array.from({length: horizon + 1}, () => new Map<number, number>());
  function value(steps: number, belief: number): number {
    if (steps === 0 || q === 0) return 0;
    const cached = memo[steps].get(belief);
    if (cached !== undefined) return cached;
    const {readQ, skipQ} = actions(steps - 1, belief);
    const result = (1 - q) * value(steps - 1, belief) + q * Math.max(readQ, skipQ);
    memo[steps].set(belief, result);
    return result;
  }
  function actions(steps: number, belief: number): {readQ: number; skipQ: number} {
    const next = (1 - belief) * theta0 + belief * theta1;
    return {
      readQ: belief - price + belief * value(steps, theta1) + (1 - belief) * value(steps, theta0),
      skipQ: value(steps, next),
    };
  }
  const {readQ, skipQ} = actions(horizon, p);
  return {readQ, skipQ, advantage: readQ - skipQ};
}

type RangeArm = Parameters<typeof selectTransportReview>[2]['arm'];
type Window = Parameters<typeof selectTransportReview>[0] & {index: number; remaining: number};
type Confirmed = Parameters<typeof selectTransportReview>[1][number] & {index: number; visible?: true};
interface Hidden {
  index: number; consumer: string; receipt: string; upstream: string; evaluation: boolean; visible: false;
}
interface ReviewState {weeks: readonly string[][]; paid: readonly (Confirmed | Hidden)[]}

function transitionRates(facts: readonly Confirmed[]) {
  const last = new Map<string, Confirmed>();
  const hits = [1, 2], totals = [3, 3], pairs: string[][] = [];
  for (const fact of facts) {
    const previous = last.get(fact.consumer);
    if (previous && fact.index > previous.index && fact.index - previous.index <= 12
        && fact.upstream.split('.')[0] === previous.upstream.split('.')[0]) {
      hits[previous.hit] += fact.hit;
      totals[previous.hit]++;
      pairs.push([previous.receipt, fact.receipt]);
    }
    last.set(fact.consumer, fact);
  }
  return {theta0: hits[0] / totals[0], theta1: hits[1] / totals[1], pairs};
}

function selectWithPrice<T>(window: Window, history: ReviewState, arm: RangeArm | 'active', price: number,
    estimate: (input: PriceInput) => {buy: boolean; forecast: T}, atPrice: 'skip' | 'value' | 'buy' = 'skip') {
  if (window.index !== history.weeks.length || !Number.isSafeInteger(window.remaining) || window.remaining < 1)
    throw new Error('misaligned review horizon');
  const facts = history.paid.filter((row): row is Confirmed => row.visible !== false);
  const policy = selectTransportReview(window, facts, {arm: arm === 'active' ? 'range' : arm, price});
  const {globalOrigins, localOrigins, predictions} = policy;
  const name = window.candidates[0].name;
  const p = predictions[name];
  const eligible = (arm === 'range' || arm === 'active') && window.evaluation && window.candidates.length === 1
    && policy.chosen === SKIP_REVIEW && p !== null && p > 0 && (p < price || (p === price && atPrice !== 'skip'));
  let lookahead = null, chosen = policy.chosen;
  if (eligible) {
    const recent = history.weeks.slice(-24);
    const q = (1 + recent.filter(offers => offers.length === 1 && offers[0] === name).length) / (2 + recent.length);
    const {theta0, theta1, pairs} = transitionRates(facts);
    const horizon = Math.min(12, window.remaining - 1);
    const {forecast, buy} = estimate({p, price, q, theta0, theta1, horizon});
    lookahead = {name, p, q, theta0, theta1, horizon, transitions: pairs.length, pairs, ...forecast};
    const buyNow = atPrice === 'buy' ? p === price : buy;
    if (arm === 'active' && buyNow) chosen = name;
  }
  return {chosen, predictions, statistics: {globalOrigins, localOrigins, lookahead}};
}

export function selectPaidLookahead(window: Window, history: ReviewState, arm: RangeArm | 'active', price: number) {
  return selectWithPrice(window, history, arm, price, input => {
    const forecast = priceObservation(input);
    return {buy: forecast.advantage > 1e-12, forecast};
  });
}

type PurchaseValuation =
  | {method: 'bounded'; lower: number; upper: number}
  | {method: 'exact'; lower: number; upper: number; readQ: number; skipQ: number; advantage: number};

/** With exogenous opportunities, copying either conditional policy loses at most
 * the reward span per future opportunity in the world for which it was not designed. */
export function certifyObservation(input: PriceInput): PurchaseValuation {
  validatePriceInput(input);
  const {p, price, q, horizon} = input;
  const lower = p - price;
  const upper = lower + Math.min(p, 1 - p) * horizon * q * Math.max(1, price);
  // Close calls use the exact solver to preserve the action on floating-point boundaries.
  if (upper < -1e-12) return {method: 'bounded', lower, upper};
  return {method: 'exact', lower, upper, ...priceObservation(input)};
}

export function selectCertifiedPaidReview(window: Window, history: ReviewState, arm: RangeArm | 'active', price: number,
    atPrice: 'skip' | 'value' | 'buy' = 'skip') {
  return selectWithPrice(window, history, arm, price, input => {
    const forecast = certifyObservation(input);
    return {buy: forecast.method === 'exact' && forecast.advantage > 1e-12, forecast};
  }, atPrice);
}
