// Input is the complete, ordered output of the independent archive scorer.
// It must bind the schedule, unused draws, assignment, costs and outcomes
// before reducing a run to these pairs. A digest supplied here only supports
// deduplication. It cannot demonstrate that the draws were independent.
import { pricedReleaseRule, releaseRule } from './score-age-guard.mjs';
import { replayFirstVetoLearning } from './learn-first-veto.mjs';
const arms = ['immediate', 'delayed', 'skip'];
const probabilities = { immediate: .5, delayed: .25, skip: .25 };
const comparisons = [['immediate', 'delayed'], ['delayed', 'skip'], ['immediate', 'skip']];
const horizons = ['first', 'successor', 'pair'];
const alpha = .05;
const perInterval = alpha / (comparisons.length * horizons.length);
const pricedAlpha = alpha / ((comparisons.length + 1) * horizons.length);
const tuningPairs = 32;
const minimumEss = 30;
// Each first veto contributes exactly one realized randomized arm. A
// disagreement between skip and pay needs support on all three arms.
export function shadowFeasibility(totalRuns) {
  const trainingRuns = Math.floor(totalRuns / 2);
  const evaluationRuns = totalRuns - trainingRuns;
  const minimumDisagreements = arms.length * minimumEss;
  return { trainingRuns, evaluationRuns, minimumEssPerArm: minimumEss, minimumDisagreements,
    disagreementInferenceImpossibleBySize: evaluationRuns < minimumDisagreements,
    sufficientSupportGuaranteed: false };
}
const concentrationLimit = .2;
const maxExperiments = 10_000;
const maxPairsPerExperiment = 64;
export function releaseSupportDesign() {
  return { probabilities: { ...probabilities }, minimumEss, concentrationLimit };
}
const digest = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const taskId = x => typeof x === 'string' && /^[a-zA-Z0-9._-]{1,96}$/.test(x);
const unverified = {
  identifiable: false, independentRandomnessVerified: false, promotionAuthorized: false,
};
const invalid = (reason, experimentIndex, pairIndex) => ({
  ...unverified, valid: false, inferenceReady: false, reason, contrasts: null,
  ...(experimentIndex === undefined ? {} : { experimentIndex }),
  ...(pairIndex === undefined ? {} : { pairIndex }),
});

// One mandatory dispatch and verification. First-stage reads cost .4 in
// both paid arms. The successor can independently consume another .4.
// Centering uses only protocol bounds known before assignment. Never use
// the realized successor delay or empirical range to select these constants.
function returnBounds(arm) {
  const first = arm === 'skip' ? { lower: -2.3, upper: 8.3 } : { lower: -2.7, upper: 7.9 };
  const successor = { lower: -2.7, upper: 8.3 };
  return { first, successor, pair: {
    lower: first.lower + successor.lower, upper: first.upper + successor.upper,
  } };
}
const inside = (x, b) => Number.isFinite(x) && x >= b.lower - 1e-12 && x <= b.upper + 1e-12;
const center = b => (b.lower + b.upper) / 2;

function accumulator(arm) {
  return { bounds: returnBounds(arm), count: 0, first: 0, successor: 0 };
}

function support(arm, row) {
  // Each eligible opportunity gives this arm exactly the same propensity.
  // Hence sum(w)^2 / sum(w^2) equals the number of observed assignments.
  const propensity = probabilities[arm], weight = 1 / propensity;
  return { propensity, matches: row.count, weightSum: row.count * weight,
    maxPossibleWeight: weight, ess: row.count,
    maxNormalizedWeight: row.count ? 1 / row.count : null, returnBounds: row.bounds };
}

// At opportunity i estimate each arm by c + I(A=a)(Y-c)/p. Subtract
// the arm estimates and average over ALL opportunities. Conditional on
// the pre-draw history the expected contrast is the difference of the
// two conditional means, even when future opportunities depend on history.
// The two indicators are disjoint. After removing the constant difference
// of centers, the score belongs to [-h,h]. Its conditional Hoeffding
// variance proxy is h^2. Invert a two-sided normal mixture at the assigned level.
// The resulting intervals cover the evolving average at every eligible
// prefix, also when the reporting date is chosen after examining outcomes.
function contrast(rows, left, right, horizon, n, level = perInterval) {
  const l = rows[left].bounds[horizon], r = rows[right].bounds[horizon];
  const residual = arm => horizon === 'pair'
    ? rows[arm].first + rows[arm].successor : rows[arm][horizon];
  const estimate = center(l) - center(r) + (residual(left) - residual(right)) / n;
  const h = Math.max((l.upper - l.lower) / (2 * probabilities[left]),
    (r.upper - r.lower) / (2 * probabilities[right]));
  const radius = h * Math.sqrt((n + tuningPairs) *
    (Math.log1p(n / tuningPairs) + 2 * Math.log(1 / level))) / n;
  const feasible = { lower: l.lower - r.upper, upper: l.upper - r.lower };
  // Keep the HT estimate untruncated. A rare out-of-range estimate must
  // not be turned into a point interval at the edge of the feasible set.
  const lower = Math.max(feasible.lower, estimate - radius);
  const upper = Math.min(feasible.upper, estimate + radius);
  return { estimate, feasible, radius, interval: lower <= upper ? { lower, upper } : null };
}

// Only an independently reopened fixed historical panel supplies these
// ranges. A changed file leaves the manifest unknown. An unchanged file
// rules out verified success. Neither case uses the observed manifest to
// choose a center, even for the assigned arm.
const close = (x, y) => Number.isFinite(x) && Math.abs(x - y) < 1e-9;
const rho = 4 * (10.5 / 2) ** 2;
function conditionalBounds(pair) {
  if (pair.firstDelayMs !== 500 || pair.successorDelayMs !== 500) return;
  const ranges = {};
  for (const arm of arms) {
    const path = pair.support?.[arm];
    if (!path) return;
    const global = returnBounds(arm);
    for (const stage of ['first', 'successor']) {
      const row = path[stage];
      if (!row || !['root', 'secondary'].includes(row.action) || !['root', 'secondary'].includes(row.preferred)
        || !['none', 'inspect:root', 'inspect:secondary'].includes(row.read)) return;
      const read = row.read !== 'none';
      const bottom = -2.25 - .4 * Number(read);
      if (stage === 'first' && read !== (arm !== 'skip') || row.lower !== bottom
        || row.upper !== bottom && row.upper !== bottom + 10.5
        || !inside(row.lower, global[stage]) || !inside(row.upper, global[stage])) return;
      if (arm === pair.arm) {
        const goal = pair[stage + 'Goal'];
        if (pair[stage + 'Query'] !== row.read || ![0, 1].includes(goal)
          || !close(pair[stage + 'QueryCost'], .4 * Number(read))
          || !close(pair[stage + 'Net'], bottom + 10.5 * goal) || bottom + 10.5 * goal > row.upper) return;
      }
    }
    const { first, successor } = path;
    ranges[arm] = { first, successor, pair: {
      lower: first.lower + successor.lower, upper: first.upper + successor.upper,
    } };
  }
  const a = ranges.immediate.first, b = ranges.delayed.first;
  if (a.action !== b.action || a.preferred !== b.preferred || a.read !== b.read || a.upper !== b.upper
    || a.read !== 'inspect:' + pair.source) return;
  return ranges;
}

function conditionalScores(fork = false) {
  const designs = comparisons.map(([left, right]) => ({
    name: left + '-' + right, coefficients: { [left]: 1, [right]: -1 },
  }));
  designs.push({ name: 'paid-skip', coefficients: { immediate: 2 / 3, delayed: 1 / 3, skip: -1 } });
  const stages = fork ? [...horizons, 'tail', 'remaining', 'measured'] : horizons;
  return designs.flatMap(design => stages.map(horizon => ({
    ...design, horizon, total: 0, variance: 0, lower: 0, upper: 0, deterministic: 0, forecast: 0,
  })));
}

function addConditionalScores(scores, ranges, pair) {
  for (const row of scores) {
    const { name, coefficients, horizon } = row;
    const y = horizon === 'measured' ? pair.measured
      : horizon === 'remaining' ? pair.firstNet + pair.successorNet + pair.tailNet
      : horizon === 'pair' ? pair.firstNet + pair.successorNet : pair[horizon + 'Net'];
    let h = 0, score = 0, lower = 0, upper = 0;
    for (const [arm, weight] of Object.entries(coefficients)) {
      const range = ranges[arm][horizon];
      const width = range.upper - range.lower;
      h = Math.max(h, Math.abs(weight) * width / (2 * probabilities[arm]));
      const correction = pair.arm === arm && width > 0 ? (y - center(range)) / probabilities[arm] : 0;
      score += weight * (center(range) + correction);
      lower += weight * (weight > 0 ? range.lower : range.upper);
      upper += weight * (weight > 0 ? range.upper : range.lower);
    }
    row.total += score;
    row.variance += h ** 2;
    row.lower += lower;
    row.upper += upper;
    if (horizon === 'pair' && name === 'paid-skip') row.forecast += pair.paidNet;
    if (horizon === 'pair' && name === 'immediate-delayed') row.forecast += pair.learningNet;
    if (!h) row.deterministic++;
  }
}

function conditionalContrast(row, n, rows, level = pricedAlpha) {
  const v = row.variance;
  const radius = v ? Math.sqrt((v + rho) * (Math.log1p(v / rho) + 2 * Math.log(1 / level))) / n : 0;
  const feasible = { lower: row.lower / n, upper: row.upper / n };
  const estimate = row.total / n;
  const lower = Math.max(feasible.lower, estimate - radius), upper = Math.min(feasible.upper, estimate + radius);
  const reference = rows ? fixedReference(row, n, rows) : {};
  const priced = row.horizon === 'pair' && ['immediate-delayed', 'paid-skip'].includes(row.name);
  const prediction = row.forecast / n;
  return { estimate, feasible, radius, interval: lower <= upper ? { lower, upper } : null,
    varianceProxy: v, deterministicPairs: row.deterministic,
    ...reference, ...(priced ? { meanFrozenForecast: prediction,
      predictionMinusEffect: { estimate: prediction - estimate, lower: prediction - upper, upper: prediction - lower } } : {}) };
}

function fixedReference(row, n, rows) {
  let fixedRangeEstimate = 0, h = 0;
  for (const [arm, weight] of Object.entries(row.coefficients)) {
    const data = rows[arm], bounds = data.bounds[row.horizon];
    const residual = row.horizon === 'pair' ? data.first + data.successor : data[row.horizon];
    fixedRangeEstimate += weight * (center(bounds) + residual / n);
    h = Math.max(h, Math.abs(weight) * (bounds.upper - bounds.lower) / (2 * probabilities[arm]));
  }
  const fixedRangeRadius = h * Math.sqrt((n + tuningPairs) *
    (Math.log1p(n / tuningPairs) + 2 * Math.log(1 / pricedAlpha))) / n;
  return { fixedRangeEstimate, fixedRangeRadius };
}

// After the pair the original policy resumes on its own history. Its
// subsequent choices depend on the initial draw, so a bound must NOT use
// realized later reads or manifests. Only the fixed calendar and the quota
// implied by each potential two-task rule may constrain these choices.
function forkBounds(pair) {
  const ranges = conditionalBounds(pair);
  const { slots, evalIndex, tailDates, changeDates, tailReads, tailGoals, tailNet } = pair;
  const { cpuMs, wallMs, measured } = pair, dates = tailDates + 2;
  if (!ranges || ![slots, evalIndex, tailDates, changeDates, tailReads, tailGoals].every(Number.isSafeInteger)
    || slots < 1 || slots > 10 || evalIndex < 0 || evalIndex % 2 || tailDates !== 21 - evalIndex - 2
    || !inside(cpuMs, { lower: 0, upper: 500 * dates }) || !inside(wallMs, { lower: 0, upper: 3000 * dates })
    || !close(measured, pair.firstNet + pair.successorNet + tailNet + .15 * dates - .001 * cpuMs - .0001 * wallMs)
    || changeDates < 0 || changeDates > tailDates || tailGoals < 0 || tailGoals > changeDates
    || tailReads < 0 || tailReads > tailDates || !close(tailNet, 10.5 * tailGoals - 2.25 * tailDates - .4 * tailReads)) return;
  for (const arm of arms) {
    const r = ranges[arm];
    const left = slots - Number(r.first.read !== 'none') - Number(r.successor.read !== 'none');
    if (left < 0 || pair.arm === arm && tailReads > left) return;
    r.tail = { lower: -2.25 * tailDates - .4 * Math.min(tailDates, left),
      upper: -2.25 * tailDates + 10.5 * changeDates };
    r.remaining = { lower: r.pair.lower + r.tail.lower, upper: r.pair.upper + r.tail.upper };
    // Each task can incur 500 ms of CPU and 3000 ms of wall time.
    // Bound unobserved costs by that cap, never by the factual meter.
    r.measured = { lower: r.remaining.lower + (.15 - .8) * dates, upper: r.remaining.upper + .15 * dates };
  }
  return ranges;
}

// The learner never receives the evaluation-only support. Compare on all
// eligible evaluation histories. Identical recommendations contribute zero
// and never inflate effective sample size on the dates that matter.
function learningContrasts(runs) {
  const names = ['frozen', 'reset', 'shuffled', 'staticSkip', 'staticPay'];
  const targets = ['full', ...names], level = alpha / (names.length + targets.length);
  const accumulator = name => ({
    name, horizon: 'remaining', total: 0, variance: 0, lower: 0, upper: 0,
    deterministic: 0, different: 0, counts: { immediate: 0, delayed: 0, skip: 0 },
    demanded: { immediate: 0, delayed: 0, skip: 0 },
  });
  const comparisons = Object.fromEntries(names.map(name => [name, accumulator(name)]));
  const absolute = Object.fromEntries(targets.map(name => [name, accumulator(name)]));
  const replay = replayFirstVetoLearning(runs, (pair, plans) => {
    const bounds = forkBounds(pair);
    for (const name of targets) {
      const row = absolute[name];
      row.coefficients = plans[name].law;
      for (const arm of arms) if (row.coefficients[arm]) {
        row.demanded[arm]++;
        if (pair.arm === arm) row.counts[arm]++;
      }
      addConditionalScores([row], bounds, pair);
    }
    for (const name of names) {
      const row = comparisons[name], a = plans.full.law, b = plans[name].law;
      if (plans.full.pay === plans[name].pay) continue;
      row.different++;
      row.counts[pair.arm]++;
      row.coefficients = Object.fromEntries(arms.map(k => [k, a[k] - b[k]]));
      addConditionalScores([row], bounds, pair);
    }
  });
  function finish(row, delta) {
    const support = Object.fromEntries(arms.map(arm => {
      const demand = delta ? row.different : row.demanded[arm];
      const weight = (arm === 'skip' ? 1 : arm === 'immediate' ? 2 / 3 : 1 / 3) / probabilities[arm];
      const count = row.counts[arm];
      return [arm, { demand, propensity: probabilities[arm], absoluteWeight: demand ? weight : 0, sumAbsoluteWeight: count * weight,
        ess: count, maxNormalizedWeight: count ? 1 / count : null }];
    }));
    const demanded = arms.filter(k => support[k].demand > 0);
    let reason = !replay.evaluation ? 'no-evaluation-starts'
      : delta && !row.different ? 'same-recommendations'
      : demanded.some(k => support[k].ess < minimumEss)
        ? delta ? 'insufficient-disagreement-ess' : 'insufficient-policy-ess'
      : demanded.some(k => support[k].maxNormalizedWeight > concentrationLimit) ? 'excessive-importance-weight' : null;
    const result = reason ? null : conditionalContrast(row, replay.evaluation, null, level);
    if (result && !result.interval) reason = 'empty-confidence-set';
    return { ...(delta ? { different: row.different } : {}), support, reason, [delta ? 'effect' : 'net']: reason ? null : result };
  }
  const contrasts = Object.fromEntries(names.map(name => [name, finish(comparisons[name], true)]));
  const values = Object.fromEntries(targets.map(name => [name, finish(absolute[name], false)]));
  return { ...replay, contrasts, values, minimumEss, concentrationLimit, familyAlpha: alpha, perIntervalAlpha: level,
    estimand: 'full minus comparator per evaluation first veto with v1 continuation',
    interpretation: 'exploratory prequential comparison on repeated calendars, not an online policy rollout',
    independentRandomnessVerified: false, promotionAuthorized: false };
}

// Each unit is a complete independently declared calendar. The selector is
// evaluated once, before seeing the v1 assignment at that date. No second
// start from the same run may contribute an overlapping downstream return.
export function summarizeFirstVetoes(runs, { validateOnly = false } = {}) {
  if (!Array.isArray(runs) || !runs.length || runs.length > maxExperiments)
    return invalid('invalid-first-veto-run-count');
  const scores = conditionalScores(true), level = alpha / scores.length;
  const rows = Object.fromEntries(arms.map(arm => [arm, accumulator(arm)]));
  const ids = new Set(), heads = new Set(), panels = new Set();
  const opportunities = { scheduled: 0, exhausted: 0, guardRefused: 0, quoted: 0, positive: 0, vetoes: 0 };
  const failureModes = { noQuote: 0, allQuotesPositive: 0 };
  let n = 0, remainingDates = 0;
  for (const [i, run] of runs.entries()) {
    if (!run || run.version !== 'first-veto.v1' || run.behavior !== releaseRule || run.selector !== pricedReleaseRule
      || typeof run.runId !== 'string' || !/^[a-f0-9]{32}$/.test(run.runId) || ids.has(run.runId)
      || !digest(run.panelDigest) || panels.has(run.panelDigest) || run.head === run.selectorHead
      || ![run.head, run.selectorHead].every(h => digest(h) && !heads.has(h)))
      return invalid('invalid-or-duplicate-first-veto', i);
    ids.add(run.runId);
    panels.add(run.panelDigest);
    heads.add(run.head);
    heads.add(run.selectorHead);
    const pair = run.pair;
    const f = run.funnel;
    if (!f || f.scheduled !== 10 || f.exhausted + f.guardRefused + f.quoted !== f.scheduled
      || f.vetoes + f.positive !== f.quoted || (pair === null) !== (f.vetoes === 0)
      || Object.keys(opportunities).some(k => !Number.isSafeInteger(f[k]) || f[k] < 0))
      return invalid('invalid-first-veto-opportunities', i);
    for (const k of Object.keys(opportunities)) opportunities[k] += f[k];
    if (pair === null) {
      failureModes[f.quoted ? 'allQuotesPositive' : 'noQuote']++;
      continue;
    }
    if (!pair || !taskId(pair.taskId) || !taskId(pair.successorId) || pair.taskId !== 'window-' + (11 + pair.evalIndex)
      || pair.successorId !== 'window-' + (12 + pair.evalIndex)
      || !arms.includes(pair.arm) || pair.propensity !== probabilities[pair.arm]
      || !Number.isFinite(pair.paidNet) || Math.round(pair.paidNet * 1e9) > 0 || pair.paidNet < -22
      || !Number.isFinite(pair.learningNet) || Math.abs(pair.learningNet) > 11)
      return invalid('invalid-first-veto-assignment', i);
    const ranges = forkBounds(pair);
    if (!ranges) return invalid('invalid-first-veto-bounds', i);
    addConditionalScores(scores, ranges, pair);
    rows[pair.arm].count++;
    n++;
    remainingDates += pair.tailDates + 2;
  }
  if (validateOnly) return { valid: true };
  const diagnostics = Object.fromEntries(arms.map(arm => [arm, support(arm, rows[arm])]));
  let learning;
  try { learning = learningContrasts(runs); }
  catch { return invalid('unbound-first-veto-learning'); }
  const report = { ...unverified, valid: true, behavior: releaseRule, selector: pricedReleaseRule, learning,
    experiments: runs.length, noVeto: runs.length - n, firstVetoes: n, remainingDates,
    opportunities, noVetoReasons: failureModes, laterVetoesExcluded: opportunities.vetoes - n,
    unit: 'work-credit', estimand: 'mean cumulative return difference per first veto, v1 continuation',
    conditionalOn: 'fixed exogenous calendar and action draws, independently randomized v1 arms, complete ordered archives',
    minimumEss, concentrationLimit, diagnostics, family: 'first-veto only', familyAlpha: alpha,
    perIntervalAlpha: level, rho, method: 'conditional centering and Hoeffding normal-mixture confidence sequences',
    allVetoesIdentified: false, verifiedDeploymentBenefit: false };
  const refuse = reason => ({ ...report, reason, inferenceReady: false, contrasts: null });
  if (!n) return refuse('no-first-veto');
  if (arms.some(arm => diagnostics[arm].ess < minimumEss)) return refuse('insufficient-effective-sample-size');
  if (arms.some(arm => diagnostics[arm].maxNormalizedWeight > concentrationLimit))
    return refuse('excessive-importance-weight');
  const contrasts = {};
  for (const row of scores) {
    const value = conditionalContrast(row, n, null, level);
    if (!value.interval) return refuse('empty-first-veto-confidence-set');
    (contrasts[row.name] ??= {})[row.horizon] = value;
  }
  return { ...report, inferenceReady: true, reason: 'conditional-on-randomization-assumptions', contrasts };
}

/** Conditional diagnostic for repeated, independently randomized schedules.
 * Each draw precedes both outcomes. Finish each non-overlapping pair before
 * the next draw and retain every eligible pair, including failed goals.
 * A successor remains on its realized policy and residual quota. This
 * estimand does not compare two entire deployment policies.
 */
export function summarizeReleaseExperiments(experiments) {
  return releaseExperiments(experiments);
}

// Single-route archives never execute the alternate program. Each route
// contributes only its own randomized pairs. Even for v2 use the broader
// contract bounds, without reconstructing unexecuted paths on a hidden tape.
export function summarizeSelectedReleases(experiments, version, level) {
  if (![releaseRule, pricedReleaseRule].includes(version) || !(level > 0 && level <= perInterval))
    return invalid('invalid-selected-release-design');
  return releaseExperiments(experiments, version, level);
}

function releaseExperiments(experiments, selectedVersion, level = perInterval) {
  if (!Array.isArray(experiments) || !experiments.length || experiments.length > maxExperiments)
    return invalid('invalid-release-experiment-count');
  const panels = new Set(), heads = new Set(), runs = new Set();
  const priced = !selectedVersion && experiments[0]?.version === pricedReleaseRule;
  const scores = priced ? conditionalScores() : undefined;
  const rows = Object.fromEntries(arms.map(arm => [arm, accumulator(arm)]));
  let n = 0, emptyExperiments = 0;
  for (const [i, run] of experiments.entries()) {
    if (!run || !digest(run.panelDigest) || !digest(run.head) || typeof run.tenantId !== 'string'
      || !run.tenantId.trim() || !Array.isArray(run.pairs) || run.pairs.length > maxPairsPerExperiment)
      return invalid('invalid-release-experiment', i);
    if (panels.has(run.panelDigest)) return invalid('duplicate-release-panel', i);
    if (heads.has(run.head)) return invalid('duplicate-release-head', i);
    if (run.version !== (selectedVersion ?? (priced ? pricedReleaseRule : undefined))) return invalid('mixed-release-versions', i);
    if (priced || selectedVersion) {
      if (typeof run.runId !== 'string' || !/^[a-f0-9]{32}$/.test(run.runId) || runs.has(run.runId))
        return invalid('missing-or-duplicate-release-run', i);
      runs.add(run.runId);
    }
    panels.add(run.panelDigest);
    heads.add(run.head);
    if (!run.pairs.length) emptyExperiments++;
    // Independent reruns of the same calendar reuse task IDs. Only the
    // externally pinned panel (which includes the tape) separates them.
    const tasks = new Set();
    for (const [j, pair] of run.pairs.entries()) {
      if (!pair || !taskId(pair.taskId) || !taskId(pair.successorId))
        return invalid('invalid-release-pair', i, j);
      if (pair.taskId === pair.successorId || tasks.has(pair.taskId) || tasks.has(pair.successorId))
        return invalid('overlapping-release-pair', i, j);
      tasks.add(pair.taskId);
      tasks.add(pair.successorId);
      const { arm, propensity, firstNet, successorNet } = pair;
      if (!arms.includes(arm) || propensity !== probabilities[arm])
        return invalid('invalid-release-propensity', i, j);
      const row = rows[arm];
      if (!inside(firstNet, row.bounds.first) || !inside(successorNet, row.bounds.successor))
        return invalid('invalid-release-return', i, j);
      if (priced) {
        if (!Number.isFinite(pair.paidNet) || Math.round(pair.paidNet * 1e9) <= 0 || pair.paidNet > 22
          || !Number.isFinite(pair.learningNet) || Math.abs(pair.learningNet) > 11)
          return invalid('unbound-release-forecast', i, j);
        const ranges = conditionalBounds(pair);
        if (!ranges) return invalid('invalid-fixed-path-support', i, j);
        addConditionalScores(scores, ranges, pair);
      }
      row.first += (firstNet - center(row.bounds.first)) / propensity;
      row.successor += (successorNet - center(row.bounds.successor)) / propensity;
      row.count++;
      n++;
    }
  }
  const diagnostics = Object.fromEntries(arms.map(arm => [arm, support(arm, rows[arm])]));
  const report = { ...unverified, valid: true, experiments: experiments.length, emptyExperiments,
    eligiblePairs: n, unit: 'work-credit', estimand: 'mean-per-eligible-pair-on-realized-histories',
    conditionalOn: 'fresh independent assignment at every eligible start and complete preregistered ordered archives',
    minimumEss, concentrationLimit, diagnostics,
    method: 'centered Horvitz-Thompson with Hoeffding normal-mixture confidence sequences',
    familyAlpha: selectedVersion ? level * comparisons.length * horizons.length : alpha,
    perIntervalAlpha: priced ? pricedAlpha : level, tuningPairs,
    ...(selectedVersion ? { version: selectedVersion, supportsDeploymentInference: false } : {}),
    ...(priced ? { method: 'fixed-tape conditional centering with Hoeffding normal-mixture confidence sequences',
      conditionalOn: 'fixed exogenous file revisions and action tapes, independent release draws, complete ordered archives',
      rho, tuningPairsAppliesTo: 'fixed-range reference only', supportsDeploymentInference: false } : {}) };
  const refusal = reason => ({ ...report, inferenceReady: false, reason, contrasts: null });
  if (!n) return refusal('no-eligible-pairs');
  if (arms.some(a => diagnostics[a].ess < minimumEss)) return refusal('insufficient-effective-sample-size');
  if (arms.some(a => diagnostics[a].maxNormalizedWeight > concentrationLimit))
    return refusal('excessive-importance-weight');
  const contrasts = {};
  if (priced) {
    for (const row of scores) {
      const value = conditionalContrast(row, n, rows);
      if (!value.interval) return refusal('empty-release-confidence-set');
      (contrasts[row.name] ??= {})[row.horizon] = value;
    }
    return { ...report, inferenceReady: true, reason: 'conditional-on-randomization-assumptions', contrasts };
  }
  for (const [left, right] of comparisons) {
    const result = {};
    for (const h of horizons) {
      const value = contrast(rows, left, right, h, n, level);
      if (!value.interval) return refusal('empty-release-confidence-set');
      result[h] = value;
    }
    contrasts[left + '-' + right] = result;
  }
  return { ...report, inferenceReady: true, reason: 'conditional-on-randomization-assumptions', contrasts };
}
