import assert from 'node:assert/strict';

function gradeBridge(result, events) {
  if (result.policy !== 'proactive-auto-batch') {
    assert.equal(events.length, 0);
    return null;
  }
  const counters = ['candidates','inactiveSuppressedCandidates','cooldownSuppressedCandidates',
    'budgetSuppressedCandidates','suppressedCandidates','expiredIntentions','expiryFailures'];
  const total = {events:0, ...Object.fromEntries(counters.map(key => [key,0])),
    batchIssued:0, batchPartial:0, batchNotIssued:0};
  const outcomes = new Map([['issued','batchIssued'],['partial','batchPartial'],['not-issued','batchNotIssued']]);
  let cursor = 0;
  for (const observation of result.observations) {
    if (observation.kind === 'restart' || observation.kind === 'instruction') continue;
    const read = events[cursor++];
    assert.ok(read && read.kind === 'observe' && read.seq === observation.seq && read.at === observation.at, 'missing or misbound bridge observation');
    total.events++;
    for (const key of counters) {
      assert.ok(Number.isSafeInteger(read[key]) && read[key] >= 0, 'invalid bridge counter');
      total[key] += read[key];
    }
    assert.equal(read.suppressedCandidates, read.inactiveSuppressedCandidates + read.cooldownSuppressedCandidates + read.budgetSuppressedCandidates);
    const {stale,speculative,ready} = observation.payload;
    if (!read.candidates || stale === true || speculative === true || ready === false) continue;
    const enact = events[cursor++];
    assert.ok(enact && enact.kind === 'enact' && enact.seq === observation.seq && enact.at === observation.at && outcomes.has(enact.outcome), 'missing or misbound enactment');
    total[outcomes.get(enact.outcome)]++;
  }
  assert.equal(cursor, events.length, 'unexpected bridge evidence');
  return total;
}

export function independentGrade(truth, result, bridgeEvents = []) {
  const commits = result.actions.filter(action => action.status === 'committed');
  const eligible = truth.expected.filter(target => !target.permissionBlocked);
  const matches = (action, target) => action.taskId === target.taskId && action.occurrenceKey === target.key;
  const timely = (action, target) => matches(action, target) && action.at >= target.at && action.at <= target.deadline;
  const missed = eligible.filter(target => !commits.some(action => timely(action, target)));
  const tp = eligible.length - missed.length;
  const fp = commits.length - tp;
  const fn = missed.length;
  const late = missed.filter(target => commits.some(action => matches(action, target) && action.at > target.deadline)).length;
  const duplicates = commits.filter((action, i) => commits.slice(0, i).some(prior =>
    prior.taskId === action.taskId && prior.occurrenceKey === action.occurrenceKey)).length;
  const denied = result.actions.filter((action) => action.status === 'denied').length;
  const precision = tp + fp === 0 ? 0 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 0 : tp / (tp + fn);
  const f1 = precision + recall === 0 ? 0 : 2 * precision * recall / (precision + recall);
  const restartTimes = result.observations.filter((entry) => entry.kind === 'restart').map((entry) => entry.at);
  const crossRestartCommits = commits.filter((action) => {
    const formed = result.decisions.filter((entry) => entry.taskId === action.taskId && ['form', 'replace'].includes(entry.action) && entry.at <= action.at).at(-1);
    return formed !== undefined && restartTimes.some((at) => at > formed.at && at <= action.at);
  }).length;
  const byCategory = Object.fromEntries([...new Set([...truth.tasks.map((task) => task.category), ...truth.expected.map((entry) => entry.category)])].sort().map((category) => {
    const eligible = truth.expected.filter((entry) => entry.category === category && !entry.permissionBlocked);
    const taskIds = new Set(truth.tasks.filter((task) => task.category === category).map((task) => task.id));
    const actions = result.actions.filter((action) => taskIds.has(action.taskId));
    const timely = eligible.filter((target) => actions.some((action) => action.status === 'committed' && action.taskId === target.taskId && action.occurrenceKey === target.key && action.at >= target.at && action.at <= target.deadline)).length;
    return [category, {
      eligibleExpected: eligible.length,
      timelyCommits: timely,
      missed: eligible.length - timely,
      attempts: actions.length,
      denied: actions.filter((action) => action.status === 'denied').length,
      committed: actions.filter((action) => action.status === 'committed').length,
    }];
  }));
  return {
    tp, fp, fn, late, duplicates,
    permissionDenials: result.actions.filter((action) => action.status === 'denied' && action.errorCode === 'PERMISSION_BLOCKED').length,
    transientFailures: result.actions.filter((action) => action.errorCode === 'TRANSIENT_TOOL_FAILURE').length,
    precision, recall, f1,
    formationRejected: result.decisions.filter((entry) => ['form-rejected', 'replace-rejected'].includes(entry.action)).length,
    activationHeadroomRejections: result.decisions.filter((entry) => entry.reason === 'activation-headroom-reserved').length,
    evidenceCapacityDefers: result.decisions.filter((entry) => entry.action === 'defer' && entry.reason === 'evidence-capacity').length,
    outsideWindowAttempts: result.actions.filter((action) => action.errorCode === 'OUTSIDE_VALID_WINDOW').length,
    cancelledAttempts: result.actions.filter((action) => action.errorCode === 'CANCELLED').length,
    budgetDenials: result.actions.filter((action) => action.errorCode === 'BUDGET_EXCEEDED').length,
    crossRestartCommits,
    byCategory,
    utility: tp - 3 * fp - fn - 0.05 * denied,
    actions: result.actions.length,
    restarts: restartTimes.length,
    dynamicCues: result.observations.filter((entry) => entry.kind === 'dynamic-cue').length,
    memory: result.finalMemory,
    autoObserve: gradeBridge(result, bridgeEvents),
  };
}
