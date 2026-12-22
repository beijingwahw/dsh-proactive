// Rebuild the wager from terminal labels alone, before seeing the next
// outcome. Neither the recorded wealth nor the fitted mixture enters it.
import { extend, switchingPrefix } from './score-terminal-prefix.mjs';

const version = 'terminal-hull.v1';
const dot = (a, b) => a.reduce((total, x, i) => total + x * b[i], 0);
const rank = x => Math.round(x * 1e9);

function transition(labels) {
  const counts = [.5, .5, .5, .5], last = labels.at(-1);
  let mass = 2;
  for (let i = 1; i < labels.length; i++) {
    if (labels[i - 1] !== last) continue;
    counts[labels[i]]++;
    mass++;
  }
  return counts.map(n => n / mass);
}

// Along S + t(F-S), the derivative of the expected log score decreases
// monotonically. Its zero, or the appropriate endpoint, minimizes KL(Q||P).
function project(q, slow, fast) {
  const direction = fast.map((p, i) => p - slow[i]);
  const mix = t => slow.map((p, i) => (1 - t) * p + t * fast[i]);
  const slope = cells => q.reduce((sum, p, i) => sum + p * direction[i] / cells[i], 0);
  if (direction.every(d => d === 0)) return mix(.5);
  if (slope(slow) <= 0) return slow;
  if (slope(fast) >= 0) return fast;
  let lo = 0, hi = 1;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (slope(mix(mid)) > 0) lo = mid;
    else hi = mid;
  }
  return mix((lo + hi) / 2);
}

// Tracking, clock and constant mixtures share both endpoint histories.
// Bound retained histories even when auditing many distinct calendars.
const replay = new Map();
function reconstruct(weights, labels) {
  const key = JSON.stringify([weights, labels]);
  if (replay.has(key)) return replay.get(key);
  const updates = labels.length - 10;
  let prefix, wealth = 1;
  if (!updates) {
    prefix = labels.reduce(extend, switchingPrefix(weights));
  } else {
    const previous = reconstruct(weights, labels.slice(0, -1)), y = labels.at(-1);
    wealth = previous.forecast.wealth * previous.forecast.factors[y];
    prefix = extend(previous.prefix, y);
  }
  const slow = prefix.models.slow.cells, fast = prefix.models.fast.cells;
  const challenger = transition(labels);
  const projection = project(challenger, slow, fast);
  const raw = challenger.map((q, i) => q / projection[i]);
  const scale = Math.max(1, dot(slow, raw), dot(fast, raw)) * (1 + 1e-12);
  const factors = raw.map(x => x / scale);
  const strength = Math.max(0, Math.min(1, Math.log(wealth) / Math.log(20)));
  const stress = projection.map((p, i) => p + strength * (challenger[i] - p));
  const forecast = { version, updates, challenger, projection, factors, wealth, strength, stress };
  const entry = { prefix, forecast };
  if (replay.size >= 256) replay.delete(replay.keys().next().value);
  replay.set(key, entry);
  return entry;
}

export function hullForecast(prefix) {
  const labels = prefix?.labels, initial = prefix?.models?.slow?.evidence?.[0];
  if (!Array.isArray(labels) || labels.length < 10 || labels.length > 31
    || [...labels].some(y => !Number.isInteger(y) || y < 0 || y > 3)
    || !Array.isArray(initial) || !prefix.models.fast) throw RangeError('invalid terminal hull prefix');
  return structuredClone(reconstruct(initial.map(p => p / 4), labels).forecast);
}

export function challengeDecision(hull, menu, mode = 'adaptive') {
  if (menu === undefined || menu === null) return undefined;
  if (!['adaptive', 'skipOnly', 'always'].includes(mode)) throw RangeError('invalid terminal hull mode');
  const stress = mode === 'skipOnly' ? hull.projection : mode === 'always' ? hull.challenger : hull.stress;
  const stressNet = menu.options.map(o => o === null ? null : dot(o.delta, stress));
  return rankChallenge(menu.probe, stressNet, stressLosses(menu.options, stressNet));
}

function stressLosses(options, stressNet) {
  // A vetoed quote still receives a stress price but cannot compete or
  // set the best attainable payoff. Skipping competes at zero in all worlds.
  const payoffs = options.map((o, i) => o?.eligible ? [o.slowNet, o.fastNet, stressNet[i]] : null);
  payoffs.push([0, 0, 0]);
  const best = [0, 1, 2].map(k => Math.max(...payoffs.map(row => row?.[k] ?? 0)));
  return payoffs.map(row => row && Math.max(...row.map((v, k) => best[k] - v)));
}

function rankChallenge(probe, stressNet, regrets) {
  const choices = [probe, 1 - probe].filter(i => regrets[i] !== null);
  // Preserve the frozen paired choice on grid ties, then prefer the other
  // eligible probe to skipping. Only strictly lower regret displaces it.
  const winner = [...choices, 2].reduce((i, j) => rank(regrets[j]) < rank(regrets[i]) ? j : i);
  const assignmentLaw = winner === 2
    ? { skip: 1, delayed: 0, immediate: 0 } : { skip: .25, delayed: .25, immediate: .5 };
  return { probe: winner === 2 ? probe : winner, skip: choices.length > 0 && winner === 2,
    stressNet, regrets, assignmentLaw };
}

const fields = (obj, names) => obj !== null && typeof obj === 'object' && !Array.isArray(obj)
  && Reflect.ownKeys(obj).length === names.length && names.every(k => Object.hasOwn(obj, k));
const near = (x, y) => Number.isFinite(x) && Number.isFinite(y)
  && Math.abs(x - y) <= 1e-9 * Math.max(1, Math.abs(y));
function vector(a, b, n, nullable = 0) {
  if (![a, b].every(v => Array.isArray(v) && v.length === n && Reflect.ownKeys(v).length === n + 1)) return false;
  for (let i = 0; i < n; i++) {
    if (!Object.hasOwn(a, i) || !Object.hasOwn(b, i)) return false;
    if (i < nullable && a[i] === null && b[i] === null) continue;
    if (!near(a[i], b[i])) return false;
  }
  return true;
}

export function matchesHull(actual, expected, menu) {
  if (expected === undefined) return actual === undefined;
  const vectors = ['challenger', 'projection', 'factors', 'stress'];
  const keys = ['version', 'updates', ...vectors, 'wealth', 'strength'];
  if (expected?.decision !== undefined) keys.push('decision');
  if (!fields(actual, keys) || !fields(expected, keys) || actual.version !== version || expected.version !== version
    || !Number.isInteger(expected.updates) || expected.updates < 0 || expected.updates > 21
    || actual.updates !== expected.updates
    || !Number.isFinite(actual.wealth) || !(actual.wealth > 0) || Math.abs(actual.wealth / expected.wealth - 1) > 1e-9
    || (actual.wealth >= 20) !== (expected.wealth >= 20)
    || !near(actual.strength, expected.strength) || actual.strength < 0 || actual.strength > 1
    || !vectors.every(k => vector(actual[k], expected[k], 4))) return false;
  if (expected.decision === undefined) return menu === undefined;
  const a = actual.decision, b = expected.decision, names = ['probe', 'skip', 'stressNet', 'regrets', 'assignmentLaw'];
  const arms = ['skip', 'delayed', 'immediate'];
  if (!menu || !fields(a, names) || !fields(b, names) || ![0, 1].includes(b.probe) || a.probe !== b.probe
    || !fields(a.assignmentLaw, arms) || !arms.every(k => a.assignmentLaw[k] === b.assignmentLaw[k])
    || typeof b.skip !== 'boolean' || a.skip !== b.skip
    || !vector(a.stressNet, b.stressNet, 2, 2) || !vector(a.regrets, b.regrets, 3, 2)) return false;
  // Numerical tolerance must not hide a different winner on the pricing
  // grid, even if just one stored loss or conditional value was changed.
  const derived = challengeDecision(actual, menu);
  return vector(a.stressNet, derived.stressNet, 2, 2)
    && [a.regrets, stressLosses(menu.options, a.stressNet), derived.regrets].every(losses => {
      const winner = rankChallenge(menu.probe, a.stressNet, losses);
      return vector(a.regrets, losses, 3, 2) && a.probe === winner.probe && a.skip === winner.skip;
    });
}

// Score the forecasts actually frozen at dispatch, including non-purchase
// days. Reconstruct a second series solely for admission. A result on the
// last date settles the wager without inventing a twenty-second choice.
export function scoreHullCalendar(events) {
  if (events.length !== 31) throw Error('incomplete-hull-calendar');
  const initial = events[10].originalReceipt.context.adaptiveWindow.windowTransfer.weights;
  let prefix = switchingPrefix(initial), wealth = 1, peak = 1;
  const rows = [];
  for (const [index, event] of events.entries()) {
    const { task, observation, baseline } = event.evidence.raw;
    const { adaptiveWindow: w } = event.originalReceipt.context;
    const evaluation = index >= 10;
    if (task.phase !== (evaluation ? 'eval' : 'train') || !(observation.at <= task.deadlineAt)
      || typeof event.evidence.verdict.goalAchieved !== 'boolean') throw Error('missing-hull-outcome');
    if (evaluation) {
      const predicted = hullForecast(prefix);
      const decision = challengeDecision(predicted, w.pairedSource);
      if (!matchesHull(w.hull, decision ? { ...predicted, decision } : predicted, w.pairedSource)
        || !vector(w.cells, prefix.cells, 4) || !vector(w.tracking.slowCells, prefix.models.slow.cells, 4)
        || !vector(w.tracking.fastCells, prefix.models.fast.cells, 4)
        || Math.abs(w.hull.wealth / wealth - 1) > 1e-9) throw Error('inconsistent-hull-prefix');
    }
    const y = 2 * Number(baseline.root !== observation.files.root)
      + Number(baseline.secondary !== observation.files.secondary);
    if (evaluation) {
      const { hull, tracking } = w;
      const endpoints = [tracking.slowCells, tracking.fastCells];
      if (endpoints.some(cells => dot(cells, hull.factors) > 1 + 1e-14)
        || hull.factors.some(x => !(x > 0))) throw Error('invalid-hull-factor');
      const forecasts = { slow: endpoints[0], fast: endpoints[1], mixture: w.cells, projection: hull.projection,
        challenger: hull.challenger, stress: hull.stress };
      const scores = Object.fromEntries(Object.entries(forecasts).map(([model, cells]) => {
        if (cells.some(p => !(p > 0 && p < 1)) || !near(cells.reduce((a, b) => a + b), 1))
          throw Error('invalid-hull-distribution');
        const brier = cells.reduce((s, p, j) => s + (p - Number(j === y)) ** 2, 0);
        return [model, { logLoss: -Math.log(cells[y]), brier }];
      }));
      const before = wealth;
      wealth *= hull.factors[y];
      peak = Math.max(peak, wealth);
      rows.push({ taskId: event.taskId, y, scores, before, after: wealth, strength: hull.strength,
        opportunity: !!hull.decision, riskSkip: !!hull.decision?.skip });
    }
    prefix = extend(prefix, y);
  }
  if (Math.abs(hullForecast(prefix).wealth / wealth - 1) > 1e-9) throw Error('unsettled-terminal-wager');
  const means = Object.fromEntries(Object.keys(rows[0].scores).map(model => {
    const mean = key => rows.reduce((s, row) => s + row.scores[model][key], 0) / rows.length;
    return [model, { logLoss: mean('logLoss'), brier: mean('brier') }];
  }));
  const against = Object.fromEntries(['slow', 'fast', 'mixture', 'projection'].map(key =>
    [key, { logLoss: means.challenger.logLoss - means[key].logLoss,
      brier: means.challenger.brier - means[key].brier }]));
  return { version, count: rows.length, means, challengerMinusReference: against, rows, finalWealth: wealth, peak,
    firstCrossingAfter: rows.find(r => r.after >= 20)?.taskId ?? null,
    firstFullStrengthDecision: rows.find(r => r.before >= 20 && r.opportunity)?.taskId ?? null,
    scope: 'Four-class terminal forecasts, mean log loss in nats and Brier sum. The threshold is a model diagnostic. No claim of calibrated significance on reused calendars.',
    promotionAuthorized: false };
}
