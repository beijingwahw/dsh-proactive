// Evaluate the *original*, pre-draw successor forecasts. Preceding sequence
// checks have already reconstructed them from the prefix independently.
// The targets below are computed by re-planning in score-signal-excursions,
// using the fixed final files and all feasible completions of the early bits.
const bit = (cell, i) => i ? cell & 1 : cell >> 1;
const sources = [0, 1];
const mean = xs => xs.reduce((a, b) => a + b, 0) / xs.length;
const near = (x, y) => Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= 1e-9;
const range = xs => {
  const lower = Math.min(...xs), upper = Math.max(...xs);
  return { lower, upper, point: lower === upper ? lower : null };
};
const changed = (a, b) => a.query !== b.query || a.actions.some((v, i) => v !== b.actions[i]);
function matches(rule, signal, outcome) {
  return rule.query === outcome.source
    && rule.actions[rule.query < 0 ? 0 : bit(signal, rule.query)] === outcome.preference;
}

export function downstreamTargets(day, current, tomorrow, paths, spent) {
  const design = day.plan.directed.downstream;
  return sources.map(i => {
    const branch = design.branches[8 * i + 2 * day.truth + bit(current, i)];
    const { admit, omit } = branch;
    const { now, later } = paths[i];
    if (!matches(admit, tomorrow, later) || !matches(omit, tomorrow, spent))
      throw RangeError('successor decision differs from pre-query branch');
    // Average out only the independent terminal action tape. The next
    // inspection, if any, is paid under each policy that actually buys it.
    const gain = later.integrated - spent.integrated;
    const total = now.integrated + gain;
    const used = Number(changed(admit, omit));
    const error = design.gain[i] - gain;
    const pairError = design.total[i] - total;
    return { gain, total, used, error, squaredError: error ** 2, zeroSquaredError: gain ** 2,
      improvementOverZero: gain ** 2 - error ** 2,
      improvementOverImmediate: (design.immediate[i] - total) ** 2 - pairError ** 2,
      brier: (design.changed[i] - used) ** 2,
      conditionalError: admit.value - omit.value - gain };
  });
}

const metrics = ['gain', 'total', 'used', 'error', 'squaredError', 'zeroSquaredError',
  'improvementOverZero', 'improvementOverImmediate', 'brier', 'conditionalError'];

// Both paid alternatives must use the SAME hidden world. Calculate each
// difference before minimizing/maximizing, including the ablation contrast.
function evaluate(forecast, targets, weight, vsRatio) {
  const result = Object.fromEntries(metrics.map(k => [k, mean(targets.map(row => row[k]))]));
  const gap = targets[0].total - targets[1].total;
  result.allocationDelta = weight * gap;
  result.vsRatioDelta = vsRatio * gap;
  result.vsRatioNext = vsRatio * (targets[0].gain - targets[1].gain);
  result.vsRatioImmediate = result.vsRatioDelta - result.vsRatioNext;
  result.advantageError = forecast.total[0] - forecast.total[1] - gap;
  result.squaredAdvantageError = result.advantageError ** 2;
  result.advantageImprovement = (forecast.immediate[0] - forecast.immediate[1] - gap) ** 2
    - result.squaredAdvantageError;
  return result;
}

export function scoreDownstreamStart(day, next, table, panelKey, ablated) {
  const { downstream: forecast, allocation } = day.plan.directed;
  const weight = (allocation[1] - ablated[1]) / 16;
  const vsRatio = (allocation[1] - day.informationRatio[1]) / 16;
  const scores = Array.from(table, ([key, targets]) => ({ key, scores: evaluate(forecast, targets, weight, vsRatio) }));
  if (!scores.length) throw RangeError('missing downstream completions');
  const bounds = Object.fromEntries(Object.keys(scores[0].scores).map(k => {
    const values = scores.map(row => row.scores[k]);
    const bound = range(values);
    if (!values.every(Number.isFinite)) throw RangeError('invalid downstream score');
    // Deterministic witnesses for each marginal bound. Each cell describes
    // BOTH files, and both alternatives must use this one completion.
    const witness = x => {
      const key = scores[values.indexOf(x)].key;
      return [key >> 2, key & 3];
    };
    return [k, { ...bound, lowerWitness: witness(bound.lower), upperWitness: witness(bound.upper) }];
  }));
  const result = { taskId: day.taskId, successorId: next.taskId, bounds,
    predicted: { gain: forecast.gain, total: forecast.total, changeProbability: forecast.changed,
      allocationDelta: weight * (forecast.total[0] - forecast.total[1]),
      vsRatioDelta: vsRatio * (forecast.total[0] - forecast.total[1]),
      vsRatioNext: vsRatio * (forecast.gain[0] - forecast.gain[1]) },
    actualPurchase: null };
  if (day.source >= 0) {
    const i = day.source;
    const branch = forecast.branches[8 * i + 2 * day.truth + bit(day.domain[0], i)];
    const predicted = branch.admit;
    const actions = predicted.query < 0 ? [next.blind, next.blind]
      : next.plan.options[predicted.query].responses.map(r => next.scopes.indexOf(r.action));
    if (predicted.query !== next.source || actions.some((v, j) => v !== predicted.actions[j]))
      throw RangeError('unmatched downstream receipt');
    const actual = [...table.values()].map(v => v[i]);
    result.actualPurchase = { source: day.scopes[i], predictedGain: forecast.gain[i],
      afterMeasurement: predicted.value - branch.omit.value,
      changedRule: changed(predicted, branch.omit), gain: range(actual.map(r => r.gain)) };
  }
  if (panelKey !== undefined) {
    const targets = table.get(panelKey);
    if (!targets) throw RangeError('infeasible downstream panel');
    result.panel = { targets, scores: evaluate(forecast, targets, weight, vsRatio) };
    if (Object.entries(result.panel.scores).some(([k, v]) =>
      !Number.isFinite(v) || v < bounds[k].lower || v > bounds[k].upper))
      throw RangeError('inconsistent downstream panel');
  }
  return result;
}

export function downstreamReport(trace, panel) {
  if (panel && (panel.length !== trace.length || trace.some((r, i) => r.taskId !== panel[i].taskId
    || !near(r.panel?.scores.allocationDelta, panel[i].integratedInformation)
    || !near(r.panel?.scores.vsRatioDelta, panel[i].integratedVsRatio)
    || !near(r.panel?.scores.vsRatioNext, panel[i].integratedVsRatioLater))))
    throw RangeError('inconsistent downstream allocation value');
  const names = Object.keys(trace[0].bounds);
  // Starts are disjoint. The envelope of their mean is attained by joining
  // the minimizing (or maximizing) completion from each separate pair.
  const bounds = Object.fromEntries(names.map(k => {
    const lower = mean(trace.map(r => r.bounds[k].lower)), upper = mean(trace.map(r => r.bounds[k].upper));
    return [k, { lower, upper, point: lower === upper ? lower : null,
      lowerWitness: trace.map(r => r.bounds[k].lowerWitness),
      upperWitness: trace.map(r => r.bounds[k].upperWitness) }];
  }));
  const recorded = trace.filter(r => r.actualPurchase);
  const meanScores = panel ? Object.fromEntries(names.map(k => [k, mean(trace.map(r => r.panel.scores[k]))])) : null;
  return { estimand: 'successor gain from using a purchased signal at funded pair starts',
    aggregate: 'equal pair weights, equal source weights except contrasts', unit: 'work-credit',
    squaredUnit: 'work-credit squared', unitless: ['used', 'brier'], actionDrawIntegrated: true,
    witnessEncoding: 'trace order, [start, successor], each 2 * earlyFirst + earlySecond, feasible not observed',
    policyValueIdentified: false,
    promotionAuthorized: false, paidStarts: recorded.length,
    changedRules: recorded.filter(r => r.actualPurchase.changedRule).map(r => r.taskId),
    noPossibleEffect: trace.filter(r => r.predicted.changeProbability.every(x => x <= 1e-12)).map(r => r.taskId),
    predictedLosses: trace.filter(r => r.predicted.gain.some(x => x < -1e-10)).map(r => r.taskId),
    bounds, trace, panel: panel ? { evaluatorOnly: true, meanScores,
      immediateWinLaterLossVsRatio: trace.filter(r => r.panel.scores.vsRatioImmediate > 1e-10
        && r.panel.scores.vsRatioNext < -1e-10).map(r => r.taskId),
      falseGains: trace.flatMap(r => r.panel.targets.flatMap((row, i) =>
        r.predicted.gain[i] > 1e-10 && row.gain <= 0 ? [{ taskId: r.taskId, source: i, gain: row.gain }] : [])),
      worseThanImmediate: trace.filter(r => r.panel.scores.allocationDelta < -1e-10).map(r => r.taskId),
      worseThanRatio: trace.filter(r => r.panel.scores.vsRatioDelta < -1e-10).map(r => r.taskId) } : null };
}
