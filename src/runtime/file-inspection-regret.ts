import { FILE_ACTION_GRID as grid, validateFileActionDraw } from './file-action-sampling.js';
import { planJointInspection, type InspectionBelief } from './file-inspection-joint.js';

// Freeze each candidate payoff to a microcredit before comparing models.
// BigInt cross products and a rational nearest-grid rule avoid two
// scorers producing different propensities near a rounding boundary.
const scale = 1_000_000;
type Law = { actions: number[]; direct: number; paired: number };
type IndexWeight = { left: number; right: number; cells: number };

/** Two candidate laws for the same archive, common actions and costs.
 * Randomize over at most two vectors. The continuous optimum is attained
 * at a vertex or at equal regret on a segment of the lower convex hull.
 * Round the best segment to an even count so a half-mixture fits the
 * existing 48-bit draw exactly. This is a model bound, not a loss limit. */
export function regretEnvelope(actions: Law[]) {
  if (!Array.isArray(actions) || !actions.length || actions.length > 2304 ||
      !Array.from(actions).every(a => a && [a.paired, a.direct].every(x => Number.isFinite(x) && Math.abs(x) <= 128)))
    throw Error('invalid payoff table');
  const width = actions[0].actions?.length;
  if (!width || width > 8 || !actions.every(a => Array.isArray(a.actions) && a.actions.length === width &&
      Array.from(a.actions).every(x => Number.isInteger(x) && x >= 0 && x <= 3) &&
      a.actions.filter(x => x >= 2).length <= 1) ||
      new Set(actions.map(a => a.actions.join(','))).size !== actions.length) throw Error('invalid joint vectors');
  const rounded = actions.map(a => ({direct: Math.round(a.direct*scale), paired: Math.round(a.paired*scale)}));
  const direct = Math.max(...rounded.map(x => x.direct));
  const paired = Math.max(...rounded.map(x => x.paired));
  const loss = rounded.map((a, i) => ({ i, x: direct - a.direct, y: paired - a.paired }));
  type Point = typeof loss[number];
  const hull: Point[] = [];
  for (const point of [...loss].sort((a,b) => a.x-b.x || a.y-b.y || a.i-b.i)) {
    if (hull.length && point.y >= hull[hull.length - 1].y) continue;
    while (hull.length > 1) {
      const a = hull[hull.length - 2], b = hull[hull.length - 1];
      if (BigInt(b.x-a.x)*BigInt(point.y-a.y) > BigInt(b.y-a.y)*BigInt(point.x-a.x)) break;
      hull.pop();
    }
    hull.push(point);
  }
  const worst = loss.map(p => Math.max(p.x,p.y));
  const pure = worst.indexOf(Math.min(...worst));
  let continuous = worst[pure];
  let support: IndexWeight = { left: pure, right: pure, cells: grid };
  for (let k = 1; k < hull.length; k++) {
    const a = hull[k-1], b = hull[k];
    const u = a.y-a.x, v = b.x-b.y;
    if (u <= 0 || v <= 0) continue;
    const num = BigInt(v)*BigInt(a.x)+BigInt(u)*BigInt(b.x), den = BigInt(u+v);
    if (num < BigInt(worst[pure])*den) {
      continuous = Number(num)/Number(den);
      support = { left: a.i, right: b.i, cells: 2*Number((BigInt(v)*BigInt(grid)+den)/(2n*den)) };
    }
  }
  const probabilities = loss.map(({i}) => (i === support.left ? support.cells/grid : 0) +
    (i === support.right ? 1-support.cells/grid : 0));
  const expected = (key: 'x' | 'y') => loss.reduce((s,p) => s + probabilities[p.i]*p[key], 0);
  const regrets = [expected('x')/scale,expected('y')/scale];
  if (Math.max(...regrets) > continuous/scale+1e-10) throw Error('inconsistent regret bound');
  return { support, probabilities, regrets, continuous: continuous/scale, pure,
    pureLoss: worst[pure]/scale, direct: direct/scale, paired: paired/scale };
}

export function inspectionMenu(direct: InspectionBelief[], paired: InspectionBelief[], start: number) {
  if (direct.length !== paired.length) throw Error('unaligned sources');
  const d = planJointInspection(direct,1,false,start);
  const p = planJointInspection(paired,1,false,start);
  const index = new Map(p.candidates.map((c,i) => [c.actions.join(','),i]));
  const table = d.candidates.map(c => {
    const alt = index.get(c.actions.join(','));
    if (alt === undefined) throw Error('unmatched joint action');
    return { actions: c.actions, direct: c.now, paired: p.candidates[alt].now };
  });
  const envelope = regretEnvelope(table);
  const pairedBest = table.findIndex(c => c.actions.join(',') === p.candidates[p.chosen].actions.join(','));
  const mean = table.map(c => (c.direct+c.paired)/2);
  const peak = Math.max(...mean);
  const average = mean.findIndex(v => v >= peak-1e-10);
  return { table, envelope, direct: d.chosen, paired: pairedBest, average,
    predictions: {direct: d.forecasts, paired: p.forecasts} };
}

export type MenuMode = 'minimax' | 'behavior' | 'direct' | 'paired' | 'pure' | 'average';

export function sampleMenu(menu: ReturnType<typeof inspectionMenu>, mode: MenuMode, draw: number) {
  validateFileActionDraw(draw);
  const {envelope: e, table} = menu;
  const probabilities = table.map((_,i) => {
    switch (mode) {
      case 'minimax': return e.probabilities[i];
      case 'behavior': return (e.probabilities[i]+Number(i===menu.direct))/2;
      case 'direct': case 'paired': case 'average': return Number(i===menu[mode]);
      case 'pure': return Number(i===e.pure);
      default: throw Error('unknown menu mode');
    }
  });
  let count = 0, choice = -1;
  probabilities.forEach((p,i) => {
    if (!Number.isSafeInteger(p*grid) || p < 0 || p > 1) throw Error('invalid grid mass');
    count += p*grid;
    if (choice < 0 && draw < count) choice = i;
  });
  if (count !== grid || choice < 0) throw Error('missing probability mass');
  return {choice,probabilities};
}
