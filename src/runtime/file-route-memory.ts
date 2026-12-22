import type { SingleFeedback, SinglePlans } from './file-single-route.js';

// The experimental unit is a whole calendar. The baseline and slopes are
// frozen before its lottery. Only the sampled arm produces a reward.
const halfLives = [1, 4, 16, 64, null] as const;
type Context = SingleFeedback['context'];
type Counts = Record<SingleFeedback['selected'], number>;
type Stats = { cross: number; information: number; weight: number };
type Cell = { counts: Counts; sum: number; experts: Stats[] };
type Table = Map<Context, Cell>;
const zero = (): Cell => ({
  counts: { guarded: 0, priced: 0 }, sum: 0,
  experts: halfLives.map(() => ({ cross: 0, information: 0, weight: 1 / halfLives.length })),
});

function predict(table: Table, context: Context) {
  const cell = table.get(context) ?? zero(), counts = cell.counts;
  const n = counts.guarded + counts.priced;
  const baseline = n ? cell.sum / n : null;
  const experts = cell.experts.map(({ cross, information, weight }, i) => ({
    halfLife: halfLives[i], weight, information, gap: Math.max(-224.5, Math.min(224.5, cross / (.5 + information))),
  }));
  const gap = experts.reduce((s, e) => s + e.weight * e.gap, 0);
  const equalWeightGap = experts.reduce((s, e) => s + e.gap, 0) / experts.length;
  return { counts, baseline, experts, gap, equalWeightGap };
}

function price(f: ReturnType<typeof predict>, p: number) {
  const b = f.baseline ?? 61;
  const bounded = (y: number) => Math.min(173.25, Math.max(-51.25, y));
  return { ...f, estimates: { guarded: bounded(b + (1 - p) * f.gap), priced: bounded(b - p * f.gap) } };
}

function propose(context: Context, training: boolean, table: Table, fixed: Table | null, control: Table,
  legacy: SinglePlans['full']) {
  const full = predict(table, context), frozen = fixed ? predict(fixed, context) : full;
  const shuffled = predict(control, context);
  const law = (gap: number, counts = full.counts) => {
    if (training || counts.guarded < 2 || counts.priced < 2) return .5;
    const sign = Math.round(gap * 1e9);
    return sign === 0 ? .5 : sign > 0 ? .75 : .25;
  };
  const p = law(full.gap);
  const [fast, recent, medium, slow, all] = full.experts;
  const probabilities = { full: p, allHistory: law(all.gap), recent: law(recent.gap),
    equalWeight: law(full.equalWeightGap), frozen: law(frozen.gap, frozen.counts), reset: .5,
    shuffled: law(shuffled.gap, shuffled.counts), alwaysGuarded: 1, alwaysPriced: 0,
    legacy: law(legacy.estimates.guarded - legacy.estimates.priced), fast: law(fast.gap),
    medium: law(medium.gap), slow: law(slow.gap) };
  // Use the actual logging law for every residual, even for the controls.
  return { context, full: price(full, p), frozen: price(frozen, p), shuffled: price(shuffled, p), legacy, probabilities };
}

export type RoutePlans = ReturnType<typeof propose>;
type RecordPair = { plans: RoutePlans; feedback: SingleFeedback };

function learn(table: Table, { plans, feedback }: RecordPair, reward: number, kind: 'full' | 'shuffled') {
  const { context, selected } = feedback;
  const previous = table.get(context) ?? zero(), f = plans[kind];
  const counts = { ...previous.counts, [selected]: previous.counts[selected] + 1 };
  const sum = previous.sum + reward;
  if (f.baseline === null) {
    // Cold outcomes initialize the common level without conferring an
    // advantage on whichever arm happened to be sampled more often.
    table.set(context, { counts, sum, experts: previous.experts });
    return;
  }
  const x = Number(selected === 'guarded') - plans.probabilities.full;
  const u = reward - f.baseline;
  const loss = f.experts.map(e => (u - x * e.gap) ** 2);
  const best = Math.min(...loss);
  // Fixed share lets a recently defeated time scale recover. For delayed
  // feedback use the locked errors and the current prior mass.
  const mass = previous.experts.map((e, i) => e.weight * Math.exp((best - loss[i]) / (2 * 10.5 ** 2)));
  const total = mass.reduce((a, b) => a + b, 0);
  const experts = previous.experts.map((e, i) => {
    const h = halfLives[i], decay = h === null ? 1 : 2 ** (-1 / h);
    return { cross: (decay * e.cross + x * u) || 0, information: decay * e.information + x * x,
      weight: (31 / 32) * (mass[i] / total) + 1 / 160 };
  });
  table.set(context, { counts, sum, experts });
}

// Only the owner admits verified feedback. Frozen and live tables may share
// cells because updates always replace a cell, including the counts object.
export function createRouteMemory(cut: number) {
  if (!Number.isSafeInteger(cut) || cut < 0 || cut > 10_000)
    throw RangeError('invalid route-memory cut');
  const full: Table = new Map(), shuffled: Table = new Map();
  let frozen: Table | null = cut ? null : new Map(), pending: RecordPair | null = null;
  function observe(plans: RoutePlans, feedback: SingleFeedback) {
    const now = { plans, feedback };
    if (pending) {
      learn(full, pending, pending.feedback.reward, 'full');
      learn(full, now, feedback.reward, 'full');
      learn(shuffled, pending, feedback.reward, 'shuffled');
      learn(shuffled, now, pending.feedback.reward, 'shuffled');
      pending = null;
    } else pending = now;
    if (feedback.index + 1 === cut) {
      frozen = new Map(full);
      pending = null;
    }
  }
  return {
    propose: (context: Context, index: number, legacy: SinglePlans['full']) =>
      propose(context, index < cut, full, frozen, shuffled, legacy),
    observe,
    state: () => structuredClone({ full: [...full], shuffled: [...shuffled], frozen: frozen && [...frozen], pending }),
  };
}
