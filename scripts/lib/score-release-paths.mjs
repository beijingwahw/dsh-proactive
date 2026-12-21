// Only the historical evaluator has both unpurchased early files and the
// future action tape. These are fixed before the assignment, never actor input.
import { inspectTrajectoryOutcome } from '../file-trajectory-evidence.mjs';

const grid = 2n ** 48n;
const arms = ['immediate', 'delayed', 'skip'];
const sum = values => values.reduce((a, b) => a + b, 0);
const near = (x, y) => Math.abs(x - y) < 1e-9;

function actionAt(row, scopes, query, actions) {
  const { baseline, files, earlyFiles, draw, task } = row;
  const bit = query < 0 ? 0 : Number(earlyFiles[scopes[query]] !== baseline[scopes[query]]);
  const preferred = actions[bit];
  if (![0, 1].includes(preferred) || ![-1, 0, 1].includes(query)) throw Error('invalid release rule');
  const threshold = Number((preferred ? 1n : 19n) * grid / 20n);
  const action = scopes[Number(draw.action >= threshold)];
  const read = query < 0 ? 'none' : 'inspect:' + scopes[query];
  const lower = -2.2 - .0001 * task.dispatchDelayMs - .4 * Number(query >= 0);
  return { action, read, preferred: scopes[preferred], lower,
    upper: lower + 10.5 * Number(files[action] !== baseline[action]) };
}

function observedPath(run, i) {
  const event = run.events[i], result = inspectTrajectoryOutcome(event, run.operations);
  if (!result.ok) throw Error('unscorable paired release');
  return { taskId: event.taskId, action: event.receipt.chosenModel, read: event.queryReceipt.chosenModel,
    preferred: event.receipt.context.actionDistribution.preferred, goal: result.goal, net: result.net,
    arm: event.queryReceipt.context.windowPlan.release?.arm ?? null };
}

// Never award the unseen manifest. For the stronger same-execution
// diagnostic only, a common action can cancel its unknown verification.
function difference(left, right, factual, realized) {
  if (left.action === right.action) {
    const value = left.lower - right.lower;
    return { low: value, high: value };
  }
  const l = left.action === factual.action ? left.lower + 10.5 * realized.goal : null;
  const r = right.action === factual.action ? right.lower + 10.5 * realized.goal : null;
  return { low: (l ?? left.lower) - (r ?? right.upper), high: (l ?? left.upper) - (r ?? right.lower) };
}

// Treat the actual arm as observed. Bound the other two without assuming
// that a repeated action would produce the same manifest on another path.
function priceBounds(paths, arm, observed) {
  const paid = field => (2 * value('immediate', field) + value('delayed', field)) / 3;
  function value(name, field) {
    return arm === name ? observed : paths[name].first[field] + paths[name].successor[field];
  }
  return { low: paid('lower') - value('skip', 'upper'), high: paid('upper') - value('skip', 'lower') };
}

export function scoreReleasePaths(tasks, scopes, run, legacy, effect) {
  const rows = [], dates = new Map();
  for (const [index, { task }] of tasks.entries()) {
    if (task.phase !== 'eval') continue;
    const current = observedPath(run, index), old = observedPath(legacy, index);
    if (current.taskId !== task.id || old.taskId !== task.id) throw Error('different release calendars');
    dates.set(task.id, index);
    rows.push({ taskId: task.id, current, old, delta: current.net - old.net });
  }
  const opportunities = [], supports = new Map();
  for (const recorded of effect.calibration.rows) {
    const i = dates.get(recorded.taskId), first = run.events[i], next = run.events[i + 1];
    if (next.taskId !== recorded.successorId) throw Error('missing release successor');
    const p = first.originalReceipt.context, forecast = p.adaptiveWindow.releaseForecast;
    const source = scopes.indexOf(forecast.source);
    const bit = Number(tasks[i].earlyFiles[forecast.source] !== tasks[i].baseline[forecast.source]);
    const branch = forecast.branches[2 * recorded.cell + bit];
    if (recorded.bit !== null && recorded.bit !== bit) throw Error('wrong early revision');
    const blind = scopes.indexOf(p.actionDistribution.preferred);
    const paid = first.queryReceipt.context.windowPlan.options[source].responses.map(r => scopes.indexOf(r.action));
    const paths = Object.fromEntries(arms.map(arm => {
      const start = arm === 'skip' ? actionAt(tasks[i], scopes, -1, [blind, blind]) : actionAt(tasks[i], scopes, source, paid);
      const successor = actionAt(tasks[i + 1], scopes, branch[arm].query, branch[arm].actions);
      return [arm, { first: start, successor }];
    }));
    const factual = paths[recorded.arm];
    const day = rows[rows.length - p.remainingTasks], tomorrow = rows[rows.length - p.remainingTasks + 1];
    if (day.taskId !== recorded.taskId || tomorrow.taskId !== recorded.successorId)
      throw Error('unmatched calendar for release rule');
    for (const [date, rule] of [[day, factual.first], [tomorrow, factual.successor]]) {
      const actual = date.current;
      if (rule.action !== actual.action || rule.preferred !== actual.preferred || rule.read !== actual.read
        || !near(actual.net, rule.lower + 10.5 * actual.goal) || actual.net > rule.upper + 1e-9)
        throw Error('unbound release branch execution');
    }
    const learning = difference(paths.immediate.successor, paths.delayed.successor, factual.successor, tomorrow.current);
    const payment = priceBounds(paths, recorded.arm, day.current.net + tomorrow.current.net);
    if (recorded.randomized) supports.set(recorded.taskId, paths);
    opportunities.push({ taskId: recorded.taskId, successorId: recorded.successorId,
      randomized: recorded.randomized, paidNet: forecast.paidNet, learningNet: forecast.learningNet,
      paths, learning, payment, noRemainingReadAfterPayment: p.informationAllowance.remaining === 1,
      observedVersionDelta: day.delta + tomorrow.delta, oldAssignment: day.old.arm,
      oldNet: day.old.net + tomorrow.old.net, newNet: day.current.net + tomorrow.current.net });
  }
  if (supports.size !== effect.pairs.length) throw Error('missing priced opportunities');
  const vetoes = opportunities.filter(r => !r.randomized);
  const changes = rows.filter(r => r.current.action !== r.old.action || r.current.read !== r.old.read);
  return {
    supports,
    report: { evaluatorOnly: true, unit: 'work-credit', opportunities, rows,
      matchedDates: rows.length, net: sum(rows.map(r => r.delta)), firstDivergence: changes[0]?.taskId ?? null,
      changedReads: rows.filter(r => r.current.read !== r.old.read).length,
      changedActions: rows.filter(r => r.current.action !== r.old.action).length,
      verifiedGoalDelta: sum(rows.map(r => r.current.goal - r.old.goal)),
      vetoes: vetoes.length, vetoDatesWithOldPurchase: vetoes.filter(r => ['immediate', 'delayed'].includes(r.oldAssignment)).length,
      vetoDatesDelta: sum(vetoes.map(r => r.observedVersionDelta)),
      vetoedPaymentLow: sum(vetoes.map(r => r.payment.low)), vetoedPaymentHigh: sum(vetoes.map(r => r.payment.high)),
      vetoesWithPositiveLowerBound: vetoes.filter(r => r.payment.low > 1e-9).length,
      vetoesWithNegativeUpperBound: vetoes.filter(r => r.payment.high < -1e-9).length,
      conditionalLearning: { assumption: 'same action has same execution outcome across local interventions',
        count: opportunities.length, low: sum(opportunities.map(r => r.learning.low)),
        high: sum(opportunities.map(r => r.learning.high)) },
      interpretation: 'descriptive matched paths, later histories and quotas can differ', promotionAuthorized: false },
  };
}
