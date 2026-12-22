import { FILE_INFORMATION_COST } from './file-change-contract.js';
import { actionModel, advance, predictive, rowsOf, type Rows as Filter } from './file-adaptive-window-budget.js';
import { advanceMemory, signalProbabilities, type SignalMemory } from './file-signal-persistence.js';

export const DOWNSTREAM_QUERY = 'downstream-query.v1' as const;
const sources = [0, 1] as const;
export type DownstreamRule = { query: number; actions: number[] };
export type DownstreamBranch = { source: number; cell: number; signal: number; mass: number;
  admit: DownstreamRule & { value: number }; omit: DownstreamRule & { value: number } };
export type DownstreamReplan = (filter: Filter, memory: SignalMemory, cells: number[], blind: number) => DownstreamRule;

// Evaluate the two *frozen* response rules under the same predictive law.
// Tomorrow's Y is free, but tomorrow's paid Z must still be charged. Only
// the discordant terminal cells affect the difference from blind dispatch.
function premium(rule: DownstreamRule, cells: number[], blind: number, one: number[][], uplift: number) {
  if (rule.query < 0) return 0;
  const [absent, present] = one[rule.query];
  const a = cells[2] * (rule.query === 0 ? present : absent);
  const b = cells[1] * (rule.query === 1 ? present : absent);
  return uplift * ((blind - rule.actions[1]) * (a - b)
    + (blind - rule.actions[0]) * (cells[2] - cells[1] - a + b)) - FILE_INFORMATION_COST;
}

// At a funded pair start tomorrow is a regular, non-randomized decision.
// Re-plan it after the free terminal bit pair and after each possible paid
// measurement. Only the latter may see this measurement in its policy.
export function downstreamValue(scopes: string[], filter: Filter, memory: SignalMemory,
  immediate: number[], replan: DownstreamReplan) {
  const { uplift } = actionModel(scopes);
  const prior = signalProbabilities(memory);
  const clock = advanceMemory(memory);
  const ignored = signalProbabilities(clock);
  const worlds = predictive(filter).map((mass, cell) => {
    const next = rowsOf(advance(filter, cell)), cells = predictive(next);
    const blind = Number(cells[1] > cells[2]);
    const omit = replan(next, clock, cells, blind);
    return { cell, mass, cells, next, blind, omit, value: premium(omit, cells, blind, ignored, uplift) };
  });
  const reference = worlds.reduce((s, row) => s + row.mass * row.value, 0);
  const branches: DownstreamBranch[] = [];
  // Terminal cells with the same source bit share a posterior but not
  // necessarily a downstream decision. Keep those caches separate.
  const updates: SignalMemory[] = [];
  const later = [0, 0], held = [0, 0], changed = [0, 0];
  for (const source of sources) {
    let probability = 0;
    for (const world of worlds) {
      const { cell, cells, next, blind, omit } = world;
      const truth = source === 0 ? cell >> 1 : cell & 1;
      for (const signal of sources) {
        const positive = prior[source][truth];
        const mass = world.mass * (signal ? positive : 1 - positive);
        if (!(mass > 0 && mass <= 1)) throw Error('invalid downstream branch');
        const updated = updates[4 * source + 2 * truth + signal] ??= advanceMemory(memory, { source, truth, signal });
        const admit = replan(next, updated, cells, blind);
        const one = signalProbabilities(updated);
        const a = premium(admit, cells, blind, one, uplift);
        const b = premium(omit, cells, blind, one, uplift);
        branches.push({ source, cell, signal, mass, admit: { ...admit, value: a }, omit: { ...omit, value: b } });
        probability += mass;
        later[source] += mass * a;
        held[source] += mass * b;
        if (admit.query !== omit.query || sources.some(z => admit.actions[z] !== omit.actions[z]))
          changed[source] += mass;
      }
    }
    // Integrating out a measurement that the policy ignores must recover
    // the clock-only prediction, regardless of which source was purchased.
    if (Math.abs(probability - 1) > 1e-12 || Math.abs(held[source] - reference) > 1e-9)
      throw Error('inconsistent downstream omission control');
  }
  const gain = sources.map(i => later[i] - held[i]);
  const total = sources.map(i => immediate[i] + gain[i]);
  if (![...later, ...held, ...total].every(Number.isFinite)) throw Error('invalid downstream utility');
  return { version: DOWNSTREAM_QUERY, branches, immediate, later, held, gain, total, changed };
}

export type DownstreamValue = ReturnType<typeof downstreamValue>;
