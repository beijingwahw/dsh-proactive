// Descriptive checks on the complete, audited v2 evaluation sequence. Every
// forecast is the original pre-draw forecast, even for delayed feedback.
const horizons = { fast: 1, recent: 4, medium: 16, slow: 64, allHistory: null };
const comparisons = ['equalWeight', 'legacy'];
const rules = ['full', ...Object.keys(horizons), ...comparisons, 'frozen', 'shuffled', 'reset'];
const seriousLossThreshold = 10.5 ** 2;
const table = (keys, make) => Object.fromEntries(keys.map(k => [k, make(k)]));
const roundedGap = gap => Math.round(gap * 1e9);
const direction = gap => Math.sign(roundedGap(gap));
const pick = (draw, p) => draw < p * 2 ** 48 ? 'guarded' : 'priced';

function forecasts({ full, frozen, shuffled, legacy }) {
  const fixed = table(Object.keys(horizons), k => full.experts.find(e => e.halfLife === horizons[k]).gap);
  return { full: full.gap, ...fixed, equalWeight: full.equalWeightGap,
    legacy: legacy.estimates.guarded - legacy.estimates.priced,
    frozen: frozen.gap, shuffled: shuffled.gap, reset: 0 };
}

function exposure() {
  return { calendars: 0, eligible: 0, selected: { guarded: 0, priced: 0 }, priorBothArms: 0,
    experts: table(Object.keys(horizons), k => ({ halfLife: horizons[k],
      meanWeight: 0, meanInformation: 0, positiveInformation: 0 })),
    versus: table(comparisons, () => ({ differentForecast: 0, oppositeSigns: 0,
      differentLaw: 0, changedDraw: 0 })) };
}

function record(group, { feedback, draw, plans }, gaps) {
  const { full, probabilities: p } = plans;
  group.calendars++;
  group.eligible += Number(full.baseline !== null);
  group.selected[feedback.selected]++;
  group.priorBothArms += Number(full.counts.guarded > 0 && full.counts.priced > 0);
  for (const stats of Object.values(group.experts)) {
    const { weight, information } = full.experts.find(e => e.halfLife === stats.halfLife);
    stats.meanWeight += weight;
    stats.meanInformation += information;
    stats.positiveInformation += Number(information > 0);
  }
  for (const k of comparisons) {
    const stats = group.versus[k];
    stats.differentForecast += Number(roundedGap(gaps.full) !== roundedGap(gaps[k]));
    stats.oppositeSigns += Number(direction(gaps.full) * direction(gaps[k]) < 0);
    stats.differentLaw += Number(p.full !== p[k]);
    stats.changedDraw += Number(pick(draw, p[k]) !== feedback.selected);
  }
}

export function summarizeRouteHorizons(rows) {
  const paired = rows.length - rows.length % 2;
  const pooled = exposure(), byContext = {}, totals = table(rules, () => 0);
  const previous = new Map(), firstReversals = [], firstOpposed = [], firstSeriousLosses = [];
  for (const row of rows) {
    const { feedback, draw, plans } = row;
    const { index, context, selected, reward, head, propensity } = feedback;
    const { full: { baseline }, probabilities: p } = plans;
    const gaps = forecasts(plans);
    record(pooled, row, gaps);
    record(byContext[context] ??= exposure(), row, gaps);

    const current = { index, context, head, selected, gap: gaps.full, pGuarded: p.full };
    const prior = previous.get(context);
    if (prior && direction(prior.gap) * direction(gaps.full) < 0 && firstReversals.length < 5)
      firstReversals.push({ prior, current });
    if (direction(gaps.full)) previous.set(context, current);
    const comparison = { ...current, equalWeightGap: gaps.equalWeight,
      equalWeightPGuarded: p.equalWeight, equalWeightSelection: pick(draw, p.equalWeight) };
    if (direction(gaps.full) * direction(gaps.equalWeight) < 0 && firstOpposed.length < 5)
      firstOpposed.push(comparison);

    // Score every gap against the same outcome, earlier context baseline and
    // centered assignment. No conditioning on disagreement or realized loss.
    if (baseline === null) continue;
    const x = Number(selected === 'guarded') - p.full;
    const loss = table(rules, k => (reward - baseline - x * gaps[k]) ** 2);
    for (const k of rules) totals[k] += loss[k];
    if (loss.full - loss.equalWeight > seriousLossThreshold && firstSeriousLosses.length < 5)
      firstSeriousLosses.push({ ...comparison, propensity, reward, baseline, x,
        fullLoss: loss.full, equalWeightLoss: loss.equalWeight });
  }
  for (const group of [pooled, ...Object.values(byContext)]) {
    for (const stats of Object.values(group.experts)) {
      stats.meanWeight = group.calendars ? stats.meanWeight / group.calendars : null;
      stats.meanInformation = group.calendars ? stats.meanInformation / group.calendars : null;
    }
  }
  const { calendars, eligible } = pooled;
  const prequential = table(rules, k => ({ count: eligible, meanSquaredResidual: eligible ? totals[k] / eligible : null }));
  return { calendars, eligible, paired, unpaired: rows.length - paired, pending: rows.length - paired,
    prequential, exposure: pooled, byContext,
    firstReversals, firstOpposed, firstSeriousLosses, seriousLossThreshold,
    scope: 'Exposure covers every evaluation draw. Reversals compare successive nonzero full gaps within a context. '
      + 'Opposed gaps compare full with equal weight. Common-draw changes cannot establish a causal effect or reveal unchosen rewards. '
      + 'Squared residuals use every available prior baseline and the executed reward. They measure forecast error only and never add intrinsic reward. '
      + `Serious losses exceed the equal-weight loss by more than ${seriousLossThreshold} squared work credits.` };
}
