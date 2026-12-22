// Offline, following acceptance of the single-calendar archive. The only
// dated inputs are authenticated receipts, terminal changes and bound tickets.
// Never load a catalog or a second trajectory to fill an unobserved signal.
import { isDeepStrictEqual as equal } from 'node:util';
import { buildPersistence, checkPersistence, stepPersistence } from './score-channel-persistence.mjs';
import { historyRule, historyChoices } from './score-history-intervention.mjs';
import { rankHistoryReview } from './score-history-review.mjs';
import { compareClockPlans, compareHistoryPolicies, compareSourcePlans, compareSkipPlans, priorPolicyNames } from './score-history-policies.mjs';
import { empty, extend, matchesTracking } from './score-terminal-prefix.mjs';

const limit = 10, horizon = 21;
const files = ['root', 'secondary'];
const trackingControls = ['unreviewedTracking', 'constantMix', 'clockOnly', 'clockReplan', 'fast'];
const hit = (cell, action) => action === 'root' ? cell >> 1 : cell & 1;
// Compute in twentieths throughout. Full net includes the fixed 500 ms
// dispatch delay and the failure tariff. Each purchase costs another 0.4.
const net = (goal, paid) => 210 * goal - 45 - 8 * Number(paid);
const credits = ticks => ticks / 20;
const noRead = blind => ({ blind, recommended: 'none', executed: 'none', arm: null, source: null });

function facts(events, tickets, labels, reward) {
  if (events.length !== 31 || labels.length !== 31 || [...labels].some(y => ![0, 1, 2, 3].includes(y)))
    throw Error('incomplete-history-path');
  const version = events[10].originalReceipt.context.signalTrial;
  let realized = 0, reads = 0;
  const days = events.slice(10).map((event, i) => {
    const { taskId, originalReceipt: { context: p }, queryReceipt, receipt, evidence } = event;
    const { windowPlan } = queryReceipt.context;
    const { task, observation, query } = evidence.raw;
    const read = query?.observation, action = receipt.chosenModel;
    const goal = evidence.verdict.goalAchieved, cell = labels[i + 10];
    const paid = queryReceipt.chosenModel !== 'none';
    if (taskId !== 'window-' + (i + 11) || task.phase !== 'eval' || p.remainingTasks !== horizon - i
      || p.signalTrial !== version || p.informationPolicy !== 'value' || p.dispatchDelayMs !== 500
      || p.informationAllowance.limit !== limit || p.informationAllowance.remaining !== limit - reads
      || observation.at !== task.windowEnd + 500 || observation.at > task.deadlineAt
      || typeof goal !== 'boolean' || !files.includes(action)
      || goal && !hit(cell, action) || paid !== !!read || (evidence.queryAttemptCount ?? 0) !== Number(paid)
      || paid && (typeof read.qualifies !== 'boolean' || queryReceipt.chosenModel !== 'inspect:' + read.scope))
      throw Error('incompatible-history-path');
    const ticks = net(Number(goal), paid);
    realized += ticks;
    reads += Number(paid);
    return { taskId, version, ticket: tickets[taskId], draw: receipt.context.actionRandomization.numerator,
      slots: p.informationAllowance.remaining, persistence: p.adaptiveWindow.persistence, cell,
      read: paid ? { scope: read.scope, qualifies: read.qualifies } : null, ticks,
      recommended: windowPlan.recommended, executed: queryReceipt.chosenModel, arm: windowPlan.release?.arm ?? null,
      action, goal: Number(goal) };
  });
  if (reads > limit || credits(realized) !== reward) throw Error('inconsistent-history-path-reward');
  return { days, reads, realized, version };
}

// Only the terminal sequence is exogenous. Holding it fixed does not fix
// what the alternative chose to measure, its remaining money or its beliefs.
function terminalPrefixes(labels, weights) {
  let prefix = empty(weights);
  const prefixes = [];
  for (const [i, label] of labels.entries()) {
    if (i >= 10) prefixes.push(prefix);
    prefix = extend(prefix, label);
  }
  return prefixes;
}

// Only terminal labels may determine these sequences. Each policy's
// dated signal memory and remaining quota are reconstructed inside replay.
function verifySwitching(switching, events, labels) {
  const names = ['tracking', ...trackingControls];
  if (!switching || typeof switching !== 'object' || Reflect.ownKeys(switching).length !== names.length
    || names.some(name => !Object.hasOwn(switching, name) || !Array.isArray(switching[name])
      || switching[name].length !== horizon)) throw Error('invalid-history-switching-policies');
  // Independently advance the six joint probabilities without labels.
  // Checking just the column totals misses wrong rates that change plans.
  const rates = [0, 1 / 16, 1 / 4];
  let clock = [[.375, .125], [.1875, .0625], [.1875, .0625]];
  for (let i = 0; i < horizon; i++) {
    const before = labels.slice(0, 10 + i);
    for (const name of names) {
      const prefix = switching[name][i];
      if (!equal(prefix?.labels, before) || !Array.isArray(prefix.cells) || prefix.cells.length !== 4
        || [...prefix.cells].some(p => !Number.isFinite(p) || p <= 0 || p >= 1)
        || Math.abs(prefix.cells.reduce((sum, p) => sum + p, 0) - 1) > 1e-12)
        throw Error('invalid-history-switching-prefix');
    }
    const { cells, windowTransfer, tracking } = events[10 + i].originalReceipt.context.adaptiveWindow;
    if (!Array.isArray(windowTransfer.heads) || windowTransfer.heads.length !== 3
      || !Array.isArray(cells) || cells.length !== 4
      || !matchesTracking(tracking, switching.tracking[i].tracking)
      || !switching.tracking[i].cells.every((p, j) => Number.isFinite(cells[j]) && Math.abs(p - cells[j]) <= 1e-12))
      throw Error('history-factual-tracking-mismatch');
    const plain = switching.clockOnly[i], replan = switching.clockReplan[i];
    if (!tracking || plain.tracking !== undefined || plain.models?.mode !== 'clockOnly'
      || replan.models?.mode !== 'tracking' || !equal(plain.cells, replan.cells)
      || !matchesTracking(replan.tracking, { ...tracking, joint: clock }))
      throw Error('inconsistent-replanning-clock');
    clock = clock.map(([a, b], j) => {
      const flow = rates[j] * (a - b);
      return [a - flow, b + flow];
    });
  }
}

function replay(days, prefixes, intervention) {
  const paths = [];
  const steps = [];
  const initial = buildPersistence();
  function walk(i, slots, full, visible, low, high) {
    if (i === horizon) {
      if (paths.length >= 2 ** limit || low > high) throw Error('invalid-history-path-envelope');
      paths.push({ low, high, steps: [...steps], reads: limit - slots });
      return;
    }
    if (slots < 0 || full.windows !== i || visible.windows !== i) throw Error('invalid-history-path-state');
    const day = days[i], prefix = prefixes[i];
    const sourceMode = intervention.restoreSource === i ? intervention.restoreMode : intervention.sourceMode;
    const rule = intervention.blind ? noRead(intervention.fixed ?? files[Number(prefix.cells[1] > prefix.cells[2])])
      : historyRule({ prefix, slots, remaining: horizon - i, memory: visible,
        version: day.version, delay: 500, ticket: day.ticket, sourceMode });
    const atFork = intervention.index === i;
    const factual = intervention.actual || i <= (intervention.index ?? -1) || i < (intervention.restoreSource ?? 0);
    if (factual && (day.slots !== slots || rule.recommended !== day.recommended
      || rule.executed !== day.executed || rule.arm !== day.arm || !checkPersistence(visible, day.persistence)))
      throw Error('history-path-replay-diverged');
    if (atFork && rule.source === null) throw Error('unpaid-history-fork');
    const skip = atFork && intervention.skip;
    const effective = skip ? noRead(rule.blind) : rule;
    const arm = atFork && !skip ? intervention.arm : skip ? null : rule.arm;
    const paid = effective.source !== null;
    if (paid && !slots) throw Error('history-path-budget-exhausted');
    for (const { bit, action, unknown } of historyChoices(effective, day.draw, day.read)) {
      if (factual && !skip && (unknown || action !== day.action)) throw Error('history-path-action-diverged');
      // Delivery of a *different* action is not observed. The adaptive
      // controller uses free terminal labels and signal pairs, never that
      // delivery outcome. Bound it here without inventing training feedback.
      const same = action === day.action;
      const minGoal = same ? day.goal : 0, maxGoal = same ? day.goal : hit(day.cell, action);
      const stepLow = day.ticks - net(maxGoal, paid), stepHigh = day.ticks - net(minGoal, paid);
      const pair = paid ? { source: effective.source, truth: hit(day.cell, files[effective.source]), signal: bit } : null;
      // Delaying hides this pair at exactly the next decision. Keep it in
      // full at its original date even if the next day buys a different bit.
      const next = stepPersistence(full, pair);
      const exposed = arm === 'delayed' ? stepPersistence(full) : next;
      steps.push({ taskId: day.taskId, slots, recommended: rule.recommended, executed: effective.executed,
        arm, bit, unknown, action, minGoal, maxGoal, difference: { low: credits(stepLow), high: credits(stepHigh) } });
      walk(i + 1, slots - Number(paid), next, exposed, low + stepLow, high + stepHigh);
      steps.pop();
    }
  }
  walk(0, limit, initial, initial, 0, 0);
  return paths;
}

function summarize(paths, realized, index = 0) {
  const low = paths.reduce((a, b) => b.low < a.low ? b : a);
  const high = paths.reduce((a, b) => b.high > a.high ? b : a);
  const review = rankHistoryReview(paths);
  const range = values => ({ low: Math.min(...values), high: Math.max(...values) });
  const reads = range(paths.map(p => p.reads));
  function witness(path, endpoint) {
    // A low difference uses the *upper* feasible alternative payoff.
    const goals = path.steps.reduce((n, s) => n + (endpoint === 'low' ? s.maxGoal : s.minGoal), 0);
    const alternative = 210 * goals - 45 * horizon - 8 * path.reads;
    if (realized - alternative !== path[endpoint] || path.steps.length !== horizon
      || path.steps.filter(s => s.executed !== 'none').length !== path.reads)
      throw Error('inconsistent-history-witness');
    return { reads: path.reads, assumedGoals: goals, conditionalNet: credits(alternative), steps: path.steps };
  }
  // A path's same-day difference is not itself the effect on later tasks.
  // Subtract endpoints on the SAME path before taking the outer extrema.
  const first = paths.map(path => path.steps[index].difference);
  const laterLow = paths.map((p, i) => credits(p.low - Math.round(20 * first[i].low)));
  const laterHigh = paths.map((p, i) => credits(p.high - Math.round(20 * first[i].high)));
  return { paths: paths.length, reads, difference: review.current,
    atStart: { low: Math.min(...first.map(d => d.low)), high: Math.max(...first.map(d => d.high)) },
    afterStart: { low: Math.min(...laterLow), high: Math.max(...laterHigh) },
    alternativeNet: { low: credits(realized - high.high), high: credits(realized - low.low) },
    witnesses: { low: witness(low, 'low'), high: witness(high, 'high') }, review };
}

// A different path can attain either endpoint on each date. Accumulate
// integer ticks along a single feasible history before comparing histories.
function cumulativeDifference(days, paths, difference) {
  const bounds = days.map(({ taskId }) => ({ taskId, low: Infinity, high: -Infinity,
    recommended: new Set(), executed: new Set(), action: new Set() }));
  for (const path of paths) {
    let low = 0, high = 0;
    for (const [i, step] of path.steps.entries()) {
      const paid = step.executed !== 'none';
      low += days[i].ticks - net(step.maxGoal, paid);
      high += days[i].ticks - net(step.minGoal, paid);
      bounds[i].low = Math.min(bounds[i].low, low);
      bounds[i].high = Math.max(bounds[i].high, high);
      for (const k of ['recommended', 'executed', 'action']) bounds[i][k].add(step[k]);
    }
    if (low !== path.low || high !== path.high) throw Error('inconsistent-tracking-path');
  }
  const result = bounds.map(({ taskId, low, high, recommended, executed, action }, i) => {
    const compare = (choices, value) => !choices.has(value) ? 'changed' : choices.size === 1 ? 'same' : 'unresolved';
    return { taskId, low: credits(low), high: credits(high),
      recommendation: compare(recommended, days[i].recommended), query: compare(executed, days[i].executed),
      file: compare(action, days[i].action) };
  });
  if (result.at(-1).low !== difference.low || result.at(-1).high !== difference.high)
    throw Error('inconsistent-tracking-endpoints');
  return result;
}

function firstChanges(trace) {
  const first = (field, state) => trace.find(row => row[field] === state)?.taskId ?? null;
  return Object.fromEntries(['recommendation', 'query', 'file'].map(field => [field,
    { firstCertain: first(field, 'changed'), firstUnresolved: first(field, 'unresolved') }]));
}

export function scoreHistoryPaths({ events, tickets, labels, reward, weights, frozen, shuffled,
  selectedPolicy = 'transfer', selectionOnly = false, switching, paired = false, monitored = false }) {
  if (!priorPolicyNames.includes(selectedPolicy)) throw Error('invalid-history-selected-policy');
  if (!weights || !frozen || !shuffled) throw Error('missing-history-control-prior');
  const { days, reads, realized, version } = facts(events, tickets, labels, reward);
  // Two priors can produce the same actions. Check the installed weights
  // even on those paths, keeping transfer bound to the unmodified history.
  const priors = { transfer: weights, reset: [.25, .25, .25, .25], frozen, shuffled };
  const dynamic = switching !== undefined;
  if (paired && !dynamic || monitored && !paired) throw Error('missing-source-experts');
  const sourceMode = monitored ? 'adaptive' : paired ? 'robust' : undefined;
  const contract = monitored ? 'window-transfer.v4' : paired ? 'window-transfer.v3' : dynamic ? 'window-transfer.v2' : 'window-transfer.v1';
  if (events.slice(10).some(e => {
    const transfer = e.originalReceipt.context.adaptiveWindow.windowTransfer;
    return transfer?.version !== contract || !equal(transfer.weights, priors[selectedPolicy]);
  })) throw Error('history-factual-prior-mismatch');
  if (dynamic) {
    if (selectionOnly) throw Error('tracking-cannot-select-prior');
    verifySwitching(switching, events, labels);
  }
  const prefixes = Object.fromEntries(priorPolicyNames.map(name => [name, terminalPrefixes(labels, priors[name])]));
  const actualPolicy = dynamic ? 'tracking' : selectedPolicy;
  const actual = dynamic ? switching.tracking : prefixes[selectedPolicy];
  const check = replay(days, actual, { actual: true, sourceMode });
  if (check.length !== 1 || check[0].low !== 0 || check[0].high !== 0 || check[0].reads !== reads)
    throw Error('history-factual-replay-failed');

  const controls = {}, policies = {};
  for (const name of priorPolicyNames)
    policies[name] = name === actualPolicy ? check : replay(days, prefixes[name], {});
  // These two controls have the same permission and cap but buy nothing.
  // The first updates from terminal evidence. The second freezes the
  // training-majority preference (ties go to root), preserving exploration.
  const train = labels.slice(0, 10);
  const fixed = files[Number(train.filter(y => y === 1).length > train.filter(y => y === 2).length)];
  // Neither policy purchases the prior review. Keep their inputs independent
  // of its answer even when the installed policy changed.
  policies.noRead = replay(days, prefixes.transfer, { blind: true });
  policies.static = replay(days, prefixes.transfer, { blind: true, fixed });
  if (dynamic) policies.tracking = check;
  const comparison = compareHistoryPolicies(policies, actualPolicy);
  const realizedPolicy = { policy: actualPolicy, net: reward, reads, goals: days.reduce((n, day) => n + day.goal, 0) };
  if (selectionOnly) return { actual: realizedPolicy, comparison };
  for (const [name, paths] of Object.entries(policies))
    if (name !== actualPolicy) controls[name] = summarize(paths, realized);
  for (const [name, control] of Object.entries(controls)) {
    if (credits(comparison.maximum[name][actualPolicy]) !== control.difference.high
      || -credits(comparison.maximum[actualPolicy][name]) !== control.difference.low)
      throw Error('inconsistent-history-policy-bounds');
  }
  let trackingReport;
  if (dynamic) {
    const trackingVsFixed = cumulativeDifference(days, policies[selectedPolicy], controls[selectedPolicy].difference);
    const changes = { samePriorFixed: firstChanges(trackingVsFixed) };
    const clocks = {};
    let trackingVsClock, trackingVsClockReplan;
    const sourceTraces = {}, sourcePaths = {};
    const sourceControls = paired ? ['legacySource', 'nominalSource'] : [];
    if (monitored) sourceControls.push('pairedOriginal', 'skipOnly', 'alwaysChallenge');
    for (const name of [...trackingControls, 'trackingNoRead', ...sourceControls]) {
      const mode = name === 'fast' || name === 'legacySource' ? undefined
        : name === 'nominalSource' ? 'nominal' : name === 'pairedOriginal' ? 'robust'
        : name === 'skipOnly' ? 'skipOnly' : name === 'alwaysChallenge' ? 'always' : sourceMode;
      const paths = name === 'trackingNoRead' ? replay(days, actual, { blind: true })
        : replay(days, sourceControls.includes(name) ? actual : switching[name], { sourceMode: mode });
      const control = summarize(paths, realized);
      controls[name] = control;
      const trace = cumulativeDifference(days, paths, control.difference);
      changes[name] = firstChanges(trace);
      if (sourceControls.includes(name)) {
        sourceTraces[name] = trace;
        sourcePaths[name] = paths;
      }
      if (name === 'clockOnly' || name === 'clockReplan') clocks[name] = paths;
      if (name === 'clockOnly') trackingVsClock = trace;
      if (name === 'clockReplan') {
        trackingVsClockReplan = trace;
        const first = trace[0];
        if (first.low !== 0 || first.high !== 0 || first.query !== 'same'
          || first.file !== 'same' || first.recommendation !== 'same')
          throw Error('premature-tracking-feedback');
      }
    }
    const planningOnly = compareClockPlans(clocks.clockReplan, clocks.clockOnly);
    // For each possible world, tracking minus the clock is the sum
    // of retained feedback and planning contrasts. The converse need
    // not hold for separately optimized endpoints.
    const total = controls.clockOnly.difference, feedback = controls.clockReplan.difference;
    const ticks = x => Math.round(20 * x);
    if (ticks(total.low) < ticks(feedback.low) + ticks(planningOnly.low)
      || ticks(total.high) > ticks(feedback.high) + ticks(planningOnly.high))
      throw Error('inconsistent-clock-path-bounds');
    trackingReport = { trackingVsFixed, trackingVsClock, trackingVsClockReplan, planningOnly, firstChanges: changes };
    if (paired) {
      const nominalVsLegacy = compareSourcePlans(sourcePaths.nominalSource, sourcePaths.legacySource);
      const all = controls.legacySource.difference, ranking = controls.nominalSource.difference;
      if (ticks(all.low) < ticks(ranking.low) + ticks(nominalVsLegacy.low)
        || ticks(all.high) > ticks(ranking.high) + ticks(nominalVsLegacy.high))
        throw Error('inconsistent-source-path-bounds');
      // A recommendation can change on a skip ticket with no effect on
      // either history. Fork only at the first physical read difference.
      function firstChange(trace, restoreMode) {
        const first = trace.findIndex(row => row.query !== 'same');
        if (first < 0) return null;
        const paths = replay(days, actual, { sourceMode, restoreSource: first, restoreMode });
        const result = summarize(paths, realized, first);
        const prefix = trace[first];
        if (prefix.query !== 'changed' || prefix.low !== result.atStart.low || prefix.high !== result.atStart.high
          || paths.some(path => path.steps[first].executed === days[first].executed))
          throw Error('invalid-first-source-change');
        return { taskId: days[first].taskId, actualQuery: days[first].executed,
          originalQuery: paths[0].steps[first].executed, ...result };
      }
      const firstSourceChange = firstChange(sourceTraces.legacySource);
      Object.assign(trackingReport, { sourceTraces, nominalVsLegacy, firstSourceChange });
      if (monitored) {
        const skipVsPaired = compareSkipPlans(sourcePaths.skipOnly, sourcePaths.pairedOriginal);
        const combined = controls.pairedOriginal.difference, learned = controls.skipOnly.difference;
        if (ticks(combined.low) < ticks(learned.low) + ticks(skipVsPaired.low)
          || ticks(combined.high) > ticks(learned.high) + ticks(skipVsPaired.high))
          throw Error('inconsistent-hull-path-bounds');
        Object.assign(trackingReport, { skipVsPaired,
          firstChallengeChange: firstChange(sourceTraces.skipOnly, 'skipOnly') });
      }
    }
  }

  const purchase = days.findIndex(d => d.executed !== 'none');
  const disclosure = days.findIndex(d => d.arm === 'immediate' || d.arm === 'delayed');
  function fork(index, change) {
    if (index < 0) return null;
    const paths = replay(days, actual, { index, sourceMode, ...change });
    const result = summarize(paths, realized, index);
    if (!change.skip && (result.atStart.low !== 0 || result.atStart.high !== 0
      || days[index].slots === 1 && (result.difference.low !== 0 || result.difference.high !== 0)))
      throw Error('invalid-disclosure-effect');
    return { taskId: days[index].taskId, actualArm: days[index].arm,
      change: change.skip ? 'skip-purchase' : change.arm, ...result };
  }
  return { version: monitored ? 'history-paths.v4' : paired ? 'history-paths.v3' : dynamic ? 'history-paths.v2' : 'history-paths.v1', releasePolicy: version,
    tasks: horizon, allowance: limit, actual: realizedPolicy, ...trackingReport,
    controls, comparison, firstPurchase: fork(purchase, { skip: true }),
    firstPaidLottery: fork(disclosure, { arm: days[disclosure]?.arm === 'immediate' ? 'delayed' : 'immediate' }),
    direction: 'actual minus alternative in work-credits. At a fork the comparison starts at the named task.'
      + (dynamic ? ' planningOnly compares clockReplan minus clockOnly, both unexecuted.' : '')
      + (paired ? ' nominalVsLegacy compares nominalSource minus legacySource, both unexecuted.' : '')
      + (monitored ? ' skipVsPaired compares skipOnly minus pairedOriginal on shared completions. firstChallengeChange removes the transition stress for one decision only.' : ''),
    assumptions: 'Fixed calendar, version, draws, same-action delivery and non-read charges. Other deliveries bounded by terminal changes. Unknown early signals may take either value.',
    interpretation: 'Conditional path bounds only. No leaf probabilities, population inference or measured alternative CPU costs.',
    promotionAuthorized: false };
}
