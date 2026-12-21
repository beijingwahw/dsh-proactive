import { FILE_INFORMATION_COST, VALID_CONFIG_CHANGE_CONTRACT as goal } from './file-change-contract.js';
import { fileActionDistribution } from './file-action-sampling.js';
import { posterior } from './file-inspection-design.js';

const H = fileActionDistribution(['s0', 's1'], 's0').probabilities.s0;
const L = fileActionDistribution(['s0', 's1'], 's1').probabilities.s0;
const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);
const tolerance = 1e-10;
const baseCost = goal.reasoning + goal.waitPerMs * goal.maxWindowMs + goal.action + goal.verification + goal.failedGoal;
export type InspectionBelief = { cells: number[][]; weights: number[] };
type Branch = { p: number; direct: number; extra: number };

function law(w: number[], n: number) {
  if (!Array.isArray(w) || !n || w.length !== n || !Array.from(w).every(x => Number.isFinite(x) && x > 0) ||
      Math.abs(sum(w) - 1) > tolerance) throw Error('invalid joint inspection belief');
}

function forecast({ cells, weights }: InspectionBelief) {
  return [0, 1, 2, 3].map(z => sum(cells.map((q, i) => q[z] * weights[i])));
}

// 0,1 dispatch directly. 2,3 inspect the corresponding first role before dispatch.
function credits(q: number[]) {
  return [0, 1, 2, 3].map(action => {
    const f = action % 2;
    const success = q[3] + H * q[2 - f] + (1 - (action >= 2 ? L : H)) * q[1 + f];
    return (goal.benefit + goal.failedGoal) * success - baseCost - (action >= 2 ? FILE_INFORMATION_COST : 0);
  });
}

// Group by precisely the observed bits. Dispatch probabilities within a
// group are independent of the latent component and cancel in Bayes' rule.
function transitions(b: InspectionBelief, q: number[], action: number, learnPairs: boolean): Branch[] {
  const f = action % 2;
  const paid = action >= 2;
  const out: Branch[] = [];
  function add(p: number, role: number, hit: boolean, disclosed: boolean | null) {
    const weights = posterior(b.cells, b.weights, { role, hit, disclosed });
    const [a, c, x, y] = credits(forecast({ cells: b.cells, weights }));
    const direct = Math.max(a, c);
    out.push({ p, direct, extra: Math.max(0, Math.max(x, y) - direct) });
  }
  // Suppressing all extra bits retains the same-draw direct observation
  // (including first-role failure when a probe redirects the action).
  for (const hit of [true, false]) {
    const k = hit ? 2 - f : 0;
    const m = q[k] + q[k + 1 + f];
    if (!paid || !learnPairs) {
      add(H * m, f, hit, null);
      add((1 - H) * (hit ? q[3] + q[1 + f] : q[0] + q[2 - f]), 1 - f, hit, null);
    } else {
      const cut = hit ? H : L;
      add(cut * m, f, hit, null);
      add((1 - cut) * q[k], f, hit, false);
      add((1 - cut) * q[k + 1 + f], f, hit, true);
    }
  }
  if (Math.abs(sum(out.map(x => x.p)) - 1) > tolerance) throw Error('incomplete transition');
  return out;
}

// E[max_j extra_j] via a sweep over the finite supports of independent
// streams. The next date has its own single read and may leave it unused.
function continuation(laws: Branch[][]) {
  let value = sum(laws.map(law => sum(law.map(x => x.p * x.direct))));
  const cdf = laws.map(() => 0);
  const events = laws.flatMap((law, j) => law.map(x => ({ ...x, j }))).sort((a, b) => a.extra - b.extra);
  let prev = 0;
  for (const e of events) {
    if (e.extra > prev) value += (e.extra - prev) * (1 - cdf.reduce((a, b) => a * b, 1));
    prev = e.extra;
    cdf[e.j] += e.p;
  }
  return value;
}

/** Exact finite-model planning for one or two dates. Each date admits at
 * most one inspection across all streams. Enumerate every joint first-role
 * vector today, factor the optimized recourse tomorrow. No longer-horizon bound. */
export function planJointInspection(beliefs: InspectionBelief[], horizon: 1 | 2, learnPairs = true, start = 0) {
  if (!Array.isArray(beliefs) || !beliefs.length || beliefs.length > 8 ||
      !Number.isInteger(start) || start < 0 || start >= beliefs.length ||
      (horizon !== 1 && horizon !== 2) || typeof learnPairs !== 'boolean') throw Error('invalid joint planning request');
  const n = beliefs.length;
  const forecasts = Array.from(beliefs, b => {
    if (!b || !Array.isArray(b.cells)) throw Error('missing inspection belief');
    law(b.weights, b.cells.length);
    for (const row of b.cells) law(row, 4);
    const joint = forecast(b);
    const now = credits(joint);
    const laws = horizon === 2 ? now.map((_, a) => transitions(b, joint, a, learnPairs)) : [];
    return { joint, now, laws };
  });
  const candidates = [];
  // Break numerical ties by no read, rotating stream order, then ordering
  // the more likely valid role first. This also fixes the myopic control.
  const priority = forecasts.map(q => Number(q.joint[1] > q.joint[2] + 1e-12));
  for (let k = -1; k < n; k++) {
    const selected = k < 0 ? null : (k + start) % n;
    for (let mask = 0; mask < 2 ** n; mask++) {
      const actions = priority.map((f, j) => (f ^ ((mask >> j) & 1)) + 2 * Number(j === selected));
      const now = sum(actions.map((a, j) => forecasts[j].now[a]));
      const next = horizon === 1 ? 0 : continuation(actions.map((a, j) => forecasts[j].laws[a]));
      if (!Number.isFinite(now + next)) throw Error('nonfinite joint utility');
      candidates.push({ actions, selected, now, next, value: now + next });
    }
  }
  const best = Math.max(...candidates.map(c => c.value));
  const chosen = candidates.findIndex(c => c.value >= best - tolerance);
  return { version: 'joint-inspection.v1' as const, horizon, learnPairs, start,
    forecasts: forecasts.map(x => x.joint), candidates, chosen,
    probabilities: candidates.map((_, i) => Number(i === chosen)) };
}
