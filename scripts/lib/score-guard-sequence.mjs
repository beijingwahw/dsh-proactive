// Replay a guarded or randomized allocation run. A prefix export may stop
// before the declared horizon, so never infer its horizon from export size.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { inspectTrajectoryOutcome } from '../file-trajectory-evidence.mjs';
import { valueAfterRead } from './score-adaptive-continuation.mjs';
import { validTrialAssignment } from './score-adaptive-support.mjs';
import { buildPersistence, checkPersistence, projectPersistence, stepPersistence } from './score-channel-persistence.mjs';
import { directedRule, directedDesign, matchesDirected } from './score-directed-query.mjs';
import { downstreamRule, downstreamDesign, matchesDownstream } from './score-downstream-query.mjs';
import { persistenceRule, signalRule, quoteSignalRead, validSignalResponses } from './score-file-signal.mjs';
import { guardDecision, guardRule, matchesGuard } from './score-guard-decision.mjs';
import { ageRule, reconstructAgeGuard, matchesAgeGuard, sameScheduledBucket, pricedReleaseRule,
  isReleaseRule, validReleaseAssignment } from './score-age-guard.mjs';
import { reconstructReleaseForecast, matchesReleaseForecast } from './score-release-forecast.mjs';
import { pairedDecision, matchesPairedSource } from './score-paired-source.mjs';
import { hullForecast, challengeDecision, matchesHull } from './score-hull-monitor.mjs';
import { policyTags } from './score-policy-tags.mjs';
import { extend, hazards, matchesTracking, windowPrefix } from './score-terminal-prefix.mjs';

const grid = 2n ** 48n;
const shift = Number(19n * grid / 20n - grid / 20n) / Number(grid);
const trialRule = 'paired-query.v1';
const allocations = [directedRule, downstreamRule];
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const near = (x, y) => Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= 1e-12;
const vector = (x, y) => Array.isArray(x) && x.length === y.length && y.every((v, i) => near(x[i], v));

export function guardedEvent(event) {
  return [event.originalReceipt, event.receipt, event.queryReceipt].some(d => d && (
    policyTags(d, event.receipt.context).some(t => t === guardRule || t === ageRule) || d.context.adaptiveWindow?.guard !== undefined
    || d.context.adaptiveWindow?.pairedSource !== undefined || d.context.adaptiveWindow?.hull !== undefined
    || d.context.windowPlan?.nominalQuery !== undefined));
}

export function directedEvent(event) {
  return [event.originalReceipt, event.receipt, event.queryReceipt].some(d => d && (
    policyTags(d, event.receipt.context).some(tag => allocations.includes(tag)) || d.context.signalAllocation !== undefined
    || d.context.adaptiveWindow?.downstream !== undefined
    || d.context.adaptiveWindow?.directedAdvantages !== undefined || d.context.windowPlan?.directed !== undefined));
}

function validVersion(prior, query, train, limit, allocation, guardVersion, release, transfer) {
  const p = prior.context, tags = policyTags(prior);
  const queryBase = 'file-byte-change-information.v1/' + p.informationPolicy + '/joint-pair.v1/' + signalRule + '/';
  const suffix = ['query-budget.' + limit, ...(p.informationEntropy ? ['entropy.' + p.informationEntropy.sourceId] : []),
    'epsilon-uniform-48.v1',
    ...(p.actionEntropy ? ['action-entropy.' + p.actionEntropy.sourceId] : [])];
  if (tags.includes('common-training.v1') !== train || (train || !allocation) && tags.includes(trialRule)
    || tags.some(t => isReleaseRule(t) && (train || t !== release))
    || tags.some(tag => allocations.includes(tag) && tag !== allocation
      || [ageRule, guardRule].includes(tag) && (train || tag !== guardVersion))) return false;
  if (train) {
    if (p.informationPolicy !== 'none' || tags.includes(persistenceRule) || tags.includes(guardRule)
      || p.policyDefinitionHash !== undefined || query.policyVersion !== queryBase + suffix.join('/')) return false;
  } else if (!['value', 'none'].includes(p.informationPolicy)
    || query.policyVersion !== queryBase + prior.policyVersion) return false;
  // A registered revision replaces the generated policy name. Its 'none'
  // setting pauses purchasing but leaves the evidence clock running.
  if (p.policyDefinitionHash !== undefined) {
    if (transfer && transfer.version !== 'window-transfer.v1') return false;
    if (typeof p.policyDefinitionHash !== 'string' || !/^[0-9a-f]{64}$/.test(p.policyDefinitionHash)) return false;
    if (!prior.policyVersion.startsWith('file-change.v1/full/' + signalRule + '/')) return true;
  }
  const program = allocation ? [persistenceRule, trialRule, allocation]
    : [persistenceRule, guardVersion, ...(release ? [release] : [])];
  const name = ['file-change.v1', 'full', signalRule, ...(train ? [] : program),
    'joint-pair.v1', 'task-window.v1', ...suffix, ...(train ? ['common-training.v1'] : transfer ? [transfer.version] : [])];
  return (train || p.informationPolicy === 'value') && prior.policyVersion === name.join('/');
}

function checkPlan(event, state) {
  const { originalReceipt: prior, receipt: action, queryReceipt: query } = event;
  const { prefix, memory, remaining, slots, scopes, history, counts, measurements, allocation } = state;
  const directed = allocation !== undefined;
  const p = prior.context, q = query.context, w = p.adaptiveWindow, plan = q.windowPlan;
  const preferred = scopes[Number(prefix.cells[1] > prefix.cells[2])];
  if (w?.version !== signalRule || w.mode !== 'full' || w.signalLearning !== 'active'
    || w.dispatchDelayMs !== p.dispatchDelayMs || !equal(w, action.context.adaptiveWindow)
    || ![p, action.context].every(c => c.acquisitionRule === signalRule && c.predictionComposition === signalRule
      && c.remainingTasks === remaining) || w.remainingTasks !== remaining || w.remainingReads !== slots
    || w.horizon !== Math.min(2, remaining) || w.tailTasks !== remaining - w.horizon
    || w.windows !== history.length || w.prefixDigest !== digest([scopes, history])
    || !vector(w.cells, prefix.cells) || w.preferred !== preferred || p.actionDistribution.preferred !== preferred
    || !equal(w.predictions, prior.predictions) || !equal(p.rawPredictions, prior.predictions)
    || !checkPersistence(memory, w.persistence)
    || !equal(w.channel, { counts, pairs: measurements.length, sourceDigest: digest([scopes, measurements]) }))
    return 'invalid-guard-history';
  const weights = prefix.evidence.at(-1), total = weights.reduce((a, b) => a + b, 0);
  if (w.rates?.length !== hazards.length || hazards.some((risk, i) =>
    w.rates[i].risk !== risk || !near(w.rates[i].mass, weights[i] / total))
    || w.survival?.length !== 3 || [1, 4, 16].some((tasks, i) => {
      const point = w.survival[i], retained = prefix.retained[i];
      const probability = hazards.reduce((sum, risk, j) => sum + weights[j] / total * (1 - risk) ** tasks, 0);
      return point.tasks !== tasks || !near(point.probability, probability)
        || (retained === null ? point.retained !== null : !near(point.retained, retained));
    })) return 'invalid-guard-survival';
  const [a, b] = scopes;
  const pa = prefix.cells[2] + prefix.cells[3], pb = prefix.cells[1] + prefix.cells[3];
  if (!near(prior.predictions[a], pa) || !near(prior.predictions[b], pb)
    || !near(query.predictions.none, pa * prior.behaviorProbabilities[a] + pb * prior.behaviorProbabilities[b])
    || q.predictedGain?.none !== 0 || plan?.version !== signalRule || plan.horizon !== w.horizon
    || plan.tailTasks !== w.tailTasks || plan.contextDigest !== digest([prior.id, scopes, w])
    || !state.release && plan.release !== undefined
    || !directed && !state.release && (plan.trialIndex !== undefined || plan.recommended !== undefined)) return 'invalid-guard-plan';

  const input = { prefix, extend, hazards, remaining, slots, shift, memory };
  const future = valueAfterRead({ ...input, counts, mode: 'full', signalLearning: 'active' });
  const quote = quoteSignalRead({ scopes, cells: prefix.cells, counts, preferred,
    projection: projectPersistence(memory), future, signalLearning: 'active' });
  const age = state.guardVersion === ageRule;
  const guard = directed ? undefined : age
    ? reconstructAgeGuard(state, p.dispatchDelayMs, p.windowStart, quote) : guardDecision(input);
  if (directed ? w.guard !== undefined : age ? !matchesAgeGuard(w.guard, guard) : !matchesGuard(w.guard, guard))
    return 'invalid-guard-decision';
  const audit = age && guard.reason === 'scheduled-audit' && p.informationPolicy === 'value';
  if (audit ? plan.audit?.lockedTo !== prior.id || plan.audit.immediateNet !== -.4
      || !near(plan.audit.opportunityCost, quote.reserve)
      || action.context.actionLawSource !== (query.chosenModel === 'none' ? undefined : prior.id)
    : plan.audit !== undefined || action.context.actionLawSource !== undefined) return 'invalid-audit-action';
  const fields = ['success', 'immediateNet', 'learning', 'appliedLearning', 'total', 'rateLearning', 'withinRateLearning'];
  if (!near(w.future.keep, future.keep) || !near(w.future.spend, future.spend)
    || !vector(w.future.after, future.after) || !vector(w.future.held, future.held)
    || !near(w.reserve, quote.reserve) || !near(plan.reserve, quote.reserve)
    || !Array.isArray(plan.options) || plan.options.length !== 2 || quote.options.some((model, i) => {
      const saved = plan.options[i], key = 'inspect:' + scopes[i];
      const locked = audit && guard.probe === i;
      return saved.probe !== scopes[i] || !validSignalResponses(scopes, saved.responses, model.responses)
        || fields.some(k => !near(saved[k], model[k])) || !near(query.predictions[key], locked ? query.predictions.none : model.success)
        || !near(q.predictedGain[key], locked ? -.4 : model.immediateNet)
        || guard && !age && slots > 0 && Math.abs(guard.means[i] - model.total) > 4e-9 * remaining;
    })) return 'invalid-guard-quote';
  const priced = state.release === pricedReleaseRule;
  const hull = w.windowTransfer?.version === 'window-transfer.v4' ? hullForecast(prefix) : undefined;
  const paired = !!hull || w.windowTransfer?.version === 'window-transfer.v3';
  const menu = paired ? pairedDecision({ ...input, scopes, delay: p.dispatchDelayMs }, guard, priced).pairedSource : undefined;
  const decision = hull && challengeDecision(hull, menu);
  const probe = decision?.probe ?? menu?.probe ?? guard?.probe ?? quote.best;
  if (!matchesPairedSource(w.pairedSource, menu)
    || priced && w.pairedSource && !equal(w.releaseForecast, w.pairedSource.options[probe].forecast))
    return 'invalid-paired-source';
  if (!matchesHull(w.hull, decision ? { ...hull, decision } : hull, w.pairedSource)) return 'invalid-terminal-hull';
  const enabled = p.informationPolicy === 'value', best = quote.options[probe];
  const forecast = priced && guard.buy && memory.windows % 2 === 0 && remaining > 1 && slots > 0
    ? menu ? menu.options[probe].forecast
      : reconstructReleaseForecast({ ...input, scopes, source: guard.probe, delay: p.dispatchDelayMs })
    : undefined;
  if (w.releaseVersion !== (priced ? pricedReleaseRule : undefined)
    || (forecast ? !matchesReleaseForecast(w.releaseForecast, forecast) : w.releaseForecast !== undefined))
    return 'invalid-pre-draw-release-forecast';
  const veto = forecast?.allow === false || decision?.skip === true;
  const nominal = enabled && slots && quote.recommend >= 0 ? 'inspect:' + scopes[quote.recommend] : 'none';
  const opportunity = directed && memory.windows % 2 === 0 && remaining > 1 && slots > 0;
  // Rebuild successor choices from the settled prefix only. Neither the
  // purchased bit nor tomorrow's receipt enters today's forecast.
  const downstream = allocation === downstreamRule && opportunity
    ? downstreamDesign({ ...input, counts, scopes, quote }) : undefined;
  if (downstream === undefined ? w.downstream !== undefined : !matchesDownstream(w.downstream, downstream)
    || plan.options.some((option, i) => option.immediateNet !== w.downstream.immediate[i]))
    return 'invalid-downstream-forecast';
  let selected;
  if (directed) {
    // A paused policy still forecasts at an opportunity. Only actual
    // randomized dates carry an assignment receipt and a 48-bit draw.
    if (opportunity) {
      const model = directedDesign({ ...input, recommend: quote.recommend, downstream });
      if (model.version !== allocation || !matchesDirected({ ...model, advantages: w.directedAdvantages }, model)
        || enabled && (!matchesDirected(plan.directed, model)
          || !equal(plan.directed.downstream, w.downstream))) return 'invalid-directed-design';
    }
    if (!validTrialAssignment(event, memory.windows, enabled && opportunity, nominal))
      return 'invalid-directed-assignment';
    selected = query.chosenModel;
  } else {
    selected = enabled && guard.buy && !veto ? 'inspect:' + best.probe : 'none';
    if (state.release) {
      if (!validReleaseAssignment(event, memory.windows, selected)) return 'invalid-signal-release-assignment';
      selected = query.chosenModel;
    }
  }
  const buy = directed ? nominal !== 'none' : guard.buy && !veto;
  const reason = !enabled ? 'disabled' : !slots ? 'exhausted' : buy ? 'buy'
    : decision?.skip ? 'model-risk' : veto ? 'release-value' : guard ? 'guard'
    : best.immediateNet + best.appliedLearning <= 0 ? 'nonpositive' : 'reserve';
  const costs = 2.2 + .0001 * p.dispatchDelayMs;
  const reference = scopes.find(s => action.context.actionRandomization.numerator < p.actionDistribution.thresholds[s]);
  if (!equal(action.context.response, selected === 'none' ? undefined : {
    version: 'same-draw-response.v1', priorId: prior.id, reference, redirected: reference !== action.chosenModel,
    inspected: selected.slice(8),
  })) return 'invalid-guard-response';
  if (scopes.some(s => !near(p.expectedNetValue?.[s], 10.5 * prior.predictions[s] - costs)
    || !near(action.context.expectedNetValue?.[s], 10.5 * action.predictions[s] - costs - (selected === 'none' ? 0 : .4))))
    return 'invalid-guard-net-predictions';
  const applied = audit ? { immediateNet: -.4, learning: 0, total: -.4 - quote.reserve } : best;
  if (plan.nominalQuery !== (directed ? undefined : nominal) || plan.probe !== best.probe || plan.selected !== selected
    || query.chosenModel !== selected || plan.reason !== reason
    || ['immediateNet', 'learning', 'total'].some(k => !near(plan[k], applied[k]))) return 'invalid-guard-choice';
}

function scheduledState(state, calendar, p, hideLatest) {
  const measurements = [], counts = [[[0, 0], [0, 0]], [[0, 0], [0, 0]]];
  const scheduled = state.guardVersion === ageRule;
  const memory = buildPersistence(calendar.map((row, j) => {
    if (!row || hideLatest && j === calendar.length - 1 || row[5] === null
      || scheduled && (row[3] >= p.windowStart || !sameScheduledBucket(row[8], p.dispatchDelayMs))) return null;
    const [, , , , source, truth, signal] = row;
    measurements.push(row.slice(0, 7));
    counts[source][truth][signal]++;
    return { source, truth, signal };
  }));
  return { ...state, measurements, counts, memory,
    scheduled: hideLatest ? state.scheduled.slice(0, -1) : state.scheduled };
}

// Hold the free terminal label, elapsed clock and *spent* quota fixed. No
// successor signal, action draw or outcome enters either response table.
function successorRule(state, p) {
  const { prefix, scopes, memory, remaining, slots, counts } = state;
  const preferred = scopes[Number(prefix.cells[1] > prefix.cells[2])];
  const future = valueAfterRead({ prefix, extend, hazards, remaining, slots, shift,
    memory, counts, mode: 'full', signalLearning: 'active' });
  const quote = quoteSignalRead({ scopes, cells: prefix.cells, counts, preferred, future,
    projection: projectPersistence(memory), signalLearning: 'active' });
  const g = state.guardVersion === ageRule
    ? reconstructAgeGuard(state, p.dispatchDelayMs, p.windowStart, quote)
    : guardDecision({ prefix, extend, hazards, remaining, slots, shift, memory });
  const buy = p.informationPolicy === 'value' && g.buy;
  const option = quote.options[g.probe];
  return { query: buy ? 'inspect:' + option.probe : 'none',
    reason: g.reason ?? (!slots ? 'exhausted' : g.buy ? 'positive-model-floor' : 'nonpositive-model-floor'),
    preferredByBit: buy && g.reason !== 'scheduled-audit' ? option.responses.map(r => r.action) : [preferred, preferred] };
}

function releaseMechanism(start, successor, state, calendar) {
  const p = successor.originalReceipt.context, arm = start.queryReceipt.context.windowPlan.release.arm;
  const ids = { taskId: start.taskId, successorId: successor.taskId, arm };
  if (arm === 'skip') return { ...ids, evaluable: false, reason: 'first-signal-not-acquired' };
  const row = calendar.at(-1);
  if (!row || row[5] === null || state.guardVersion === ageRule && row[3] >= p.windowStart)
    return { ...ids, evaluable: false, reason: 'no-timely-verified-pair' };
  const immediate = successorRule(scheduledState(state, calendar, p, false), p);
  const delayed = successorRule(scheduledState(state, calendar, p, true), p);
  if ((arm === 'immediate' ? immediate : delayed).query !== successor.queryReceipt.chosenModel)
    throw Error('release replay disagrees with actual successor');
  const queryChanged = immediate.query !== delayed.query;
  // Enumerate the same possible bit of each source on both paths. Querying
  // different sources is not evidence by itself that an action would change.
  const actionCanChange = [0, 1, 2, 3].some(cell => {
    const choose = rule => rule.preferredByBit[rule.query === 'inspect:' + state.scopes[0] ? cell >> 1 : cell & 1];
    return choose(immediate) !== choose(delayed);
  });
  return { ...ids, evaluable: true, immediate, delayed, queryChanged, actionCanChange,
    sameDelayBucket: sameScheduledBucket(row[8], p.dispatchDelayMs),
    directFeeDelta: .4 * (Number(immediate.query !== 'none') - Number(delayed.query !== 'none')) };
}

export function checkGuardSequence({ events, operations }, checkDecisions, directed = false, mechanisms, transfer) {
  try {
    const first = events[0].originalReceipt, scopes = first?.candidates;
    const limit = first?.context.informationAllowance?.limit;
    // Training is shared. Bind the program to the first evaluation context
    // even when purchases are paused or the draw budget is already exhausted.
    if (events.length > 128 || scopes?.length !== 2 || !Number.isSafeInteger(limit) || limit < 0 || limit > 128)
      return 'invalid-guard-bounds';
    const allocation = directed ? events.find(e => e.receipt.context.phase === 'eval')
      ?.originalReceipt?.context.signalAllocation : undefined;
    if (directed && !allocations.includes(allocation)) return 'invalid-allocation-version';
    const guardVersion = directed ? undefined : events.find(e => e.receipt.context.phase === 'eval')
      ?.originalReceipt?.context.adaptiveWindow?.guard?.version;
    if (!directed && ![guardRule, ageRule].includes(guardVersion)) return 'invalid-guard-version';
    const version = events.find(e => e.receipt.context.phase === 'eval')?.originalReceipt?.context.signalTrial;
    const release = isReleaseRule(version) ? version : undefined;
    if (transfer !== undefined && (!release || guardVersion !== guardRule || events.length !== 31
      || !['window-transfer.v1', 'window-transfer.v2', 'window-transfer.v3', 'window-transfer.v4'].includes(transfer?.version)
      || !Array.isArray(transfer.weights)))
      return 'unexpected-history-transfer';
    if (release && directed || release === pricedReleaseRule && guardVersion !== guardRule) return 'invalid-release-program';
    const scheduled = [], calendar = [];
    const history = [], measurements = [], counts = [[[0, 0], [0, 0]], [[0, 0], [0, 0]]];
    const revisions = new Map();
    let prefix = windowPrefix(transfer), memory = buildPersistence(), previous, remaining, spent = 0;
    for (const [index, event] of events.entries()) {
      const { originalReceipt: prior, queryReceipt: query, receipt: action, evidence } = event;
      const p = prior?.context, q = query?.context, train = action.context.phase === 'train';
      const trial = (directed || release) && !train;
      if (!p || !q || !equal(prior.candidates, scopes) || !equal(action.candidates, scopes)
        || p.phase !== action.context.phase || p.mode !== 'full' || p.metric !== 'file-change.v1'
        || ![p, action.context].every(c => c.signalTrial === (trial ? (release ?? trialRule) : undefined)
          && c.signalAllocation === (trial ? allocation : undefined) && c.windowPlan === undefined)
        || q.signalAllocation !== undefined || q.signalTrial !== undefined || q.adaptiveWindow !== undefined
        || !trial && q.randomization !== undefined
        || !equal(p.informationEntropy, directed || release ? first.context.informationEntropy : undefined)
        || p.informationAccess !== undefined || p.dispatchPolicy !== undefined || p.resourceBudget.resultQueries
        || q.metric !== p.metric || q.observationTarget !== 'byte-difference-from-frozen-baseline'
        || p.actionSampling !== 'epsilon-uniform-48.v1' || !equal(p.actionEntropy, first.context.actionEntropy)
        || !Number.isSafeInteger(p.dispatchDelayMs) || p.dispatchDelayMs <= 0
        || guardVersion !== ageRule && p.dispatchDelayMs !== first.context.dispatchDelayMs
        || !equal(p.adaptiveWindow?.windowTransfer, train ? undefined : transfer)
        || transfer && transfer.version !== 'window-transfer.v1'
          && (train !== (index < 10) || prior.policyVersion !== action.policyVersion)
        || !matchesTracking(p.adaptiveWindow?.tracking, train ? undefined : prefix.tracking)
        || !validVersion(prior, query, train, limit, allocation, guardVersion, release, transfer))
        return 'invalid-guard-policy';
      if (!train) {
        const known = revisions.get(prior.policyVersion);
        if (known && (known.information !== p.informationPolicy
          || known.hash && known.hash !== p.policyDefinitionHash)) return 'inconsistent-guard-revision';
        revisions.set(prior.policyVersion, { information: p.informationPolicy, hash: p.policyDefinitionHash });
      }
      const error = checkDecisions(event);
      if (error) return error;
      const slots = limit - spent;
      const candidates = train && !slots ? ['none'] : ['none', ...scopes.map(s => 'inspect:' + s)];
      if (slots < 0 || !equal(p.informationAllowance, { version: 'file-information-budget.v1', limit, spent, remaining: slots })
        || !equal(query.candidates, candidates)
        || !trial && candidates.some(k => query.behaviorProbabilities[k] !== Number(k === query.chosenModel)))
        return 'invalid-guard-allowance-or-law';
      if (previous && (previous.at > prior.at || !equal(previous.files, evidence.raw.baseline)))
        return 'guard-history-discontinuity';
      if (train) {
        if (remaining !== undefined || guardedEvent(event) || directedEvent(event) || [p, action.context].some(c =>
          c.adaptiveWindow !== undefined || c.acquisitionRule !== undefined || c.remainingTasks !== undefined)
          || q.windowPlan !== undefined || query.chosenModel !== 'none')
          return 'guard-outside-evaluation';
      } else {
        remaining ??= p.remainingTasks;
        if (!Number.isSafeInteger(remaining) || remaining < 1 || index + remaining > 128)
          return 'invalid-guard-countdown';
        let state = { prefix, memory, remaining, slots, scopes, history, counts, measurements,
          allocation, scheduled, guardVersion, release };
        if (guardVersion === ageRule || release) {
          // The previous assignment was checked against its draw already.
          const previousRelease = release && events[index - 1]?.queryReceipt?.context.windowPlan?.release;
          if (previousRelease && mechanisms)
            mechanisms.push(releaseMechanism(events[index - 1], event, state, calendar));
          state = scheduledState(state, calendar, p, previousRelease?.arm === 'delayed');
        }
        const reason = checkPlan(event, state);
        if (reason) return reason;
        remaining--;
      }

      // The just-settled observation may only affect subsequent decisions.
      const outcome = inspectTrajectoryOutcome(event, operations);
      if (!outcome.ok) return outcome.reason;
      const { observation, baseline, task, query: rawQuery } = evidence.raw;
      const bits = scopes.map(s => Number(observation.files[s] !== baseline[s]));
      const cell = 2 * bits[0] + bits[1];
      history.push([prior.id + '/window', observation.at, cell]);
      prefix = extend(prefix, cell);
      previous = observation;
      spent += evidence.queryAttemptCount ?? 0;
      if (train) continue;
      const read = rawQuery?.observation;
      if (read && (guardVersion === ageRule || release)) {
        const i = scopes.indexOf(read.scope);
        scheduled.push([query.id, action.id, read.at, observation.at, i,
          observation.at <= task.deadlineAt ? bits[i] : null, Number(read.qualifies), task.windowEnd, task.dispatchDelayMs]);
      }
      if (guardVersion === ageRule || release) {
        calendar.push(read ? scheduled.at(-1) : null);
        continue;
      }
      let pair = null;
      if (read && observation.at <= task.deadlineAt) {
        const source = scopes.indexOf(read.scope), truth = bits[source], signal = Number(read.qualifies);
        pair = { source, truth, signal };
        counts[source][truth][signal]++;
        measurements.push([query.id, action.id, read.at, observation.at, source, truth, signal]);
      }
      memory = stepPersistence(memory, pair);
    }
  } catch {
    return 'invalid-guard-sequence';
  }
}
