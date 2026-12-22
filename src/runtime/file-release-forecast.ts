import { actionModel, advance, predictive, type Filter } from './file-adaptive-window-budget.js';
import { FILE_CHANGE_CONTRACT as tariff, FILE_INFORMATION_COST as fee } from './file-change-contract.js';
import { successorGuard, type guardedQuery } from './file-guarded-query.js';
import { advanceMemory, signalProbabilities, type SignalMemory } from './file-signal-persistence.js';

export const FORECAST_RELEASE_TRIAL = 'paired-signal-release.v2' as const;
export const releaseLaw = Object.freeze({ skip: .25, delayed: .25, immediate: .5 });
export type ReleaseRule = { query: number; actions: number[] };
type Response = (cells: number[], source: number, one: number[][]) => number[];
const bits = [0, 1] as const;
const truthOf = (cell: number, probe: number) => probe ? cell & 1 : cell >> 1;
const rate = (positive: number, bit: number) => bit ? positive : 1 - positive;

// Only two dates contribute utility. At a given terminal cell both sources
// share the retained-quota and withheld plans. The visible-bit plans differ.
// Nothing in this cache survives a call or sees an assignment draw.
function releaseMenu(scopes: string[], filter: Filter, memory: SignalMemory,
  slots: number, remaining: number, delayMs: number, response: Response) {
  if (remaining < 2 || slots < 1) throw Error('invalid release forecast');
  const { hit, net } = actionModel(scopes);
  const describe = (goal: number, read: number) => ({
    goal, read, net: net(goal) - tariff.waitPerMs * delayMs - fee * read,
  });
  const prior = predictive(filter), one = signalProbabilities(memory);
  const clock = advanceMemory(memory), ignored = signalProbabilities(clock);
  const evaluateSuccessor = successorGuard(scopes, remaining - 1);
  const blind = Number(prior[1] > prior[2]);
  const unit = prior.map((_, i) => prior.map((_, j) => Number(i === j)));
  const column = () => ({ goal: 0, read: 0 });
  const benefit = tariff.benefit + tariff.failedGoal;

  function accumulate(row: ReturnType<typeof column>, rule: ReleaseRule, cells: number[], environment: number[][], mass: number) {
    if (rule.query < 0) {
      row.goal += mass * hit(cells, rule.actions[0]);
      return;
    }
    row.read += mass;
    for (const [cell, p] of cells.entries()) {
      const positive = environment[rule.query][truthOf(cell, rule.query)];
      for (const z of bits)
        row.goal += mass * p * rate(positive, z) * hit(unit[cell], rule.actions[z]);
    }
  }
  const successors = prior.map((_, cell) => {
    const next = advance(filter, cell), cells = predictive(next);
    const preferred = Number(cells[1] > cells[2]);
    function plan(state: SignalMemory, quota: number): ReleaseRule {
      if (quota) {
        const g = evaluateSuccessor(next, state, quota);
        if (g.buy) return { query: g.probe, actions: response(cells, g.probe, signalProbabilities(state)) };
      }
      return { query: -1, actions: [preferred, preferred] };
    }
    return { cells, retained: plan(clock, slots), withheld: plan(clock, slots - 1), plan };
  });
  const summarize = (first: ReturnType<typeof describe>, row: ReturnType<typeof column>) => {
    const successor = describe(row.goal, row.read);
    return { first, successor, net: first.net + successor.net };
  };
  return (source: number, conditional: boolean) => {
    if (!bits.some(i => i === source)) throw Error('invalid release source');
    const initial = response(prior, source, one);
    const branches: Array<{ cell: number; bit: number; mass: number; immediate: ReleaseRule;
      delayed: ReleaseRule; skip: ReleaseRule }> = [];
    const immediate = column(), delayed = column(), skip = column();
    let paidHit = 0, probability = 0;
    const delta = prior.map((p, cell) => {
      const { cells, retained, withheld, plan } = successors[cell];
      // Conditional prices omit only charges identical on all paths. Both
      // paid policies face the updated world, even when disclosure is late.
      function value(rule: ReleaseRule, environment: number[][]) {
        const result = column();
        accumulate(result, rule, cells, environment, 1);
        return benefit * result.goal - fee * result.read;
      }
      accumulate(skip, retained, cells, ignored, p);
      let difference = conditional ? -fee - benefit * hit(unit[cell], blind) - value(retained, ignored) : 0;
      const truth = truthOf(cell, source);
      for (const bit of bits) {
        const likelihood = rate(one[source][truth], bit), mass = p * likelihood;
        const updated = advanceMemory(memory, { source, signal: bit, truth });
        const admitted = plan(updated, slots - 1), environment = signalProbabilities(updated);
        const goal = hit(unit[cell], initial[bit]);
        probability += mass;
        paidHit += mass * goal;
        accumulate(immediate, admitted, cells, environment, mass);
        accumulate(delayed, withheld, cells, environment, mass);
        branches.push({ cell, bit, mass, immediate: admitted, delayed: withheld, skip: retained });
        if (conditional) difference += likelihood * (benefit * goal
          + (2 * value(admitted, environment) + value(withheld, environment)) / 3);
      }
      return difference;
    });
    if (Math.abs(probability - 1) > 1e-12) throw Error('invalid release probability mass');
    const paid = describe(paidHit, 1);
    const arms = { immediate: summarize(paid, immediate), delayed: summarize(paid, delayed),
      skip: summarize(describe(hit(prior, blind), 0), skip) };
    const learningNet = arms.immediate.net - arms.delayed.net;
    const paidNet = (releaseLaw.immediate * arms.immediate.net + releaseLaw.delayed * arms.delayed.net)
      / (releaseLaw.immediate + releaseLaw.delayed) - arms.skip.net;
    if (!Number.isFinite(paidNet)) throw Error('invalid release value');
    const allow = Math.round(paidNet * 1e9) > 0;
    const forecast = { version: 'release-forecast.v1' as const, source: scopes[source], delayMs, ...arms,
      learningNet, paidNet, allow, assignmentLaw: allow ? releaseLaw : { skip: 1, delayed: 0, immediate: 0 }, branches };
    return { forecast, delta };
  };
}

export function releaseForecast(scopes: string[], filter: Filter, memory: SignalMemory, source: number,
  slots: number, remaining: number, delayMs: number, response: Response) {
  return releaseMenu(scopes, filter, memory, slots, remaining, delayMs, response)(source, false).forecast;
}

// Hold the feasible controller and all successor laws fixed. Only today's
// terminal probabilities vary. An expert never sees which world is true.
export function pairedSourceDecision(scopes: string[], filter: Filter, memory: SignalMemory,
  slots: number, remaining: number, delayMs: number, response: Response,
  guard: ReturnType<typeof guardedQuery>, priced: boolean) {
  if (Array.isArray(filter) || !guard.buy || memory.windows % 2 !== 0)
    throw Error('invalid paired source opportunity');
  const quote = releaseMenu(scopes, filter, memory, slots, remaining, delayMs, response);
  const originalProbe = guard.probe;
  const rank = (x: number) => Math.round(x * 1e9);
  const options = bits.map(i => {
    if (rank(guard.floor[i]) <= 0) return null;
    const { forecast, delta } = quote(i, true);
    const value = (cells: number[]) => delta.reduce((n, x, y) => n + x * cells[y], 0);
    if (!delta.every(Number.isFinite) || Math.abs(value(predictive(filter)) - forecast.paidNet) > 1e-9)
      throw Error('inconsistent conditional release price');
    return { forecast, delta, slowNet: value(predictive(filter.slow)), fastNet: value(predictive(filter.fast)),
      regret: 0, eligible: !priced || forecast.allow };
  });
  if (!options[originalProbe]) throw Error('missing guarded source');
  const eligible = bits.filter(i => options[i]?.eligible);
  const best = (key: 'slowNet' | 'fastNet') => Math.max(0, ...eligible.map(i => options[i]![key]));
  const slow = best('slowNet'), fast = best('fastNet');
  for (const row of options) if (row) row.regret = Math.max(slow - row.slowNet, fast - row.fastNet);
  // In the priced arm a double veto retains the original forecast so its
  // deterministic skip is still accounted for by the release evaluator.
  const choose = (robust: boolean) => {
    if (eligible.length < 2) return eligible[0] ?? originalProbe;
    const [a, b] = eligible;
    const x = options[a]!, y = options[b]!;
    if (robust && rank(x.regret) !== rank(y.regret)) return rank(x.regret) < rank(y.regret) ? a : b;
    if (rank(x.forecast.paidNet) !== rank(y.forecast.paidNet))
      return rank(x.forecast.paidNet) > rank(y.forecast.paidNet) ? a : b;
    return originalProbe;
  };
  return { version: 'paired-source.v1' as const, priced, originalProbe, probe: choose(true),
    nominalProbe: choose(false), options };
}
