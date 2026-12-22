// A negative certificate for the externally pinned objective. Consume only
// verified assignments, never returns, scores or tickets from future slots.
import { routeSupportDesign, singleFeasibility } from './score-single-contrasts.mjs';
import { releaseSupportDesign } from './score-release-inference.mjs';

const table = (keys, fn) => Object.fromEntries(keys.map(k => [k, fn(k)]));
const laws = [.25, .5, .75];
const propensity = (arm, p) => arm === 'guarded' ? p : 1 - p;
const bad = () => { throw Error('invalid-single-support-target'); };

function routeBudget(rule, { arms, controls, units, minimumEss, concentrationLimit }) {
  if (!controls.includes(rule)) bad();
  const alternatives = ({ alwaysGuarded: [1], alwaysPriced: [0], reset: [.5] })[rule] ?? laws;
  const weight = (arm, p, q) => units * Math.abs(p - q) / propensity(arm, p);
  const cells = table(arms, arm => {
    // Relax future histories to all legal probability pairs for this rule.
    const weights = [...new Set(laws.flatMap(p => alternatives.filter(q => q !== p)
      .map(q => weight(arm, p, q))))];
    if (!weights.length || !weights.every(Number.isSafeInteger)) throw Error('unsupported-single-weight-grid');
    return { weights, sum: 0, squares: 0, maximum: 0, matches: 0, demanded: new Set(), seen: new Set() };
  });
  function observe({ selected, context }, p) {
    if (!laws.includes(p.full) || !alternatives.includes(p[rule])) throw Error('invalid-single-support-law');
    if (p.full === p[rule]) return;
    for (const arm of arms) {
      const c = cells[arm], w = weight(arm, p.full, p[rule]);
      c.maximum = Math.max(c.maximum, w);
      c.demanded.add(context);
      if (selected !== arm) continue;
      c.matches++;
      c.sum += w;
      c.squares += w * w;
      c.seen.add(context);
    }
  }
  function need(arm) {
    const { weights, sum, squares, maximum, matches, demanded, seen } = cells[arm];
    // For k future matches the ESS test is (S+sum w)^2 - m*(Q+sum w^2) >= 0.
    // Its left side is convex in the frequencies of future weights. A mixture
    // cannot beat every vertex (k copies of one weight). All tests use small
    // integers. At k=m the largest legal weight always suffices, as Q<=S*wmax.
    let forEss = 0;
    while (forEss < minimumEss && ((!squares && !forEss) || !weights.some(w =>
      (sum + forEss * w) ** 2 >= minimumEss * (squares + forEss * w ** 2)))) forEss++;
    const forWeight = Math.max(0, Math.ceil((maximum * (1 / concentrationLimit) - sum) / Math.max(...weights)));
    const missingContexts = [...demanded].filter(k => !seen.has(k));
    return { matches, sum, squares, maximum, weights: [...weights], currentEss: squares ? sum ** 2 / squares : 0,
      forEss, forWeight, missingContexts, minimum: Math.max(forEss, forWeight, missingContexts.length) };
  }
  function report() {
    const routes = table(arms, need);
    // A calendar contributes to at most one of the two arms.
    return { routes, unitsPerWeight: units, minimumEss, concentrationLimit,
      minimumCalendars: routes.guarded.minimum + routes.priced.minimum };
  }
  return { observe, report };
}

function releaseBudget(target, { arms }) {
  const versions = target === 'both' ? arms : [target];
  if (!versions.every(v => arms.includes(v))) bad();
  const { probabilities, minimumEss, concentrationLimit } = releaseSupportDesign();
  const groups = Object.keys(probabilities), perGroup = Math.max(minimumEss, Math.ceil(1 / concentrationLimit));
  // readCalendar requires 21 evaluation days. A start and its successor
  // cannot share a day with any other pair in the release scorer.
  const capacity = Math.floor(21 / 2);
  const counts = table(versions, () => table(groups, () => 0));
  function observe({ selected }, _p, pairs) {
    if (pairs.length > capacity) throw Error('excess-single-release-pairs');
    for (const { arm, propensity } of pairs) {
      if (!groups.includes(arm) || propensity !== probabilities[arm]) throw Error('invalid-release-propensity');
      if (versions.includes(selected)) counts[selected][arm]++;
    }
  }
  function report() {
    const releases = table(versions, v => {
      const missing = table(groups, a => Math.max(0, perGroup - counts[v][a]));
      const deficit = Object.values(missing).reduce((a, b) => a + b, 0);
      return { counts: { ...counts[v] }, missing, minimum: Math.ceil(deficit / capacity) };
    });
    return { releases, perGroup, maxPairsPerCalendar: capacity,
      minimumCalendars: versions.reduce((n, v) => n + releases[v].minimum, 0) };
  }
  return { observe, report };
}

function jointBudget(rule, design) {
  const route = routeBudget(rule, design), release = releaseBudget('both', design);
  function observe(feedback, p, pairs) {
    route.observe(feedback, p);
    release.observe(feedback, p, pairs);
  }
  function report() {
    const a = route.report(), b = release.report();
    // The same assigned calendar may help both objectives for one version.
    // It can never do that for two versions.
    const byVersion = table(design.arms, arm => Math.max(a.routes[arm].minimum, b.releases[arm].minimum));
    return { route: a, release: b, byVersion, minimumCalendars: byVersion.guarded + byVersion.priced };
  }
  return { observe, report };
}

export function createSingleSupport(total, version, target) {
  if (target === undefined) return null;
  if (typeof target !== 'string') bad();
  const design = routeSupportDesign(version), { training } = singleFeasibility(total);
  const budget = target.startsWith('route:') ? routeBudget(target.slice(6), design)
    : target.startsWith('joint:') ? jointBudget(target.slice(6), design)
    : target.startsWith('release:') ? releaseBudget(target.slice(8), design) : bad();
  let cursor = 0;
  function observe({ feedback, plans, release }) {
    if (feedback.index !== cursor || cursor >= total || !design.arms.includes(feedback.selected))
      throw Error('invalid-single-support-cursor');
    if (cursor >= training) budget.observe(feedback, plans.probabilities, release.pairs);
    cursor++;
  }
  function report() {
    const remainingEvaluation = total - Math.max(cursor, training), bound = budget.report();
    return { target, remainingEvaluation, ...bound, impossible: bound.minimumCalendars > remainingEvaluation,
      sufficientSupportGuaranteed: false };
  }
  return { observe, report };
}
