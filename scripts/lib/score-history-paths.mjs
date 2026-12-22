// Offline, following acceptance of the single-calendar archive. The only
// dated inputs are authenticated receipts, terminal changes and bound tickets.
// Never load a catalog or a second trajectory to fill an unobserved signal.
import { isDeepStrictEqual as equal } from 'node:util';
import { buildPersistence, checkPersistence, stepPersistence } from './score-channel-persistence.mjs';
import { historyRule, historyChoices } from './score-history-intervention.mjs';
import { rankHistoryReview } from './score-history-review.mjs';
import { compareHistoryPolicies, priorPolicyNames } from './score-history-policies.mjs';
import { empty, extend } from './score-terminal-prefix.mjs';

const limit = 10, horizon = 21;
const files = ['root', 'secondary'];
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
    const rule = intervention.blind ? noRead(intervention.fixed ?? files[Number(prefix.cells[1] > prefix.cells[2])])
      : historyRule({ prefix, slots, remaining: horizon - i, memory: visible,
        version: day.version, delay: 500, ticket: day.ticket });
    const atFork = intervention.index === i;
    const factual = intervention.actual || i <= (intervention.index ?? -1);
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

export function scoreHistoryPaths({ events, tickets, labels, reward, weights, frozen, shuffled,
  selectedPolicy = 'transfer', selectionOnly = false }) {
  if (!priorPolicyNames.includes(selectedPolicy)) throw Error('invalid-history-selected-policy');
  if (!weights || !frozen || !shuffled) throw Error('missing-history-control-prior');
  const { days, reads, realized, version } = facts(events, tickets, labels, reward);
  // Two priors can produce the same actions. Check the installed weights
  // even on those paths, keeping transfer bound to the unmodified history.
  const priors = { transfer: weights, reset: [.25, .25, .25, .25], frozen, shuffled };
  if (events.slice(10).some(e => !equal(e.originalReceipt.context.adaptiveWindow.windowTransfer?.weights,
    priors[selectedPolicy]))) throw Error('history-factual-prior-mismatch');
  const prefixes = Object.fromEntries(priorPolicyNames.map(name => [name, terminalPrefixes(labels, priors[name])]));
  const actual = prefixes[selectedPolicy];
  const check = replay(days, actual, { actual: true });
  if (check.length !== 1 || check[0].low !== 0 || check[0].high !== 0 || check[0].reads !== reads)
    throw Error('history-factual-replay-failed');

  const controls = {}, policies = {};
  for (const name of priorPolicyNames)
    policies[name] = name === selectedPolicy ? check : replay(days, prefixes[name], {});
  // These two controls have the same permission and cap but buy nothing.
  // The first updates from terminal evidence. The second freezes the
  // training-majority preference (ties go to root), preserving exploration.
  const train = labels.slice(0, 10);
  const fixed = files[Number(train.filter(y => y === 1).length > train.filter(y => y === 2).length)];
  // Neither policy purchases the prior review. Keep their inputs independent
  // of its answer even when the installed policy changed.
  policies.noRead = replay(days, prefixes.transfer, { blind: true });
  policies.static = replay(days, prefixes.transfer, { blind: true, fixed });
  const comparison = compareHistoryPolicies(policies, selectedPolicy);
  const realizedPolicy = { policy: selectedPolicy, net: reward, reads, goals: days.reduce((n, day) => n + day.goal, 0) };
  if (selectionOnly) return { actual: realizedPolicy, comparison };
  for (const [name, paths] of Object.entries(policies))
    if (name !== selectedPolicy) controls[name] = summarize(paths, realized);
  for (const [name, control] of Object.entries(controls)) {
    if (credits(comparison.maximum[name][selectedPolicy]) !== control.difference.high
      || -credits(comparison.maximum[selectedPolicy][name]) !== control.difference.low)
      throw Error('inconsistent-history-policy-bounds');
  }

  const purchase = days.findIndex(d => d.executed !== 'none');
  const disclosure = days.findIndex(d => d.arm === 'immediate' || d.arm === 'delayed');
  function fork(index, change) {
    if (index < 0) return null;
    const paths = replay(days, actual, { index, ...change });
    const result = summarize(paths, realized, index);
    if (!change.skip && (result.atStart.low !== 0 || result.atStart.high !== 0
      || days[index].slots === 1 && (result.difference.low !== 0 || result.difference.high !== 0)))
      throw Error('invalid-disclosure-effect');
    return { taskId: days[index].taskId, actualArm: days[index].arm,
      change: change.skip ? 'skip-purchase' : change.arm, ...result };
  }
  return { version: 'history-paths.v1', releasePolicy: version, tasks: horizon, allowance: limit,
    actual: realizedPolicy,
    controls, comparison, firstPurchase: fork(purchase, { skip: true }),
    firstPaidLottery: fork(disclosure, { arm: days[disclosure]?.arm === 'immediate' ? 'delayed' : 'immediate' }),
    direction: 'actual minus alternative in work-credits. At a fork the comparison starts at the named task.',
    assumptions: 'Fixed calendar, version, draws, same-action delivery and non-read charges. Other deliveries bounded by terminal changes. Unknown early signals may take either value.',
    interpretation: 'Conditional path bounds only. No leaf probabilities, population inference or measured alternative CPU costs.',
    promotionAuthorized: false };
}
