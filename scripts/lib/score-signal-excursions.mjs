// Fixed-file structural sensitivity analysis, separate from propensity inference.
// Every comparison begins at the logged pre-query history. The unobserved
// signal analysis stops after one successor. A separately bound release
// panel also permits a whole-suffix analysis. No planner imports.
import { quoteSignalRead, signalBranches } from './score-file-signal.mjs';
import { guardDecision } from './score-guard-decision.mjs';
import { directedDesign, directedRule, downstreamAllocation, regretOnly } from './score-directed-query.mjs';
import { downstreamDesign, downstreamRule } from './score-downstream-query.mjs';
import { downstreamReport, downstreamTargets, scoreDownstreamStart } from './score-downstream-forecast.mjs';
import { valueAfterRead } from './score-adaptive-continuation.mjs';
import { signalChainBounds } from './signal-chain-bounds.mjs';
import { queryDesign } from './score-query-design.mjs';
import { holdRateOnce, projectPersistence, stepPersistence } from './score-channel-persistence.mjs';

const sources = [0, 1];
const rules = ['skip', 'first', 'second', 'recommendation'];
const contrasts = rules.flatMap((left, i) => rules.slice(i + 1).map(right => [left, right]));
const contrastKey = (left, right) => left + '-' + right;
const bit = (cell, i) => i === 0 ? cell >> 1 : cell & 1;
const grid = 2n ** 48n;
const thresholds = [19n, 1n].map(n => Number(n * grid / 20n));
const near = (x, y) => Math.abs(x - y) <= 1e-12;
const invalid = (reason, taskId) => ({ invalid: true, reason, taskId });

// Both final bits are observable under every choice. The blind controller
// therefore has the same distribution in all branches of a given date.
// Premium over it cancels common reasoning, waiting and execution charges.
// Use integer tenths for same-draw differences, including the failure fee.
function outcome(day, source, responses, signal) {
  const { scopes, blind, truth, draw } = day;
  const preference = source < 0 ? blind : scopes.indexOf(responses[bit(signal, source)].action);
  const threshold = thresholds[preference];
  const action = Number(draw >= threshold);
  const hit = bit(truth, action);
  const blindHit = bit(truth, Number(draw >= thresholds[blind]));
  const change = (threshold - thresholds[blind]) / Number(grid) * (bit(truth, 0) - bit(truth, 1));
  const fee = source < 0 ? 0 : 4;
  return { source, action, preference, hit, ticks: 105 * (hit - blindHit) - fee, integrated: 10.5 * change - fee / 10 };
}

function freeze(event, row, prefix, memory) {
  const { originalReceipt: prior, receipt, queryReceipt: query } = event;
  const scopes = prior.candidates;
  const plan = query.context.windowPlan, w = prior.context.adaptiveWindow;
  const read = event.evidence.raw.query?.observation;
  const source = read ? scopes.indexOf(read.scope) : -1;
  const domain = [0, 1, 2, 3].filter(z => !read || bit(z, source) === Number(read.qualifies));
  return {
    scopes, prefix, memory, taskId: event.taskId, truth: row.observedCell, domain, source, plan,
    guarded: w.guard !== undefined, directed: [directedRule, downstreamRule].includes(prior.context.signalAllocation),
    downstream: prior.context.signalAllocation === downstreamRule,
    blind: scopes.indexOf(w.preferred), slots: w.remainingReads, remaining: w.remainingTasks,
    counts: w.channel.counts, cells: memory ? prefix.cells : w.cells, draw: receipt.context.actionRandomization.numerator,
    action: scopes.indexOf(receipt.chosenModel), preference: scopes.indexOf(receipt.context.actionDistribution.preferred),
    goal: row.goal, observedPremium: row.integratedReadDelta,
  };
}

function observed(day, result) {
  return result.source === day.source && result.action === day.action && result.preference === day.preference
    && result.hit === day.goal && near(result.integrated, day.observedPremium);
}

// Re-plan after verification. The next terminal forecast is common because
// the complete final inventory arrives independently of a paid read. Its
// prefix was separately reconstructed from the earlier final observations.
// Never use the next receipt's counts, quota, chosen query or next outcome.
function reprice(day, slots, counts, model, memory) {
  const { scopes, prefix, cells, blind, remaining } = day;
  if (day.guarded) {
    const decision = guardDecision({ ...model, prefix, slots, remaining, memory });
    const projection = projectPersistence(memory);
    return { recommend: decision.buy ? decision.probe : -1,
      options: sources.map(i => ({ responses: signalBranches(scopes, cells, counts, i, projection) })) };
  }
  const future = valueAfterRead({
    ...model, prefix, slots, counts, memory, remaining, mode: 'full', signalLearning: 'active', includeHeld: false,
  });
  return quoteSignalRead({ scopes, cells, counts, preferred: scopes[blind], future,
    projection: memory && projectPersistence(memory), signalLearning: 'active' });
}

function assignedSource(recommend, draw, design, regretReference = false) {
  const unit = Math.floor(draw / 2 ** 44);
  const counts = regretReference ? regretOnly(design)
    : design?.allocation ?? [-1, 0, 1].map(i => i === recommend ? 8 : 4);
  return unit < counts[0] ? -1 : unit < counts[0] + counts[1] ? 0 : 1;
}

function successor(day, slots, counts, model, memory, queryDraw, regretReference = false,
  allocationReference = 'factual') {
  if (!slots) return () => outcome(day, -1);
  const quote = reprice(day, slots, counts, model, memory);
  const { options, recommend } = quote;
  let selected = recommend;
  if (queryDraw !== undefined) {
    // Even a date that exhausted its factual budget can become eligible
    // on another path. Its draw must come from the original host tape.
    const input = { ...model, prefix: day.prefix, remaining: day.remaining, slots, memory, recommend };
    if (allocationReference === 'ratio' && day.directed) {
      const design = directedDesign({ ...input, recommend });
      selected = assignedSource(recommend, queryDraw, design);
    } else if (day.downstream) {
      const utility = regretReference || slots === 1 ? options.map(o => o.immediateNet)
        : downstreamDesign({ ...input, scopes: day.scopes, counts, quote }).total;
      selected = assignedSource(recommend, queryDraw, { allocation: downstreamAllocation(recommend, slots, utility) });
    } else {
      selected = assignedSource(recommend, queryDraw, day.directed && directedDesign(input), regretReference);
    }
  }
  return selected >= 0 ? z => outcome(day, selected, options[selected].responses, z) : () => outcome(day, -1);
}

function intervention(day, next, model) {
  const { counts, slots, plan, scopes } = day;
  const unobserved = day.memory && stepPersistence(day.memory);
  const skip = successor(next, slots, counts, model, unobserved);
  // Spend without updating is a controlled comparison, never a real action.
  const spend = successor(next, slots - 1, counts, model, unobserved);
  const learn = sources.map(i => [0, 1].map(z => {
    const updated = structuredClone(counts);
    updated[i][bit(day.truth, i)][z]++;
    const calibrated = day.memory && stepPersistence(day.memory, { source: i, truth: bit(day.truth, i), signal: z });
    return successor(next, slots - 1, updated, model, calibrated);
  }));
  const best = scopes.indexOf(plan.probe);
  const recommended = plan.recommended ?? plan.selected;
  const nominal = day.guarded ? scopes.findIndex(s => plan.nominalQuery === 'inspect:' + s) : -1;
  const tilt = day.directed ? (plan.directed.allocation[1] - plan.directed.baseline[1]) / 16 : 0;
  const ablation = day.directed ? (plan.directed.allocation[1] - regretOnly(plan.directed)[1]) / 16 : 0;
  const vsRatio = day.downstream ? (plan.directed.allocation[1] - day.informationRatio[1]) / 16 : 0;
  return (z, tomorrow) => {
    const base = skip(tomorrow), spent = spend(tomorrow);
    const paths = sources.map(i => {
      const now = outcome(day, i, plan.options[i].responses, z);
      const later = learn[i][bit(z, i)](tomorrow);
      return { now, later, ticks: now.ticks + later.ticks - base.ticks,
        integrated: now.integrated + later.integrated - base.integrated };
    });
    const factual = paths[day.source];
    const reproduced = observed(day, factual?.now ?? outcome(day, -1))
      && observed(next, factual?.later ?? base);
    const picked = paths[best], other = paths[1 - best];
    // Direct contrasts preserve dependence between decisions. Subtracting
    // separate interval endpoints would allow the two rules different worlds.
    const scores = { skip: 0, first: paths[0].ticks, second: paths[1].ticks,
      recommendation: recommended === 'none' ? 0 : picked.ticks };
    const paired = Object.fromEntries(contrasts.map(([l, r]) => [contrastKey(l, r), scores[l] - scores[r]]));
    const values = {
      ...paired, preferredVsOther: picked.ticks - other.ticks,
      ...(day.downstream ? {
        'directed-informationRatio': vsRatio * (paths[0].ticks - paths[1].ticks),
        vsRatioImmediate: vsRatio * (paths[0].now.ticks - paths[1].now.ticks),
        vsRatioLater: vsRatio * (paths[0].later.ticks - paths[1].later.ticks),
        integratedVsRatio: vsRatio * (paths[0].integrated - paths[1].integrated),
        integratedVsRatioLater: vsRatio * (paths[0].later.integrated - paths[1].later.integrated),
      } : {}),
      // At this history both policies put exactly the same mass on skip.
      // Integrate the query draw before taking bounds over hidden signals.
      ...(day.directed ? {
        'directed-baseline': tilt * (paths[0].ticks - paths[1].ticks),
        'directed-regret': ablation * (paths[0].ticks - paths[1].ticks),
        'regret-baseline': (tilt - ablation) * (paths[0].ticks - paths[1].ticks),
        informationImmediate: ablation * (paths[0].now.ticks - paths[1].now.ticks),
        informationLater: ablation * (paths[0].later.ticks - paths[1].later.ticks),
        integratedInformation: ablation * (paths[0].integrated - paths[1].integrated),
        allocationImmediate: tilt * (paths[0].now.ticks - paths[1].now.ticks),
        allocationLater: tilt * (paths[0].later.ticks - paths[1].later.ticks),
        integratedAllocation: tilt * (paths[0].integrated - paths[1].integrated),
      } : {}),
      // Compare both choices in the same completion. This remains bounded
      // even when the unpurchased signals are absent from the trajectory.
      ...(day.guarded ? {
        guardedVsNominal: (factual?.ticks ?? 0) - (paths[nominal]?.ticks ?? 0),
        integratedGuardedVsNominal: (factual?.integrated ?? 0) - (paths[nominal]?.integrated ?? 0),
      } : {}),
      preferredVsSkip: picked.ticks, immediate: picked.now.ticks,
      quota: spent.ticks - base.ticks, learning: picked.later.ticks - spent.ticks,
      loggedVsSkip: factual?.ticks ?? 0,
      loggedImmediate: factual?.now.ticks ?? 0,
      loggedLearning: factual ? factual.later.ticks - spent.ticks : 0,
      loggedQuota: factual ? spent.ticks - base.ticks : 0,
      integratedPreferredVsSkip: picked.integrated,
      integratedPreferredVsOther: picked.integrated - other.integrated,
      integratedImmediate: picked.now.integrated,
      integratedQuota: spent.integrated - base.integrated,
      integratedLearning: picked.later.integrated - spent.integrated,
      learningChangesNextQuery: Number(picked.later.source !== spent.source),
      learningChangesNextLaw: Number(picked.later.preference !== spent.preference),
      learningChangesNextAction: Number(picked.later.action !== spent.action),
    };
    const targets = day.downstream ? downstreamTargets(day, z, tomorrow, paths, spent) : undefined;
    return { reproduced, values, targets, premiums: {
      skip: base.ticks, first: paths[0].ticks + base.ticks, second: paths[1].ticks + base.ticks,
    } };
  };
}

// Same-tape contrasts are accumulated in exact integer tenths. Report the
// per-start means in work credits. Rates and law averages have their own scale.
const asCredits = (key, x) => key.startsWith('integrated') || key.startsWith('learningChanges') ? x : x / 10;
function convert(scores) {
  return Object.fromEntries(Object.entries(scores).map(([k, x]) => [k, asCredits(k, x)]));
}
function summarize(bounds) {
  return Object.fromEntries(Object.entries(bounds).map(([k, v]) => [k, { ...v,
    lower: asCredits(k, v.lower), upper: asCredits(k, v.upper), point: v.point === null ? null : asCredits(k, v.point),
  }]));
}

// Comparator is the best of the four rules on the same *whole* completion.
// The maximum over a finite set of rivals commutes with the worst completion.
// Absence of a dominating rival does not establish joint optimality.
function decisionSet(bounds) {
  const comparison = rules.map(rule => {
    const dominatedBy = [];
    let worstRegret = 0, rival = null, witness = null;
    for (const other of rules) {
      if (other === rule) continue;
      const direct = bounds[contrastKey(other, rule)];
      const reverse = bounds[contrastKey(rule, other)];
      const gain = direct?.upper ?? -reverse.lower;
      if ((direct?.lower ?? -reverse.upper) > 0) dominatedBy.push(other);
      if (gain > worstRegret) {
        worstRegret = gain;
        rival = other;
        witness = direct?.upperWitness ?? reverse.lowerWitness;
      }
    }
    return { rule, dominatedBy, worstRegret, rival, witness };
  });
  const minimum = Math.min(...comparison.map(x => x.worstRegret));
  return {
    comparison, undominated: comparison.filter(x => !x.dominatedBy.length).map(x => x.rule),
    minimaxRegret: comparison.filter(x => x.worstRegret === minimum).map(x => x.rule),
    promotionAuthorized: false,
  };
}

// A shared hidden signal must agree wherever the same date appears, even
// across overlapping windows. A complete release panel is allowed to narrow
// these sets only after the caller has bound all raw inputs to that panel.
export function signalExcursions({ events, rows, prefixes, memories, extend, hazards, shift, trial,
  panelSignals, trialDraws, families = 1 }) {
  const missing = rows.find(r => !r.sameDraw);
  if (missing) return { available: false, reason: 'incomplete-timely-manifests', taskId: missing.taskId };
  const irregular = events.find(e => {
    const { task, observation, query } = e.evidence.raw;
    return e.receipt.at !== task.windowEnd || (query && query.observation.at !== task.windowEnd)
      || observation.at !== task.windowEnd + task.dispatchDelayMs;
  });
  if (irregular) return { available: false, reason: 'unmatched-measurement-time', taskId: irregular.taskId };
  if (panelSignals && trial && events.some(e => !Number.isSafeInteger(trialDraws?.[e.taskId])
    || trialDraws[e.taskId] < 0 || trialDraws[e.taskId] >= Number(grid))) return invalid('missing-future-query-draws');
  const days = events.map((e, i) => freeze(e, rows[i], prefixes[i], memories?.[i]));
  const domains = days.map(d => d.domain);
  if (panelSignals && (panelSignals.length !== days.length || domains.some((d, i) => !d.includes(panelSignals[i]))))
    return invalid('inconsistent-early-panel');
  const edges = [], starts = [], realized = [], forecasts = [];
  const comparisons = days[0].directed ? [...contrasts, ['directed', 'baseline'],
    ['directed', 'regret'], ['regret', 'baseline'],
    ...(days[0].downstream ? [['directed', 'informationRatio']] : [])] : contrasts;
  // No unpurchased signal is needed for the centered assignment statistic.
  // An independent panel, when supplied, audits the result afterwards.
  const design = trial && (panelSignals || days[0].directed) ? queryDesign(comparisons, families) : null;
  const blindNet = i => 10.5 * outcome(days[i], -1).hit - 2.2
    - events[i].evidence.raw.task.dispatchDelayMs * .0001;
  for (let t = 0; t + 1 < days.length; t++) {
    const day = days[t], next = days[t + 1];
    if (!day.slots || trial && t % 2) { edges.push(null); continue; }
    if (day.downstream) {
      // Compare the old allocation at this exact history. The other
      // recorded trajectory may already have different beliefs or quota.
      const recommend = day.scopes.findIndex(s => day.plan.recommended === 'inspect:' + s);
      day.informationRatio = directedDesign({ prefix: day.prefix, extend, hazards, slots: day.slots,
        remaining: day.remaining, shift, memory: day.memory, recommend }).allocation;
    }
    const compare = intervention(day, next, { extend, hazards, shift });
    const table = new Map(), forecastTable = new Map(), worlds = [];
    const all = [0, 1, 2, 3];
    for (const a of design ? all : day.domain) for (const b of design ? all : next.domain) {
      const { reproduced, values, targets, premiums } = compare(a, b);
      if (design) worlds.push(premiums);
      if (!day.domain.includes(a) || !next.domain.includes(b)) continue;
      if (!reproduced) return invalid('unreproducible-factual-successor', day.taskId);
      table.set(4 * a + b, values);
      if (targets) forecastTable.set(4 * a + b, targets);
    }
    design?.add({ event: events[t], worlds, taskId: day.taskId, informationRatio: day.informationRatio,
      pairNet: rows[t].net + rows[t + 1].net,
      blindNet: blindNet(t) + blindNet(t + 1) });
    edges.push((a, b) => table.get(4 * a + b));
    const start = { taskId: day.taskId, successorId: next.taskId, preferred: day.plan.probe,
      ...(day.downstream ? { informationRatio: day.informationRatio } : {}),
      recommended: day.plan.recommended ?? day.plan.selected, chosen: day.plan.selected, slots: day.slots };
    starts.push(start);
    if (day.downstream) forecasts.push(scoreDownstreamStart(day, next, forecastTable,
      panelSignals ? 4 * panelSignals[t] + panelSignals[t + 1] : undefined, regretOnly(day.plan.directed)));
    if (panelSignals) realized.push({ ...start, ...convert(edges[t](panelSignals[t], panelSignals[t + 1])) });
  }
  const { eligible, bounds: raw } = signalChainBounds(domains, edges);
  if (!eligible) return { available: false, eligible, reason: 'no-funded-start-with-successor' };
  const bounds = summarize(raw);
  const release = panelSignals && summarize(signalChainBounds(panelSignals.map(z => [z]), edges).bounds);
  if (release && Object.entries(release).some(([name, { point }]) =>
    point === null || point < bounds[name].lower || point > bounds[name].upper))
    return invalid('panel-outside-feasible-envelope');
  const suffix = release && suffixEffects(days, panelSignals, trialDraws, { extend, hazards, shift }, realized);
  if (suffix?.invalid) return suffix;
  return {
    available: true, causal: false, policyValueIdentified: false,
    estimand: 'one-query-intervention-with-one-replanned-successor',
    assumptions: 'fixed exogenous bytes, same action tape, timely valid manifests, contract costs',
    schedule: trial ? 'disjoint-funded-pair-starts' : 'all-funded-starts-with-successor',
    aggregate: 'mean-per-eligible-start', unit: 'work-credit', rateFields: Object.keys(bounds).filter(k => k.startsWith('learningChanges')),
    scopes: days[0].scopes, eligible, starts, taskOrder: days.map(d => d.taskId),
    signalEncoding: '2 * earlyFirst + earlySecond', domains, bounds, decisionSet: decisionSet(bounds),
    ...(forecasts.length ? { downstreamForecasts: downstreamReport(forecasts, release ? realized : null) } : {}),
    ...(design ? { conditionalRandomization: design.report(bounds, panelSignals ? realized : undefined) } : {}),
    ...(release ? { panel: { evaluatorOnly: true,
      means: Object.fromEntries(Object.entries(release).map(([k, v]) => [k, v.point])),
      bestOnPanel: decisionSet(release).minimaxRegret,
      suffix,
      windows: realized, paidLosses: realized.filter(r => r.chosen !== 'none' && r.loggedVsSkip < 0).map(r => r.taskId),
    } } : {}),
  };
}

// Branch once per funded start. The complete pair of terminal labels is
// exogenous, so world prefixes and action draws stay fixed. Quota and
// calibration counts are private to the path, including at all later dates.
function suffixEffects(days, signals, tape, model, starts) {
  const guarded = days[0].guarded, nonNominal = Boolean(tape || guarded);
  const directed = days[0].directed;
  const nominalDays = (guarded || directed) && days.map(day => ({
    ...day, guarded: false, directed: false, downstream: false,
  }));
  const ratioDays = days[0].downstream && days.map(day => ({ ...day, downstream: false }));
  const memo = days.map(() => new Map());
  const prefixes = [''];
  for (const [j, day] of days.entries()) {
    const i = day.source;
    const datum = i < 0 ? '-' : String(4 * i + 2 * bit(day.truth, i) + bit(signals[j], i));
    prefixes.push(prefixes[j] + datum);
  }
  function later(t, slots, counts, memory, history, continuation) {
    const day = continuation === 'baseline' ? nominalDays[t] : continuation === 'ratio' ? ratioDays[t] : days[t];
    if (!slots) return outcome(day, -1);
    // Equal lifetime counts can encode opposite measurement histories. Include
    // ordered observations and gaps whenever the segment model is active.
    const key = continuation + '/' + slots + '/' + (memory ? history : counts.flat(2).join(','));
    const cache = memo[t];
    if (!cache.has(key)) {
      const draw = tape && t % 2 === 0 && day.remaining > 1 && slots ? tape[day.taskId] : undefined;
      const plan = successor(day, slots, counts, model, memory, draw, continuation === 'regret', continuation);
      cache.set(key, plan(signals[t]));
    }
    return cache.get(key);
  }
  function path(t, source, intervention = 'learn', continuation = 'factual') {
    const first = days[t], counts = structuredClone(first.counts), steps = [];
    let memory = first.memory, history = prefixes[t];
    let slots = first.slots, ticks = 0, integrated = 0;
    for (let j = t; j < days.length; j++) {
      const day = days[j];
      const step = j === t ? outcome(day, source, first.plan.options[source]?.responses, signals[t])
        : later(j, slots, counts, memory, history, continuation);
      let sample = null;
      if (step.source >= 0) {
        if (--slots < 0) throw RangeError('suffix quota exceeded');
        if (j !== t || intervention !== 'skip-update') {
          const i = step.source, truth = bit(day.truth, i), signal = bit(signals[j], i);
          counts[i][truth][signal]++;
          sample = { source: i, truth, signal };
        }
      }
      if (memory) {
        const held = j === t && intervention === 'hold-rate';
        memory = held ? holdRateOnce(memory, sample) : stepPersistence(memory, sample);
        // Holding a rate changes all later posterior odds for that source,
        // even on paths with exactly the same query sequence.
        if (held) history += '*';
        history += sample ? String(4 * sample.source + 2 * sample.truth + sample.signal) : '-';
      }
      ticks += step.ticks;
      integrated += step.integrated;
      steps.push(step);
    }
    return { slots, ticks, integrated, steps };
  }
  // P_t uses the new rule for the first t decisions, then the reference
  // rule. Replacing decision t first changes only its own choice, but both
  // paths must then re-plan from their own budgets and posterior histories.
  // Unlike the local excursions below, these successive differences add.
  function switchChain(reference = 'baseline') {
    const nominal = day => {
      if (guarded) return day.scopes.findIndex(s => day.plan.nominalQuery === 'inspect:' + s);
      const i = day.scopes.findIndex(s => day.plan.recommended === 'inspect:' + s);
      if (!day.plan.directed) return i;
      if (reference === 'ratio') {
        const design = directedDesign({ ...model, prefix: day.prefix, remaining: day.remaining,
          slots: day.slots, memory: day.memory, recommend: i });
        return assignedSource(i, tape[day.taskId], design);
      }
      return reference === 'regret' ? assignedSource(i, tape[day.taskId], day.plan.directed, true)
        : assignedSource(i, tape[day.taskId], { allocation: day.plan.directed.baseline });
    };
    const replay = (t, source) => path(t, source, 'learn', reference).steps;
    const baseline = replay(0, nominal(days[0]));
    const route = baseline.slice(), changes = [];
    let ticks = 0, goals = 0, reads = 0, integrated = 0;
    let immediate = 0, learning = 0, quota = 0;
    for (const [t, day] of days.entries()) {
      if (route[t].source !== nominal(day)) return invalid('unmatched-switch-history', day.taskId);
      if (route[t].source !== day.source) {
        if (directed && (!day.plan.directed || route[t].source < 0 || day.source < 0))
          return invalid('allocation-changed-purchase-status', day.taskId);
        const next = replay(t, day.source);
        let delta = 0, hit = 0, fees = 0, expected = 0;
        const affected = [];
        for (const [i, step] of next.entries()) {
          const prior = route[t + i];
          delta += step.ticks - prior.ticks;
          hit += step.hit - prior.hit;
          fees += Number(step.source >= 0) - Number(prior.source >= 0);
          expected += step.integrated - prior.integrated;
          if (i && (step.source !== prior.source || step.preference !== prior.preference || step.action !== prior.action))
            affected.push(days[t + i].taskId);
        }
        const now = next[0].ticks - route[t].ticks;
        if (delta !== 105 * hit - 4 * fees) return invalid('nonadditive-switch-value', day.taskId);
        // Compare future rewards with the same two quotas but neither
        // current signal admitted to memory. The terminal label still
        // arrives, and future paid measurements update normally.
        const after = steps => steps.slice(1).reduce((sum, s) => sum + s.ticks, 0);
        const left = after(next), right = after(route.slice(t));
        const beforeSource = route[t].source;
        const noUpdate = source => after(path(t, source, 'skip-update', reference).steps);
        const leftHeld = day.source < 0 ? left : noUpdate(day.source);
        const rightHeld = beforeSource < 0 ? right : noUpdate(beforeSource);
        const information = (left - leftHeld) - (right - rightHeld);
        const capacity = leftHeld - rightHeld;
        if ((beforeSource >= 0 && day.source >= 0 && capacity !== 0)
          || delta !== now + information + capacity) return invalid('unmatched-switch-components', day.taskId);
        immediate += now;
        learning += information;
        quota += capacity;
        changes.push({ taskId: day.taskId, from: beforeSource < 0 ? 'none' : 'inspect:' + day.scopes[beforeSource],
          to: day.plan.selected,
          goalDelta: hit, readDelta: fees, net: delta / 10, immediate: now / 10, later: (delta - now) / 10,
          learning: information / 10, quota: capacity / 10, integrated: expected, changedSuccessors: affected });
        ticks += delta;
        goals += hit;
        reads += fees;
        integrated += expected;
        route.splice(t, next.length, ...next);
      }
      if (!observed(day, route[t])) return invalid(directed ? 'unmatched-directed-switch' : 'unmatched-guarded-switch', day.taskId);
    }
    return { order: reference === 'ratio' ? 'replace-information-ratio-by-downstream-in-chronological-order'
      : days[0].downstream ? (reference === 'regret'
      ? 'replace-immediate-only-by-downstream-in-chronological-order'
      : 'replace-renewing-trial-by-downstream-in-chronological-order')
      : reference === 'regret' ? 'replace-regret-only-by-directed-in-chronological-order'
      : directed ? 'replace-renewing-trial-by-directed-in-chronological-order'
      : 'replace-nominal-by-guarded-in-chronological-order',
      unit: 'work-credit', causal: false, policyValueIdentified: false, promotionAuthorized: false,
      net: ticks / 10, goalDelta: goals, readDelta: reads, integrated, changes,
      immediate: immediate / 10, learning: learning / 10, quota: quota / 10,
      baseline: baseline.map((step, i) => ({ taskId: days[i].taskId,
        query: step.source < 0 ? 'none' : 'inspect:' + days[i].scopes[step.source],
        action: days[i].scopes[step.action], goal: step.hit, integrated: step.integrated,
        preferred: days[i].scopes[step.preference] })) };
  }
  const switches = (guarded || directed) && switchChain();
  if (switches?.invalid) return switches;
  // A second reference follows its own quota, posterior and recommendations
  // all the way from the first date. Its endpoint is a panel simulation.
  const informationSwitches = directed && switchChain('regret');
  if (informationSwitches?.invalid) return informationSwitches;
  const ratioSwitches = days[0].downstream && switchChain('ratio');
  if (ratioSwitches?.invalid) return ratioSwitches;
  const windows = [];
  for (const start of starts) {
    const t = days.findIndex(d => d.taskId === start.taskId), day = days[t];
    const best = day.scopes.indexOf(start.preferred);
    const skip = path(t, -1), reads = sources.map(i => path(t, i));
    const picked = reads[best], other = reads[1 - best], untrained = path(t, best, 'skip-update');
    const factual = reads[day.source] ?? skip;
    const factualControl = day.source < 0 ? skip : day.source === best ? untrained : path(t, day.source, 'skip-update');
    const firstError = factual.steps.findIndex((step, i) => !observed(days[t + i], step));
    if (firstError >= 0) return invalid('unreproducible-panel-suffix', days[t + firstError].taskId);
    const delta = (left, right) => (left.ticks - right.ticks) / 10;
    const diff = (left, right, key) => left.steps.flatMap((step, i) =>
      i && step[key] !== right.steps[i][key] ? [days[t + i].taskId] : []);
    const twoTasks = (picked.steps[0].ticks + picked.steps[1].ticks - skip.steps[1].ticks) / 10;
    if (!near(twoTasks, start.preferredVsSkip)) return invalid('inconsistent-two-task-prefix', start.taskId);
    const immediate = picked.steps[0].ticks;
    const total = delta(picked, skip);
    // On a purchased start, separate the incremental value of learning
    // how often a source changes from updating within each candidate rate.
    let rateEffect = null;
    if (day.memory && day.source >= 0) {
      const held = path(t, day.source, 'hold-rate');
      if (held.steps[0].ticks !== factual.steps[0].ticks || held.steps[0].action !== factual.steps[0].action)
        return invalid('rate-update-changed-current-action', day.taskId);
      const option = day.plan.options[day.source];
      rateEffect = {
        quote: nonNominal ? null : { rateLearning: option.rateLearning, withinRateLearning: option.withinRateLearning },
        rateLearning: delta(factual, held), withinRateLearning: delta(held, factualControl),
        integratedRateLearning: factual.integrated - held.integrated,
        integratedWithinRateLearning: held.integrated - factualControl.integrated,
        changedQueries: diff(factual, held, 'source'), changedLaws: diff(factual, held, 'preference'),
        changedActions: diff(factual, held, 'action'), changedGoals: diff(factual, held, 'hit'),
      };
      if (!near(rateEffect.rateLearning + rateEffect.withinRateLearning, delta(factual, factualControl)))
        return invalid('nonadditive-rate-update', day.taskId);
    }
    // Intervene only at the start. Both successors re-plan under the guard
    // from their own measurements and quotas, using the same action draws.
    let guardEffect;
    if (guarded) {
      const nominalQuery = day.plan.nominalQuery;
      const index = day.scopes.findIndex(scope => nominalQuery === 'inspect:' + scope);
      if (index < 0 && nominalQuery !== 'none') return invalid('invalid-nominal-query', day.taskId);
      const nominal = reads[index] ?? skip;
      const now = factual.steps[0].ticks - nominal.steps[0].ticks;
      guardEffect = { nominalQuery, actualQuery: start.chosen,
        delta: delta(factual, nominal), immediate: now / 10, later: (factual.ticks - nominal.ticks - now) / 10,
        integrated: factual.integrated - nominal.integrated, nominalVsSkip: delta(nominal, skip),
        changedLaterQueries: diff(factual, nominal, 'source'), changedLaterActions: diff(factual, nominal, 'action'),
        changedLaterGoals: diff(factual, nominal, 'hit') };
    }
    windows.push({ taskId: start.taskId, through: days.at(-1).taskId, length: picked.steps.length,
      ...(guarded ? { guardEffect } : {}),
      ...(day.memory ? { rateEffect } : {}),
      preferred: start.preferred, recommended: start.recommended, chosen: start.chosen,
      firstVsSkip: delta(reads[0], skip), secondVsSkip: delta(reads[1], skip),
      preferredVsSkip: total, preferredVsOther: delta(picked, other),
      recommendationVsSkip: start.recommended === 'none' ? 0 : total, loggedVsSkip: delta(factual, skip),
      loggedImmediate: factual.steps[0].ticks / 10, loggedLearning: delta(factual, factualControl),
      loggedQuota: (factualControl.ticks - factual.steps[0].ticks - skip.ticks) / 10,
      loggedLearningChangesActions: diff(factual, factualControl, 'action'),
      loggedLearningChangesGoals: diff(factual, factualControl, 'hit'),
      immediate: immediate / 10, learning: delta(picked, untrained),
      quota: (untrained.ticks - immediate - skip.ticks) / 10,
      integratedPreferredVsSkip: picked.integrated - skip.integrated,
      integratedLearning: picked.integrated - untrained.integrated,
      integratedQuota: untrained.integrated - picked.steps[0].integrated - skip.integrated,
      integratedImmediate: picked.steps[0].integrated,
      // The nominal quote presumes value-based continuation. A trial or
      // guard changes that target, even with a shared action tape.
      quote: nonNominal ? null : { immediate: day.plan.immediateNet, learning: day.plan.learning,
        quota: -day.plan.reserve, total: day.plan.total },
      realizedAfterPair: total - twoTasks,
      remainingReads: { skip: skip.slots, preferred: picked.slots, withoutUpdate: untrained.slots },
      learningChangesQueries: diff(picked, untrained, 'source'), learningChangesLaws: diff(picked, untrained, 'preference'),
      learningChangesActions: diff(picked, untrained, 'action'), learningChangesGoals: diff(picked, untrained, 'hit'),
    });
  }
  const means = Object.fromEntries(['firstVsSkip', 'secondVsSkip', 'preferredVsSkip', 'preferredVsOther',
    'loggedVsSkip', 'loggedImmediate', 'loggedLearning', 'loggedQuota',
    'recommendationVsSkip', 'immediate', 'learning', 'quota', 'integratedPreferredVsSkip',
    'integratedLearning', 'integratedQuota', 'integratedImmediate', 'realizedAfterPair'].map(k =>
    [k, windows.reduce((n, w) => n + w[k], 0) / windows.length]));
  const forecastErrors = nonNominal ? null : Object.fromEntries([
    ['immediate', 'integratedImmediate'], ['learning', 'integratedLearning'],
    ['quota', 'integratedQuota'], ['total', 'integratedPreferredVsSkip'],
  ].map(([name, field]) => {
    const errors = windows.map(w => w.quote[name] - w[field]);
    return [name, { bias: errors.reduce((n, e) => n + e, 0) / errors.length,
      mae: errors.reduce((n, e) => n + Math.abs(e), 0) / errors.length,
      predictedPositiveRealizedNonpositive: windows.filter(w =>
        w.quote[name] > 1e-12 && w[field] <= 0).map(w => w.taskId) }];
  }));
  const paid = windows.filter(w => w.chosen !== 'none');
  const paidMean = field => paid.length ? paid.reduce((n, w) => n + w.rateEffect[field], 0) / paid.length : null;
  function rateError(key) {
    if (nonNominal || !paid.length) return null;
    const realized = key === 'rateLearning' ? 'integratedRateLearning' : 'integratedWithinRateLearning';
    const errors = paid.map(({ rateEffect: effect }) => effect.quote[key] - effect[realized]);
    return {
      bias: errors.reduce((s, x) => s + x, 0) / errors.length,
      mae: errors.reduce((s, x) => s + Math.abs(x), 0) / errors.length,
      predictedPositiveRealizedNonpositive: paid.filter(({ rateEffect: effect }) =>
        effect.quote[key] > 1e-12 && effect[realized] <= 0).map(w => w.taskId),
    };
  }
  const paidFacts = {
    count: paid.length,
    ...(days[0].memory ? { rateEffect: {
      intervention: 'hold source hazard weights through the purchased start only, then resume updates',
      rateLearning: paidMean('rateLearning'), withinRateLearning: paidMean('withinRateLearning'),
      integratedRateLearning: paidMean('integratedRateLearning'),
      integratedWithinRateLearning: paidMean('integratedWithinRateLearning'),
      forecastErrors: { rateLearning: rateError('rateLearning'), withinRateLearning: rateError('withinRateLearning') },
      losses: paid.filter(w => w.rateEffect.rateLearning < 0).map(w => w.taskId),
      noDecisionChanges: paid.filter(w => !w.rateEffect.changedQueries.length
        && !w.rateEffect.changedLaws.length).map(w => w.taskId),
    } } : {}),
    meanLearning: paid.length ? paid.reduce((n, w) => n + w.loggedLearning, 0) / paid.length : null,
    noActionChanges: paid.filter(w => !w.loggedLearningChangesActions.length).map(w => w.taskId),
    noGoalChanges: paid.filter(w => !w.loggedLearningChangesGoals.length).map(w => w.taskId),
    losses: paid.filter(w => w.loggedVsSkip < 0).map(w => w.taskId),
    learningLosses: paid.filter(w => w.loggedLearning < 0).map(w => w.taskId),
  };
  const ids = condition => windows.filter(w => condition(w.guardEffect, w)).map(w => w.taskId);
  return { continuation: tape ? 'common-future-query-tape' : guarded ? 'replan-guarded-query.v1' : 'replan-active-v2',
    ...(guarded || directed ? { switches } : {}),
    ...(ratioSwitches ? { ratioSwitches } : {}),
    ...(directed ? { informationSwitches: { ...informationSwitches,
      evaluatorOnly: true, matchedRecordedEndpoints: false } } : {}),
    ...(guarded ? { guardEffect: {
      estimand: 'guard at start vs nominal at start, guarded continuation for both',
      meanDelta: windows.reduce((s, w) => s + w.guardEffect.delta, 0) / windows.length,
      meanIntegrated: windows.reduce((s, w) => s + w.guardEffect.integrated, 0) / windows.length,
      missedGains: ids(g => g.actualQuery === 'none' && g.nominalVsSkip > 0),
      avoidedLosses: ids(g => g.actualQuery === 'none' && g.nominalVsSkip < 0),
      immediateWinNetLoss: ids((_, w) => w.loggedImmediate > 0 && w.loggedVsSkip < 0),
      quotaReversals: ids((_, w) => w.loggedImmediate > 0 && w.loggedVsSkip < 0
        && w.loggedImmediate + w.loggedLearning >= 0 && w.loggedQuota < 0),
      harmfulChanges: ids(g => g.delta < 0), beneficialChanges: ids(g => g.delta > 0),
      policyValueIdentified: false, promotionAuthorized: false,
    } } : {}),
    unit: 'work-credit', aggregate: 'mean-per-intervention-not-additive', means, windows,
    forecastErrors, paidFacts,
    signReversalsAfterPair: windows.filter((w, i) => w.preferredVsSkip * starts[i].preferredVsSkip < 0).map(w => w.taskId),
    learningLosses: windows.filter(w => w.learning < 0).map(w => w.taskId),
    learningChangesNoAction: windows.filter(w => !w.learningChangesActions.length).map(w => w.taskId) };
}
