import { holdRateOnce, projectPersistence, stepPersistence } from './score-channel-persistence.mjs';

// Independent continuation audit for the two-file observation model. The
// caller reconstructs the prefix (including any reset or feedback ablation)
// and its likelihoods from the recorded facts before invoking this function.
// Values exclude today's payoff and today's fee.
export function valueAfterRead({ prefix, extend, hazards, counts, mode, fixed, slots, remaining, shift,
  signalLearning, memory, includeHeld = true }) {
  if (slots === 0 || remaining === 1) return { keep: 0, spend: 0, after: [0, 0],
    ...(memory && includeHeld ? { held: [0, 0] } : {}) };
  const learns = mode === 'full' || mode === 'shuffled';
  const tailLength = remaining - 2;
  const scale = 10.5 * shift;

  // Pool by counts only for stationary sources. For a changing source,
  // preserve the dated observations and the optional held rate update.
  const children = new Map(), dates = new Map(), schedules = new Map();
  function child(world, y) {
    if (!children.has(world)) children.set(world, []);
    return children.get(world)[y] ??= extend(world, y);
  }
  const channels = new Map();
  function channel(frequencies) {
    const key = frequencies.join(',');
    if (!channels.has(key)) {
      // Rows are A0, A1, B0, B1. Each pair counts signal zero and one.
      const one = [0, 1, 2, 3].map(row =>
        ((row % 2 ? 3 : 1) + frequencies[2 * row + 1])
        / (4 + frequencies[2 * row] + frequencies[2 * row + 1]));
      channels.set(key, { frequencies, one });
    }
    return channels.get(key);
  }
  // Conditional on the last paid observation, an unobserved gap has a
  // closed-form transition. Pool equivalent children across terminal cells.
  function renewal(state) {
    const forecasts = [projectPersistence(state).flat()];
    return { state, one: forecasts[0], forecasts, children: new Map() };
  }
  function update(signal, row, z, hold = false) {
    if (signal.state) {
      const key = row === null ? -1 : 2 * row + z + (hold ? 8 : 0);
      if (!signal.children.has(key)) {
        const pair = row === null ? null : { source: row >> 1, truth: row & 1, signal: z };
        signal.children.set(key, renewal(hold ? holdRateOnce(signal.state, pair) : stepPersistence(signal.state, pair)));
      }
      return signal.children.get(key);
    }
    if (row === null) return signal;
    const updated = signal.frequencies.slice();
    updated[2 * row + z]++;
    return channel(updated);
  }
  const initial = memory ? renewal(memory) : channel(counts.flat(2));

  // Only discordant cells distinguish the two downstream action laws. For
  // each signal compare the joint masses directly, without dividing by the
  // signal's probability or copying the runtime's conditional forecasts.
  function price(a, b, signal, probe, lag = 0) {
    const forecast = signal.state ? (signal.forecasts[lag] ??= projectPersistence(signal.state, lag).flat()) : signal.one;
    const aOne = forecast[probe === 0 ? 1 : 2];
    const bOne = forecast[probe === 0 ? 0 : 3];
    const informed = Math.max(a * aOne, b * bOne) + Math.max(a * (1 - aOne), b * (1 - bOne));
    const blind = fixed === 0 ? a : fixed === 1 ? b : Math.max(a, b);
    return scale * (informed - blind) - 0.4;
  }

  // An inspection changes the signal model only after verification. The
  // terminal pair is independently available under all three choices.
  function average(world, signal, probe, quota, nextValue, hold = false) {
    if (!quota) return 0;
    if (!learns) return nextValue(world, signal, quota);
    let value = 0;
    for (let y = 0; y < 4; y++) {
      const next = child(world, y);
      // The fixed control still observes every final pair. Passive learning
      // changes the current purchase criterion only, not this transition.
      if (probe === null || signalLearning === 'fixed') {
        value += world.cells[y] * nextValue(next, update(signal, null), quota);
        continue;
      }
      const truth = probe === 0 ? y >> 1 : y & 1;
      const row = 2 * probe + truth;
      const p = signal.one[row];
      for (let z = 0; z < 2; z++) {
        value += world.cells[y] * (z ? p : 1 - p) * nextValue(next, update(signal, row, z, hold), quota);
      }
    }
    return value;
  }

  // The posterior already includes the transition after tomorrow's outcome.
  // The first open-loop date is at lag zero. Columns hold only B, then only A.
  function calendar(world) {
    if (dates.has(world)) return dates.get(world);
    const weights = world.evidence.at(-1);
    const total = weights.reduce((sum, w) => sum + w, 0);
    const rows = [];
    for (let lag = 0; lag < tailLength; lag++) {
      let a = 0, b = 0;
      for (let i = 0; i < hazards.length; i++) {
        const survive = learns ? (1 - hazards[i]) ** lag : 1;
        const reset = (1 - survive) * weights[i] / 4;
        a += survive * world.singletons[i][1] + reset;
        b += survive * world.singletons[i][0] + reset;
      }
      rows.push([a / total, b / total]);
    }
    dates.set(world, rows);
    return rows;
  }

  function tail(world, signal, quota) {
    if (!tailLength || !quota) return 0;
    if (!schedules.has(world)) schedules.set(world, new Map());
    const cache = schedules.get(world);
    const cap = Math.min(tailLength, slots);
    if (!cache.has(signal)) {
      const values = Array(cap + 1).fill(0);
      for (const [lag, [a, b]] of calendar(world).entries()) {
        const gain = Math.max(price(a, b, signal, 0, lag), price(a, b, signal, 1, lag));
        if (gain <= 0) continue;
        // Descending capacities allow at most one purchase on this date.
        for (let k = cap; k > 0; k--) values[k] = Math.max(values[k], gain + values[k - 1]);
      }
      cache.set(signal, values);
    }
    return cache.get(signal)[Math.min(cap, quota)];
  }

  function tomorrow(world, signal, quota) {
    let best = average(world, signal, null, quota, tail);
    for (const probe of [0, 1]) {
      const gain = price(world.cells[2], world.cells[1], signal, probe);
      const later = average(world, signal, probe, quota - 1, tail);
      best = Math.max(best, gain + later);
    }
    return best;
  }

  const keep = average(prefix, initial, null, slots, tomorrow);
  const spend = average(prefix, initial, null, slots - 1, tomorrow);
  const after = signalLearning === 'fixed' ? [spend, spend]
    : [0, 1].map(probe => average(prefix, initial, probe, slots - 1, tomorrow));
  return { keep, spend, after,
    ...(memory && includeHeld ? { held: [0, 1].map(probe => average(prefix, initial, probe, slots - 1, tomorrow, true)) } : {}) };
}
