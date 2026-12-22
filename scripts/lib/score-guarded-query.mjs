// Evaluate a single contingent plan under the Cartesian product of the two
// sources' fixed hazards. The controller only sees the mixed prediction.
// A scenario never gets to optimize its own response, query or calendar.
import { projectPersistence, stepPersistence } from './score-channel-persistence.mjs';
import { signalBranches } from './score-file-signal.mjs';

const prior = [.25, .75];
const uniform = [.25, .25, .25, .25];
const sources = [0, 1];
const names = ['A', 'B'];
const emptyCounts = sources.map(() => sources.map(() => [0, 0]));
const ordinal = x => Math.round(x * 1e9);
const vector = () => new Float64Array(16);
const indexAt = (k, source) => source === 0 ? k >> 2 : k & 3;
const truthAt = (cell, source) => source === 0 ? cell >> 1 : cell & 1;

function channel(state) {
  return { state, rates: state.sources.map(node => node?.rates ?? uniform), dates: [], children: [] };
}

function projection(c, lag, hazards) {
  if (c.dates[lag]) return c.dates[lag];
  const fixed = c.state.sources.map(node => hazards.map((h, j) => {
    if (!node) return prior;
    const survival = (1 - h) ** (c.state.windows + lag - node.at);
    return prior.map((p, y) => p + survival * node.conditional[j][y]);
  }));
  return c.dates[lag] = { fixed, mixed: projectPersistence(c.state, lag) };
}

function advance(c, source, truth, signal) {
  const key = source < 0 ? 0 : 1 + 4 * source + 2 * truth + signal;
  return c.children[key] ??= channel(stepPersistence(c.state, source < 0 ? null : { source, truth, signal }));
}

function mean(c, values) {
  let total = 0;
  for (let k = 0; k < 16; k++) total += c.rates[0][k >> 2] * c.rates[1][k & 3] * values[k];
  if (!Number.isFinite(total)) throw RangeError('nonfinite guarded plan');
  return total;
}

// Only one source can be queried today. Its one-step gains therefore
// require four prices instead of sixteen. A price is a premium over the
// same blind action law, inclusive of the inspection fee.
function prices(a, b, forecast, source, scale, rootCells) {
  const one = forecast.mixed[source];
  const blindA = Number(rootCells ? a >= b : b - a <= 1e-12);
  let zeroA, oneA;
  if (rootCells) {
    const branches = signalBranches(names, rootCells, emptyCounts, source, forecast.mixed);
    zeroA = Number(branches[0].action === names[0]);
    oneA = Number(branches[1].action === names[0]);
  } else {
    // Future dates compare joint masses before normalization.
    zeroA = Number(b * (1 - one[source]) - a * (1 - one[1 - source]) <= 1e-12);
    oneA = Number(b * one[source] - a * one[1 - source] <= 1e-12);
  }
  const gains = new Float64Array(4);
  for (let h = 0; h < 4; h++) {
    const p = forecast.fixed[source][h];
    const absent = a * (1 - p[1 - source]) - b * (1 - p[source]);
    const present = a * p[1 - source] - b * p[source];
    gains[h] = scale * ((zeroA - blindA) * absent + (oneA - blindA) * present) - .4;
  }
  return gains;
}

export function guardAdvantages({ prefix, extend, hazards, slots, remaining, shift, memory }) {
  if (!Number.isSafeInteger(slots) || slots < 0 || slots > 128
    || !Number.isSafeInteger(remaining) || remaining < 1 || remaining > 128
    || !Number.isFinite(shift) || shift <= 0 || shift > 1
    || hazards?.length !== 4 || ![0, 1 / 64, 1 / 8, 1 / 2].every((h, j) => hazards[j] === h)
    || memory?.sources?.length !== 2) throw RangeError('invalid guarded query inputs');
  if (!slots) return Array.from({ length: 16 }, () => [0, 0]);
  const scale = 10.5 * shift;
  const calendars = new Map(), children = new Map();
  const tailLength = Math.max(0, remaining - 2);
  const root = channel(memory);

  function calendar(world) {
    if (calendars.has(world)) return calendars.get(world);
    const weights = world.evidence.at(-1);
    const mass = weights.reduce((x, y) => x + y, 0);
    const rows = Array.from({ length: tailLength }, (_, lag) => {
      let a = 0, b = 0;
      for (let i = 0; i < 4; i++) {
        const survive = (1 - hazards[i]) ** lag;
        const reset = weights[i] * (1 - survive) / 4;
        a += survive * world.singletons[i][1] + reset;
        b += survive * world.singletons[i][0] + reset;
      }
      return [a / mass, b / mass];
    });
    calendars.set(world, rows);
    return rows;
  }

  // Allocate tail slots to dates using mixed gains, resolving ties by
  // source order and then by earliest date. Keep the unrounded returns.
  function tail(world, c, quota) {
    const appointments = [];
    for (const [lag, [a, b]] of calendar(world).entries()) {
      const forecast = projection(c, lag, hazards);
      let best = null;
      for (const i of sources) {
        const gains = prices(a, b, forecast, i, scale);
        let value = 0;
        // Preserve the declared joint ordering before rounding a rank.
        // Collapsing the other source analytically can flip a grid tie.
        for (let k = 0; k < 16; k++)
          value += (c.rates[0][k >> 2] * c.rates[1][k & 3]) * gains[indexAt(k, i)];
        const rank = ordinal(value);
        if (rank > (best?.rank ?? 0)) best = { lag, rank, i, gains };
      }
      if (best) appointments.push(best);
    }
    appointments.sort((x, y) => y.rank - x.rank || x.lag - y.lag);
    const result = vector();
    for (let t = 0; t < Math.min(quota, appointments.length); t++) {
      const { i, gains } = appointments[t];
      for (let k = 0; k < 16; k++) result[k] += gains[indexAt(k, i)];
    }
    return result;
  }

  // Each history gets one decision at the second date. First evaluate
  // the complete value vector for each option, then pick by posterior mean.
  function tomorrow(world, c, quota) {
    let winner = evaluate(world, c, quota, -1, tail);
    let rank = ordinal(mean(c, winner));
    for (const i of sources) {
      const candidate = evaluate(world, c, quota, i, tail);
      const score = ordinal(mean(c, candidate));
      if (score > rank) { rank = score; winner = candidate; }
    }
    return winner;
  }

  function evaluate(world, c, quota, source, next) {
    const values = vector();
    const forecast = projection(c, 0, hazards);
    if (source >= 0) {
      const gains = prices(world.cells[2], world.cells[1], forecast, source, scale,
        c === root ? world.cells : undefined);
      for (let k = 0; k < 16; k++) values[k] = gains[indexAt(k, source)];
      quota--;
    }
    if (!quota || (next === tomorrow ? remaining === 1 : !tailLength)) return values;
    if (!children.has(world)) children.set(world, world.cells.map((_, y) => extend(world, y)));
    for (const [y, child] of children.get(world).entries()) {
      if (source < 0) {
        const skipped = next(child, advance(c, -1), quota);
        for (let k = 0; k < 16; k++) values[k] += world.cells[y] * skipped[k];
        continue;
      }
      const truth = truthAt(y, source);
      const zero = next(child, advance(c, source, truth, 0), quota);
      const one = next(child, advance(c, source, truth, 1), quota);
      for (let k = 0; k < 16; k++) {
        const p = forecast.fixed[source][indexAt(k, source)][truth];
        values[k] += world.cells[y] * ((1 - p) * zero[k] + p * one[k]);
      }
    }
    return values;
  }

  const skip = evaluate(prefix, root, slots, -1, tomorrow);
  const paid = sources.map(i => evaluate(prefix, root, slots, i, tomorrow));
  return Array.from(skip, (value, k) => paid.map(column => column[k] - value));
}
