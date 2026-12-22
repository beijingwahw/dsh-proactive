import type { FirstVetoFeedback, FirstVetoInput } from './file-first-veto-advisor.js';

// The host verifies both paths through the end of the same calendar before
// admitting either return. Only the common pre-assignment input is predictive.
export interface VetoRouteFeedback extends Pick<FirstVetoFeedback, 'input' | 'priorId' | 'decisionId'> {
  guardedNet: number;
  pricedNet: number;
  index: number;
  estimates: { allHistory: number; recent: number; shuffledAllHistory: number; shuffledRecent: number };
}

type Stats = { count: number; sum: number; mass: number; recentSum: number; edge: number; last: number };
type Table = Map<string, Stats>;
type Prediction = { count: number; gain: number; guarded: boolean };
type Blend = Prediction & { recentWeight: number; recentMass: number; allHistoryGain: number; recentGain: number };

export interface VetoRoutePlans {
  context: string;
  prior: number;
  full: Blend;
  allHistory: Prediction;
  recent: Prediction;
  equalWeight: Prediction;
  frozen: Blend;
  shuffled: Blend;
  reset: Prediction;
}

export interface VetoRouteSnapshot {
  version: 'veto-route-memory.v1';
  totalRuns: number;
  trainingRuns: number;
  cursor: number;
  trainedRows: number;
  full: [string, Stats][];
  shuffled: [string, Stats][];
  frozen: [string, Stats][] | null;
  pending: [number, VetoRouteFeedback][];
  evidence: string[];
}

const arms = ['immediate', 'delayed', 'skip'] as const;
const scope = (s: unknown) => s === 'root' || s === 'secondary';
const contextOf = (x: FirstVetoInput) => JSON.stringify([
  x.source, x.preferred, x.remaining, x.slots === 1 ? 'last' : 'more',
]);
const paidGain = ({ forecasts: f }: FirstVetoInput) => (2 * f.immediate + f.delayed) / 3 - f.skip;
// Guarded pays with probability 3/4, while priced skips the vetoed pair.
const priorOf = (x: FirstVetoInput) => .75 * paidGain(x);

function exact(value: unknown, keys: readonly string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Reflect.ownKeys(value).length !== keys.length) return false;
  return keys.every(key => {
    const field = Object.getOwnPropertyDescriptor(value, key);
    return field?.enumerable && 'value' in field;
  });
}

function validateInput(x: FirstVetoInput) {
  if (!exact(x, ['source', 'preferred', 'remaining', 'slots', 'forecasts'])
    || !scope(x.source) || !scope(x.preferred)
    || !Number.isSafeInteger(x.remaining) || x.remaining < 3 || x.remaining > 21 || x.remaining % 2 !== 1
    || !Number.isSafeInteger(x.slots) || x.slots < 1 || x.slots > 10
    || !exact(x.forecasts, arms)
    || !arms.every(a => Number.isFinite(x.forecasts[a]) && x.forecasts[a] >= -5.3 - 1e-9
      && x.forecasts[a] <= 16.5 + 1e-9)
    || Math.round(paidGain(x) * 1e9) > 0
    || Math.abs(x.forecasts.immediate - x.forecasts.delayed) > (x.slots === 1 ? 1e-9 : 11))
    throw Error('invalid veto route input');
}

function checkedFeedback(row: VetoRouteFeedback, index: number, evidence: Set<string>) {
  if (!exact(row, ['input', 'priorId', 'decisionId', 'guardedNet', 'pricedNet', 'index', 'estimates'])
    || row.index !== index || !exact(row.estimates, ['allHistory', 'recent', 'shuffledAllHistory', 'shuffledRecent'])
    || !Object.values(row.estimates).every(Number.isFinite))
    throw Error('invalid veto route feedback');
  validateInput(row.input);
  const { priorId, decisionId, guardedNet, pricedNet, input: { remaining, slots } } = row;
  if (priorId === decisionId || [priorId, decisionId].some(id =>
    typeof id !== 'string' || !id.trim() || id.length > 2048 || evidence.has(id)))
    throw Error('missing or repeated veto route receipt');
  const minimum = -2.25 * remaining - .4 * Math.min(slots, remaining);
  if ([guardedNet, pricedNet].some(net =>
    !Number.isFinite(net) || net < minimum - 1e-9 || net > 8.25 * remaining + 1e-9))
    throw Error('invalid veto route return');
  return structuredClone(row);
}

function prediction(count: number, gain: number): Prediction {
  return { count, gain, guarded: count >= 2 && Math.round(gain * 1e9) > 0 };
}

// Age is measured in registered calendars, including those with no veto.
// The two fixed memory scales compete on forecasts saved before either
// outcome. No future date or current ticket is visible to the mixture.
const decay = (age: number) => 2 ** (-age / 4);
const baseline: Stats = { count: 0, sum: 0, mass: 0, recentSum: 0, edge: 0, last: 0 };
function predict(prior: number, index: number, cell: Stats = baseline): Blend {
  const age = decay(index - cell.last);
  const recentMass = cell.mass * age;
  const allHistoryGain = prior + cell.sum / (4 + cell.count);
  const recentGain = prior + cell.recentSum * age / (4 + recentMass);
  const edge = cell.edge * age;
  const recentWeight = .5 + .4 * edge / (1 + Math.abs(edge));
  const gain = allHistoryGain + recentWeight * (recentGain - allHistoryGain);
  return { ...prediction(cell.count, gain), recentWeight, recentMass, allHistoryGain, recentGain };
}

// Replace records instead of mutating them so frozen retains the training
// state. Shuffle raw differences before subtracting each input's own prior.
function update(base: Table, first: VetoRouteFeedback, second: VetoRouteFeedback, swap: boolean) {
  const next = new Map(base);
  function admit({ input, index, estimates }: VetoRouteFeedback, outcome: VetoRouteFeedback) {
    const context = contextOf(input);
    const old = next.get(context) ?? baseline, age = decay(index - old.last);
    const delta = outcome.guardedNet - outcome.pricedNet;
    const residual = delta - priorOf(input);
    const long = swap ? estimates.shuffledAllHistory : estimates.allHistory;
    const short = swap ? estimates.shuffledRecent : estimates.recent;
    const edge = Math.max(-1, Math.min(1, (Math.abs(delta - long) - Math.abs(delta - short)) / 10.5));
    next.set(context, { count: old.count + 1, sum: old.sum + residual,
      mass: old.mass * age + 1, recentSum: old.recentSum * age + residual,
      edge: old.edge * age + edge, last: index });
  }
  admit(first, swap ? second : first);
  admit(second, swap ? first : second);
  return next;
}

/** Rebuild from the verified registry prefix in order, including calendars
 * without a veto. Snapshots are for comparison only. */
export function createVetoRouter(totalRuns: number) {
  if (!Number.isSafeInteger(totalRuns) || totalRuns < 1 || totalRuns > 10_000)
    throw RangeError('invalid veto route registry size');
  const trainingRuns = Math.floor(totalRuns / 2);
  let cursor = 0, trainedRows = 0;
  let full: Table = new Map(), shuffled: Table = new Map();
  let frozen: Table | null = trainingRuns ? null : full;
  const pending = new Map<number, VetoRouteFeedback>(), evidence = new Set<string>();
  let lock: Pick<VetoRouteFeedback, 'priorId' | 'input' | 'estimates'> | null | undefined;

  function observe(index: number, feedback: VetoRouteFeedback | null): void {
    if (cursor >= totalRuns || index !== cursor) throw RangeError('unexpected veto route cursor');
    if (lock === undefined || (lock === null) !== (feedback === null))
      throw Error('missing or mismatched veto route lock');
    if (feedback !== null) {
      const row = checkedFeedback(feedback, index, evidence);
      const x = row.input;
      if (!lock || row.priorId !== lock.priorId || contextOf(x) !== contextOf(lock.input)
        || x.slots !== lock.input.slots || arms.some(a => x.forecasts[a] !== lock?.input.forecasts[a])
        || row.estimates.allHistory !== lock.estimates.allHistory || row.estimates.recent !== lock.estimates.recent
        || row.estimates.shuffledAllHistory !== lock.estimates.shuffledAllHistory
        || row.estimates.shuffledRecent !== lock.estimates.shuffledRecent)
        throw Error('feedback differs from the recorded pre-assignment forecasts');
      const horizon = row.input.remaining, first = pending.get(horizon);
      if (first) {
        const learned = update(full, first, row, false);
        const permuted = update(shuffled, first, row, true);
        full = learned;
        shuffled = permuted;
        pending.delete(horizon);
        trainedRows += 2;
      } else pending.set(horizon, row);
      evidence.add(row.priorId);
      evidence.add(row.decisionId);
    }
    lock = undefined;
    if (++cursor === trainingRuns) {
      frozen = full;
      pending.clear();
    }
  }

  function commit(priorId: string | null, input: FirstVetoInput | null): VetoRoutePlans | null {
    if (cursor >= totalRuns) throw RangeError('veto route registry exhausted');
    if (lock !== undefined) throw Error('veto route already committed');
    if (input === null) {
      if (priorId !== null) throw Error('unexpected prior for an empty calendar');
      lock = null;
      return null;
    }
    if (typeof priorId !== 'string' || !priorId.trim() || priorId.length > 2048 || evidence.has(priorId))
      throw Error('invalid or repeated route prior');
    validateInput(input);
    const context = contextOf(input), prior = priorOf(input);
    const combined = predict(prior, cursor, full.get(context));
    const control = predict(prior, cursor, shuffled.get(context));
    lock = { priorId, input: structuredClone(input), estimates: {
      allHistory: combined.allHistoryGain, recent: combined.recentGain,
      shuffledAllHistory: control.allHistoryGain, shuffledRecent: control.recentGain,
    } };
    return {
      context, prior, full: combined,
      allHistory: prediction(combined.count, combined.allHistoryGain),
      recent: prediction(combined.count, combined.recentGain),
      equalWeight: prediction(combined.count, combined.allHistoryGain + .5 * (combined.recentGain - combined.allHistoryGain)),
      frozen: frozen ? predict(prior, trainingRuns, frozen.get(context)) : combined,
      shuffled: control,
      reset: prediction(0, prior),
    };
  }

  function tables(): Omit<VetoRouteSnapshot, 'evidence'> {
    return {
      version: 'veto-route-memory.v1', totalRuns, trainingRuns, cursor, trainedRows,
      full: [...full], shuffled: [...shuffled], frozen: frozen ? [...frozen] : null,
      pending: [...pending],
    };
  }
  const checkpoint = () => structuredClone({ ...tables(), evidenceCount: evidence.size });
  const snapshot = (): VetoRouteSnapshot => structuredClone({ ...tables(), evidence: [...evidence] });
  return { observe, commit, checkpoint, snapshot };
}
