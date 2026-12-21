import { validTrialAssignment } from './score-adaptive-support.mjs';
import { regretOnly } from './score-directed-query.mjs';

// Conditional randomization analysis for disjoint pairs ONLY. Condition on
// the fixed release calendar, both terminal inventories and the independent
// action tape. At each pair start the query draw must be fresh given all
// these quantities and the prior history. No claim about a new population.
//
// Each query's potential two-task premium depends on at most four unknown
// early bits. Center the assignment score at the midrange over ALL sixteen
// worlds. Filtering on today's read here would make the centering biased.
const keys = ['skip', 'first', 'second'];
const min = a => Math.min(...a), max = a => Math.max(...a);
const range = a => max(a) - min(a);
// Normal mixture tuning in squared work credits, fixed before observation.
const rho = 10.5 ** 2;

export function queryDesign(contrasts, families = 1) {
  const familyAlpha = .05 / families;
  const alpha = familyAlpha / contrasts.length;
  const records = contrasts.map(([left, right]) => ({
    left, right, total: 0, proxy: 0, common: 0, agreements: 0, reports: [],
  }));
  let count = 0;
  function add({ event, pairNet, blindNet, worlds, taskId, informationRatio }) {
    // Each potential payoff is computed before restricting to any purchased
    // signal. The control uses final bits available independently of the query.
    if (worlds.length !== 16) throw RangeError('incomplete trial worlds');
    const { candidates, chosenModel, context, behaviorProbabilities } = event.queryReceipt;
    // The sequence audit has reconstructed the design from the prefix.
    // Bind its actual assignment law again before dividing by propensities.
    if (!validTrialAssignment(event, context.windowPlan?.trialIndex, true, context.windowPlan?.recommended))
      throw RangeError('inconsistent trial assignment');
    const actual = keys[candidates.indexOf(chosenModel)];
    const preferred = keys[candidates.indexOf(context.windowPlan.recommended)];
    const probability = (rule, i) => {
      if (rule === 'directed') return context.windowPlan.directed.allocation[i] / 16;
      if (rule === 'baseline') return context.windowPlan.directed.baseline[i] / 16;
      if (rule === 'regret') return regretOnly(context.windowPlan.directed)[i] / 16;
      if (rule === 'informationRatio') return informationRatio[i] / 16;
      return Number(keys[i] === (rule === 'recommendation' ? preferred : rule));
    };
    const probabilities = Object.fromEntries(keys.map((k, i) => [k, behaviorProbabilities[candidates[i]]]));
    // The skip arm can buy tomorrow. Even its premium over two blind actions
    // need not be zero. All three premiums are in integer tenths here.
    const premiums = worlds.map(w => ({ skip: w.skip, first: w.first, second: w.second }));
    const center = Object.fromEntries(keys.map(k => {
      const values = premiums.map(row => row[k]);
      return [k, (min(values) + max(values)) / 2];
    }));
    const observed = Math.round((pairNet - blindNet) * 10);
    if (Math.abs(observed / 10 - (pairNet - blindNet)) > 1e-12 || !premiums.some(row => row[actual] === observed))
      throw RangeError('inconsistent trial residual');
    count++;
    for (const r of records) {
      const difference = Object.fromEntries(keys.map((k, i) =>
        [k, probability(r.left, i) - probability(r.right, i)]));
      // The residual is observable for the assigned query only. Counterfactual
      // queries enter the range bound, never the observed residual.
      const residual = (assigned, value) =>
        difference[assigned] * (value - center[assigned]) / probabilities[assigned];
      const width = max(premiums.map(w => range(keys.map(k => residual(k, w[k]))))) / 10;
      r.total += keys.reduce((sum, k) => sum + difference[k] * center[k], 0) + residual(actual, observed);
      r.proxy += (width / 2) ** 2;
      r.common += Number(keys.every(k => difference[k] === 0));
      r.agreements += Number(difference[actual] !== 0);
      // Hoeffding's conditional range proxy and the two-sided normal
      // mixture boundary (Howard et al., eq. 14). No iid-pair assumption.
      const v = rho + r.proxy;
      const boundary = r.proxy === 0 ? 0 : Math.sqrt(v * (Math.log(v / rho) - 2 * Math.log(alpha)));
      r.reports.push({ taskId, pairs: count, lower: (r.total / 10 - boundary) / count,
        upper: (r.total / 10 + boundary) / count, rangeBound: width });
    }
  }
  function report(bounds, panelWindows) {
    if (!count) return null;
    const comparisons = Object.fromEntries(records.map(r => {
      const k = r.left + '-' + r.right;
      const { lower, upper } = r.reports.at(-1);
      const l = Math.max(lower, bounds[k].lower), u = Math.min(upper, bounds[k].upper);
      // A conditional sequence can miss. Never alter the structural bounds
      // or delete the run on this basis. Roundoff cannot manufacture a win.
      const conflict = l > u + 1e-10;
      const intersection = conflict || l > u ? null : { lower: l, upper: u };
      if (!panelWindows) return [k, {
        identicalChoices: r.common, informativeAssignments: r.agreements, sequence: r.reports, conflict, intersection,
        panelPoint: null, panelConflict: null, missedPrefixes: null, orientation: 'unresolved',
      }];
      // Check the precomputed sequence against the held-out panel only after
      // closing the interval. A disagreement is a reportable failure.
      let sumTicks = 0;
      const missedPrefixes = [];
      for (const [i, prefix] of r.reports.entries()) {
        // A difference of randomized rules can be a sixteenth of a tick.
        sumTicks += Math.round(160 * panelWindows[i][k]) / 16;
        const truth = sumTicks / prefix.pairs / 10;
        if (truth < prefix.lower - 1e-10 || truth > prefix.upper + 1e-10)
          missedPrefixes.push(prefix.taskId);
      }
      const panelPoint = sumTicks / count / 10;
      const panelConflict = missedPrefixes.length > 0;
      return [k, { identicalChoices: r.common, informativeAssignments: r.agreements,
        sequence: r.reports, conflict, intersection, panelPoint, panelConflict, missedPrefixes,
        orientation: panelConflict || !intersection || !r.agreements ? 'unresolved'
          : l > 1e-10 ? 'left' : u < -1e-10 ? 'right' : 'unresolved' }];
    }));
    const failed = Object.values(comparisons).some(c => c.conflict || c.panelConflict);
    if (failed) for (const row of Object.values(comparisons)) row.orientation = 'unresolved';
    return {
      conditionalOnly: true, independentRandomnessVerified: false, promotionAuthorized: false,
      ...(!panelWindows ? { panelAudited: false } : {}),
      anyConflict: failed,
      assumptions: 'exogenous release and action tapes, fresh independent query assignment, complete timely read-only feedback',
      target: 'average local two-task premium difference at encountered eligible histories',
      method: 'centered-randomization-normal-mixture.v1', familyAlpha, familySize: records.length, families,
      tuningSquaredCredits: rho, comparisons,
    };
  }
  return { add, report };
}
