// Input: two complete, independently scored branches of the same archive.
// Select the first disagreement in eligibility using only v2's frozen priors.
// In particular, never search forward for a veto at which v1 actually paid.
import { isDeepStrictEqual as equal } from 'node:util';
import { createHash } from 'node:crypto';
import { pricedReleaseRule, releaseRule, validReleaseAssignment } from './score-age-guard.mjs';

export const firstVetoRule = 'first-veto.v1';
export const routeRule = 'veto-route.v1';

function before(a, b) {
  return [a.wall, b.wall].every(x => Number.isFinite(x) && x >= 0) && a.wall < b.wall
    && ['user', 'system'].every(k => Number.isSafeInteger(a.hostCpu?.[k]) && a.hostCpu[k] >= 0
      && Number.isSafeInteger(b.hostCpu?.[k]) && b.hostCpu[k] >= a.hostCpu[k]);
}

// v5 keeps both complete trajectories, but the lock determines which actor
// is allowed to finish first. Require the primary receipt before the next
// task of the alternative and before any of the other controls open.
function checkRoute({ lock, fork, current, legacy, declarations, pricedEnd, otherOpens },
  { outcome, referenceOpen, referenceEnd }) {
  const record = lock.route;
  const guarded = record?.selected === 'guarded';
  if (record?.version !== routeRule || !['priced', 'guarded'].includes(record.selected)
    || record.state?.cursor !== lock.shadow.index || record.state.totalRuns !== lock.shadow.totalRuns
    || record.state.trainingRuns !== Math.floor(lock.shadow.totalRuns / 2)
    || record.readProbability !== (!fork ? null : guarded ? .75 : 0)
    || !equal(record.routeProbabilities, fork ? { guarded: Number(guarded), priced: Number(!guarded) } : null)
    || !equal(record.assignmentProbabilities, !fork ? null : guarded
      ? { immediate: .5, delayed: .25, skip: .25 } : { immediate: 0, delayed: 0, skip: 1 })
    || !!record.plans !== !!fork
    || guarded !== (record.state.cursor >= record.state.trainingRuns && record.plans?.full?.guarded === true))
    throw Error('invalid primary route');
  if (otherOpens.some(o => !before(referenceEnd, o) || !before(outcome, o)))
    throw Error('primary and reference must precede controls');
  if (guarded) {
    const last = declarations.get(fork.taskId), next = declarations.get(fork.successorId);
    if (!before(last.end, referenceOpen) || !before(referenceEnd, outcome) || !before(outcome, next.start))
      throw Error('guarded path did not settle between priced tasks');
  } else if (!before(pricedEnd, outcome) || !before(lock, outcome) || !before(outcome, referenceOpen))
    throw Error('priced path did not settle before guarded opening');
  const chosen = guarded ? legacy : current;
  const policy = guarded ? releaseRule : pricedReleaseRule;
  const { registryDigest, index, prefixHead } = lock.shadow;
  const decisions = chosen.events.filter(e => e.originalReceipt.context.phase === 'eval').map(e => ({
    taskId: e.taskId, priorId: e.originalReceipt.id, queryId: e.queryReceipt.id, read: e.queryReceipt.chosenModel,
    eventId: e.eventId, outcome: e.outcome, queryOperationId: e.evidence.queryOperationId ?? null,
    queryAttempts: e.evidence.queryAttemptIds ?? [],
    actionId: e.receipt.id, action: e.receipt.chosenModel, operationId: e.operationId, attempts: e.attemptIds,
  }));
  if (decisions.length !== 21 || !equal(outcome, {
    version: routeRule, runId: lock.runId, registryDigest, index, prefixHead,
    selected: record.selected, branch: guarded ? 'full-value-guarded-trial' : 'full-value-priced-trial',
    policy, lockDigest: createHash('sha256').update(JSON.stringify(lock)).digest('hex'),
    head: chosen.head, decisions, hostCpu: outcome.hostCpu, wall: outcome.wall,
  })) throw Error('primary outcome does not match executed trajectory');
}

// Stamps are from one host clock. A mismatched order invalidates the
// archive. A consistent order alone is not external proof of blinding.
export function scoreFirstVeto({ tasks, scopes, current, legacy, report, legacyPairs, panelDigest, runId,
  lock, otherOpens, pricedEnd, declarations, meter, shadowMode = false, route }) {
  const fork = bindReleaseFork(current, legacy, report.opportunities);
  const funnel = { scheduled: 0, exhausted: 0, guardRefused: 0, quoted: 0, positive: 0, vetoes: 0 };
  for (const { originalReceipt } of current.events) {
    const p = originalReceipt.context;
    if (p.phase !== 'eval' || p.remainingTasks <= 1 || p.adaptiveWindow.persistence.windows % 2) continue;
    funnel.scheduled++;
    if (!p.informationAllowance.remaining) funnel.exhausted++;
    else if (!p.adaptiveWindow.guard.buy) funnel.guardRefused++;
    else {
      funnel.quoted++;
      if (p.adaptiveWindow.releaseForecast.allow) funnel.positive++;
      else funnel.vetoes++;
    }
  }
  if (funnel.scheduled !== 10 || funnel.quoted !== report.opportunities.length
    || funnel.vetoes !== report.vetoes || Boolean(fork) !== (funnel.vetoes > 0))
    throw Error('incomplete first-veto opportunity counts');
  const run = { version: firstVetoRule, runId, panelDigest, behavior: releaseRule, selector: pricedReleaseRule,
    head: legacy.head, selectorHead: current.head, funnel };
  if (!lock || !otherOpens.length || otherOpens.some(open => !before(pricedEnd, open) || !before(lock, open)))
    throw Error('earlier exposure to assignment tape');
  if (route) checkRoute({ lock, fork, current, legacy, declarations, pricedEnd, otherOpens }, route);
  const stamp = { version: firstVetoRule, runId, hostCpu: lock.hostCpu, wall: lock.wall,
    ...(route ? { route: lock.route } : {}),
    ...(shadowMode ? { shadow: lock.shadow } : {}) };
  if (!fork) {
    if (!equal(lock, { ...stamp, target: null }) || !before(pricedEnd, lock))
      throw Error('missing end-of-calendar no-veto record');
    return { ...run, pair: null };
  }
  const { taskId, successorId, evalIndex, arm, propensity, source } = fork;
  const { declaration, planEnd } = declarations.get(taskId);
  const prior = declaration.prior, forecast = prior.context.adaptiveWindow.releaseForecast;
  const target = { taskId, evalIndex, priorId: prior.id, source, paidNet: forecast.paidNet };
  if (declaration.needed || !equal(lock, { ...stamp, target }) || !before(declaration, lock) || !before(lock, planEnd))
    throw Error('first-veto lock outside prior publication');
  const pair = legacyPairs.find(row => row.taskId === taskId);
  const start = report.opportunities.find(row => row.taskId === taskId);
  if (!pair || pair.successorId !== successorId || pair.source !== source || pair.arm !== arm
    || pair.propensity !== propensity || report.rows[evalIndex]?.taskId !== taskId || start.randomized)
    throw Error('unbound first-veto sample');
  const old = report.rows.slice(evalIndex).map(row => row.old), tail = old.slice(2);
  const dates = tasks.filter(row => row.task.phase === 'eval').slice(evalIndex + 2);
  if (old[0].net !== pair.firstNet || old[1].net !== pair.successorNet || dates.length !== tail.length
    || dates.some((row, i) => row.task.id !== tail[i].taskId || row.task.dispatchDelayMs !== 500))
    throw Error('incomplete first-veto continuation');
  const changeDates = dates.filter(({ baseline, files }) => scopes.some(s => files[s] !== baseline[s])).length;
  const tailNet = tail.reduce((s, day) => s + day.net, 0);
  const tailReads = tail.filter(day => day.read !== 'none').length;
  const tailGoals = tail.reduce((s, day) => s + day.goal, 0);
  // The behavioral valuation replaces simulated waiting, but never
  // subtracts a hypothetical learner's unmeasured overhead.
  const cost = meter.slice(evalIndex);
  if (cost.length !== old.length) throw Error('missing v1 resource readings');
  const cpuMs = cost.reduce((s, r) => s + r.cpuMs, 0);
  const wallMs = cost.reduce((s, r) => s + r.wallMs, 0);
  const measured = old.reduce((s, r) => s + r.net, 0) + .15 * old.length - .001 * cpuMs - .0001 * wallMs;
  const { immediate, delayed, skip } = forecast;
  // Grade the v2 prior for the intervention that v1 actually randomized.
  // This is conditional forecast validation, not a v2 behavior propensity.
  const predicted = forecast[arm];
  const stage = name => ({
    brier: (predicted[name].goal - pair[name + 'Goal']) ** 2,
    readBrier: (predicted[name].read - Number(pair[name + 'Query'] !== 'none')) ** 2,
    error: predicted[name].net - pair[name + 'Net'],
    predictedNet: predicted[name].net, realizedNet: pair[name + 'Net'],
  });
  const calibration = { taskId, successorId, priorId: prior.id, arm, randomized: true, propensity,
    first: stage('first'), successor: stage('successor'), error: predicted.net - (pair.firstNet + pair.successorNet) };
  const policyInput = { source, slots: prior.context.informationAllowance.remaining,
    remaining: prior.context.remainingTasks, preferred: prior.context.actionDistribution.preferred,
    forecasts: { immediate: immediate.net, delayed: delayed.net, skip: skip.net } };
  return { ...run, pair: { ...pair, evalIndex, priorId: prior.id, support: start.paths,
    policyInput, calibration, cpuMs, wallMs, measured, decisionId: legacy.events[tasks.length - prior.context.remainingTasks].queryReceipt.id,
    slots: prior.context.informationAllowance.remaining, paidNet: forecast.paidNet,
    learningNet: forecast.learningNet, tailDates: tail.length, changeDates, tailNet, tailReads, tailGoals } };
}

function firstVeto(events, opportunities) {
  let seen = 0, evalIndex = -1;
  for (const [index, event] of events.entries()) {
    const p = event.originalReceipt.context;
    if (p.phase === 'train' && evalIndex < 0) continue;
    if (p.phase !== 'eval' || p.signalTrial !== pricedReleaseRule || p.remainingTasks !== events.length - index)
      throw Error('invalid priced calendar');
    evalIndex++;
    const window = p.adaptiveWindow, forecast = window.releaseForecast;
    const eligible = evalIndex % 2 === 0 && p.remainingTasks > 1 && p.informationAllowance.remaining > 0
      && window.guard.buy;
    if (!eligible) {
      if (forecast !== undefined) throw Error('unexpected priced opportunity');
      continue;
    }
    const row = opportunities[seen++];
    if (!forecast || !row || row.taskId !== event.taskId || row.successorId !== events[index + 1].taskId
      || row.randomized !== forecast.allow || row.paidNet !== forecast.paidNet || row.learningNet !== forecast.learningNet
      || !Number.isFinite(forecast.paidNet) || forecast.allow !== (Math.round(forecast.paidNet * 1e9) > 0))
      throw Error('misordered or missing priced opportunity');
    if (!row.randomized) return { index, evalIndex, row, forecast };
  }
  if (seen !== opportunities.length || evalIndex < 0) throw Error('unbound priced calendar');
  return null;
}

// The per-branch scorer already binds IDs, digests and version tags to
// their own history. Compare actual distributions, counts, survival rates,
// forecasts and complete response tables across those distinct identities.
function decision({ id, policyVersion, context, ...receipt }) {
  const { signalTrial, priorDecisionId, informationDecisionId, adaptiveWindow, windowForecast, response, ...common } = context;
  if (adaptiveWindow) {
    const { prefixDigest, releaseVersion, releaseForecast, channel, ...state } = adaptiveWindow;
    const { sourceDigest, ...measurements } = channel;
    common.adaptiveWindow = { ...state, channel: measurements };
  }
  if (windowForecast) {
    const { windowIds, ...joint } = windowForecast.joint;
    common.windowForecast = { ...windowForecast, joint };
  }
  if (response) {
    const { priorId, ...change } = response;
    common.response = change;
  }
  return { ...receipt, context: common };
}

function query({ id, policyVersion, context, ...receipt }) {
  const { parentDecisionId, assumption, windowPlan, ...common } = context;
  if (windowPlan) {
    const { contextDigest, release, ...plan } = windowPlan;
    if (release) {
      const { version, ...assignment } = release;
      plan.release = assignment;
    }
    common.windowPlan = plan;
  }
  return { ...receipt, context: common };
}

function measurement(event) {
  const observation = event.evidence.raw.query?.observation;
  if (!observation) return null;
  const { decisionId, operationId, ...reading } = observation;
  return reading;
}

function calendar(event) {
  const { taskId, tenantId, sequence, evidence: { raw }, receipt, originalReceipt } = event;
  // Terminal bytes and their time are fixed by the host. Execution manifests,
  // success indicators and costs remain separate outcomes on the two paths.
  return { taskId, tenantId, sequence, task: raw.task, baseline: raw.baseline,
    at: raw.observation.at, files: raw.observation.files, scopes: originalReceipt.candidates,
    priorDraw: originalReceipt.context.actionRandomization, actionDraw: receipt.context.actionRandomization };
}

function commonDay(a, b, skipAtVeto = false) {
  if (!equal(decision(a.originalReceipt), decision(b.originalReceipt))
    || !equal(decision(a.receipt), decision(b.receipt)) || !equal(measurement(a), measurement(b))
    || !skipAtVeto && !equal(query(a.queryReceipt), query(b.queryReceipt)))
    throw Error('unequal shared release history');
}

function matchesAction(event, path) {
  return event.queryReceipt.chosenModel === path.read && event.receipt.chosenModel === path.action
    && event.receipt.context.actionDistribution.preferred === path.preferred;
}

function bindPair(first, next, arm, forecast, path, evalIndex) {
  const { baseline, observation, query } = first.evidence.raw;
  const scopes = first.originalReceipt.candidates;
  const cell = 2 * Number(baseline[scopes[0]] !== observation.files[scopes[0]])
    + Number(baseline[scopes[1]] !== observation.files[scopes[1]]);
  const skip = arm === 'skip', read = query?.observation;
  if (skip ? read !== undefined : read?.scope !== forecast.source || typeof read.qualifies !== 'boolean')
    throw Error('wrong first-veto measurement');
  const bit = skip ? 0 : Number(read.qualifies);
  const rule = forecast.branches[2 * cell + bit][arm];
  const q = next.queryReceipt, plan = q.context.windowPlan;
  const choice = rule.query < 0 ? 'none' : 'inspect:' + scopes[rule.query];
  const blind = scopes.indexOf(next.originalReceipt.context.actionDistribution.preferred);
  const actions = choice === 'none' ? [blind, blind]
    : plan.options[rule.query].responses.map(r => scopes.indexOf(r.action));
  if (skip && !equal(rule, forecast.branches[2 * cell + 1].skip)
    || !validReleaseAssignment(next, evalIndex + 1, choice) || !equal(actions, rule.actions)
    || !matchesAction(first, path.first) || !matchesAction(next, path.successor))
    throw Error('first-veto execution differs from frozen response rule');
}

export function bindReleaseFork(current, legacy, opportunities) {
  const fork = firstVeto(current.events, opportunities);
  if (current.tenantId !== legacy.tenantId || current.events.length !== legacy.events.length)
    throw Error('different release archives');
  for (const [i, a] of current.events.entries()) {
    const b = legacy.events[i];
    if (!equal(calendar(a), calendar(b)) || a.originalReceipt.context.phase === 'eval'
      && b.originalReceipt.context.signalTrial !== releaseRule) throw Error('different release schedules');
    if (!fork || i < fork.index) commonDay(a, b);
  }
  if (!fork) return null;
  const { index, evalIndex, row, forecast } = fork;
  const a = current.events[index], b = legacy.events[index], source = forecast.source;
  const plan = a.queryReceipt.context.windowPlan, old = b.queryReceipt.context.windowPlan;
  const p = a.originalReceipt.context;
  if (!equal(decision(a.originalReceipt), decision(b.originalReceipt))
    || a.originalReceipt.candidates[p.adaptiveWindow.guard.probe] !== source
    || plan.probe !== source || old.probe !== source || !equal(plan.options, old.options)
    || plan.reason !== 'release-value' || old.reason !== 'buy'
    || !validReleaseAssignment(a, evalIndex, 'none')
    || !validReleaseAssignment(b, evalIndex, 'inspect:' + source)
    || !old.release || old.release.arm !== row.oldAssignment)
    throw Error('unmatched first-veto eligibility or assignment');
  const { arm, propensity } = old.release;
  bindPair(a, current.events[index + 1], 'skip', forecast, row.paths.skip, evalIndex);
  bindPair(b, legacy.events[index + 1], arm, forecast, row.paths[arm], evalIndex);
  if (arm === 'skip') {
    // The two first query laws differ even when both runs skip. The next
    // query, including its remaining allowance, must be identical.
    commonDay(a, b, true);
    commonDay(current.events[index + 1], legacy.events[index + 1]);
  }
  return { taskId: row.taskId, successorId: row.successorId, evalIndex, arm, propensity, source };
}
