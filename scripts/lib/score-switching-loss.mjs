// Independent audit of the 21 pre-action forecasts. The archive verifier
// separately binds both expert forecasts to their dated training prefixes.
const rates = [0, 1 / 16, 1 / 4], ratePrior = [.5, .25, .25];
const experts = ['slow', 'fast'], initial = [.75, .25];
const sum = xs => xs.reduce((s, x) => s + x, 0);
const near = (x, y) => Math.abs(x - y) <= 1e-12;
const vector = (xs, n) => Array.isArray(xs) && xs.length === n
  && [...xs].every(x => Number.isFinite(x) && x > 0 && x < 1);
const forecast = xs => vector(xs, 4) && near(sum(xs), 1);

function logSum(xs) {
  const max = Math.max(...xs);
  return max + Math.log(sum(xs.map(x => Math.exp(x - max))));
}

// Keep normalized log masses for (rate, current expert). The ten training
// labels have already trained both experts, with zero mixture updates.
function replay(rows) {
  let joint = ratePrior.map(p => initial.map(q => Math.log(p * q)));
  let clock = ratePrior.map(p => initial.map(q => p * q));
  const emissions = [];
  let trackingLogLoss = 0;
  for (const [i, row] of rows.entries()) {
    const state = row?.switchingState, cells = row?.tracking?.cells, y = row?.observedCell;
    if (row?.taskId !== 'window-' + (i + 11) || !Number.isInteger(y) || y < 0 || y > 3
      || state?.version !== 'switching-memory.v1' || state.updates !== i
      || !forecast(cells) || !forecast(state.slowCells) || !forecast(state.fastCells)
      || !Array.isArray(state.joint) || state.joint.length !== rates.length
      || !joint.every((pair, j) => vector(state.joint[j], 2)
        && pair.every((value, e) => near(Math.log(state.joint[j][e]), value)))
      || !near(sum(state.joint.flat()), 1)) throw Error('invalid-switching-receipt');

    const predictions = [state.slowCells, state.fastCells];
    const clockShare = sum(clock.map(pair => pair[0])), actualShare = sum(state.joint.map(pair => pair[0]));
    if (!near(row.slowShare, actualShare) || !near(row.clockOnlySlowShare, clockShare)
      || !forecast(row.clockOnly?.cells)
      || !row.clockOnly.cells.every((p, c) => near(p, clockShare * predictions[0][c] + (1 - clockShare) * predictions[1][c])))
      throw Error('unmatched-switching-clock');
    clock = clock.map((pair, j) => pair.map((p, e) => (1 - rates[j]) * p + rates[j] * pair[1 - e]));
    const score = cell => joint.map(pair => pair.map((x, e) => x + Math.log(predictions[e][cell])));
    const mixture = cells.map((_, c) => logSum(score(c).flat()));
    if (!mixture.every((x, c) => near(x, Math.log(cells[c])))) throw Error('unmatched-switching-forecast');
    trackingLogLoss -= Math.log(cells[y]);
    emissions.push(predictions.map(xs => Math.log(xs[y])));
    // Score first, then transition within each rate. At rate zero the
    // switched term is -Infinity and the staying term is finite.
    joint = score(y).map((pair, j) => pair.map((x, e) => logSum([
      x + Math.log1p(-rates[j]), pair[1 - e] + Math.log(rates[j]),
    ]) - mixture[y]));
  }
  return { trackingLogLoss, emissions };
}

// For a fixed start and exact switch count k, parity determines the last
// expert. Track the sum and maximum of the path likelihoods independently
// of the switch model. Staying keeps k and switching arrives from k - 1.
function groupPaths(emissions, start) {
  const first = emissions[0][start];
  let groups = [{ total: first, best: first, path: 'SF'[start], count: 1 }];
  for (let i = 1; i < emissions.length; i++) {
    groups = Array.from({ length: i + 1 }, (_, k) => {
      const parents = [groups[k], groups[k - 1]].filter(Boolean);
      const winner = parents.reduce((a, b) => a.best >= b.best ? a : b);
      const expert = start ^ (k & 1), value = emissions[i][expert];
      return { total: logSum(parents.map(p => p.total)) + value, best: winner.best + value,
        path: winner.path + 'SF'[expert], count: sum(parents.map(p => p.count)) };
    });
  }
  return groups;
}

export function scoreSwitchingLoss(rows) {
  if (!Array.isArray(rows) || rows.length !== 21) throw Error('incomplete-switching-calendar');
  const { trackingLogLoss, emissions } = replay(rows);
  const byStart = {}, evidence = [], masses = [];
  for (const [start, name] of experts.entries()) {
    byStart[name] = groupPaths(emissions, start).map(({ total, best, path, count }, switches) => {
      // Twenty boundaries. For zero switches the rate-zero component
      // contributes its entire initial mass. Avoid 0 * log(0).
      const prior = Math.log(initial[start]) + logSum(rates.map((rate, j) =>
        Math.log(ratePrior[j]) + (switches ? switches * Math.log(rate) : 0)
        + (rows.length - 1 - switches) * Math.log1p(-rate)));
      const groupPriorMass = count * Math.exp(prior);
      evidence.push(total + prior);
      masses.push(groupPriorMass);
      const bestLogLoss = -best, regret = trackingLogLoss - bestLogLoss, regretBound = -prior;
      if (!(regret <= regretBound + 1e-10)) throw Error('invalid-switching-regret');
      return { switches, bestPath: path, bestLogLoss, regret, regretBound, groupPriorMass };
    });
  }
  const marginalLogLoss = -logSum(evidence);
  if (!near(sum(masses), 1) || !(Math.abs(marginalLogLoss - trackingLogLoss) <= 1e-10))
    throw Error('unmatched-switching-marginal');
  const change = rows.map(row => row.slowShare - row.clockOnlySlowShare);
  const first = sign => rows.find((_, i) => sign * change[i] > 1e-12)?.taskId ?? null;
  const nonzero = change.filter(x => Math.abs(x) > 1e-12);
  const clockLoss = -sum(rows.map(r => Math.log(r.clockOnly.cells[r.observedCell])));
  // The zero-switch component alone reserves 3/8 for the selected
  // slow expert. Other rates add mass to the same all-slow path.
  const fixed = byStart.slow[0], cap = -Math.log(initial[0] * ratePrior[0]);
  if (fixed.regretBound > cap + 1e-12 || fixed.regret > cap + 1e-10)
    throw Error('unmatched-switching-protection');
  return { version: 'switching-loss.v1', unit: 'nats', count: rows.length,
    rates: [...rates], ratePrior: [...ratePrior], startPrior: { slow: initial[0], fast: initial[1] },
    trackingLogLoss, marginalLogLoss, byStart,
    againstSelectedExpert: { cumulativeExcess: fixed.regret, cumulativeBound: fixed.regretBound,
      horizonIndependentBound: cap, meanExcess: fixed.regret / rows.length, meanBound: fixed.regretBound / rows.length },
    feedbackVsClock: { firstAbove: first(1), firstBelow: first(-1),
      reversals: nonzero.filter((x, i) => i && x * nonzero[i - 1] < 0).length,
      largestAbsoluteShareChange: Math.max(...change.map(Math.abs)),
      clockLogLoss: clockLoss, excessLogLoss: trackingLogLoss - clockLoss },
    interpretation: 'Prediction only, no return guarantee. S denotes slow and F fast. Regret is tracking minus hindsight log loss. '
      + 'Its bound is the negative log prior of one path. Group mass sums all paths with that start and switch count.' };
}
