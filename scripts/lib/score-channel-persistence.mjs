// Independent marginal likelihood over the first observed pair in the last
// segment. Times are zero-based eval dates. Empty dates need no stored node.
const carry = [1, 63 / 64, 7 / 8, 1 / 2];
const base = [.25, .75];
const uniform = carry.map(() => 1 / carry.length);
const lags = [1, 4, 16];
const bit = n => n === 0 || n === 1;

function append(previous, at, truth, signal) {
  // Sum all possible reset dates between observations into a single mass.
  // Before the first observation every segmentation has the same prior.
  const start = previous ? carry.map((q, i) =>
    previous.evidence[i] * (1 - q ** (at - previous.at))) : uniform;
  const node = { previous, at, truth, signal, start, pairs: (previous?.pairs ?? 0) + 1 };
  const evidence = carry.map(() => 0), offsets = carry.map(() => [0, 0]);
  const ones = [1, 3], totals = [4, 4];
  let likelihood = 1;
  for (let first = node; first; first = first.previous) {
    // Beta-Bernoulli observations are exchangeable within a row, so prepend
    // one pair to the suffix. Both rows use the SAME segment boundary.
    const y = first.truth;
    likelihood *= (first.signal ? ones[y] : totals[y] - ones[y]) / totals[y];
    ones[y] += first.signal;
    totals[y]++;
    const d0 = ones[0] / totals[0] - base[0], d1 = ones[1] / totals[1] - base[1];
    for (let i = 0; i < carry.length; i++) {
      const mass = first.start[i] * carry[i] ** (at - first.at) * likelihood;
      evidence[i] += mass;
      offsets[i][0] += mass * d0;
      offsets[i][1] += mass * d1;
    }
  }
  const total = evidence.reduce((a, b) => a + b, 0);
  if (!(total > 0)) throw RangeError('channel evidence underflow');
  // Keep absolute prefix likelihoods for future segment starts. The centered
  // forecast, by contrast, is normalized across all hazards and starts.
  node.evidence = evidence;
  node.conditional = offsets.map((row, j) => row.map(x => x / evidence[j]));
  node.rates = evidence.map(x => x / total);
  node.offsets = offsets.map(row => row.map(x => x / total));
  return previous?.tilt ? tilted(node, previous.tilt) : node;
}

// A counterfactual may remove ONE likelihood factor from the hazard odds.
// Keep the unmodified per-hazard evidence and segment starts. Applying the
// same tilt after each future observation then includes all later factors.
function tilted(node, tilt) {
  const weights = node.rates.map((w, i) => w * tilt[i]);
  const norm = weights.reduce((a, b) => a + b, 0);
  if (!(norm > 0 && Number.isFinite(norm))) throw RangeError('invalid hazard reweighting');
  const rates = weights.map(w => w / norm);
  return { ...node, tilt, rates, offsets: node.conditional.map((row, i) => row.map(x => rates[i] * x)) };
}

// Hold only the change-rate distribution fixed through this measurement.
// Within each rate, the observation still updates both segment membership
// and Beta counts. No terminal bit, action, quota or fee is suppressed.
export function holdRateOnce(state, pair) {
  if (!pair || state.sources.some(s => s?.tilt)) throw RangeError('expected one measured intervention');
  const next = stepPersistence(state, pair);
  const before = state.sources[pair.source]?.rates ?? uniform;
  const node = next.sources[pair.source];
  const tilt = before.map((p, i) => p / node.rates[i]);
  const held = tilted(node, tilt);
  if (held.rates.some((p, i) => Math.abs(p - before[i]) > 1e-12))
    throw RangeError('inconsistent held hazard distribution');
  next.sources[pair.source] = held;
  return next;
}

export function stepPersistence(state, pair = null) {
  const windows = state.windows + 1;
  if (pair === null) return { windows, sources: state.sources };
  const { source, truth, signal } = pair;
  if (!bit(source) || !bit(truth) || !bit(signal)) throw TypeError('invalid channel pair');
  const sources = state.sources.slice();
  sources[source] = append(sources[source], state.windows, truth, signal);
  return { windows, sources };
}

export function buildPersistence(history = []) {
  if (!Array.isArray(history)) throw TypeError('invalid channel history');
  let state = { windows: 0, sources: [null, null] };
  for (const pair of history) {
    if (pair === undefined) throw TypeError('missing channel observation status');
    state = stepPersistence(state, pair);
  }
  return state;
}

// A reset anywhere since the latest pair returns both rows to base. The
// transition immediately after that pair is already due at lag zero.
function project(node, date) {
  const one = base.slice();
  if (node) for (let i = 0; i < carry.length; i++) {
    const alive = carry[i] ** (date - node.at);
    one[0] += node.offsets[i][0] * alive;
    one[1] += node.offsets[i][1] * alive;
  }
  return one;
}

export function projectPersistence(state, lag = 0) {
  if (!Number.isSafeInteger(lag) || lag < 0) throw RangeError('invalid channel forecast lag');
  return state.sources.map(node => project(node, state.windows + lag));
}

const fields = (obj, names) => obj !== null && typeof obj === 'object' && !Array.isArray(obj)
  && Object.keys(obj).length === names.length && names.every(k => Object.hasOwn(obj, k));
const near = (x, y) => Number.isFinite(x) && Math.abs(x - y) <= 1e-12;
const matches = (array, expected, check) => Array.isArray(array) && array.length === expected.length
  && expected.every((value, i) => check(array[i], value));
const vector = (actual, expected) => matches(actual, expected, near);

function checkControls(node, date, controls) {
  const fixed = carry.map((q, i) => base.map((p, y) =>
    node ? p + q ** (date - node.at) * node.conditional[i][y] : p));
  const uniform = base.map((_, y) => fixed.reduce((sum, row) => sum + row[y] / 4, 0));
  return fields(controls, ['fixed', 'uniform']) && matches(controls.fixed, fixed, vector)
    && vector(controls.uniform, uniform);
}

export function checkPersistence(state, receipt) {
  if (!fields(receipt, ['version', 'windows', 'one', 'sources'])
    || receipt.version !== 'renewing-channel.v1' || receipt.windows !== state.windows
    || !matches(receipt.one, projectPersistence(state), vector)) return false;
  return matches(receipt.sources, state.sources, (source, node) => {
    const age = node ? state.windows - node.at : null;
    const rates = node?.rates ?? uniform;
    const survival = lag => rates.reduce((s, p, i) => s + p * carry[i] ** lag, 0);
    return fields(source, ['pairs', 'lastAge', 'retained', 'rates', 'forecasts', 'controls'])
      && checkControls(node, state.windows, source.controls)
      && source.pairs === (node?.pairs ?? 0) && source.lastAge === age
      && (node ? near(source.retained, survival(age)) : source.retained === null)
      && vector(source.rates, rates)
      && matches(source.forecasts, lags, (forecast, lag) =>
        fields(forecast, ['lag', 'one', 'survival', 'controls']) && forecast.lag === lag
        && checkControls(node, state.windows + lag, forecast.controls)
        && vector(forecast.one, project(node, state.windows + lag))
        && near(forecast.survival, survival(lag)));
  });
}
