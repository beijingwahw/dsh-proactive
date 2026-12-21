// One observation per predeclared calendar. The host verifies the first
// veto, assignment and receipts before projecting them to these fields.
// Proposals have no authority to change the source policy or grant a read.
const arms = ['immediate', 'delayed', 'skip'] as const;
type Arm = typeof arms[number];
type Scope = 'root' | 'secondary';
type Values = Record<Arm, number>;
type Group = Record<Arm, { count: number; sum: number }>;
type Table = Map<string, Group>;

export interface FirstVetoInput {
  source: Scope;
  preferred: Scope;
  remaining: number;
  slots: number;
  forecasts: Values;
}

export interface FirstVetoFeedback {
  input: FirstVetoInput;
  arm: Arm;
  reward: number;
  decisionId: string;
  priorId: string;
}

interface Choice {
  pay: boolean;
  law: Values;
}

interface Prediction extends Choice {
  context: string;
  counts: Values;
  scores: Values;
  gain: number;
  covered: boolean;
}

export interface FirstVetoPlans {
  full: Prediction;
  frozen: Prediction;
  reset: Prediction;
  shuffled: Prediction;
  staticSkip: Choice;
  staticPay: Choice;
}

export interface FirstVetoSnapshot {
  version: 'first-veto-residual.v1';
  totalRuns: number;
  trainingRuns: number;
  cursor: number;
  trainedRows: number;
  full: [string, Group][];
  frozen: [string, Group][] | null;
  shuffled: [string, Group][];
  pending: [number, FirstVetoFeedback][];
  evidence: string[];
}

const exact = (object: unknown, keys: readonly string[]) => {
  if (!object || typeof object !== 'object' || Array.isArray(object)
    || Reflect.ownKeys(object).length !== keys.length) return false;
  return keys.every(key => {
    const field = Object.getOwnPropertyDescriptor(object, key);
    return field?.enumerable && 'value' in field;
  });
};
const scope = (s: unknown) => s === 'root' || s === 'secondary';
const charge = (x: Values) => (2 * x.immediate + x.delayed) / 3 - x.skip;
const tail = (x: FirstVetoInput) => (x.remaining - 2) * x.forecasts.skip / 2;
const bucket = (x: FirstVetoInput) => JSON.stringify([
  x.source, x.preferred, x.remaining, x.slots === 1 ? 'last' : 'more',
]);

function validateInput(x: FirstVetoInput) {
  // The fixed calendar has 21 evaluation dates. Starts are even-indexed,
  // and the last date has no successor. No realized fields are admitted.
  if (!exact(x, ['source', 'slots', 'remaining', 'preferred', 'forecasts'])
    || !scope(x.source) || !scope(x.preferred)
    || !Number.isSafeInteger(x.slots) || x.slots < 1 || x.slots > 10
    || !Number.isSafeInteger(x.remaining) || x.remaining < 3 || x.remaining > 21 || x.remaining % 2 !== 1
    || !exact(x.forecasts, arms)
    || !arms.every(a => Number.isFinite(x.forecasts[a]) && x.forecasts[a] >= -5.3 - 1e-9
      && x.forecasts[a] <= 16.5 + 1e-9)
    || Math.round(charge(x.forecasts) * 1e9) > 0
    || Math.abs(x.forecasts.immediate - x.forecasts.delayed) > (x.slots === 1 ? 1e-9 : 11))
    throw Error('expected a nonpositive first-veto forecast');
}

function checkedFeedback(row: FirstVetoFeedback, evidence: Set<string>) {
  if (!exact(row, ['input', 'arm', 'reward', 'decisionId', 'priorId']))
    throw Error('invalid first-veto feedback');
  validateInput(row.input);
  const { arm, reward, priorId, decisionId, input: { remaining, slots } } = row;
  if (priorId === decisionId || [priorId, decisionId].some(id =>
    typeof id !== 'string' || !id.trim() || id.length > 2048 || evidence.has(id)))
    throw Error('missing or repeated first-veto receipt');
  // Remaining contract return includes both dates of the pair and its
  // entire continuation. Actual execution and goals are verified upstream.
  if (!arms.includes(arm) || !Number.isFinite(reward)
    || reward < -2.25 * remaining - .4 * Math.min(slots, remaining) - 1e-9
    || reward > 8.25 * remaining - .4 * Number(arm !== 'skip') + 1e-9)
    throw Error('invalid first-veto arm or return');
  return structuredClone(row);
}

const group = (): Group => ({
  immediate: { count: 0, sum: 0 }, delayed: { count: 0, sum: 0 }, skip: { count: 0, sum: 0 },
});
const law = (pay: boolean): Values => pay
  ? { immediate: 2 / 3, delayed: 1 / 3, skip: 0 }
  : { immediate: 0, delayed: 0, skip: 1 };

function predict(state: Table, input: FirstVetoInput): Prediction {
  const context = bucket(input), stats = state.get(context) ?? group();
  const counts = { immediate: 0, delayed: 0, skip: 0 }, scores = { ...counts };
  for (const arm of arms) {
    const { count, sum } = stats[arm];
    counts[arm] = count;
    scores[arm] = input.forecasts[arm] + tail(input) + sum / (4 + count);
  }
  // Subtract the common tail before rounding. Preserve the arithmetic
  // order of the decision rule even if the horizon is long.
  const gain = charge(input.forecasts)
    + ((2 * stats.immediate.sum / (4 + counts.immediate) + stats.delayed.sum / (4 + counts.delayed)) / 3
      - stats.skip.sum / (4 + counts.skip));
  const covered = arms.every(arm => counts[arm] > 0);
  const pay = covered && Math.round(gain * 1e9) > 0;
  return { context, counts, scores, gain, covered, pay, law: law(pay) };
}

// Replace touched records in a new table. This keeps the frozen phase
// independent and makes both halves of a feedback block visible together.
function update(base: Table, first: FirstVetoFeedback, second: FirstVetoFeedback, swap: boolean) {
  const next = new Map(base);
  function apply({ input, arm }: FirstVetoFeedback, reward: number) {
    const key = bucket(input), old = next.get(key) ?? group();
    const residual = reward - input.forecasts[arm] - tail(input);
    next.set(key, { ...old, [arm]: { count: old[arm].count + 1, sum: old[arm].sum + residual } });
  }
  apply(first, swap ? second.reward : first.reward);
  apply(second, swap ? first.reward : second.reward);
  return next;
}

/** Rebuild by observing the verified prefix in registry order, including
 * null entries. The snapshot describes state and is never trusted as input. */
export function createFirstVetoAdvisor(totalRuns: number) {
  if (!Number.isSafeInteger(totalRuns) || totalRuns < 1 || totalRuns > 10_000)
    throw RangeError('invalid first-veto registry size');
  const trainingRuns = Math.floor(totalRuns / 2);
  let cursor = 0, trainedRows = 0;
  let full: Table = new Map(), shuffled: Table = new Map();
  let frozen: Table | null = trainingRuns ? null : full;
  const pending = new Map<number, FirstVetoFeedback>(), evidence = new Set<string>();

  function observe(index: number, feedback: FirstVetoFeedback | null): void {
    if (cursor >= totalRuns || index !== cursor) throw RangeError('unexpected first-veto cursor');
    if (feedback !== null) {
      const row = checkedFeedback(feedback, evidence);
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
    if (++cursor === trainingRuns) {
      frozen = full;
      pending.clear();
    }
  }

  function propose(input: FirstVetoInput): FirstVetoPlans | null {
    if (cursor >= totalRuns) throw RangeError('first-veto registry exhausted');
    validateInput(input);
    if (!frozen) return null;
    return {
      full: predict(full, input), frozen: predict(frozen, input),
      reset: predict(new Map(), input), shuffled: predict(shuffled, input),
      staticSkip: { pay: false, law: law(false) }, staticPay: { pay: true, law: law(true) },
    };
  }

  function tables(): Omit<FirstVetoSnapshot, 'evidence'> {
    return {
      version: 'first-veto-residual.v1', cursor, totalRuns, trainingRuns, trainedRows,
      full: [...full], frozen: frozen ? [...frozen] : null, shuffled: [...shuffled],
      pending: [...pending],
    };
  }
  // A streaming lock is bounded by the finite context table and horizons.
  // Full receipt identities are compared once on recovery.
  const checkpoint = () => structuredClone({ ...tables(), evidenceCount: evidence.size });
  const snapshot = (): FirstVetoSnapshot => structuredClone({ ...tables(), evidence: [...evidence] });
  return { observe, propose, snapshot, checkpoint };
}
