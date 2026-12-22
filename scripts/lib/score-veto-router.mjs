// Reconstruct from verified paired histories, independently of the live
// router. The replay is a check on the recorded choice, never its source.
import { isDeepStrictEqual as equal } from 'node:util';

const arms = ['immediate', 'delayed', 'skip'];
const scopes = ['root', 'secondary'];
const eps = 1e-9;
const context = x => JSON.stringify([x.source, x.preferred, x.remaining, x.slots === 1 ? 'last' : 'more']);
const paid = ({ immediate, delayed, skip }) => (2 * immediate + delayed) / 3 - skip;
const prior = x => .75 * paid(x.forecasts);
const difference = row => row.guardedNet - row.pricedNet;
const exact = (x, keys) => x && typeof x === 'object' && !Array.isArray(x)
  && Reflect.ownKeys(x).length === keys.length && keys.every(key => {
    const field = Object.getOwnPropertyDescriptor(x, key);
    return field?.enumerable && 'value' in field;
  });

function checkFeedback(row, evidence) {
  if (!exact(row, ['input', 'priorId', 'decisionId', 'guardedNet', 'pricedNet', 'index', 'estimates']))
    throw Error('invalid route feedback');
  const { input, priorId, decisionId } = row;
  if (priorId === decisionId || [priorId, decisionId].some(id =>
    typeof id !== 'string' || !id.trim() || id.length > 2048 || evidence.has(id)))
    throw Error('invalid or repeated route receipt');
  if (!exact(input, ['source', 'preferred', 'slots', 'remaining', 'forecasts']))
    throw Error('invalid route inputs');
  const { source, preferred, slots, remaining, forecasts } = input;
  if (!scopes.includes(source) || !scopes.includes(preferred)
    || !Number.isSafeInteger(slots) || slots < 1 || slots > 10
    || !Number.isSafeInteger(remaining) || remaining < 3 || remaining > 21 || remaining % 2 !== 1
    || !exact(forecasts, arms) || arms.some(a => !Number.isFinite(forecasts[a])
      || forecasts[a] < -5.3 - eps || forecasts[a] > 16.5 + eps)
    || Math.round(paid(forecasts) * 1e9) > 0
    || Math.abs(forecasts.immediate - forecasts.delayed) > (slots === 1 ? eps : 11))
    throw Error('invalid first-veto route forecast');
  if ([row.guardedNet, row.pricedNet].some(value => !Number.isFinite(value)
    || value < -2.25 * remaining - .4 * Math.min(slots, remaining) - eps || value > 8.25 * remaining + eps))
    throw Error('invalid route suffix return');
}

function train(table, source, delta, swapped) {
  const { input, estimates, index } = source, key = context(input);
  const history = table.get(key) ?? { count: 0, sum: 0, mass: 0, recentSum: 0, edge: 0, last: 0 };
  const weight = 2 ** ((history.last - index) / 4);
  const longError = Math.abs((swapped ? estimates.shuffledAllHistory : estimates.allHistory) - delta);
  const recentError = Math.abs((swapped ? estimates.shuffledRecent : estimates.recent) - delta);
  const improvement = Math.min(1, Math.max(-1, (longError - recentError) / 10.5));
  const value = delta - prior(input);
  table.set(key, { count: history.count + 1, sum: history.sum + value, mass: weight * history.mass + 1,
    recentSum: weight * history.recentSum + value, edge: weight * history.edge + improvement, last: index });
}

export function createRouteAudit(totalRuns) {
  if (!Number.isSafeInteger(totalRuns) || totalRuns < 1 || totalRuns > 10_000)
    throw RangeError('invalid route registry size');
  const trainingRuns = Math.floor(totalRuns / 2);
  const full = new Map(), shuffled = new Map(), pending = new Map(), evidence = new Set();
  let cursor = 0, trainedRows = 0, frozen = trainingRuns ? null : new Map();

  function tables() {
    return { version: 'veto-route-memory.v1', totalRuns, trainingRuns, cursor, trainedRows,
      full: [...full], shuffled: [...shuffled], frozen: frozen && [...frozen], pending: [...pending] };
  }
  const checkpoint = () => structuredClone({ ...tables(), evidenceCount: evidence.size });
  const snapshot = () => structuredClone({ ...tables(), evidence: [...evidence] });

  function predict(input) {
    const key = context(input), base = prior(input);
    function plan(count, gain) {
      return { count, gain, guarded: count >= 2 && Math.round(gain * 1e9) > 0 };
    }
    function estimate(map, at) {
      const { count = 0, sum = 0, last = 0, mass = 0, edge = 0, recentSum = 0 } = map.get(key) ?? {};
      const age = 2 ** ((last - at) / 4);
      const recentMass = age * mass, advantage = age * edge;
      const recentWeight = .5 + .4 * advantage / (1 + Math.abs(advantage));
      const allHistoryGain = base + sum / (count + 4);
      const recentGain = base + recentSum * age / (recentMass + 4);
      const gain = allHistoryGain + recentWeight * (recentGain - allHistoryGain);
      return { ...plan(count, gain), recentWeight, recentMass, allHistoryGain, recentGain };
    }
    const primary = estimate(full, cursor);
    return { context: key, prior: base, full: primary,
      allHistory: plan(primary.count, primary.allHistoryGain), recent: plan(primary.count, primary.recentGain),
      equalWeight: plan(primary.count, primary.allHistoryGain + (primary.recentGain - primary.allHistoryGain) / 2),
      frozen: frozen ? estimate(frozen, trainingRuns) : primary, shuffled: estimate(shuffled, cursor),
      reset: plan(0, base) };
  }

  function accept(row) {
    const { record, feedback } = row;
    if (cursor >= totalRuns) throw Error('route registry exhausted');
    if (feedback !== null) checkFeedback(feedback, evidence);
    // Apply the same accounting checks in streaming recovery and final
    // scoring, before the feedback becomes available to the next calendar.
    checkRow(row);
    const plans = feedback === null ? null : predict(feedback.input);
    const guarded = cursor >= trainingRuns && plans?.full.guarded === true;
    const expected = { version: 'veto-route.v1', state: checkpoint(), plans,
      selected: guarded ? 'guarded' : 'priced',
      routeProbabilities: feedback ? { guarded: Number(guarded), priced: Number(!guarded) } : null,
      assignmentProbabilities: !feedback ? null : guarded
        ? { immediate: .5, delayed: .25, skip: .25 } : { immediate: 0, delayed: 0, skip: 1 },
      readProbability: !feedback ? null : guarded ? .75 : 0 };
    if (!equal(record, expected)) throw Error('unmatched pre-assignment route record');

    if (feedback !== null) {
      if (feedback.index !== cursor || !equal(feedback.estimates, {
        allHistory: record.plans.full.allHistoryGain, recent: record.plans.full.recentGain,
        shuffledAllHistory: record.plans.shuffled.allHistoryGain, shuffledRecent: record.plans.shuffled.recentGain,
      })) throw Error('route feedback lacks original estimates');
      const horizon = feedback.input.remaining, first = pending.get(horizon);
      evidence.add(feedback.priorId);
      evidence.add(feedback.decisionId);
      if (!first) pending.set(horizon, structuredClone(feedback));
      else {
        // Exchange raw paired deltas, keeping each row's own forecast.
        // Both rows become visible only after the second lock.
        train(full, first, difference(first), false);
        train(full, feedback, difference(feedback), false);
        train(shuffled, first, difference(feedback), true);
        train(shuffled, feedback, difference(first), true);
        pending.delete(horizon);
        trainedRows += 2;
      }
    }
    if (++cursor === trainingRuns) {
      pending.clear();
      frozen = structuredClone(full);
    }
  }
  return { accept, snapshot, checkpoint };
}

const learners = ['full', 'allHistory', 'recent', 'equalWeight', 'frozen', 'shuffled', 'reset'];
const controls = [...learners.slice(1), 'alwaysGuarded', 'alwaysPriced'];
const fields = ['goals', 'reads', 'net', 'suffixNet', 'firstVetoReads'];
const table = (keys, init) => Object.fromEntries(keys.map(k => [k, init()]));
const empty = () => ({ runs: 0, noVeto: 0, observations: 0, trainedRows: 0, changedLabels: 0,
  sameContextPairs: 0, crossContextPairs: 0, crossContextChangedPairs: 0, prefixGoalMismatches: 0 });
const outcomes = () => ({ guardedRoutes: 0, measuredLifetimeNet: 0, ...table(fields, () => 0) });
const forecast = () => ({ covered: 0, positiveButUncovered: 0, differentGainFromFull: 0,
  error: 0, absoluteError: 0, squaredError: 0 });
const periods = ['prefix', 'first', 'successor', 'tail'];
const signed = ['net', 'goals', 'reads'];
const unsigned = ['dates', 'changedActions', 'changedQueries', 'changedGoals'];
const contrast = () => ({ differentRoutes: 0, differentFirstVetoReads: 0,
  suffixWins: 0, suffixLosses: 0, ...table(fields, () => 0),
  segments: table(periods, () => table([...signed, ...unsigned], () => 0)) });

// Keep any difference before the decision visible but outside the learning
// target. Counters count dates, even when signed changes cancel out.
function checkSegments(segments, totals) {
  const sum = (field, keys) => keys.reduce((value, key) => value + segments[key][field], 0);
  for (const part of Object.values(segments)) {
    if (![...unsigned, 'goals', 'reads'].every(key => Number.isSafeInteger(part[key]))
      || unsigned.some(key => part[key] < 0 || part[key] > part.dates)
      || Math.abs(part.goals) > part.changedGoals || Math.abs(part.reads) > part.changedQueries
      || !Number.isFinite(part.net) || Math.abs(part.net - (10.5 * part.goals - .4 * part.reads)) > eps)
      throw Error('unmatched goals, queries and net');
  }
  if (signed.some(k => Math.abs(sum(k, periods) - totals[k]) > eps)
    || Math.abs(sum('net', periods.slice(1)) - totals.suffixNet) > eps
    || segments.first.reads !== totals.firstVetoReads)
    throw Error('inconsistent route decomposition');
}

function checkRow({ panel, arm, feedback, guarded, priced, overhead, segments }) {
  if (typeof panel !== 'string' || !panel || (feedback === null ? arm !== null : !arms.includes(arm)))
    throw Error('invalid route calendar or assignment');
  const remaining = feedback?.input.remaining ?? 0;
  if (segments.prefix.dates !== 21 - remaining || segments.prefix.changedActions || segments.prefix.changedQueries
    || segments.first.dates !== Number(remaining > 0) || segments.successor.dates !== Number(remaining > 0)
    || segments.tail.dates !== Math.max(remaining - 2, 0))
    throw Error('invalid route calendar split');
  for (const meter of [guarded, priced, overhead]) {
    if (![meter.cpuMs, meter.wallMs].every(x => Number.isFinite(x) && x >= 0))
      throw Error('invalid route resource meter');
  }
  for (const { goals, reads, net, measuredLifetimeNet } of [guarded, priced]) {
    if (!Number.isSafeInteger(goals) || goals < 0 || goals > 21
      || !Number.isSafeInteger(reads) || reads < 0 || reads > 10
      || !Number.isFinite(net) || !Number.isFinite(measuredLifetimeNet)
      || Math.abs(net - (10.5 * goals - 2.25 * 21 - .4 * reads)) > eps)
      throw Error('invalid route calendar outcome');
  }
  checkSegments(segments, { net: guarded.net - priced.net,
    goals: guarded.goals - priced.goals, reads: guarded.reads - priced.reads,
    suffixNet: feedback ? difference(feedback) : 0, firstVetoReads: Number(arm !== null && arm !== 'skip') });
}

// The guarded branch can draw skip. A route change need not imply a read
// change. Veto-free calendars contribute to calendar totals only.
function outcome(row, guarded) {
  const { goals, reads, net, measuredLifetimeNet } = guarded ? row.guarded : row.priced;
  return { goals, reads, net, measuredLifetimeNet, guardedRoutes: Number(guarded),
    suffixNet: row.feedback === null ? 0 : guarded ? row.feedback.guardedNet : row.feedback.pricedNet,
    firstVetoReads: Number(guarded && row.arm !== 'skip') };
}

function add(target, values) {
  for (const key of Object.keys(values)) accumulate(target, key, values[key]);
}

// A calendar return lies on the 0.05 credit grid. Sum verified values as
// integer ticks so large registries do not accumulate decimal rounding drift.
function accumulate(target, key, value) {
  if (key === 'net' || key === 'suffixNet') {
    const ticks = Math.round(value * 20);
    if (!Number.isSafeInteger(ticks) || Math.abs(ticks / 20 - value) > eps) throw Error('off-grid route return');
    target[key] = (Math.round(target[key] * 20) + ticks) / 20;
  } else target[key] += value;
}

function account(rows) {
  const meter = () => ({ cpuMs: 0, wallMs: 0, cost: 0 });
  const guarded = meter(), priced = meter(), overhead = meter(), bothBranchesAndOverhead = meter();
  const collection = { branches: 0, actionAttempts: 0, earlyReads: 0,
    cpuMs: 0, wallMs: 0, contractCost: 0, simulatedWaiting: 0 };
  let selectedMeasuredLifetimeNet = 0;
  for (const row of rows) {
    add(collection, row.collection);
    selectedMeasuredLifetimeNet += row[row.record.selected].measuredLifetimeNet;
    for (const [key, target] of [['guarded', guarded], ['priced', priced], ['overhead', overhead]]) {
      const { cpuMs, wallMs } = row[key];
      add(target, { cpuMs, wallMs, cost: .001 * cpuMs + .0001 * wallMs });
    }
  }
  for (const cost of [guarded, priced, overhead]) add(bothBranchesAndOverhead, cost);
  collection.machineCost = .001 * collection.cpuMs + .0001 * collection.wallMs;
  collection.measuredCostWithOverhead = collection.contractCost - collection.simulatedWaiting
    + collection.machineCost + overhead.cost;
  return { guarded, priced, overhead, bothBranchesAndOverhead, collection, selectedMeasuredLifetimeNet,
    selectedAfterOverhead: selectedMeasuredLifetimeNet - overhead.cost };
}

// The registry scorer binds both observations, the lottery and the meters
// to the source archives. Recheck every lock before returning any totals.
export function summarizeRoutes(rows) {
  if (!Array.isArray(rows)) throw Error('expected a route registry');
  const audit = createRouteAudit(rows.length), cut = Math.floor(rows.length / 2);
  const training = { ...empty(), priced: outcomes() };
  const policies = table(['full', ...controls], outcomes);
  const contrasts = table(controls, contrast), forecasts = table(learners, forecast);
  const firstFailures = [], decisions = [], seen = new Set(), trainingPanels = new Set();
  const previous = new Map(), matched = new Map();
  const memory = { halfLifeCalendars: 4, distinctForecasts: 0, distinctRoutes: 0, recentCloser: 0,
    allHistoryCloser: 0, weightedTowardRecent: 0, weightedTowardAllHistory: 0, repeatedContexts: 0,
    switchesToGuarded: 0, switchesToPriced: 0, repeatedSwitches: 0,
    exactRepeats: 0, exactSwitches: 0, exactRepeatedSwitches: 0, lossToWinAfterSwitch: 0, winToLossAfterSwitch: 0 };
  const evaluation = { ...empty(), policies, contrasts, forecasts, firstFailures,
    memory, seenInTraining: 0, firstInRegistry: 0, repeatedInEvaluationOnly: 0 };
  for (const [index, row] of rows.entries()) {
    const { panel, feedback, arm, record } = row;
    audit.accept(row);
    const { state, plans, selected, readProbability } = record;
    const trainingRun = index < cut, phase = trainingRun ? training : evaluation;
    phase.runs++;
    phase.prefixGoalMismatches += row.segments.prefix.changedGoals;
    if (feedback === null) phase.noVeto++;
    else {
      phase.observations++;
      const partner = state.pending.find(([remaining]) => remaining === feedback.input.remaining);
      if (partner) {
        phase.trainedRows += 2;
        const cross = context(partner[1].input) !== context(feedback.input);
        phase[cross ? 'crossContextPairs' : 'sameContextPairs']++;
        if (Math.abs(difference(partner[1]) - difference(feedback)) > eps) {
          phase.changedLabels += 2;
          if (cross) phase.crossContextChangedPairs++;
        }
      }
    }
    const chosen = outcome(row, selected === 'guarded');
    if (trainingRun) {
      trainingPanels.add(panel);
      add(training.priced, chosen);
      continue;
    }
    if (trainingPanels.has(panel)) evaluation.seenInTraining++;
    else if (seen.has(panel)) evaluation.repeatedInEvaluationOnly++;
    else evaluation.firstInRegistry++;
    seen.add(panel);
    add(policies.full, chosen);
    for (const name of controls) {
      const guarded = plans !== null && name !== 'alwaysPriced' && (name === 'alwaysGuarded' || plans[name].guarded);
      const other = outcome(row, guarded), delta = contrasts[name];
      add(policies[name], other);
      const sign = chosen.guardedRoutes - other.guardedRoutes;
      if (sign) {
        delta.differentRoutes++;
        for (const period of periods) {
          const part = row.segments[period], target = delta.segments[period];
          for (const field of signed) accumulate(target, field, sign * part[field]);
          for (const field of unsigned) target[field] += part[field];
        }
      }
      delta.differentFirstVetoReads += Number(chosen.firstVetoReads !== other.firstVetoReads);
      delta.suffixWins += Number(chosen.suffixNet - other.suffixNet > eps);
      delta.suffixLosses += Number(chosen.suffixNet - other.suffixNet < -eps);
      for (const field of fields) accumulate(delta, field, chosen[field] - other[field]);
    }
    if (!plans) continue;
    const observed = difference(feedback);
    const selectedMinusOther = selected === 'guarded' ? observed : -observed;
    const earlier = previous.get(plans.context);
    const switched = !!earlier && earlier.selected !== selected;
    const repeatSwitch = switched && earlier.hasSwitched;
    if (earlier) memory.repeatedContexts++;
    if (switched) memory[selected === 'guarded' ? 'switchesToGuarded' : 'switchesToPriced']++;
    if (repeatSwitch) memory.repeatedSwitches++;
    previous.set(plans.context, { index, selected, hasSwitched: switched || !!earlier?.hasSwitched });
    // The precommitted draw may still differ across repeats of an input.
    const { source, preferred, remaining, slots, forecasts: initial } = feedback.input;
    const key = JSON.stringify([panel, source, preferred, remaining, slots, ...arms.map(a => initial[a])]);
    const last = matched.get(key), exactSwitch = !!last && last.selected !== selected;
    if (last) memory.exactRepeats++;
    if (exactSwitch) {
      memory.exactSwitches++;
      if (last.hasSwitched) memory.exactRepeatedSwitches++;
      if (last.margin < -eps && selectedMinusOther > eps) memory.lossToWinAfterSwitch++;
      if (last.margin > eps && selectedMinusOther < -eps) memory.winToLossAfterSwitch++;
    }
    matched.set(key, { index, selected, margin: selectedMinusOther, hasSwitched: exactSwitch || !!last?.hasSwitched });
    const gap = Math.abs(plans.allHistory.gain - observed) - Math.abs(plans.recent.gain - observed);
    memory.recentCloser += Number(gap > eps);
    memory.allHistoryCloser += Number(gap < -eps);
    memory.distinctForecasts += Number(Math.abs(plans.allHistory.gain - plans.recent.gain) > eps);
    memory.distinctRoutes += Number(plans.allHistory.guarded !== plans.recent.guarded);
    memory.weightedTowardRecent += Number(plans.full.recentWeight > .5 + eps);
    memory.weightedTowardAllHistory += Number(plans.full.recentWeight < .5 - eps);
    for (const name of learners) {
      const { gain, count } = plans[name], stats = forecasts[name];
      stats.covered += Number(count >= 2);
      stats.positiveButUncovered += Number(count < 2 && Math.round(gain * 1e9) > 0);
      stats.differentGainFromFull += Number(Math.abs(gain - plans.full.gain) > eps);
      stats.error += gain - observed;
      stats.absoluteError += Math.abs(gain - observed);
      stats.squaredError += (gain - observed) ** 2;
    }
    const { priorId, decisionId, guardedNet, pricedNet } = feedback;
    decisions.push({ index, panel, priorId, decisionId, input: feedback.input, plans, selected, readProbability,
      previousContextIndex: earlier?.index ?? null, switched, repeatSwitch,
      previousMatchedIndex: last?.index ?? null, exactSwitch, previousMatchedMargin: last?.margin ?? null,
      selectedMinusOther,
      routeProbabilities: record.routeProbabilities, assignmentProbabilities: record.assignmentProbabilities,
      referenceArm: arm, selectedArm: selected === 'guarded' ? arm : 'skip',
      firstVetoRead: !!chosen.firstVetoReads, guardedNet, pricedNet,
      guardedMinusPriced: row.segments });
    if (selectedMinusOther < -eps && firstFailures.length < 5)
      firstFailures.push({ index, panel, selected, referenceArm: arm, forecast: plans.full, guardedNet, pricedNet,
        selectedMinusOther, guardedMinusPriced: row.segments });
  }
  for (const phase of [training, evaluation]) phase.unpairedForUpdate = phase.observations - phase.trainedRows;
  for (const delta of Object.values(contrasts)) {
    checkSegments(delta.segments, delta);
    delta.meanSuffixDeltaPerVeto = evaluation.observations ? delta.suffixNet / evaluation.observations : null;
    delta.status = !evaluation.observations ? 'no-veto' : !delta.differentRoutes ? 'same-route'
      : !delta.suffixWins && !delta.suffixLosses ? 'no-observed-suffix-difference'
      : Math.abs(delta.suffixNet) <= eps ? 'offsetting-suffix-differences' : 'paired-descriptive-only';
  }
  for (const stats of Object.values(forecasts)) {
    const n = evaluation.observations;
    stats.meanError = n ? stats.error / n : null;
    stats.mae = n ? stats.absoluteError / n : null;
    stats.rmse = n ? Math.sqrt(stats.squaredError / n) : null;
    delete stats.error;
    delete stats.absoluteError;
    delete stats.squaredError;
  }
  return { version: 'veto-route.v1', training, evaluation, decisions,
    distinctCalendars: new Set([...trainingPanels, ...seen]).size,
    unit: 'work-credit', aggregation: 'sums in registry order, repeated historical calendars included',
    routing: 'first veto only, guarded uses the v1 lottery and continuation, priced stays on v2',
    defaultRoute: 'priced during training and for all policies without a veto',
    coverage: 'at least two completed observations in the same context before assignment',
    calendar: 'goals, reads and net cover all 21 evaluation dates of the selected branch',
    suffix: 'suffixNet covers veto to end on veto runs only, including a guarded draw of skip',
    forecastError: 'recorded gain minus (guardedNet - pricedNet) from the veto to calendar end',
    memory: 'four-calendar decay versus all-history, learned mixture versus fixed equalWeight, switches within evaluation contexts only',
    matching: 'exact means same historical panel and router input, not necessarily the same draw or future execution',
    comparison: 'full minus each control, first failures are selected suffix losses to the alternate branch',
    segments: 'contrasts only on different routes, prefix before lock excluded from suffix, tail after successor',
    shuffle: 'same-context swaps preserve all-history sums but can change recency-weighted sums and forecast errors',
    accounting: { training: account(rows.slice(0, cut)), evaluation: account(rows.slice(cut)), total: account(rows),
      tariff: { perCpuMs: .001, perWallMs: .0001 },
      meter: '31 dates per branch including training, plus pre-run recovery and admission',
      collection: 'all physical panel branches once, replace simulated waiting with machine cost and add overhead once',
      selectedAfterOverheadScope: 'selected measured lifetime net less overhead only, excludes the alternate branch',
      limitations: 'priced includes selector work, timing cannot establish a routing advantage',
      excluded: ['branch startup', 'other work outside daily meters', 'last admission per invocation', 'independent scoring'],
      completeCostKnown: false },
    descriptiveOnly: true, stateReplayed: true, totalBudgetEqualityEstablished: false,
    unseenTransferEstablished: false, deploymentAuthorized: false, promotionAuthorized: false };
}
