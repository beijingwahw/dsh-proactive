import { actionModel, advance, predictive, type Filter } from './file-adaptive-window-budget.js';
import { FILE_CHANGE_CONTRACT as tariff, FILE_INFORMATION_COST as fee } from './file-change-contract.js';
import { guardedQuery } from './file-guarded-query.js';
import { advanceMemory, signalProbabilities, type SignalMemory } from './file-signal-persistence.js';

export const FORECAST_RELEASE_TRIAL = 'paired-signal-release.v2' as const;
export const releaseLaw = Object.freeze({ skip: .25, delayed: .25, immediate: .5 });
export type ReleaseRule = { query: number; actions: number[] };
type Response = (cells: number[], source: number, one: number[][]) => number[];
const bits = [0, 1] as const;
const truthOf = (cell: number, probe: number) => probe ? cell & 1 : cell >> 1;
const rate = (positive: number, bit: number) => bit ? positive : 1 - positive;

// Only two dates contribute utility. The second date re-solves the deployed
// guard with its actual remaining quota and horizon. A hidden first signal
// can affect the environment without being available to the second policy.
export function releaseForecast(scopes: string[], filter: Filter, memory: SignalMemory, source: number,
  slots: number, remaining: number, delayMs: number, response: Response) {
  if (remaining < 2 || slots < 1 || !bits.some(i => i === source)) throw Error('invalid release forecast');
  const { hit, net } = actionModel(scopes);
  const describe = (goal: number, read: number) => ({
    goal, read, net: net(goal) - tariff.waitPerMs * delayMs - fee * read,
  });
  const prior = predictive(filter), one = signalProbabilities(memory);
  const clock = advanceMemory(memory), ignored = signalProbabilities(clock);
  const initial = response(prior, source, one);
  const blind = Number(prior[1] > prior[2]);
  const unit = prior.map((_, i) => prior.map((_, j) => Number(i === j)));
  const branches: Array<{ cell: number; bit: number; mass: number; immediate: ReleaseRule; delayed: ReleaseRule; skip: ReleaseRule }> = [];
  const column = () => ({ goal: 0, read: 0 });
  const immediate = column(), delayed = column(), skip = column();
  let paidHit = 0, probability = 0;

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
  for (const [cell, p] of prior.entries()) {
    const next = advance(filter, cell), cells = predictive(next);
    const preferred = Number(cells[1] > cells[2]);
    function plan(state: SignalMemory, quota: number): ReleaseRule {
      if (quota) {
        const g = guardedQuery(scopes, next, state, quota, remaining - 1);
        if (g.buy) return { query: g.probe, actions: response(cells, g.probe, signalProbabilities(state)) };
      }
      return { query: -1, actions: [preferred, preferred] };
    }
    const retained = plan(clock, slots), withheld = plan(clock, slots - 1);
    accumulate(skip, retained, cells, ignored, p);
    const truth = truthOf(cell, source);
    for (const bit of bits) {
      const mass = p * rate(one[source][truth], bit);
      const updated = advanceMemory(memory, { source, signal: bit, truth });
      const admitted = plan(updated, slots - 1), environment = signalProbabilities(updated);
      probability += mass;
      paidHit += mass * hit(unit[cell], initial[bit]);
      accumulate(immediate, admitted, cells, environment, mass);
      accumulate(delayed, withheld, cells, environment, mass);
      branches.push({ cell, bit, mass, immediate: admitted, delayed: withheld, skip: retained });
    }
  }
  if (Math.abs(probability - 1) > 1e-12) throw Error('invalid release probability mass');
  const summarize = (first: ReturnType<typeof describe>, row: ReturnType<typeof column>) => {
    const successor = describe(row.goal, row.read);
    return { first, successor, net: first.net + successor.net };
  };
  const paid = describe(paidHit, 1);
  const arms = { immediate: summarize(paid, immediate), delayed: summarize(paid, delayed),
    skip: summarize(describe(hit(prior, blind), 0), skip) };
  const learningNet = arms.immediate.net - arms.delayed.net;
  // Conditional on paying, the registered release lottery is 2:1.
  const paidNet = (releaseLaw.immediate * arms.immediate.net + releaseLaw.delayed * arms.delayed.net)
    / (releaseLaw.immediate + releaseLaw.delayed) - arms.skip.net;
  if (!Number.isFinite(paidNet)) throw Error('invalid release value');
  const allow = Math.round(paidNet * 1e9) > 0;
  return { version: 'release-forecast.v1' as const, source: scopes[source], delayMs, ...arms,
    learningNet, paidNet, allow, assignmentLaw: allow ? releaseLaw : { skip: 1, delayed: 0, immediate: 0 }, branches };
}
