// The archive audit must bind the complete evaluation sequence, the laws and
// forecasts committed before each draw, and the selected calendar's return.
const arms = ['guarded', 'priced'];
const original = ['allHistory', 'recent', 'equalWeight', 'frozen', 'reset', 'shuffled', 'alwaysGuarded', 'alwaysPriced'];
const adaptive = [...original, 'legacy', 'fast', 'medium', 'slow'];
const lower = -51.25, upper = 173.25, span = upper - lower;
// The same preregistration includes three release comparisons at three
// horizons separately for each executed version, including empty groups.
const minimumEss = 30, concentrationLimit = .1;
// For registered laws |p(full)-p(rule)| / p(selected) is a multiple of 1/6.
// Accumulate in these units so threshold ties agree with the budget check.
const units = 6;
export function routeSupportDesign(version) {
  if (!['single-route.v1', 'single-route.v2'].includes(version)) throw Error('invalid-single-route-version');
  return { controls: [...(version === 'single-route.v2' ? adaptive : original)], arms: [...arms],
    minimumEss, concentrationLimit, units };
}
const releaseTargets = arms.length * 3 * 3;
function family(controls) {
  const routeTargets = 1 + 2 * controls.length;
  return Object.freeze({ alpha: .05, routeTargets, releaseTargets,
    perIntervalAlpha: .05 / (routeTargets + releaseTargets) });
}
export const singleFamily = family(original);
export const adaptiveFamily = family(adaptive);
export function singleFeasibility(total) {
  if (!Number.isSafeInteger(total) || total < 1 || total > 10_000) throw Error('invalid-single-schedule');
  const training = Math.floor(total / 2), evaluation = total - training;
  const minimumDisagreements = minimumEss * arms.length;
  return { training, evaluation, minimumEssPerDemandedArm: minimumEss, minimumDisagreements,
    contrastImpossibleBySize: evaluation < minimumDisagreements, sufficientSupportGuaranteed: false };
}
const lambdas = Array.from({ length: 13 }, (_, i) => 2 ** (i - 7) / span);
const table = (keys, make) => Object.fromEntries(keys.map(k => [k, make(k)]));
const bounded = x => Number.isFinite(x) && x >= lower && x <= upper;
const exact = (x, keys) => x && typeof x === 'object' && !Array.isArray(x)
  && Reflect.ownKeys(x).length === keys.length && keys.every(k => {
    const field = Object.getOwnPropertyDescriptor(x, k);
    return field?.enumerable && 'value' in field;
  });

function validRow(row, previous, rules) {
  if (!exact(row, ['index', 'context', 'selected', 'reward', 'probabilities', 'estimates'])) return false;
  const p = row.probabilities;
  return Number.isSafeInteger(row.index) && row.index > previous
    && ['root', 'secondary', 'tie'].includes(row.context)
    && arms.includes(row.selected) && bounded(row.reward)
    && exact(row.estimates, arms) && arms.every(a => bounded(row.estimates[a]))
    && exact(p, rules) && rules.every(k => Number.isFinite(p[k]) && p[k] >= 0 && p[k] <= 1)
    && [.25, .5, .75].includes(p.full) && p.alwaysGuarded === 1 && p.alwaysPriced === 0;
}

function diagnostics(s) {
  const { matches, weightSum, squares, maxObservedWeight, maxPossibleWeight } = s;
  const ess = !squares ? 0 : s.minObservedWeight === maxObservedWeight
    ? matches : Math.min(matches, weightSum ** 2 / squares);
  // Also guard against a large possible weight that happened never to be drawn.
  const conservative = maxPossibleWeight / weightSum;
  return { demand: s.demand, matches, minPropensity: s.demand ? s.minPropensity : null,
    weightSum: weightSum / units, maxObservedWeight: maxObservedWeight / units,
    maxPossibleWeight: maxPossibleWeight / units, ess,
    maxNormalizedWeight: matches ? maxObservedWeight / weightSum : null,
    conservativeMaxNormalizedWeight: Number.isFinite(conservative) ? conservative : null };
}

function summarize(rows, rule, contrast, penalty) {
  const newStats = () => table(arms, () => ({ demand: 0, matches: 0, minPropensity: 1,
    weightSum: 0, squares: 0, minObservedWeight: Infinity, maxObservedWeight: 0, maxPossibleWeight: 0 }));
  const stats = newStats(), groups = new Map();
  let total = 0, varianceProxy = 0, different = 0, mass = 0;
  for (const { context, probabilities: p, estimates, selected, reward } of rows) {
    // One DR score per calendar. For a contrast, difference both laws BEFORE
    // weighting the single observed residual. Agreement contributes exactly zero.
    const g = contrast ? p.full - p[rule] : p[rule];
    if (contrast && !g) continue;
    if (!groups.has(context)) groups.set(context, newStats());
    if (contrast) { different++; mass += Math.abs(g); }
    const coefficients = { guarded: g, priced: contrast ? -g : 1 - g };
    let lo = 0, hi = 0;
    for (const a of arms) {
      if (!coefficients[a]) continue;
      const propensity = a === 'guarded' ? p.full : 1 - p.full;
      const w = coefficients[a] / propensity, abs = Math.abs(w) * units;
      total += coefficients[a] * estimates[a];
      // Both potential assignments and both return endpoints enter the
      // predictable range. The predictable plug-in term shifts both ends.
      const x = w * (lower - estimates[a]), y = w * (upper - estimates[a]);
      lo = Math.min(lo, x, y);
      hi = Math.max(hi, x, y);
      if (selected === a) total += w * (reward - estimates[a]);
      for (const s of [stats[a], groups.get(context)[a]]) {
        s.demand++;
        s.minPropensity = Math.min(s.minPropensity, propensity);
        s.maxPossibleWeight = Math.max(s.maxPossibleWeight, abs);
        if (selected !== a) continue;
        s.matches++;
        s.weightSum += abs;
        s.squares += abs ** 2;
        s.minObservedWeight = Math.min(s.minObservedWeight, abs);
        s.maxObservedWeight = Math.max(s.maxObservedWeight, abs);
      }
    }
    varianceProxy += (hi - lo) ** 2 / 4;
  }

  const support = table(arms, a => diagnostics(stats[a]));
  const demanded = Object.values(support).filter(s => s.demand);
  const byContext = table([...groups.keys()], k => table(arms, a => diagnostics(groups.get(k)[a])));
  const result = { ...(contrast ? { different } : {}), support, byContext };
  const reject = reason => ({ ...result, inferenceReady: false, reason, estimate: null, interval: null });
  if (!demanded.length) return reject('same-route-laws');
  if (demanded.some(s => !s.matches)) return reject('missing-realized-arm');
  if ([...groups.values()].some(group => arms.some(a => group[a].demand && !group[a].matches)))
    return reject('missing-context-action-support');
  if (demanded.some(s => s.ess < minimumEss))
    return reject(contrast ? 'insufficient-disagreement-ess' : 'insufficient-policy-ess');
  if (demanded.some(s => s.conservativeMaxNormalizedWeight === null || s.conservativeMaxNormalizedWeight > concentrationLimit))
    return reject('excessive-importance-weight');

  // Conditional Hoeffding gives E[exp(lambda * (score - conditional mean)
  // - lambda^2 * width^2 / 8) | past] <= 1. Multiply over time and union
  // bound both tails, the fixed lambda grid and all targets BEFORE gating.
  // This allows adaptive widths without tuning a fixed-n bound on their sum.
  const n = rows.length, estimate = total / n;
  const radius = Math.min(...lambdas.map(l => penalty / l + l * varianceProxy / 2)) / n;
  const limit = span * mass / n;
  const interval = { lower: Math.max(contrast ? -limit : lower, estimate - radius),
    upper: Math.min(contrast ? limit : upper, estimate + radius) };
  if (interval.lower > interval.upper) return reject('empty-confidence-set');
  return { ...result, inferenceReady: true, reason: null, estimate, interval, radius };
}

export function summarizeSingleContrasts(rows, version = 'single-route.v1') {
  const invalid = reason => ({ valid: false, reason, values: null, contrasts: null, promotionAuthorized: false });
  if (!['single-route.v1', 'single-route.v2'].includes(version)) return invalid('invalid-single-route-version');
  const v2 = version === 'single-route.v2', controls = v2 ? adaptive : original, rules = ['full', ...controls];
  const { routeTargets, perIntervalAlpha } = v2 ? adaptiveFamily : singleFamily;
  const familyAlpha = routeTargets * perIntervalAlpha, penalty = Math.log(2 * lambdas.length / perIntervalAlpha);
  if (!Array.isArray(rows) || !rows.length || rows.length > 5000) return invalid('invalid-evaluation-size');
  let previous = -1;
  for (const row of rows) {
    if (!validRow(row, previous, rules)) return invalid('invalid-evaluation-row');
    previous = row.index;
  }
  return { valid: true, evaluation: rows.length,
    values: table(rules, k => summarize(rows, k, false, penalty)),
    contrasts: table(controls, k => summarize(rows, k, true, penalty)),
    scope: 'Mean conditional return of each pre-draw law and full minus each comparator over all logged evaluation histories.',
    units: 'work-credit per 21-day evaluation calendar',
    assumptions: 'Complete ordered registry, predictable laws and estimates, fresh full-law draws independent of potential returns given history, bounded consistent outcomes observed before the next draw.',
    limits: 'Each rule uses the recorded history. Independent learner trajectories, deployment benefits and route superiority are unverified.',
    method: 'Doubly robust scores with simultaneous two-sided conditional Hoeffding bounds on a fixed lambda grid',
    minimumEss, concentrationLimit, familyAlpha, perIntervalAlpha, lambdas: [...lambdas],
    independentRandomnessVerified: false, promotionAuthorized: false };
}
