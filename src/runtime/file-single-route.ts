// A single draw controls all 21 evaluation dates. No counterfactual labels,
// panel IDs or future dates are accepted by this learner.
import { isDeepStrictEqual as equal } from 'node:util';
import { createRouteMemory, type RoutePlans } from './file-route-memory.js';

type Arm = 'guarded' | 'priced';
type Arms<T> = Record<Arm, T>;
type Context = 'root' | 'secondary' | 'tie';
type History = { n: number; sum: number; mass: number; recent: number; last: number };
type Cell = Arms<History> & { edge: number; last: number };
type Table = Map<Context, Cell>;

export type SingleFeedback = {
  index: number; runId: string; context: Context; selected: Arm; propensity: number; reward: number; head: string;
};
type Forecast = {
  counts: Arms<number>; allHistory: Arms<number>; recent: Arms<number>;
  equalWeight: Arms<number>; estimates: Arms<number>; recentWeight: number;
};
type Rule = 'full' | 'allHistory' | 'recent' | 'equalWeight' | 'frozen' | 'reset' | 'shuffled'
  | 'alwaysGuarded' | 'alwaysPriced';
export type SinglePlans = {
  context: Context; full: Forecast; frozen: Forecast; shuffled: Forecast; probabilities: Record<Rule, number>;
};
type Observation = { feedback: SingleFeedback; plans: SinglePlans | RoutePlans };

const arms = <T>(make: (key: Arm) => T): Arms<T> => ({ guarded: make('guarded'), priced: make('priced') });
const blank = (): Cell => ({
  ...arms(() => ({ n: 0, sum: 0, mass: 0, recent: 0, last: 0 })), edge: 0, last: 0,
});
const age = (last: number, now: number) => 2 ** ((last - now) / 4);

export function singleTrainingContext(changes: readonly number[]): Context {
  if (changes.length !== 10 || changes.some(v => !Number.isSafeInteger(v) || v < 0 || v > 3))
    throw Error('expected ten observed two-file training windows');
  const gap = changes.reduce((n, pair) => n + (pair >> 1) - (pair & 1), 0);
  return gap === 0 ? 'tie' : gap > 0 ? 'root' : 'secondary';
}

function forecasts(table: Table, context: Context, index: number): Forecast {
  const cell = table.get(context) ?? blank();
  // Four prior calendars at the midpoint of the contract return bounds.
  const counts = arms(a => cell[a].n);
  const allHistory = arms(a => (244 + cell[a].sum) / (4 + counts[a]));
  const recent = arms(a => {
    const arm = cell[a], d = age(arm.last, index);
    return (244 + arm.recent * d) / (4 + arm.mass * d);
  });
  const advantage = cell.edge * age(cell.last, index);
  const recentWeight = .5 + .4 * advantage / (1 + Math.abs(advantage));
  const combine = (w: number) => arms(a => allHistory[a] + w * (recent[a] - allHistory[a]));
  return { counts, allHistory, recent, recentWeight, equalWeight: combine(.5), estimates: combine(recentWeight) };
}

function admit(table: Table, row: Observation, reward: number, shuffled: boolean) {
  const { context, index, selected, propensity } = row.feedback;
  const cell = table.get(context) ?? blank(), arm = cell[selected];
  const d = age(arm.last, index);
  const prediction = 'legacy' in row.plans ? row.plans.legacy : shuffled ? row.plans.shuffled : row.plans.full;
  const error = (y: number) => Math.abs(y - reward);
  const gap = (error(prediction.allHistory[selected]) - error(prediction.recent[selected])) / 10.5;
  // The observed error difference estimates a 50:50 reference mixture.
  // Both forecasts come from the original lock, even for a delayed pair.
  const edge = cell.edge * age(cell.last, index) + Math.max(-1, Math.min(1, gap)) * (.5 / propensity);
  table.set(context, { ...cell, edge, last: index, [selected]: {
    n: arm.n + 1, sum: arm.sum + reward, mass: arm.mass * d + 1, recent: arm.recent * d + reward, last: index,
  } });
}

export function createSingleRouter(totalRuns: number, version: 'single-route.v1' | 'single-route.v2' = 'single-route.v1') {
  if (version !== 'single-route.v1' && version !== 'single-route.v2') throw Error('invalid single-route version');
  if (!Number.isSafeInteger(totalRuns) || totalRuns < 1 || totalRuns > 10_000) throw RangeError('invalid schedule');
  const cut = Math.floor(totalRuns / 2), full: Table = new Map(), shuffled: Table = new Map();
  const evidence = new Set<string>();
  const contrast = version === 'single-route.v2' ? createRouteMemory(cut) : null;
  let cursor = 0, frozen: Table | null = cut ? null : new Map(), pending: Observation | null = null;
  let lock: { runId: string; plans: SinglePlans | RoutePlans; selected?: Arm } | undefined;

  function commit(runId: string, context: Context): SinglePlans | RoutePlans {
    if (cursor >= totalRuns || lock || !['root', 'secondary', 'tie'].includes(context)
      || typeof runId !== 'string' || !/^[a-f0-9]{32}$/.test(runId) || evidence.has(runId))
      throw Error('invalid or repeated single-route decision');
    const model = forecasts(full, context, cursor);
    if (contrast) {
      const plans = contrast.propose(context, cursor, model);
      lock = { runId, plans };
      return structuredClone(plans);
    }
    const control = forecasts(shuffled, context, cursor);
    const fixed = frozen ? forecasts(frozen, context, cut) : model;
    function law(f: Forecast, values = f.estimates) {
      if (cursor < cut || f.counts.guarded < 2 || f.counts.priced < 2) return .5;
      const delta = Math.round((values.guarded - values.priced) * 1e9);
      return delta === 0 ? .5 : delta > 0 ? .75 : .25;
    }
    const probabilities = { full: law(model), allHistory: law(model, model.allHistory), recent: law(model, model.recent),
      equalWeight: law(model, model.equalWeight), frozen: law(fixed), reset: .5, shuffled: law(control),
      alwaysGuarded: 1, alwaysPriced: 0 };
    const plans = { context, full: model, frozen: fixed, shuffled: control, probabilities };
    lock = { runId, plans };
    return structuredClone(plans);
  }

  function assign(draw: number): Arm {
    if (!lock || lock.selected || !Number.isSafeInteger(draw) || draw < 0 || draw >= 2 ** 48)
      throw Error('unbound or repeated route draw');
    lock.selected = draw < lock.plans.probabilities.full * 2 ** 48 ? 'guarded' : 'priced';
    return lock.selected;
  }

  function observe(row: SingleFeedback) {
    if (!lock?.selected || !row) throw Error('no committed route');
    const { runId, plans, selected } = lock, { reward, head } = row;
    const propensity = selected === 'guarded' ? plans.probabilities.full : 1 - plans.probabilities.full;
    if (!equal(row, { index: cursor, runId, context: plans.context, selected, propensity, reward, head })
      || !Number.isFinite(reward) || reward < -51.25 || reward > 173.25 || Math.round(reward * 20) / 20 !== reward
      || typeof head !== 'string' || !/^[a-f0-9]{64}$/.test(head) || evidence.has(head))
      throw Error('invalid executed-route feedback');
    const now = { feedback: structuredClone(row), plans };
    if (contrast && 'legacy' in plans) contrast.observe(plans, now.feedback);
    if (pending) {
      admit(full, pending, pending.feedback.reward, false);
      admit(full, now, reward, false);
      if (!contrast) {
        admit(shuffled, pending, reward, true);
        admit(shuffled, now, pending.feedback.reward, true);
      }
      pending = null;
    } else pending = now;
    evidence.add(runId);
    evidence.add(head);
    lock = undefined;
    if (++cursor === cut) {
      if (!contrast) frozen = new Map(full);
      pending = null;
    }
  }

  function state() {
    if (lock) throw Error('unsettled route cannot advance the recovery prefix');
    if (contrast) return { version: 'single-memory.v2', totalRuns, cursor, legacy: [...full], ...contrast.state() };
    return { version: 'single-memory.v1', totalRuns, cursor, full: [...full], shuffled: [...shuffled],
      frozen: frozen && [...frozen], pending };
  }
  const snapshot = () => structuredClone({ ...state(), evidence: [...evidence] });
  const checkpoint = () => structuredClone({ ...state(), evidenceCount: evidence.size });
  return { commit, assign, observe, snapshot, checkpoint };
}
