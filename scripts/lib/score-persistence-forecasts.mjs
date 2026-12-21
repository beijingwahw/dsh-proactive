// Called after receipt and history verification. Y selects a row of an
// already frozen conditional forecast. It never supplies the early bit Z.
const lags = [0, 1, 4, 16];
const fixedRates = { stationary: 0, slow: 1 / 64, medium: 1 / 8, fast: 1 / 2 };
const models = ['renewing', 'uniform', ...Object.keys(fixedRates), 'prior'];
const contrasts = [
  ...models.slice(1).map(control => ['renewing', control]),
  ['uniform', 'stationary'], ['stationary', 'prior'],
];
const bit = (cell, i) => i === 0 ? cell >> 1 : cell & 1;
const cell = x => Number.isInteger(x) && x >= 0 && x < 4;

function loss(p, z) {
  if (!(Number.isFinite(p) && p > 0 && p < 1)) throw Error('invalid channel probability');
  return { brier: (p - z) ** 2, logLoss: z ? -Math.log(p) : -Math.log1p(-p) };
}

function score(window, lag, i, target, z) {
  const { persistence, channel } = window;
  const y = bit(target.observedCell, i);
  const src = persistence.sources[i];
  const { one, controls } = lag === 0 ? { one: persistence.one[i], controls: src.controls }
    : src.forecasts.find(f => f.lag === lag);
  // A hazard of zero must coincide with the all-history Beta model.
  // Use that identity as a constraint, never as a substitute forecast.
  const [no, yes] = channel.counts[i][y];
  const alpha = y ? 3 : 1;
  if (Math.abs(controls.fixed[0][y] - (yes + alpha) / (4 + no + yes)) > 1e-12)
    throw Error('inconsistent stationary forecast');
  const probabilities = {
    renewing: one[y], uniform: controls.uniform[y], prior: alpha / 4,
    ...Object.fromEntries(Object.keys(fixedRates).map((name, j) => [name, controls.fixed[j][y]])),
  };
  return { taskId: target.taskId, probabilities,
    ...Object.fromEntries(models.map(name => [name, loss(probabilities[name], z)])) };
}

// Pathwise identity on paid, admitted pairs only. It needs neither iid
// sampling nor query overlap. It says nothing about the missed signals.
function rateLearning(windows, rows, scope, i) {
  const keys = Object.keys(fixedRates);
  const cumulative = keys.map(() => 0);
  const logSize = Math.log(keys.length);
  const steps = [];
  let mixture = 0, uniform = 0, maxError = 0;
  const posterior = () => cumulative.map(x => Math.exp(mixture - logSize - x));
  for (const [t, window] of windows.entries()) {
    const source = window.persistence.sources[i];
    const before = posterior();
    if (source.pairs !== steps.length || before.some((p, j) => Math.abs(source.rates[j] - p) > 1e-10))
      throw new RangeError('channel weights disagree with previous predictive losses');
    const row = rows[t], m = row.measurement;
    if (!m?.eligible || m.source !== scope) continue;
    const sample = score(window, 0, i, row, m.early);
    mixture += sample.renewing.logLoss;
    uniform += sample.uniform.logLoss;
    for (const [j, k] of keys.entries()) cumulative[j] += sample[k].logLoss;
    const best = Math.min(...cumulative);
    // Stable negative log of the equally weighted mixture likelihood.
    const expected = best + logSize - Math.log(cumulative.reduce((z, x) => z + Math.exp(best - x), 0));
    maxError = Math.max(maxError, Math.abs(mixture - expected));
    if (!(maxError <= 1e-10)) throw new RangeError('predictive mixture identity failed');
    steps.push({ taskId: row.taskId, prior: before, posterior: posterior(),
      cumulativeExcess: mixture - best, logLossVsUniform: sample.renewing.logLoss - sample.uniform.logLoss });
  }
  return { scope, count: steps.length, order: keys, steps, bound: logSize,
    cumulative: steps.length ? { renewing: mixture, uniform,
      fixed: Object.fromEntries(keys.map((key, j) => [key, cumulative[j]])),
      excessOverBestFixed: mixture - Math.min(...cumulative), excessOverUniform: mixture - uniform,
      maxIdentityError: maxError } : null };
}

function summarize(samples) {
  const mean = f => samples.length ? samples.reduce((sum, row) => sum + f(row), 0) / samples.length : null;
  const scores = Object.fromEntries(models.map(k => [k, {
    brier: mean(row => row[k].brier), logLoss: mean(row => row[k].logLoss),
  }]));
  const paired = Object.fromEntries(contrasts.map(([a, b]) => [a + '-' + b, {
    distinctForecasts: samples.filter(row => Math.abs(row.probabilities[a] - row.probabilities[b]) > 1e-12).length,
    brier: mean(row => row[a].brier - row[b].brier),
    logLoss: mean(row => row[a].logLoss - row[b].logLoss),
    failedTaskIds: [...new Set(samples.filter(row => row[a].brier - row[b].brier > 1e-12).map(row => row.taskId))],
  }]));
  return { count: samples.length, scores, paired };
}

export function scorePersistenceForecasts(events, rows, panelSignals) {
  const scopes = events[0]?.originalReceipt?.candidates ?? [];
  const panel = panelSignals !== undefined;
  if (rows.length !== events.length || (events.length && scopes.length !== 2)
    || (panel && (!Array.isArray(panelSignals) || panelSignals.length !== rows.length)))
    throw Error('unaligned persistence forecast inputs');
  const windows = events.map((event, t) => {
    const window = event.originalReceipt.context.adaptiveWindow;
    const row = rows[t];
    if (event.taskId !== row.taskId || !cell(row.observedCell)
      || window.persistence?.version !== 'renewing-channel.v1'
      || scopes.some((s, i) => event.originalReceipt.candidates[i] !== s)
      || (panel && !cell(panelSignals[t]))) throw Error('invalid persistence forecast history');
    const m = row.measurement;
    if (m?.eligible && (!scopes.includes(m.source) || ![0, 1].includes(m.early)
      || (panel && bit(panelSignals[t], scopes.indexOf(m.source)) !== m.early)))
      throw Error('inconsistent paid signal');
    return window;
  });

  function series(allSources) {
    return lags.map(lag => {
      const groups = scopes.map(() => []);
      for (let t = lag; t < rows.length; t++) {
        const target = rows[t], m = target.measurement;
        for (const [i, source] of scopes.entries()) {
          if (!allSources && !(m?.eligible && m.source === source)) continue;
          const z = allSources ? bit(panelSignals[t], i) : m.early;
          groups[i].push(score(windows[t - lag], lag, i, target, z));
        }
      }
      return { lag, pooled: summarize(groups.flat()),
        sources: scopes.map((source, i) => ({ source, ...summarize(groups[i]) })) };
    });
  }
  return {
    target: 'P(early change at t+lag | terminal change bit at t+lag), frozen before query at t',
    fixedRates, uniform: 'equal weights over the four fixed-rate forecasts at every origin',
    distinctForecasts: 'absolute probability difference above 1e-12, same history and forecast origin',
    units: { lag: 'evaluation tasks', count: 'source-task pairs', brier: 'squared probability error', logLoss: 'nats' },
    aggregation: 'mean per source-task pair within each lag, no pooling across lags',
    pairedDifference: 'left minus right loss, negative favors left',
    failedTaskIds: 'target tasks with left Brier loss higher by more than 1e-12 on at least one included source',
    interpretation: 'conditional forecast quality only, no attribution of policy value',
    rateLearning: { unit: 'cumulative nats on timely purchased pairs at lag zero',
      comparator: 'best single fixed hazard on this same observed sequence, chosen in hindsight',
      boundScope: 'per source, excludes panel-only signals and later horizons, no net return bound',
      sources: scopes.map((s, i) => rateLearning(windows, rows, s, i)) },
    paid: series(false), paidSelection: 'eligible purchases at target time only, subject to selection bias',
    panel: panel ? series(true) : null, panelSelection: 'both target signals, evaluator only',
  };
}
