import { createHash } from 'node:crypto';
import type { ScopeWindowEvidence } from '../scope-window.js';
import { priceActiveInformation } from './active-information-value.js';
import { fileActionDistribution } from './file-action-sampling.js';
import { TerminalHull } from './file-terminal-hull.js';
import { FILE_CHANGE_CONTRACT as tariff, FILE_INFORMATION_COST as fee, type FileLearningMode } from './file-change-contract.js';

export const ADAPTIVE_WINDOW = 'adaptive-window-budget.v1' as const;
export const ADAPTIVE_SIGNAL = 'adaptive-window-budget.v2' as const;
export function isAdaptiveWindow(rule: unknown): rule is typeof ADAPTIVE_WINDOW | typeof ADAPTIVE_SIGNAL {
  return rule === ADAPTIVE_WINDOW || rule === ADAPTIVE_SIGNAL;
}
const risks = [0, 1 / 64, 1 / 8, 1 / 2] as const;
const cells = [0, 1, 2, 3] as const; // 00, 01, 10, 11 in the registered scope order
type Rows = { counts: number[]; weights: number[] }[];
type SwitchingFilter = { slow: Rows; fast: Rows; joint: number[][]; mixed: Rows };
type Filter = Rows | SwitchingFilter;
const switchRates = [0, 1 / 16, 1 / 4];
const rowsOf = (filter: Filter) => Array.isArray(filter) ? filter : filter.mixed;
const sum = (values: number[]) => values.reduce((x, y) => x + y, 0);
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const predictive = (state: Filter) => {
  const filter = rowsOf(state);
  const law = [0, 0, 0, 0];
  for (let r = 0; r < filter.length; r++) {
    const { counts, weights } = filter[r];
    const scale = sum(weights) / (r + 2);
    for (const y of cells) law[y] += scale * (counts[y] + .5);
  }
  return law;
};

// At a boundary, all paths of age r have the same r suffix counts. Keep
// the joint mass of age and change rate. A restart forgets the counts but
// preserves evidence about the rate. No hard switch or fitted expiry timer.
function renew(filter: Rows, y: number): Rows {
  const restart = risks.map(() => 0);
  const next: Rows = [{ counts: [0, 0, 0, 0], weights: restart }];
  let evidence = 0;
  for (let r = 0; r < filter.length; r++) {
    const counts = filter[r].counts.slice();
    const likelihood = (counts[y] + .5) / (r + 2);
    counts[y]++;
    const weights = filter[r].weights.map((prior, i) => {
      const mass = prior * likelihood;
      evidence += mass;
      restart[i] += mass * risks[i];
      return mass * (1 - risks[i]);
    });
    next.push({ counts, weights });
  }
  if (!(evidence > 0) || !Number.isFinite(evidence)) throw Error('invalid file window evidence mass');
  for (const row of next) for (let i = 0; i < risks.length; i++) row.weights[i] /= evidence;
  return next;
}

// Experts see the same terminal labels. Their suffix counts coincide for
// every age, but the posterior mass of each age and hazard need not agree.
// Use the mixture for the current action and open-loop tail only. Keep both
// experts intact so that the next real or hypothetical label can rescore them.
function blend(slow: Rows, fast: Rows, joint: number[][]): SwitchingFilter {
  const share = sum(joint.map(row => row[0]));
  const mixed = slow.map(({ counts, weights }, r) => ({
    counts, weights: weights.map((w, i) => share * w + (1 - share) * fast[r].weights[i]),
  }));
  return { slow, fast, joint, mixed };
}

function cold(prior?: WindowTransfer): Filter {
  const slow = [{ counts: [0, 0, 0, 0], weights: prior ? [...prior.weights] : risks.map(() => 1 / risks.length) }];
  if (!prior || prior.version === 'window-transfer.v1') return slow;
  const fast = [{ counts: [0, 0, 0, 0], weights: [0, 0, 0, 1] }];
  return blend(slow, fast, [.5, .25, .25].map(p => [.75 * p, .25 * p]));
}

function advance(state: Filter, y: number): Filter {
  if (Array.isArray(state)) return renew(state, y);
  const { slow, fast } = state;
  let { joint } = state;
  // Common training fits both experts. The mixture makes its first
  // prediction after the ten shared training tasks.
  if (slow.length - 1 >= 10) {
    const a = predictive(slow)[y], b = predictive(fast)[y];
    const evidence = sum(joint.map(([s, f]) => s * a + f * b));
    if (!(evidence > 0) || !Number.isFinite(evidence)) throw Error('invalid switching likelihood');
    joint = joint.map(([s, f], i) => {
      const left = s * a / evidence, right = f * b / evidence;
      const movement = switchRates[i] * (left - right);
      return [left - movement, right + movement];
    });
  }
  return blend(renew(slow, y), renew(fast, y), joint);
}

function actionModel(scopes: string[]) {
  const [a, b] = scopes;
  const laws = scopes.map(s => fileActionDistribution(scopes, s).probabilities);
  const hit = (p: number[], arm: number) => p[3] + p[2] * laws[arm][a] + p[1] * laws[arm][b];
  const net = (success: number) => (tariff.benefit + tariff.failedGoal) * success
    - tariff.reasoning - 1000 * tariff.waitPerMs - tariff.action - tariff.verification - tariff.failedGoal;
  const uplift = (tariff.benefit + tariff.failedGoal) * (laws[0][a] - laws[1][a]);
  return { hit, net, uplift };
}

// Beyond the branching horizon, schedule the best remaining dates *without*
// seeing any further labels. For each hazard, the current segment survives
// lag transitions with probability (1-h)^lag. After any break the symmetric
// prior gives probability 1/4 to each cell. Only singleton cells can add value.
function tailSchedule(filter: Rows, mode: FileLearningMode, fixed: number | undefined,
  length: number, budget: number, uplift: number): number[] {
  const values = Array<number>(budget + 1).fill(0);
  if (!length) return values;
  const evolves = mode === 'full' || mode === 'shuffled';
  const deviations = risks.map((risk, i) => ({
    decay: evolves ? 1 - risk : 1,
    left: sum(filter.map(({ counts, weights }, r) => weights[i] * ((counts[2] + .5) / (r + 2) - .25))),
    right: sum(filter.map(({ counts, weights }, r) => weights[i] * ((counts[1] + .5) / (r + 2) - .25))),
  }));
  const opportunities: number[] = [];
  for (let lag = 1; lag <= length; lag++) {
    let a = .25, b = .25;
    for (const component of deviations) {
      component.left *= component.decay;
      component.right *= component.decay;
      a += component.left;
      b += component.right;
    }
    const other = fixed === 0 ? b : fixed === 1 ? a : Math.min(a, b);
    opportunities.push(Math.max(0, uplift * other - fee));
  }
  opportunities.sort((a, b) => b - a);
  for (let k = 1; k <= budget; k++) values[k] = values[k - 1] + (opportunities[k - 1] ?? 0);
  return values;
}

// Future information is the complete verified pair even when no read was
// bought. The same transition therefore prices both sides of the comparison.
// Tail appointments are re-planned when another verified window arrives.
function continuation(filter: Filter, mode: FileLearningMode, fixed: number | undefined,
  depth: number, budget: number, uplift: number, tail: number): number[] {
  if (!depth) return tailSchedule(rowsOf(filter), mode, fixed, tail, budget, uplift);
  const future = Array<number>(budget + 1).fill(0);
  const p = predictive(filter);
  for (const y of cells) {
    const label = mode === 'shuffled' ? [0, 2, 1, 3][y] : y;
    const next = mode === 'reset' ? cold() : mode === 'frozen' || mode === 'static' ? filter : advance(filter, label);
    const q = predictive(next);
    const preferred = fixed ?? Number(q[1] > q[2]);
    const gain = uplift * q[preferred === 0 ? 1 : 2] - fee;
    const later = continuation(next, mode, fixed, depth - 1, budget, uplift, tail);
    for (let k = 1; k <= budget; k++) future[k] += p[y] * Math.max(later[k], gain + later[k - 1]);
  }
  return future;
}

export type WindowTransfer = {
  version: 'window-transfer.v1' | 'window-transfer.v2' | 'window-transfer.v3' | 'window-transfer.v4';
  heads: string[];
  weights: number[];
};
const transferGrid = 2 ** 32;

export function copyWindowTransfer(value: WindowTransfer): WindowTransfer {
  if (!value || !['window-transfer.v1', 'window-transfer.v2', 'window-transfer.v3', 'window-transfer.v4'].includes(value.version)
    || Object.keys(value).sort().join(',') !== 'heads,version,weights'
    || !Array.isArray(value.heads) || !value.heads.length || value.heads.length > 3
    || value.version !== 'window-transfer.v1' && value.heads.length !== 3
    || new Set(value.heads).size !== value.heads.length
    || [...value.heads].some(h => typeof h !== 'string' || !/^[a-f0-9]{64}$/.test(h))
    || !Array.isArray(value.weights) || value.weights.length !== risks.length
    || [...value.weights].some(w => !Number.isSafeInteger(w * transferGrid) || typeof w !== 'number'
      || w < 1 / 16 || w > 13 / 16)
    || sum(value.weights) !== 1) throw Error('invalid historical window prior');
  return { version: value.version, heads: [...value.heads], weights: [...value.weights] };
}

// Only the owner of the ordered registry may admit a complete verified
// calendar. Forget its run length, file identities and cell counts. Retain
// part of the evidence for how often the latent environment changes.
export function transferWindows(previous: WindowTransfer | undefined, head: string, labels: readonly number[]): WindowTransfer {
  const prior = previous === undefined ? undefined : copyWindowTransfer(previous);
  if (prior?.heads.length === 3 || !Array.isArray(labels) || labels.length !== 31)
    throw Error('invalid historical calendar boundary');
  let filter = cold(prior);
  for (const cell of labels) {
    if (!Number.isInteger(cell) || cell < 0 || cell > 3) throw Error('invalid historical outcome');
    filter = advance(filter, cell);
  }
  const posterior = risks.map((_, i) => sum(rowsOf(filter).map(row => row.weights[i])));
  // Commit on a binary grid. Assign the rounding remainder to the largest
  // component, breaking ties in risk order, so the total is exactly one.
  const ticks = posterior.map(p => Math.round((1 / 16 + .75 * p) * transferGrid));
  const largest = ticks.indexOf(Math.max(...ticks));
  ticks[largest] += transferGrid - sum(ticks);
  return copyWindowTransfer({ version: 'window-transfer.v1', heads: [...(prior?.heads ?? []), head],
    weights: ticks.map(t => t / transferGrid) });
}

interface WindowInput {
  windowTransfer?: WindowTransfer;
  scopes: string[];
  records: readonly ScopeWindowEvidence[];
  before: number;
  mode: FileLearningMode;
  staticArm: string;
  remainingTasks: number;
  remainingReads: number;
}

export function adaptivePrefix(input: WindowInput) {
  const { scopes, records, before, mode, remainingTasks, remainingReads } = input;
  if (scopes.length !== 2 || scopes[0] === scopes[1] || !Number.isSafeInteger(before)
    || !Number.isSafeInteger(remainingTasks) || remainingTasks < 1 || remainingTasks > 128
    || !Number.isSafeInteger(remainingReads) || remainingReads < 0 || remainingReads > 128
    || !['full', 'static', 'reset', 'frozen', 'shuffled'].includes(mode)) throw Error('invalid adaptive window');
  const [a, b] = scopes;
  const prior = input.windowTransfer === undefined ? undefined : copyWindowTransfer(input.windowTransfer);
  let filter = cold(prior);
  const monitor = prior?.version === 'window-transfer.v4' ? new TerminalHull() : undefined;
  const sources: [string, number, number][] = [];
  const ids = new Set<string>();
  let last = -1;
  for (const row of records) {
    if (row.context !== 'file-task/1000' || row.windowEnd - row.windowStart !== 1000) continue;
    if (ids.has(row.id) || row.observedAt > before || row.observedAt < row.windowEnd || row.windowStart < last ||
      typeof row.changes[a] !== 'boolean' || typeof row.changes[b] !== 'boolean') throw Error('invalid adaptive window prefix');
    const y = 2 * Number(row.changes[a]) + Number(row.changes[b]);
    if (monitor && !Array.isArray(filter)) monitor.settle(y, predictive(filter.slow), predictive(filter.fast));
    filter = advance(filter, y);
    sources.push([row.id, row.observedAt, y]);
    ids.add(row.id);
    last = row.observedAt;
  }
  const rows = rowsOf(filter);
  if (!Array.isArray(filter) && (mode !== 'full' || sources.length < 10 || sources.length + remainingTasks !== 31))
    throw Error('incomplete switching calendar prefix');
  const tracking = Array.isArray(filter) ? undefined : {
    version: 'switching-memory.v1' as const, updates: sources.length - 10,
    joint: filter.joint.map(row => [...row]), slowCells: predictive(filter.slow), fastCells: predictive(filter.fast),
  };
  const p = predictive(filter);
  const fixed = mode === 'static' ? scopes.indexOf(input.staticArm) : undefined;
  const best = fixed ?? Number(p[1] > p[2]);
  if (best !== 0 && best !== 1) throw Error('missing frozen action');
  const rates = risks.map((risk, i) => ({ risk, mass: sum(rows.map(row => row.weights[i])) }));
  const survival = [1, 4, 16].map(tasks => ({
    tasks, probability: sum(rates.map(({ risk, mass }) => mass * (1 - risk) ** tasks)),
    // P(the label from this many windows ago belongs to today's segment).
    // No such label is different from a label with zero relevance.
    retained: tasks > sources.length ? null : sum(rows.slice(tasks).map(row => sum(row.weights))),
  }));
  const hull = tracking && monitor?.forecast(tracking.slowCells, tracking.fastCells);
  return { filter, fixed, hull, summary: {
    ...(prior ? { windowTransfer: prior } : {}),
    ...(tracking ? { tracking } : {}),
    mode, prefixDigest: digest([scopes, sources]), windows: sources.length,
    rates, survival, cells: p, preferred: scopes[best], predictions: { [a]: p[2] + p[3], [b]: p[1] + p[3] },
  } };
}

export function forecastAdaptiveWindow(input: WindowInput) {
  const { scopes, mode, remainingTasks, remainingReads } = input;
  const { filter, fixed, summary } = adaptivePrefix(input);
  const horizon = Math.min(4, remainingTasks);
  const { uplift } = actionModel(scopes);
  const tailTasks = remainingTasks - horizon;
  const values = remainingReads > 0 && remainingReads < remainingTasks
    ? continuation(filter, mode, fixed, horizon - 1, remainingReads, uplift, tailTasks) : undefined;
  const reserve = values ? Math.max(0, values[remainingReads] - values[remainingReads - 1]) : 0;
  return { version: ADAPTIVE_WINDOW, ...summary, horizon, tailTasks, remainingTasks, remainingReads, reserve };
}
export type AdaptiveWindow = ReturnType<typeof forecastAdaptiveWindow>;

/** Internal primitives shared by both versions. Old receipts retain their
 * original perfect-read and transition assumptions. */
export { advance, predictive, rowsOf, risks, actionModel, digest, type WindowInput, type Filter, type Rows };

/** A perfect inspection of either side implements the same optimal response
 * on the two discordant outcomes. On 00 and 11 allocation cannot change reward.
 * Freeze the first-scope tie break and the two possible posterior forecasts. */
export function planAdaptiveRead(scopes: string[], window: AdaptiveWindow, enabled: boolean, decisionId: string) {
  const [a, b] = scopes;
  const { cells: p, preferred, horizon, reserve, remainingReads } = window;
  const { net, hit } = actionModel(scopes);
  const contextDigest = digest([decisionId, scopes, window]);
  const priorHit = hit(p, scopes.indexOf(preferred));
  const point = (value: number) => ({ low: value, high: value });
  const responses = [false, true].map(changed => {
    const offset = changed ? 2 : 0;
    const mass = p[offset] + p[offset + 1];
    const peer = p[offset + 1] / mass;
    const predictions = { [a]: Number(changed), [b]: peer };
    const law = fileActionDistribution(scopes, changed ? a : b).probabilities;
    const success = law[a] * predictions[a] + law[b] * predictions[b];
    return { changed, mass, predictions, success, action: changed ? a : b };
  });
  const price = priceActiveInformation({
    version: 'active-information-value.v1', contextDigest, candidates: scopes,
    acquisitionSource: ADAPTIVE_WINDOW, acquisitionCost: fee, margin: reserve + 1e-12,
    baseline: { action: preferred, downstreamNetReturn: point(net(priorHit)) },
    branches: responses.map(row => ({
      id: row.changed ? 'changed' : 'unchanged', probability: row.mass, probabilitySource: ADAPTIVE_WINDOW,
      evidenceDigest: window.prefixDigest, action: row.action, downstreamNetReturn: point(net(row.success)),
    })),
  });
  if (price.status !== 'identified' || price.expectedDelta === null) throw Error('incomplete adaptive window forecast');
  const immediateNet = price.expectedDelta;
  const selected = enabled && remainingReads > 0 && price.selected ? 'inspect:' + a : 'none';
  const postHit = sum(responses.map(r => r.mass * r.success));
  const candidates = ['none', 'inspect:' + a, 'inspect:' + b];
  return {
    candidates, selected,
    predictions: Object.fromEntries(candidates.map(k => [k, k === 'none' ? priorHit : postHit])),
    probabilities: Object.fromEntries(candidates.map(k => [k, Number(k === selected)])),
    predictedGain: Object.fromEntries(candidates.map(k => [k, k === 'none' ? 0 : immediateNet])),
    windowPlan: {
      version: ADAPTIVE_WINDOW, contextDigest, horizon, tailTasks: window.tailTasks,
      reserve, gross: immediateNet + fee, immediateNet,
      selected, probe: a, responses, reason: !enabled ? 'disabled' : !remainingReads ? 'exhausted'
        : price.selected ? 'buy' : immediateNet <= 0 ? 'nonpositive' : 'reserve',
    },
  };
}

export function respondToAdaptiveRead(plan: ReturnType<typeof planAdaptiveRead>['windowPlan'], scope: string, changed: boolean) {
  if (plan.version !== ADAPTIVE_WINDOW || plan.probe !== scope || plan.selected !== 'inspect:' + scope)
    throw Error('inspection differs from frozen adaptive read');
  return plan.responses[Number(changed)].predictions;
}
