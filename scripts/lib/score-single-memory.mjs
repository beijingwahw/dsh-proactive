// Reconstruct the pre-draw forecasts from completed calendars only. No live
// learner, saved memory table or unselected calendar return is consulted.
import { createRouteMemory } from './score-route-memory.mjs';
const arms = ['guarded', 'priced'];
const fields = ['index', 'runId', 'context', 'selected', 'propensity', 'reward', 'head'];
const both = f => ({ guarded: f('guarded'), priced: f('priced') });
const empty = () => ({
  ...both(() => ({ n: 0, sum: 0, mass: 0, recent: 0, last: 0 })), edge: 0, last: 0,
});
const decay = (last, now) => 2 ** ((last - now) / 4);
const exact = (row, keys) => row !== null && typeof row === 'object' && !Array.isArray(row)
  && Reflect.ownKeys(row).length === keys.length && keys.every(key => {
    const field = Object.getOwnPropertyDescriptor(row, key);
    return field?.enumerable && 'value' in field;
  });

function matches(row, expected) {
  if (typeof expected !== 'object') return Object.is(row, expected);
  const keys = Object.keys(expected);
  return exact(row, keys) && keys.every(key => matches(row[key], expected[key]));
}

function forecast(cell = empty(), at) {
  const counts = both(a => cell[a].n);
  // Four prior observations at the midpoint of the registered return range.
  const allHistory = both(a => (244 + cell[a].sum) / (4 + counts[a]));
  const recent = both(a => {
    const { last, mass, recent } = cell[a], d = decay(last, at);
    return (244 + recent * d) / (4 + mass * d);
  });
  const blend = weight => both(a => allHistory[a] + weight * (recent[a] - allHistory[a]));
  const edge = cell.edge * decay(cell.last, at);
  const recentWeight = .5 + .4 * edge / (1 + Math.abs(edge));
  return { counts, allHistory, recent, equalWeight: blend(.5), estimates: blend(recentWeight), recentWeight };
}

function distribution(training, full, frozen, shuffled) {
  const guarded = (prediction, values = prediction.estimates) => {
    if (training || arms.some(a => prediction.counts[a] < 2)) return .5;
    const difference = Math.round((values.guarded - values.priced) * 1e9);
    return difference === 0 ? .5 : difference > 0 ? .75 : .25;
  };
  return { full: guarded(full), allHistory: guarded(full, full.allHistory), recent: guarded(full, full.recent),
    equalWeight: guarded(full, full.equalWeight), frozen: guarded(frozen), reset: .5, shuffled: guarded(shuffled),
    alwaysGuarded: 1, alwaysPriced: 0 };
}

function update(table, feedback, prediction, reward) {
  const { context, selected, index, propensity } = feedback;
  const cell = table.get(context) ?? empty(), arm = cell[selected];
  const d = decay(arm.last, index);
  arm.n++;
  arm.sum += reward;
  arm.mass = arm.mass * d + 1;
  arm.recent = arm.recent * d + reward;
  arm.last = index;
  const error = values => Math.abs(values[selected] - reward);
  const improvement = (error(prediction.allHistory) - error(prediction.recent)) / 10.5;
  cell.edge = cell.edge * decay(cell.last, index) + Math.max(-1, Math.min(1, improvement)) * (.5 / propensity);
  cell.last = index;
  table.set(context, cell);
}

export function createSingleReplay(totalRuns, version = 'single-route.v1') {
  if (!['single-route.v1', 'single-route.v2'].includes(version)) throw Error('invalid-single-route-version');
  const contrast = version === 'single-route.v2' ? createRouteMemory(totalRuns) : null;
  if (!Number.isSafeInteger(totalRuns) || totalRuns < 1 || totalRuns > 10_000)
    throw RangeError('invalid single-calendar registry size');
  const cut = Math.floor(totalRuns / 2);
  const full = new Map(), shuffled = new Map(), evidence = new Set();
  let cursor = 0, frozen = cut === 0 ? new Map() : null, pending = null;

  function accept(plans, feedback) {
    if (cursor >= totalRuns || !exact(feedback, fields)) throw Error('unexpected single-calendar feedback');
    const { index, context, selected, runId, head, reward, propensity } = feedback;
    if (!Object.is(index, cursor) || !['root', 'secondary', 'tie'].includes(context) || !arms.includes(selected)
      || typeof runId !== 'string' || !/^[a-f0-9]{32}$/.test(runId) || evidence.has(runId)
      || typeof head !== 'string' || !/^[a-f0-9]{64}$/.test(head) || evidence.has(head)
      || !Number.isFinite(reward) || reward < -51.25 || reward > 173.25
      || Math.round(reward * 20) / 20 !== reward)
      throw Error('invalid single-calendar observation');

    const current = forecast(full.get(context), index);
    if (contrast) {
      contrast.accept(plans, feedback, current);
      // Legacy is an advice stream on the actual v2 assignments. Its own
      // proposed probabilities never replace those that generated the data.
      if (pending) {
        update(full, pending.feedback, pending.plans.legacy, pending.feedback.reward);
        update(full, feedback, plans.legacy, reward);
        pending = null;
      } else pending = structuredClone({ feedback, plans });
      evidence.add(runId);
      evidence.add(head);
      if (++cursor === cut) pending = null;
      return;
    }
    const fixed = frozen === null ? current : forecast(frozen.get(context), cut);
    const swapped = forecast(shuffled.get(context), index);
    const probabilities = distribution(index < cut, current, fixed, swapped);
    if (!matches(plans, { context, full: current, frozen: fixed, shuffled: swapped, probabilities })
      || propensity !== (selected === 'guarded' ? probabilities.full : 1 - probabilities.full))
      throw Error('unmatched single-calendar forecast or propensity');

    // Both decisions precede either update. The control exchanges only the
    // realized rewards, retaining each decision's own context and forecasts.
    if (pending === null) pending = structuredClone({ feedback, plans });
    else {
      const first = pending.feedback;
      update(full, first, pending.plans.full, first.reward);
      update(full, feedback, current, reward);
      update(shuffled, first, pending.plans.shuffled, reward);
      update(shuffled, feedback, swapped, first.reward);
      pending = null;
    }
    evidence.add(runId);
    evidence.add(head);
    if (++cursor === cut) {
      pending = null;
      frozen = structuredClone(full);
    }
  }

  function state() {
    if (contrast) return { version: 'single-memory.v2', totalRuns, cursor, legacy: [...full], ...contrast.state() };
    return { version: 'single-memory.v1', totalRuns, cursor, full: [...full], shuffled: [...shuffled],
      frozen: frozen === null ? null : [...frozen], pending };
  }
  const snapshot = () => structuredClone({ ...state(), evidence: [...evidence] });
  const checkpoint = () => structuredClone({ ...state(), evidenceCount: evidence.size });
  return { accept, snapshot, checkpoint };
}
