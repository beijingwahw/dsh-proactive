// Independent replay of the selected-route learner. The registry replay
// authenticates each observation and supplies its reconstructed v1 forecast.
const horizons = [1, 4, 16, 64, null];
const empty = () => ({ counts: { guarded: 0, priced: 0 }, sum: 0,
  experts: horizons.map(() => ({ cross: 0, information: 0, weight: 1 / 5 })) });
// Canonicalize signed zero so archived numbers survive JSON round trips.
const canonical = x => x === 0 ? 0 : x;
const clamp = (x, lo, hi) => canonical(Math.max(lo, Math.min(hi, x)));

// Compare the whole receipt, including dense horizon arrays. Do not invoke
// accessors or ignore extra non-enumerable fields on an incoming plan.
function matches(actual, expected) {
  if (expected === null || typeof expected !== 'object') return Object.is(actual, expected);
  const array = Array.isArray(expected), keys = Object.keys(expected);
  if (!actual || typeof actual !== 'object' || Array.isArray(actual) !== array
    || Object.getPrototypeOf(actual) !== Object.getPrototypeOf(expected)
    || Reflect.ownKeys(actual).length !== keys.length + Number(array)
    || (array && actual.length !== expected.length)) return false;
  return keys.every(key => {
    const field = Object.getOwnPropertyDescriptor(actual, key);
    return field?.enumerable && 'value' in field && matches(field.value, expected[key]);
  });
}

function forecast(cell = empty()) {
  const counts = { ...cell.counts }, n = counts.guarded + counts.priced;
  const baseline = n ? cell.sum / n : null;
  let gap = 0, sum = 0;
  const experts = cell.experts.map(({ cross, information, weight }, j) => {
    const value = clamp(cross / (.5 + information), -224.5, 224.5);
    gap += weight * value;
    sum += value;
    return { halfLife: horizons[j], weight, gap: value, information };
  });
  return { counts, baseline, experts, gap, equalWeightGap: canonical(sum / 5) };
}

function reconstruct(context, training, full, frozen, shuffled, legacy) {
  const law = (gap, counts = full.counts) => {
    if (training || counts.guarded < 2 || counts.priced < 2) return .5;
    const difference = Math.round(gap * 1e9);
    return difference === 0 ? .5 : difference > 0 ? .75 : .25;
  };
  const [fast, recent, medium, slow, allHistory] = full.experts;
  const p = law(full.gap);
  const probabilities = { full: p, allHistory: law(allHistory.gap), recent: law(recent.gap),
    equalWeight: law(full.equalWeightGap), frozen: law(frozen.gap, frozen.counts), reset: .5,
    shuffled: law(shuffled.gap, shuffled.counts), alwaysGuarded: 1, alwaysPriced: 0,
    legacy: law(legacy.estimates.guarded - legacy.estimates.priced),
    fast: law(fast.gap), medium: law(medium.gap), slow: law(slow.gap) };
  // All three estimates condition on the actual draw law.
  function complete(prediction) {
    const center = prediction.baseline ?? 61;
    return { ...prediction, estimates: {
      guarded: clamp(center + (1 - p) * prediction.gap, -51.25, 173.25),
      priced: clamp(center - p * prediction.gap, -51.25, 173.25) } };
  }
  return { context, full: complete(full), frozen: complete(frozen), shuffled: complete(shuffled),
    legacy, probabilities };
}

function update(table, prediction, p, { context, selected }, reward) {
  const cell = table.get(context) ?? empty();
  cell.counts[selected]++;
  cell.sum += reward;
  table.set(context, cell);
  if (prediction.baseline === null) return;

  const x = Number(selected === 'guarded') - p, u = reward - prediction.baseline;
  // Both losses use their own pre-draw forecasts. The second update starts
  // from the weights already revised by the first observation in the pair.
  const losses = prediction.experts.map(({ gap }) => (u - x * gap) ** 2);
  const best = Math.min(...losses);
  const evidence = cell.experts.map(({ weight }, j) => weight * Math.exp((best - losses[j]) / (2 * 10.5 ** 2)));
  const normalizer = evidence.reduce((sum, value) => sum + value, 0);
  for (const [j, expert] of cell.experts.entries()) {
    const halfLife = horizons[j], decay = halfLife === null ? 1 : 2 ** (-1 / halfLife);
    expert.cross = canonical(decay * expert.cross + x * u);
    expert.information = decay * expert.information + x * x;
    expert.weight = (31 / 32) * (evidence[j] / normalizer) + 1 / 160;
  }
}

export function createRouteMemory(totalRuns) {
  if (!Number.isSafeInteger(totalRuns) || totalRuns < 1 || totalRuns > 10_000)
    throw RangeError('invalid route-memory schedule');
  const cut = Math.floor(totalRuns / 2);
  const full = new Map(), shuffled = new Map();
  let frozen = cut === 0 ? new Map() : null, pending = null, cursor = 0;

  function accept(plans, feedback, legacy) {
    const { context, index, selected, propensity, reward } = feedback;
    if (!Number.isSafeInteger(index) || index < 0 || index >= totalRuns
      || !['root', 'secondary', 'tie'].includes(context)
      || !['guarded', 'priced'].includes(selected)
      || !Number.isFinite(propensity) || propensity <= 0 || propensity > 1
      || !Number.isFinite(reward) || reward < -51.25 || reward > 173.25
      || Math.round(reward * 20) / 20 !== reward)
      throw Error('invalid route-memory feedback');
    if (index !== cursor)
      throw Error('route-memory feedback is out of order');
    const current = forecast(full.get(context));
    const fixed = frozen === null ? current : forecast(frozen.get(context));
    const expected = reconstruct(context, index < cut, current, fixed, forecast(shuffled.get(context)), legacy);
    const p = expected.probabilities.full;
    if (!matches(plans, expected) || propensity !== (selected === 'guarded' ? p : 1 - p))
      throw Error('unmatched-route-memory-forecast-or-propensity');

    if (pending === null) pending = structuredClone({ plans: expected, feedback });
    else {
      const { plans: prior, feedback: first } = pending;
      const previous = prior.probabilities.full;
      update(full, prior.full, previous, first, first.reward);
      update(full, expected.full, p, feedback, reward);
      update(shuffled, prior.shuffled, previous, first, reward);
      update(shuffled, expected.shuffled, p, feedback, first.reward);
      pending = null;
    }
    if (index + 1 === cut) {
      pending = null;
      frozen = structuredClone(full);
    }
    cursor++;
  }

  const state = () => structuredClone({ full: [...full], shuffled: [...shuffled],
    frozen: frozen === null ? null : [...frozen], pending });
  return { accept, state };
}
