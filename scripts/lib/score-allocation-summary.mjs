import { regretOnly } from './score-directed-query.mjs';
import { pairedActionLaw } from './score-paired-action-law.mjs';
import { downstreamRule } from './score-downstream-query.mjs';

// These receipts have already passed the independent prefix, measurement
// and propensity audits. Keep the latent winner frozen across the update:
// tomorrow's question can have a different answer even at the same rates.
const keys = [0, 1, 2];
const sum = a => a.reduce((x, y) => x + y, 0);
const average = a => a.length ? sum(a) / a.length : null;
const expectation = (counts, x) => sum(counts.map((n, i) => n * x[i])) / 16;
const near = (x, y) => Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= 1e-9;
const invalid = (reason, taskId) => ({ invalid: true, reason, taskId });
function supportFor(trace, key, targets) {
  const weights = trace.map(r => r[key][r.assignedIndex] / r.allocation[r.assignedIndex]);
  const total = sum(weights);
  const possible = trace.flatMap(r => r[key].map((n, i) => n / r.allocation[i]));
  // Both reference laws support every source and skip. Use the common
  // envelope for the two-task net, including the adaptive successor.
  const bounds = Object.entries(targets).filter(([k]) => k !== 'recommended').map(([, t]) => t.netBounds);
  const netBounds = trace.length ? {
    lower: Math.min(...bounds.map(v => v.lower)), upper: Math.max(...bounds.map(v => v.upper)),
  } : null;
  return { target: key + ' allocation at directed histories', netBounds,
    ess: total ? total ** 2 / sum(weights.map(w => w * w)) : 0, weightSum: total,
    maxPossibleWeight: total ? Math.max(...possible) : null, maxObservedWeight: total ? Math.max(...weights) : null,
    maxNormalizedWeight: total ? Math.max(...weights) / total : null };
}

function winnerMass(winners, sources) {
  const p = [0, 0, 0];
  for (const [k, c] of winners.entries()) p[c] += sources[0].rates[k >> 2] * sources[1].rates[k & 3];
  return p;
}
const entropy = p => -sum(p.map(x => x > 0 ? x * Math.log(x) : 0));
function baselineChoice(candidates, counts, numerator) {
  const unit = Math.floor(numerator / 2 ** 44);
  return candidates[unit < counts[0] ? 0 : unit < counts[0] + counts[1] ? 1 : 2];
}

// Reconcile the two telescoping sums against their endpoints in credits.
// The regret-only reference is evaluator-generated. It cannot establish
// the CPU cost or the observed net of a second deployed policy.
function informationPath(events, rows, trace, scopes, suffix) {
  const chain = suffix.informationSwitches, original = suffix.switches;
  const changes = trace.filter(r => r.regretOnlyChoice !== r.chosen);
  if (chain?.baseline.length !== rows.length || chain.quota !== 0
    || changes.length !== chain.changes.length || changes.some((r, j) =>
      r.taskId !== chain.changes[j].taskId || r.regretOnlyChoice !== chain.changes[j].from
      || r.chosen !== chain.changes[j].to)) return invalid('unmatched-information-switches');
  const endpoint = baseline => baseline.map((s, i) => {
    const p = s.preferred === scopes[0] ? 19n : 1n;
    const threshold = Number(p * (2n ** 48n) / 20n);
    const draw = events[i].receipt.context.actionRandomization.numerator;
    if (!scopes.includes(s.preferred) || rows[i].taskId !== s.taskId
      || scopes[Number(draw >= threshold)] !== s.action) throw RangeError('unmatched simulated action draw');
    return { ...s, observedCell: rows[i].observedCell, sameDraw: { numerator: draw },
      probability: threshold / 2 ** 48 };
  });
  const reduced = endpoint(chain.baseline);
  const information = pairedActionLaw(rows, reduced, scopes);
  const preference = pairedActionLaw(reduced, endpoint(original.baseline), scopes);
  if (!near(information.observed, chain.net) || !near(information.mean, chain.integrated)
    || !near(original.net, information.observed + preference.observed)
    || !near(original.integrated, information.mean + preference.mean)
    || !near(chain.net, chain.immediate + chain.learning)
    || chain.readDelta !== information.readDelta)
    return invalid('inconsistent-information-path');
  return { evaluatorOnly: true, measuredNet: null, aggregate: 'whole-calendar',
    fullVsRegretOnly: { immediate: chain.immediate, learning: chain.learning, actionDrawSensitivity: information },
    regretOnlyVsBaseline: { actionDrawSensitivity: preference },
    fullVsBaseline: original.net, laterLoss: chain.learning < 0 };
}

export function allocationSummary(events, rows, support, excursions) {
  const trace = [];
  const downstream = events[0].originalReceipt.context.signalAllocation === downstreamRule;
  const compareRatio = downstream && excursions.available;
  const suffix = excursions.panel?.suffix;
  for (const [t, event] of events.entries()) {
    const q = event.queryReceipt, design = q.context.windowPlan.directed;
    if (!design) continue;
    const { taskId } = event;
    const j = trace.length, pair = support.pairs[j], row = rows[t];
    if (pair?.taskId !== taskId || pair.successorId !== rows[t + 1]?.taskId || !pair.successorId)
      return invalid('unmatched-directed-pair', taskId);
    const { baseline, allocation, regret, information, winners, advantages, reason } = design;
    const w = event.originalReceipt.context.adaptiveWindow;
    const sources = w.persistence.sources;
    const before = winnerMass(winners, sources);
    const after = winnerMass(winners, events[t + 1].originalReceipt.context.adaptiveWindow.persistence.sources);
    const updated = Boolean(row.measurement?.eligible);
    const observed = entropy(before) - entropy(after);
    if (!near(sum(before), 1) || !near(sum(after), 1)
      || !updated && before.some((p, i) => !near(p, after[i])))
      return invalid('unmatched-directed-update', taskId);
    const means = [0, 1].map(i => sum(advantages.map((v, k) =>
      v[i] * sources[0].rates[k >> 2] * sources[1].rates[k & 3])));
    if (means.some((v, i) => Math.abs(v - row.quotes[i]) > 4e-9 * w.remainingTasks))
      return invalid('unmatched-directed-price', taskId);

    const { candidates, chosenModel: chosen } = q;
    const ablated = regretOnly(design);
    const reference = baselineChoice(candidates, baseline, q.context.randomization.numerator);
    const ratios = keys.map(i => baseline[i] / allocation[i]);
    const weight = ratios[candidates.indexOf(chosen)];
    if (!Number.isFinite(weight) || weight <= 0 || (reference === 'none') !== (chosen === 'none')
      || !keys.every(i => pair.probabilities[candidates[i]] === allocation[i] / 16))
      return invalid('changed-paid-mass-or-invalid-support', taskId);
    const item = { taskId, successorId: pair.successorId, reason, reference, chosen, updated,
      assignedIndex: candidates.indexOf(chosen), regretOnly: ablated,
      regretOnlyChoice: baselineChoice(candidates, ablated, q.context.randomization.numerator),
      baseline, allocation, propensity: pair.propensity, baselineWeight: weight,
      switchProbability: Math.abs(allocation[1] - baseline[1]) / 16,
      regret, information, priorWinnerMass: before, posteriorWinnerMass: after,
      expectedInformation: expectation(allocation, information),
      informationDelta: expectation(allocation, information) - expectation(baseline, information),
      regretDelta: expectation(allocation, regret) - expectation(baseline, regret),
      observedEntropyDrop: updated ? observed : null };
    if (compareRatio) {
      const start = excursions.starts[j], ratio = start?.informationRatio;
      if (start?.taskId !== taskId || ratio?.length !== 3 || ratio[0] !== allocation[0]
        || sum(ratio) !== 16 || ratio.some(n => !Number.isInteger(n) || n < 2))
        return invalid('unmatched-information-ratio-law', taskId);
      item.informationRatio = ratio;
      item.ratioChoice = baselineChoice(candidates, ratio, q.context.randomization.numerator);
    }
    if (suffix) {
      const local = excursions.panel.windows[j], tail = suffix.windows[j];
      if (local.taskId !== taskId || tail.taskId !== taskId) return invalid('unaligned-allocation-window', taskId);
      const tilt = (allocation[1] - baseline[1]) / 16;
      const informationTilt = (allocation[1] - ablated[1]) / 16;
      item.panel = { pair: local['directed-baseline'], immediate: local.allocationImmediate,
        next: local.allocationLater, suffix: tilt * (tail.firstVsSkip - tail.secondVsSkip),
        informationPair: local['directed-regret'], informationImmediate: local.informationImmediate,
        informationNext: local.informationLater, informationSuffix: informationTilt * (tail.firstVsSkip - tail.secondVsSkip),
        allocationWithoutInformation: local['regret-baseline'] };
      if (compareRatio) {
        const shift = (allocation[1] - item.informationRatio[1]) / 16;
        item.panel.vsRatio = { pair: local['directed-informationRatio'], immediate: local.vsRatioImmediate,
          next: local.vsRatioLater, integrated: local.integratedVsRatio,
          suffix: shift * (tail.firstVsSkip - tail.secondVsSkip) };
        if (!near(item.panel.vsRatio.pair, item.panel.vsRatio.immediate + item.panel.vsRatio.next))
          return invalid('nonadditive-information-ratio-delta', taskId);
      }
      if (!near(item.panel.pair, item.panel.immediate + item.panel.next)
        || !near(item.panel.informationPair, item.panel.informationImmediate + item.panel.informationNext)
        || !near(item.panel.pair, item.panel.informationPair + item.panel.allocationWithoutInformation))
        return invalid('nonadditive-allocation-premium', taskId);
    }
    trace.push(item);
  }
  if (trace.length !== support.eligible) return invalid('incomplete-allocation-receipts');
  const ids = fn => trace.filter(fn).map(r => r.taskId);
  const changed = ids(r => r.switchProbability > 0), selected = ids(r => r.chosen !== r.reference);
  const bound = excursions.bounds?.['directed-baseline'];
  const seq = excursions.conditionalRandomization?.comparisons?.['directed-baseline'];
  const info = excursions.conditionalRandomization?.comparisons?.['directed-regret'];
  const reduced = excursions.conditionalRandomization?.comparisons?.['regret-baseline'];
  if (suffix && (!seq || !near(seq.panelPoint, average(trace.map(r => r.panel.pair)))
    || !near(info?.panelPoint, average(trace.map(r => r.panel.informationPair)))
    || !near(reduced?.panelPoint, average(trace.map(r => r.panel.allocationWithoutInformation)))
    || !near(suffix.switches.quota, 0) || selected.length !== suffix.switches.changes.length
    || selected.some((id, i) => id !== suffix.switches.changes[i].taskId)))
    return invalid('unmatched-allocation-switches');
  const path = suffix && informationPath(events, rows, trace, excursions.scopes, suffix);
  if (path?.invalid) return path;
  let sameHistoryVsDirected;
  if (compareRatio) {
    const key = 'directed-informationRatio';
    const contrast = excursions.conditionalRandomization?.comparisons?.[key];
    const changes = ids(r => r.ratioChoice !== r.chosen);
    const avg = name => average(trace.map(r => r.panel.vsRatio[name]));
    const chain = suffix?.ratioSwitches;
    if (!contrast || !excursions.bounds?.[key] || suffix && (!near(contrast.panelPoint, avg('pair'))
      || !near(chain?.quota, 0) || changes.length !== chain.changes.length
      || changes.some((id, j) => id !== chain.changes[j].taskId)))
      return invalid('unmatched-information-ratio-switches');
    if (chain) chain.matchedRecordedEndpoints = true;
    sameHistoryVsDirected = {
      changedLaw: ids(r => r.informationRatio[1] !== r.allocation[1]), changedSource: changes,
      support: supportFor(trace, 'informationRatio', support.targets),
      localPairBounds: excursions.bounds[key], conditionalOrientation: contrast.orientation,
      ...(suffix ? { panel: { evaluatorOnly: true, pair: avg('pair'), immediate: avg('immediate'),
        next: avg('next'), integrated: avg('integrated'), meanOverlappingSuffix: avg('suffix'),
        losses: ids(r => r.panel.vsRatio.suffix < 0) } } : {}),
    };
  }
  return { estimand: 'change only the query probabilities at each encountered pair start',
    ...(sameHistoryVsDirected ? { sameHistoryVsDirected } : {}),
    unit: 'work-credit', informationUnit: 'nat', trace, eligible: trace.length, changed, selected,
    interpretation: !trace.length ? 'no-funded-pair' : !changed.length ? 'same-assignment-law'
      : !selected.length ? 'different-laws-same-draw' : 'changed-source',
    noDecisionInformation: ids(r => r.reason === 'no-decision-information'
      || downstream && r.information.every(x => Math.round(x * 1e9) === 0)),
    lastRead: ids(r => r.reason === 'last-read'),
    entropyIncreases: ids(r => r.observedEntropyDrop < -1e-12),
    moreInformationHigherRegret: ids(r => r.informationDelta > 1e-12 && r.regretDelta > 1e-12),
    referenceSupport: supportFor(trace, 'baseline', support.targets),
    informationAblation: {
      ...(downstream ? { reference: 'immediate-only' } : {}),
      changedLaw: ids(r => r.regretOnly[1] !== r.allocation[1]),
      changedSource: ids(r => r.regretOnlyChoice !== r.chosen),
      support: supportFor(trace, 'regretOnly', support.targets), localPairBounds: excursions.bounds?.['directed-regret'] ?? null,
      conditionalOrientation: info?.orientation ?? 'unresolved',
      ...(suffix ? { path, panel: { evaluatorOnly: true, pair: info.panelPoint,
        next: average(trace.map(r => r.panel.informationNext)),
        meanOverlappingSuffix: average(trace.map(r => r.panel.informationSuffix)),
        losses: ids(r => r.panel.informationSuffix < 0) } } : {}) },
    localPairBounds: bound ?? null, conditionalOrientation: seq?.orientation ?? 'unresolved',
    ...(suffix ? { panel: { evaluatorOnly: true, aggregate: 'mean-per-eligible-pair',
      pair: average(trace.map(r => r.panel.pair)), next: average(trace.map(r => r.panel.next)),
      meanOverlappingSuffix: average(trace.map(r => r.panel.suffix)),
      informativeButLost: ids(r => r.informationDelta > 1e-12 && r.panel.suffix < 0),
      immediateWinLaterLoss: ids(r => r.panel.immediate > 0 && r.panel.suffix < 0) } } : {}),
    independentRandomnessVerified: false, policyValueIdentified: false, promotionAuthorized: false };
}
