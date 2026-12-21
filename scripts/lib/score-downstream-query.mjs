// Rebuild the next task's actual decision from the pre-query prefix. No
// logged successor, current observation or runtime policy is an input.
import { valueAfterRead } from './score-adaptive-continuation.mjs';
import { projectPersistence, stepPersistence } from './score-channel-persistence.mjs';
import { quoteSignalRead, signalBranches } from './score-file-signal.mjs';

export const downstreamRule = 'downstream-query.v1';
const sources = [0, 1];
const bit = (cell, source) => source === 0 ? cell >> 1 : cell & 1;
const rank = x => Math.round(x * 1e9);

export function downstreamDesign({ prefix, extend, hazards, slots, remaining, shift, memory, scopes, counts, quote }) {
  if (!Number.isSafeInteger(slots) || slots < 1 || slots > 128
    || !Number.isSafeInteger(remaining) || remaining < 2 || remaining > 128
    || !Number.isFinite(shift) || shift <= 0 || shift > 1 || memory?.sources?.length !== 2
    || !Number.isSafeInteger(memory.windows) || memory.windows < 0 || memory.windows % 2
    || scopes?.length !== 2 || scopes[0] === scopes[1] || prefix.cells?.length !== 4)
    throw RangeError('ineligible downstream query');

  // Terminal observations are free under every policy. Share just this
  // transition tree, keeping posterior updates separate across paths.
  const children = new Map();
  function next(world, y) {
    if (!children.has(world)) children.set(world, []);
    return children.get(world)[y] ??= extend(world, y);
  }

  function decision(world, blind, state, frequencies) {
    const skip = { query: -1, actions: [blind, blind] };
    if (slots === 1) return skip;
    const future = valueAfterRead({ prefix: world, extend: next, hazards, counts: frequencies,
      mode: 'full', slots: slots - 1, remaining: remaining - 1, shift, signalLearning: 'active',
      memory: state, includeHeld: false });
    const { options, recommend } = quoteSignalRead({ scopes, cells: world.cells, counts: frequencies,
      preferred: scopes[blind], projection: projectPersistence(state), future, signalLearning: 'active' });
    if (recommend < 0) return skip;
    return { query: recommend, actions: options[recommend].responses.map(row => scopes.indexOf(row.action)) };
  }

  const prior = projectPersistence(memory), clock = stepPersistence(memory);
  const worlds = prefix.cells.map((_, cell) => {
    const world = next(prefix, cell);
    const blind = Number(world.cells[1] > world.cells[2]);
    return { world, blind, control: decision(world, blind, clock, counts) };
  });
  const branches = [], immediate = quote.options.map(option => option.immediateNet);
  const later = [0, 0], held = [0, 0], changed = [0, 0];
  for (const source of sources) {
    let probability = 0;
    for (const [cell, { world, blind, control }] of worlds.entries()) {
      const truth = bit(cell, source), one = prior[source][truth];
      for (const signal of [0, 1]) {
        const mass = prefix.cells[cell] * (signal ? one : 1 - one);
        if (!(mass > 0 && mass <= 1)) throw RangeError('invalid downstream branch mass');
        probability += mass;
        const state = stepPersistence(memory, { source, truth, signal });
        const observations = structuredClone(counts);
        observations[source][truth][signal]++;
        const policy = decision(world, blind, state, observations);

        // Both policies operate in the same world conditional on today's
        // paid evidence. In particular, do not let the omitted policy use
        // its own probabilities to score its frozen response map.
        const projection = projectPersistence(state);
        function price({ query, actions }) {
          if (query === -1) return { query, actions, value: 0 };
          const responses = signalBranches(scopes, world.cells, observations, query, projection);
          const delta = responses.reduce((sum, { mass, predictions }, z) =>
            sum + mass * (predictions[scopes[actions[z]]] - predictions[scopes[blind]]), 0);
          // shift is the exact change in action probability on the 48-bit
          // grid. Only tomorrow's payoff and fee enter this comparison.
          return { query, actions, value: 10.5 * shift * delta - .4 };
        }
        const admit = price(policy), omit = price(control);
        branches.push({ source, cell, signal, mass, admit, omit });
        later[source] += mass * admit.value;
        held[source] += mass * omit.value;
        if (admit.query !== omit.query || admit.actions.some((a, i) => a !== omit.actions[i]))
          changed[source] += mass;
      }
    }
    if (Math.abs(probability - 1) > 1e-12) throw RangeError('incomplete downstream law');
  }
  const gain = sources.map(i => later[i] - held[i]);
  const total = sources.map(i => immediate[i] + gain[i]);
  if (immediate.length !== 2 || ![...immediate, ...later, ...held, ...gain, ...total].every(Number.isFinite))
    throw RangeError('invalid downstream price');
  return { version: downstreamRule, branches, immediate, later, held, gain, total, changed };
}

const fields = (x, keys) => x !== null && typeof x === 'object' && !Array.isArray(x)
  && Object.keys(x).length === keys.length && keys.every(k => Object.hasOwn(x, k));
const near = (x, y) => Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= 1e-9;
const ranked = (x, y) => near(x, y) && rank(x) === rank(y);
function sequence(x, y, n, compare) {
  if (![x, y].every(a => Array.isArray(a) && a.length === n && Object.keys(a).length === n)) return false;
  for (let i = 0; i < n; i++) if (!Object.hasOwn(x, i) || !Object.hasOwn(y, i) || !compare(x[i], y[i])) return false;
  return true;
}
function policyMatches(a, b) {
  return fields(a, ['query', 'actions', 'value']) && a.query === b.query && [-1, 0, 1].includes(a.query)
    && sequence(a.actions, b.actions, 2, (x, y) => x === y && sources.includes(x)) && near(a.value, b.value);
}
function branchMatches(a, b) {
  return fields(a, ['source', 'cell', 'signal', 'mass', 'admit', 'omit'])
    && a.source === b.source && a.cell === b.cell && a.signal === b.signal
    && a.mass > 0 && a.mass <= 1 && near(a.mass, b.mass)
    && policyMatches(a.admit, b.admit) && policyMatches(a.omit, b.omit);
}

// Independent reconstructions can differ by rounding. Internal identities
// of the recorded law, especially an impossible rule change, need not.
function consistentLaw(forecast, i) {
  const rows = forecast.branches.slice(i * 8, i * 8 + 8);
  const expectation = fn => rows.reduce((s, r) => s + r.mass * fn(r), 0);
  const change = expectation(({ admit, omit }) => Number(admit.query !== omit.query
    || admit.actions.some((v, z) => v !== omit.actions[z])));
  return Math.abs(expectation(() => 1) - 1) <= 1e-12 && near(forecast.changed[i], change)
    && near(forecast.later[i], expectation(r => r.admit.value))
    && near(forecast.held[i], expectation(r => r.omit.value))
    && near(forecast.gain[i], forecast.later[i] - forecast.held[i])
    && near(forecast.total[i], forecast.immediate[i] + forecast.gain[i]);
}
export function matchesDownstream(actual, expected) {
  return fields(actual, ['version', 'branches', 'immediate', 'later', 'held', 'gain', 'total', 'changed'])
    && actual.version === downstreamRule && expected?.version === downstreamRule
    && sequence(actual.branches, expected.branches, 16, branchMatches)
    && ['immediate', 'total'].every(k => sequence(actual[k], expected[k], 2, ranked))
    && ['later', 'held', 'gain', 'changed'].every(k => sequence(actual[k], expected[k], 2, near))
    && sources.every(i => consistentLaw(actual, i));
}
