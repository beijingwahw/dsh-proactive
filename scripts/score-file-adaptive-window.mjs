// Offline audit of the native two-file experiment. No runtime planner, learner
// or live input files are consulted. A valid score describes one recorded run.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { isDeepStrictEqual as equal } from 'node:util';
import { inspectTrajectoryOutcome } from './file-trajectory-evidence.mjs';
import { compareFileTrajectories, scoreFileTrajectory } from './score-file-trajectory.mjs';
import { adaptiveReleasePanel, firstVetoAnalysisDigest } from './lib/adaptive-release-panel.mjs';
import { signalRule, persistenceRule, quoteSignalRead, validSignalResponses } from './lib/score-file-signal.mjs';
import { buildPersistence, checkPersistence, projectPersistence, stepPersistence } from './lib/score-channel-persistence.mjs';
import { scorePersistenceForecasts } from './lib/score-persistence-forecasts.mjs';
import { valueAfterRead } from './lib/score-adaptive-continuation.mjs';
import { auditSignalSupport, auditSignalTrial, validTrialAssignment } from './lib/score-adaptive-support.mjs';
import { signalExcursions } from './lib/score-signal-excursions.mjs';
import { guardDecision, guardRule, matchesGuard } from './lib/score-guard-decision.mjs';
import { ageRule, releaseRule, pricedReleaseRule, isReleaseRule, coldStartReachability } from './lib/score-age-guard.mjs';
import { summarizeReleaseExperiments, summarizeFirstVetoes } from './lib/score-release-inference.mjs';
import { firstVetoRule, routeRule, scoreFirstVeto } from './lib/score-release-fork.mjs';
import { checkShadowLock, shadowRule } from './lib/score-shadow-veto.mjs';
import { singleDecisionsMatch } from './lib/score-single-decisions.mjs';
import { singleLearnerMatches } from './lib/score-single-learner.mjs';
import { singleProspectiveMatches } from './lib/score-single-prospective.mjs';
import { scoreReleasePaths } from './lib/score-release-paths.mjs';
import { empty, extend, hazards } from './lib/score-terminal-prefix.mjs';
import { pairedActionLaw } from './lib/score-paired-action-law.mjs';
import { directedRule } from './lib/score-directed-query.mjs';
import { downstreamRule } from './lib/score-downstream-query.mjs';
import { allocationSummary } from './lib/score-allocation-summary.mjs';
import { policyTags } from './lib/score-policy-tags.mjs';

const rule = 'adaptive-window-budget.v1';
const trialRule = 'paired-query.v1';
const allocationRules = [directedRule, downstreamRule];
const grid = 2n ** 48n;
const shift = Number(19n * grid / 20n - grid / 20n) / Number(grid);
const near = (x, y) => Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= 1e-12;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const policyEffect = () => ({ identifiable: false, reason: 'no-query-overlap-under-deterministic-policy' });
const refusal = (reason, details = {}) => ({
  identifiable: false, reason, realizedNet: null, verifiedGoalCount: null,
  brier: null, priorBrier: null, policyEffect: { identifiable: false, reason }, ...details,
});

const sum = numbers => numbers.reduce((a, b) => a + b, 0);

function checkModel(window, prefix, mode, scopes, fixed, remaining, slots, version, measurements, memory) {
  if (memory ? !checkPersistence(memory, window.persistence) : window.persistence !== undefined) return false;
  const weights = prefix.evidence.at(-1), posterior = weights.map(x => x / sum(weights));
  const best = cells => fixed ?? Number(cells[1] > cells[2]);
  if (window.version !== version || window.mode !== mode || window.remainingReads !== slots
    || window.remainingTasks !== remaining || window.horizon !== Math.min(version === signalRule ? 2 : 4, remaining)
    || window.tailTasks !== remaining - window.horizon
    || window.windows !== prefix.labels.length || !Array.isArray(window.cells)
    || !prefix.cells.every((x, i) => near(x, window.cells[i]))
    || window.preferred !== scopes[best(memory ? prefix.cells : window.cells)]
    || window.rates?.length !== 4 || !posterior.every((x, i) =>
      near(x, window.rates[i].mass) && hazards[i] === window.rates[i].risk)
    || window.survival?.length !== 3 || ![1, 4, 16].every((tasks, i) =>
      window.survival[i].tasks === tasks
        && (prefix.retained[i] === null ? window.survival[i].retained === null : near(window.survival[i].retained, prefix.retained[i]))
        && near(window.survival[i].probability,
        sum(posterior.map((w, j) => w * (1 - hazards[j]) ** tasks))))) return false;

  if (version === signalRule) {
    const counts = [[[0, 0], [0, 0]], [[0, 0], [0, 0]]];
    for (const [, , , , source, truth, z] of measurements) counts[source][truth][z]++;
    if (!equal(window.channel, { counts, pairs: measurements.length, sourceDigest: digest([scopes, measurements]) }))
      return false;
    const reference = valueAfterRead({ prefix, extend, hazards, counts, mode, fixed, slots, remaining, shift, memory,
      signalLearning: window.signalLearning });
    if (!near(window.future.keep, reference.keep) || !near(window.future.spend, reference.spend)
      || (memory ? !Array.isArray(window.future.held) || window.future.held.length !== 2
        || !reference.held.every((v, i) => near(v, window.future.held[i])) : window.future.held !== undefined)
      || window.future.after.length !== 2 || !reference.after.every((v, i) => near(v, window.future.after[i]))
      || !near(window.reserve, Math.max(0, reference.keep - reference.spend))) return false;
    // Old receipts use strict comparisons at machine precision. Preserve
    // their original joint probabilities after the independent prefix check.
    const quote = quoteSignalRead({ scopes, cells: memory ? prefix.cells : window.cells, counts,
      preferred: window.preferred, projection: memory && projectPersistence(memory),
      future: reference, signalLearning: window.signalLearning });
    if (window.guard === undefined) return quote;
    if (!memory) return false;
    const guard = guardDecision({ prefix, extend, hazards, slots, remaining, shift, memory });
    if (!matchesGuard(window.guard, guard)) return false;
    // Integrating over unknown hazards must recover the unguarded value of
    // this same rollout, up to bounded per-date ranking and tie tolerances.
    if (slots && guard.means.some((v, i) => Math.abs(v - quote.options[i].total) > 4e-9 * remaining)) return false;
    return { ...quote, guard };
  }
  // Price each additional read by comparing two separate finite decision
  // trees. At each node the choice precedes the final byte observations.
  if (!slots || slots >= remaining) return near(window.reserve, 0);
  const cache = new Map();
  // Offline reference for the unseen tail. Evaluate each date directly from
  // segment likelihoods, then solve a 0/1 knapsack instead of ranking dates.
  function appointments(state) {
    const values = Array(slots + 1).fill(0);
    const normalizer = sum(state.evidence.at(-1));
    for (let lag = 1; lag <= window.tailTasks; lag++) {
      const singleton = [0, 1].map(j => sum(hazards.map((h, i) => {
        const live = ['full', 'shuffled'].includes(mode) ? (1 - h) ** lag : 1;
        return live * state.singletons[i][j] + (1 - live) * state.evidence.at(-1)[i] / 4;
      })) / normalizer);
      const other = fixed === undefined ? Math.min(...singleton) : singleton[fixed];
      const gain = 10.5 * shift * other - .4;
      for (let k = slots; k > 0; k--) values[k] = Math.max(values[k], gain + values[k - 1]);
    }
    return values;
  }
  function after(state, depth, quota) {
    if (!quota) return 0;
    if (!depth) {
      const terminal = state.labels.join('');
      if (!cache.has(terminal)) cache.set(terminal, appointments(state));
      return cache.get(terminal)[quota];
    }
    const key = [state.labels.join(''), depth, quota].join('/');
    if (cache.has(key)) return cache.get(key);
    const value = sum(state.cells.map((mass, y) => {
      const next = mode === 'reset' ? empty() : ['frozen', 'static'].includes(mode) ? state
        : extend(state, mode === 'shuffled' ? [0, 2, 1, 3][y] : y);
      const price = 10.5 * shift * next.cells[best(next.cells) ? 2 : 1] - .4;
      return mass * Math.max(after(next, depth - 1, quota), price + after(next, depth - 1, quota - 1));
    }));
    cache.set(key, value);
    return value;
  }
  return near(window.reserve, after(prefix, window.horizon - 1, slots) - after(prefix, window.horizon - 1, slots - 1));
}

// The ordinary joint-pair component uses the latest 32 complete windows.
// Reconstruct its counts, including the training suffix and each ablation,
// from the previous verified file inventories, never from a reported verdict.
function checkBase(prior, history, scopes) {
  const base = prior.context.windowForecast?.joint;
  const counts = [0, 0, 0, 0];
  const recent = history.slice(-32);
  for (const { cell } of recent) counts[cell]++;
  return equal(base, { version: 'joint-pair.v1', scopes, counts, windowIds: recent.map(r => r.id) })
    ? counts.map(n => (n + .5) / (recent.length + 2)) : null;
}

function checkForecast(event, scopes, cells, preferred, reference) {
  const { originalReceipt: prior, receipt: action, queryReceipt: query } = event;
  const [a, b] = scopes;
  if (!Array.isArray(cells) || cells.length !== 4 || !cells.every(p => Number.isFinite(p) && p > 0 && p < 1)
    || !near(cells.reduce((x, y) => x + y, 0), 1) || !scopes.includes(preferred)
    || prior.context.actionDistribution.preferred !== preferred) return 'invalid-frozen-joint-law';
  const [neither, onlyB, onlyA, both] = cells;
  const pa = onlyA + both, pb = onlyB + both;
  if (!near(prior.predictions[a], pa) || !near(prior.predictions[b], pb)) return 'prior-marginal-mismatch';
  const blind = pa * prior.behaviorProbabilities[a] + pb * prior.behaviorProbabilities[b];
  const gains = query.context.predictedGain;
  if (!near(query.predictions.none, blind) || gains?.none !== 0) return 'blind-prediction-mismatch';
  if (prior.context.acquisitionRule === signalRule) {
    const plan = query.context.windowPlan;
    if (plan?.options?.length !== 2 || !reference?.options) return 'missing-signal-options';
    for (const [i, s] of scopes.entries()) {
      const option = plan.options[i], key = 'inspect:' + s;
      const { responses, success: hit, immediateNet: net, learning, appliedLearning, total } = reference.options[i];
      if (option.probe !== s || !validSignalResponses(scopes, option.responses, responses)
        || ['rateLearning', 'withinRateLearning'].some(k => reference.options[i][k] === undefined
          ? option[k] !== undefined : !near(option[k], reference.options[i][k]))
        || !near(option.success, hit) || !near(query.predictions[key], hit) || !near(gains[key], net)
        || !near(option.immediateNet, net) || !near(option.learning, learning)
        || !near(option.appliedLearning, appliedLearning)
        || !near(option.total, total)) return 'inconsistent-signal-quote';
    }
    const guard = reference.guard;
    const nominal = guard && prior.context.informationPolicy === 'value' && prior.context.informationAllowance.remaining > 0 && reference.recommend >= 0
      ? 'inspect:' + scopes[reference.recommend] : 'none';
    if (plan.nominalQuery !== (guard ? nominal : undefined)) return 'inconsistent-nominal-query';
    const best = reference.options[guard?.probe ?? reference.best];
    if (plan.probe !== best.probe || !near(plan.reserve, reference.reserve)
      || !near(plan.learning, best.learning) || !near(plan.total, best.total))
      return 'nonoptimal-measurement-source';
    const read = event.evidence.raw.query?.observation;
    if (!read && !equal(action.behaviorProbabilities, prior.behaviorProbabilities)) return 'changed-blind-action';
    const actual = read && plan.options[scopes.indexOf(read.scope)];
    if (read && (!actual || !equal(action.predictions, actual.responses[Number(read.qualifies)].predictions)))
      return 'wrong-signal-branch';
    return { net: best.immediateNet, appliedLearning: best.appliedLearning, buy: guard ? guard.buy : reference.recommend >= 0,
      assigned: read ? reference.options[scopes.indexOf(read.scope)] : best };
  }

  // Either exact read chooses the changed file in a singleton-change cell.
  // The only probability mass that gains from switching is the cell in
  // which the nonpreferred file alone changed. The other cells cancel.
  const lift = shift * (preferred === a ? onlyB : onlyA);
  const gross = 10.5 * lift, net = gross - .4;
  for (const key of query.candidates.slice(1)) {
    if (!near(query.predictions[key], blind + lift) || !near(gains[key], net)) return 'read-quote-mismatch';
  }
  const read = event.evidence.raw.query?.observation;
  // Valid thresholds alone would still permit a different preferred action.
  // Reconstruct the policy's response before crediting the logged outcome.
  const expectedPreference = read ? (read.qualifies ? a : b) : preferred;
  if (action.context.actionDistribution?.preferred !== expectedPreference
    || !read && !equal(action.behaviorProbabilities, prior.behaviorProbabilities))
    return 'action-law-differs-from-frozen-response';
  if (read) {
    if (read.scope !== a || !near(action.predictions[b], read.qualifies
      ? both / (onlyA + both) : onlyB / (neither + onlyB))) return 'conditional-peer-mismatch';
  }
  return { gross, net };
}

function checkPlan(event, scopes, remaining, slots, quote, evalIndex) {
  const { originalReceipt: prior, receipt: action, queryReceipt: query } = event;
  const p = prior.context, plan = query.context.windowPlan;
  const version = p.acquisitionRule, signal = version === signalRule;
  if (query.policyVersion !== 'file-byte-change-information.v1/' + p.informationPolicy + '/joint-pair.v1/' + version + '/' + prior.policyVersion
    || p.remainingTasks !== remaining || action.context.remainingTasks !== remaining
    || plan?.contextDigest !== digest([prior.id, scopes, p.adaptiveWindow])
    || plan?.version !== version || plan.horizon !== p.adaptiveWindow.horizon || plan.tailTasks !== remaining - plan.horizon
    || (!signal && plan.probe !== scopes[0]) || !near(plan.reserve, p.adaptiveWindow.reserve)
    || !equal(p.adaptiveWindow.predictions, prior.predictions) || !equal(p.rawPredictions, prior.predictions)
    || !near(plan.immediateNet, quote.net) || (!signal && !near(plan.gross, quote.gross))
    || !Number.isFinite(plan.reserve) || plan.reserve < 0 || plan.reserve > 10.5 * shift
    || (slots === 0 || slots >= remaining) && !near(plan.reserve, 0)) return 'invalid-window-plan';
  const grossOfReserve = signal ? quote.net + quote.appliedLearning : plan.immediateNet;
  const recommendRead = slots > 0 && p.informationPolicy === 'value'
    && (signal ? quote.buy : plan.immediateNet > plan.reserve + 1e-12);
  const recommended = recommendRead ? 'inspect:' + plan.probe : 'none';
  const reason = p.informationPolicy === 'none' ? 'disabled' : !slots ? 'exhausted'
    : recommendRead ? 'buy' : p.adaptiveWindow.guard ? 'guard' : grossOfReserve <= 0 ? 'nonpositive' : 'reserve';
  if (plan.reason !== reason) return 'window-recommendation-mismatch';
  if (p.signalTrial === trialRule) {
    if (!validTrialAssignment(event, evalIndex, evalIndex % 2 === 0 && remaining > 1 && slots > 0, recommended))
      return 'invalid-signal-trial-assignment';
  } else if (plan.recommended !== undefined || plan.trialIndex !== undefined
    || plan.selected !== recommended || query.chosenModel !== recommended) return 'window-selection-mismatch';
  const buy = query.chosenModel !== 'none';
  const [a, b] = scopes;
  const cells = p.adaptiveWindow.cells;
  if (!signal && (plan.responses?.length !== 2 || ![0, 1].every(i => {
    const row = plan.responses[i], mass = cells[2 * i] + cells[2 * i + 1];
    const peer = cells[2 * i + 1] / mass;
    const first = Number((i ? 19n : 1n) * grid / 20n) / Number(grid);
    return row.changed === Boolean(i) && row.action === (i ? a : b) && near(row.mass, mass)
      && row.predictions[a] === i && near(row.predictions[b], peer)
      && near(row.success, first * i + (1 - first) * peer);
  }))) return 'invalid-conditional-plan';
  if (!signal && buy && !equal(plan.responses[Number(event.evidence.raw.query.observation.qualifies)].predictions, action.predictions))
    return 'response-differs-from-plan';
  const reference = scopes.find(s => action.context.actionRandomization.numerator < p.actionDistribution.thresholds[s]);
  if (!equal(action.context.response, buy ? {
    version: 'same-draw-response.v1', priorId: prior.id, reference, redirected: reference !== action.chosenModel,
    inspected: query.chosenModel.slice(8),
  } : undefined)) return 'invalid-same-draw-reference';
  const cost = 2.2 + (p.dispatchDelayMs ?? 0) * .0001;
  for (const s of scopes) {
    if (!near(p.expectedNetValue[s], 10.5 * prior.predictions[s] - cost)
      || !near(action.context.expectedNetValue[s], 10.5 * action.predictions[s] - cost - (buy ? .4 : 0)))
      return 'invalid-expected-action-net';
  }
}

// A same-draw diagnostic assumes a timely valid manifest on either file.
// Preserve the factual score even if a stale read or failed execution makes
// that hypothetical comparison inappropriate.
function sameDraw(event, goal) {
  const { originalReceipt: prior, receipt: action, taskId, operationId } = event;
  const { task, observation, baseline, query } = event.evidence.raw;
  const read = query?.observation, chosen = action.chosenModel;
  if (observation.at > task.deadlineAt || read && prior.context.acquisitionRule !== signalRule
    && read.bytes !== observation.files[read.scope]) return null;
  let manifest;
  try { manifest = JSON.parse(observation.artifact); } catch { return null; }
  const digest = createHash('sha256').update(Buffer.from(observation.files[chosen], 'base64')).digest('hex');
  if (manifest?.version !== 'file-change.v1' || manifest.taskId !== taskId || manifest.operationId !== operationId
    || manifest.decisionId !== action.id || manifest.scope !== chosen || manifest.digest !== digest) return null;
  const draw = action.context.actionRandomization.numerator;
  const reference = prior.candidates.find(s => draw < prior.context.actionDistribution.thresholds[s]);
  const blindGoal = Number(observation.files[reference] !== baseline[reference]);
  return { reference, redirected: reference !== chosen, goalDelta: goal - blindGoal };
}

// Evaluator-only intervention. Neither unpurchased revision is ever sent to
// the actor. Use both for the two reconstructed rules on a paid start and
// require the factual path to reproduce the actual preference and action.
function releaseSensitivity(effect, tasks, scopes, events) {
  const byId = new Map(tasks.map((row, i) => [row.task.id, { ...row, event: events[i] }]));
  const rows = [];
  for (const [i, m] of effect.mechanism.rows.entries()) {
    if (!m.evaluable) continue;
    const { event, draw, earlyFiles, baseline, files } = byId.get(m.successorId);
    function replay(rule) {
      const source = rule.query === 'none' ? null : rule.query.slice(8);
      if (source !== null && !scopes.includes(source)) throw Error('unregistered release source');
      const bit = source === null ? 0 : Number(earlyFiles[source] !== baseline[source]);
      const preferred = rule.preferredByBit[bit];
      if (!scopes.includes(preferred)) throw Error('unregistered release action');
      const threshold = Number((preferred === scopes[0] ? 19n : 1n) * grid / 20n);
      return { preferred, action: scopes[Number(draw.action >= threshold)] };
    }
    const immediate = replay(m.immediate), delayed = replay(m.delayed);
    const paidNow = m.arm === 'immediate';
    const actual = paidNow ? immediate : delayed, alternate = paidNow ? delayed : immediate;
    if (actual.action !== event.receipt.chosenModel
      || actual.preferred !== event.receipt.context.actionDistribution.preferred)
      throw Error('incorrect factual successor replay');
    const goal = effect.pairs[i].successorGoal;
    const same = actual.action === alternate.action;
    // If the action differs, a change alone never proves delivery of the
    // required manifest. Holding the same action fixes its execution facts.
    const lo = same ? goal : 0;
    const hi = same ? goal : Number(files[alternate.action] !== baseline[alternate.action]);
    const low = 10.5 * (paidNow ? goal - hi : lo - goal) - m.directFeeDelta;
    const high = 10.5 * (paidNow ? goal - lo : hi - goal) - m.directFeeDelta;
    rows.push({ taskId: m.taskId, successorId: m.successorId, arm: m.arm, immediate, delayed,
      queryChanged: m.queryChanged, preferenceChanged: actual.preferred !== alternate.preferred,
      actionChanged: !same, low, high });
  }
  return { evaluatorOnly: true, unit: 'work-credit', scope: 'immediate-minus-delayed on observed paid starts',
    conditionalOn: 'fixed early and terminal bytes, action draw, same-action execution and non-read charges',
    actionChanges: rows.filter(r => r.actionChanged).length,
    preferenceChanges: rows.filter(r => r.preferenceChanged).length,
    sum: rows.length ? { low: sum(rows.map(r => r.low)), high: sum(rows.map(r => r.high)) } : null,
    rows };
}

// Perturb only the price of learning the rate at this decision. No
// retrospective signal, action draw or future outcome enters this choice.
function rateDecision(reference, remaining, scopes) {
  const funded = remaining > 0;
  const label = i => i < 0 ? 'none' : 'inspect:' + scopes[i];
  const without = reference.options.map(o => o.immediateNet + o.withinRateLearning - reference.reserve);
  const best = Number(without[1] > without[0] + 1e-12);
  const alternative = funded && without[best] > 1e-12 ? best : -1;
  const actual = funded ? reference.recommend : -1;
  return { funded, recommended: label(actual), ignoringRateValue: label(alternative),
    changesRecommendation: actual !== alternative,
    options: reference.options.map((o, i) => ({ source: o.probe, rateLearning: o.rateLearning,
      withinRateLearning: o.withinRateLearning, total: o.total, ignoringRateValue: without[i] })) };
}

function guardSummary(rows, scopes) {
  const trace = rows.map(({ taskId, guard, reason, query, nominalQuery }) => {
    const funded = reason !== 'exhausted' && reason !== 'disabled';
    return { taskId, funded, nominalQuery, chosen: query, probe: scopes[guard.probe],
      retainedScenarios: guard.plausible.length, plausible: guard.plausible,
      // Exhausted windows have zero placeholders, not economic quotes.
      ...(funded ? { means: guard.means, floor: guard.floor, regret: guard.regret,
        floorWitness: guard.worst, regretWitness: guard.rival } : {}) };
  });
  const changed = trace.filter(r => r.funded && r.nominalQuery !== r.chosen);
  return { estimand: 'same-history guarded vs posterior-mean query',
    unit: 'work-credit', scopes, rateOrder: hazards, trace,
    funded: trace.filter(r => r.funded).length, changed: changed.length,
    vetoed: changed.filter(r => r.chosen === 'none').map(r => r.taskId),
    induced: changed.filter(r => r.nominalQuery === 'none').map(r => r.taskId),
    switched: changed.filter(r => r.nominalQuery !== 'none' && r.chosen !== 'none').map(r => r.taskId),
    policyValueIdentified: false, promotionAuthorized: false };
}

function rateSummary(rows) {
  const trace = rows.map(r => ({ taskId: r.taskId, ...r.rateDecision, chosen: r.query }));
  const changed = trace.filter(r => r.changesRecommendation);
  return { estimand: 'same-history recommendation without pricing the current hazard update',
    unit: 'work-credit', trace, funded: trace.filter(r => r.funded).length,
    inducedReads: changed.filter(r => r.ignoringRateValue === 'none').map(r => r.taskId),
    avoidedReads: changed.filter(r => r.recommended === 'none').map(r => r.taskId),
    switchedSources: changed.filter(r => r.ignoringRateValue !== 'none' && r.recommended !== 'none').map(r => r.taskId),
    interpretation: changed.length ? 'changed-recommendations-only' : 'no-recommendation-change',
    policyValueIdentified: false };
}

function audit(exported, panelSignals, trialDraws, families, windowTransfer) {
  if (!Array.isArray(exported?.events) || exported.events.length > 128) return refusal('invalid-window-count');
  // Verify both phases, not just the evaluation suffix. The shared scorer
  // checks the event chain, integer draw intervals, raw evidence, ledger
  // bindings, costs and goal deadlines. No missing event is dropped.
  const options = { minSamples: 1, minEss: 1, artifactVersions: ['file-change.v1'], windowTransfer };
  const score = scoreFileTrajectory(exported, options);
  if (!score.identifiable) return refusal(score.reason, { phase: 'eval', categories: score.categories });
  const { events } = exported;
  const trainCount = events.length - score.samples;
  const training = trainCount ? scoreFileTrajectory(exported, { ...options, phase: 'train' }) : null;
  if (training && !training.identifiable) return refusal(training.reason, { phase: 'train', categories: training.categories });
  const scopes = events[0].receipt.candidates, first = events[trainCount].receipt.context;
  const mode = first.mode, information = first.informationPolicy, limit = first.informationAllowance?.limit;
  const version = first.acquisitionRule, signal = version === signalRule;
  const signalLearning = signal ? first.adaptiveWindow?.signalLearning : undefined;
  const trial = first.signalTrial === trialRule;
  const guarded = first.adaptiveWindow?.guard !== undefined;
  const allocationRule = first.signalAllocation, directed = allocationRules.includes(allocationRule);
  const active = signal && mode === 'full' && information === 'value' && signalLearning === 'active';
  const renewing = first.adaptiveWindow?.persistence !== undefined;
  // The trajectory scorer has already reconstructed the scheduled cohorts,
  // release lottery, costs and action rules. The original fixed-delay
  // excursion evaluator assumes all labels are immediately available.
  const guardVersion = first.adaptiveWindow?.guard?.version;
  if (guardVersion === ageRule || guardVersion === guardRule && isReleaseRule(first.signalTrial)) {
    const spent = events.slice(trainCount).reduce((n, e) => n + (e.evidence.queryAttemptCount ?? 0), 0);
    const suffix = events.slice(trainCount);
    if (!active || !renewing || !(guardVersion === ageRule ? score.scheduledReads : score.modelRelease) || suffix.some((e, i) =>
      e.originalReceipt.context.remainingTasks !== suffix.length - i
      || e.originalReceipt.context.informationPolicy !== 'value'
      || e.originalReceipt.context.policyDefinitionHash !== undefined
      || e.evidence.resultQueryDigests.length || e.attemptIds.length !== 1))
      return refusal('incomplete-or-revised-age-program');
    const effect = score.modelRelease ?? score.scheduledReads?.downstreamEffect;
    if (isReleaseRule(first.signalTrial) && !Array.isArray(effect?.pairs))
      return refusal('invalid-release-cohort');
    if (spent > limit || !near(score.costs.information, .4 * spent)
      || exported.operations.records.length !== events.length + spent)
      return refusal('unmatched-budget-or-operation');
    // Guard replay verifies the adaptive forecast. The common training law
    // and rolling baseline still need their own chronological reconstruction.
    const inventory = [];
    for (const [i, event] of events.entries()) {
      const prior = event.originalReceipt, p = prior.context;
      const base = checkBase(prior, inventory, scopes);
      if (!base) return refusal('joint-history-mismatch', { taskId: event.taskId });
      if (p.resourceBudget.actionAttempts !== 1 || p.resourceBudget.resultQueries || event.attemptIds.length !== 1
        || p.phase !== (i < trainCount ? 'train' : 'eval') || !equal(p.actionEntropy, first.actionEntropy))
        return refusal('changing-adaptive-contract', { taskId: event.taskId });
      if (i < trainCount) {
        const trainingQuote = checkForecast(event, scopes, base, scopes[Number(base[1] > base[2])]);
        if (typeof trainingQuote === 'string') return refusal(trainingQuote, { taskId: event.taskId });
      }
      const { baseline, observation } = event.evidence.raw;
      const [a, b] = scopes.map(s => Number(observation.files[s] !== baseline[s]));
      inventory.push({ id: prior.id + '/window', cell: 2 * a + b });
    }
    return { ...score, training, mode, information, acquisitionRule: version, signalGuard: guardVersion,
      signalPersistence: persistenceRule, signalLearning, budget: { limit, spent, remaining: limit - spent },
      ...(isReleaseRule(first.signalTrial) ? { signalTrial: first.signalTrial } : {}),
      promotionAuthorized: false, lifetimeNet: (training?.realizedNet ?? 0) + score.realizedNet };
  }
  if (first.signalAllocation !== undefined && (!directed || !trial || !renewing || guarded))
    return refusal('unsupported-directed-program');
  if (guarded && (trial || !renewing || first.adaptiveWindow.guard?.version !== guardRule))
    return refusal('unsupported-guard-program');
  if (renewing && (!active || first.adaptiveWindow.persistence?.version !== persistenceRule))
    return refusal('unsupported-persistence-program');
  if (first.signalTrial !== undefined && (!trial || !active)) return refusal('unsupported-signal-trial');
  if (signal && (!['active', 'passive', 'fixed'].includes(signalLearning)
    || signalLearning !== 'active' && (mode !== 'full' || information !== 'value')))
    return refusal('unsupported-signal-control');
  if (![rule, signalRule].includes(version) || scopes.length !== 2 || !['full', 'frozen', 'static', 'reset', 'shuffled'].includes(mode)
    || !['none', 'value'].includes(information) || !Number.isSafeInteger(limit)) return refusal('unsupported-adaptive-run');

  const history = [], rows = [], measurements = [], prefixes = [];
  const memories = [];
  let memory = renewing ? buildPersistence() : undefined;
  let previous, spent = 0, prefix = empty();
  for (const [index, event] of events.entries()) {
    const { originalReceipt: prior, receipt: action, queryReceipt: query, taskId } = event;
    const fail = reason => refusal(reason, { taskId });
    const train = index < trainCount;
    const p = prior?.context, q = query?.context, raw = event.evidence.raw;
    const tags = policyTags(prior), queryTags = policyTags(query, p);
    if (!p || !q || !equal(prior.candidates, scopes) || p.phase !== (train ? 'train' : 'eval')
      || p.mode !== (train ? 'full' : mode) || p.informationPolicy !== (train ? 'none' : information)
      || p.actionSampling !== 'epsilon-uniform-48.v1' || p.dispatchPolicy !== undefined
      || p.dispatchDelayMs !== first.dispatchDelayMs || signal !== Number.isSafeInteger(p.dispatchDelayMs)
      || tags.includes('common-training.v1') !== train
      || !equal(tags.filter(tag => tag.startsWith('signal-')),
        train || !signal || signalLearning === 'active' ? [] : ['signal-' + signalLearning + '.v1'])
      || tags.includes('no-read.v1') !== (!train && information === 'none')
      || !prior.policyVersion.startsWith('file-change.v1/' + p.mode + '/' + version + '/')
      || !tags.includes('query-budget.' + limit)
      || !tags.includes('epsilon-uniform-48.v1')
      || p.signalTrial !== (train || !trial ? undefined : trialRule)
      || p.signalAllocation !== (train ? undefined : allocationRule)
      || !equal(tags.filter(tag => allocationRules.includes(tag)), train || !directed ? [] : [allocationRule])
      || tags.includes(trialRule) !== (!train && trial)
      || tags.includes(persistenceRule) !== (!train && renewing)
      || tags.includes(guardRule) !== (!train && guarded)
      || (p.adaptiveWindow?.guard !== undefined) !== (!train && guarded)
      || !equal(p.informationEntropy, first.informationEntropy)
      || !trial && p.informationEntropy !== undefined
      || ((train || !trial) && q.randomization !== undefined) || p.informationAccess === 'unavailable'
      || ![tags, queryTags].every(parts => parts.includes(version)
        && parts.includes('joint-pair.v1'))) return fail('adaptive-policy-mismatch');
    if (previous && (previous.at > prior.at || !equal(previous.files, raw.baseline))) return fail('history-discontinuity');
    if (p.resourceBudget.resultQueries || p.resourceBudget.actionAttempts !== 1 || event.attemptIds.length !== 1
      || p.metric !== 'file-change.v1' || !equal(p.actionEntropy, first.actionEntropy)
      || action.policyVersion !== events[train ? 0 : trainCount].policyVersion
      || query.policyVersion !== events[train ? 0 : trainCount].queryReceipt.policyVersion)
      return fail('changing-adaptive-contract');
    const allowance = p.informationAllowance;
    if (allowance?.limit !== limit || allowance.spent !== spent || allowance.remaining !== limit - spent)
      return fail('window-budget-mismatch');
    const candidates = train && !allowance.remaining ? ['none'] : ['none', ...scopes.map(s => 'inspect:' + s)];
    if (!equal(query.candidates, candidates)
      || (train || !trial) && candidates.some(k => query.behaviorProbabilities[k] !== Number(query.chosenModel === k)))
      return fail('invalid-probe-law');

    if (!train && mode === 'reset') { history.length = 0; measurements.length = 0; prefix = empty(); }
    const base = checkBase(prior, history, scopes);
    if (!base) return fail('joint-history-mismatch');
    const adaptive = p.adaptiveWindow;
    if (!train && signal && (adaptive?.signalLearning !== signalLearning || adaptive.dispatchDelayMs !== p.dispatchDelayMs))
      return fail('changed-signal-program');
    if (train ? adaptive !== undefined || q.windowPlan !== undefined || query.chosenModel !== 'none'
      : !adaptive || !equal(adaptive, action.context.adaptiveWindow)) return fail('adaptive-context-mismatch');
    const fixed = mode === 'static' ? Number(base[1] > base[2]) : undefined;
    const model = !train && checkModel(adaptive, prefix, mode, scopes, fixed, events.length - index,
      allowance.remaining, version, measurements, memory);
    if (!train && (!model
      || adaptive.prefixDigest !== digest([scopes, history.map(row => [row.id, row.at, row.cell])])
      || p.acquisitionRule !== version || p.predictionComposition !== version || action.context.acquisitionRule !== version
      || action.context.predictionComposition !== version)) return fail('inconsistent-adaptive-forecast');
    const [a, b] = scopes.map(s => Number(raw.observation.files[s] !== raw.baseline[s]));
    const outcome = 2 * a + b;
    const quote = checkForecast(event, scopes, train ? base : adaptive.cells,
      train ? scopes[Number(base[1] > base[2])] : adaptive.preferred, model);
    if (typeof quote === 'string') return fail(quote);
    if (!train) {
      const error = checkPlan(event, scopes, events.length - index, allowance.remaining, quote, index - trainCount);
      if (error) return fail(error);
      const evidence = inspectTrajectoryOutcome(event, exported.operations);
      if (!evidence.ok) return fail(evidence.reason);
      const same = sameDraw(event, evidence.goal);
      const probability = action.behaviorProbabilities[scopes[0]];
      const probabilityBefore = prior.behaviorProbabilities[scopes[0]];
      const paid = evidence.costs.information;
      const expectedHit = probability * a + (1 - probability) * b;
      const read = raw.query?.observation;
      const truth = read ? Number(raw.observation.files[read.scope] !== raw.baseline[read.scope]) : null;
      const measurement = signal && read ? {
        source: read.scope, latencyMs: raw.observation.at - read.at,
        eligible: raw.observation.at <= raw.task.deadlineAt,
        revised: read.bytes !== raw.observation.files[read.scope], early: Number(read.qualifies), final: truth,
        posteriorBrier: (action.predictions[read.scope] - truth) ** 2,
        naiveBrier: (Number(read.qualifies) - truth) ** 2,
      } : null;
      if (measurement?.eligible && signalLearning !== 'fixed' && ['full', 'shuffled'].includes(mode)) {
        const i = scopes.indexOf(read.scope);
        const label = [a, b][mode === 'shuffled' ? 1 - i : i];
        measurements.push([query.id, action.id, read.at, raw.observation.at, i, label, Number(read.qualifies)]);
      }
      if (active) prefixes.push(prefix);
      if (memory) {
        memories.push(memory);
        memory = stepPersistence(memory, measurement?.eligible
          ? { source: scopes.indexOf(read.scope), truth, signal: measurement.early } : null);
      }
      rows.push({ taskId, action: action.chosenModel, query: query.chosenModel, goal: evidence.goal, net: evidence.net,
        ...(guarded ? { guard: model.guard, nominalQuery: q.windowPlan.nominalQuery }
          : renewing ? { rateDecision: rateDecision(model, allowance.remaining, scopes) } : {}),
        ...(trial ? { recommended: q.windowPlan.recommended, randomized: q.randomization !== undefined } : {}),
        ...(signal ? { measurement, learningQuote: quote.assigned.learning, totalQuote: quote.assigned.total,
          signalCounts: adaptive.channel.counts, quotes: model.options.map(o => o.total),
          actionForecasts: scopes.map(s => action.predictions[s]) } : {}),
        preferred: adaptive.preferred, priorCells: adaptive.cells, survival: adaptive.survival, probability, probabilityBefore,
        integratedNet: same ? 10.5 * expectedHit - 2.1 - evidence.costs.waiting - paid : null,
        integratedReadDelta: same ? 10.5 * (probability - probabilityBefore) * (a - b) - paid : null,
        priorPrediction: prior.predictions[action.chosenModel], actionPrediction: action.predictions[action.chosenModel],
        observedCell: outcome, jointLogLoss: -Math.log(adaptive.cells[outcome]), referenceLogLoss: -Math.log(base[outcome]),
        immediateNet: signal ? quote.assigned.immediateNet : quote.net,
        reserve: q.windowPlan.reserve, reason: q.windowPlan.reason, sameDraw: same });
    }
    spent += event.evidence.queryAttemptCount ?? 0;
    previous = raw.observation;
    if (train || !['frozen', 'static'].includes(mode)) {
      const cell = !train && mode === 'shuffled' ? 2 * b + a : outcome;
      history.push({ id: prior.id + '/window', at: previous.at, cell });
      prefix = extend(prefix, cell);
    }
  }
  if (spent > limit || !near(score.costs.information, .4 * spent)
    || exported.operations.records.length !== events.length + spent) return refusal('unmatched-budget-or-operation');
  const complete = rows.every(r => r.sameDraw !== null);
  const goalDelta = complete ? rows.reduce((sum, r) => sum + r.sameDraw.goalDelta, 0) : null;
  const diagnostic = complete ? {
    causal: false, assumption: 'fixed bytes, same final draw and timely manifests, frozen history and future budget',
    redirected: rows.filter(r => r.sameDraw.redirected).length, goalDelta, netDelta: 10.5 * goalDelta - score.costs.information,
  } : null;
  const switches = rows.flatMap((row, i) => i && row.preferred !== rows[i - 1].preferred ? [row.taskId] : []);
  const paid = rows.filter(row => row.query !== 'none');
  const eligible = paid.filter(r => r.measurement?.eligible);
  const suffix = events.slice(trainCount);
  const querySupport = trial ? auditSignalTrial(suffix, rows) : active ? auditSignalSupport(suffix) : null;
  if (querySupport && !querySupport.valid) return refusal(querySupport.reason, { taskId: querySupport.taskId });
  const excursions = active ? signalExcursions({
    events: suffix, rows, prefixes, memories, extend, hazards, shift, trial, panelSignals, trialDraws, families,
  }) : null;
  if (excursions?.invalid) return refusal(excursions.reason, { taskId: excursions.taskId });
  const allocation = directed && allocationSummary(suffix, rows, querySupport, excursions);
  if (allocation?.invalid) return refusal(allocation.reason, { taskId: allocation.taskId });
  return { ...score, mode, information, training, acquisitionRule: version, budget: { limit, spent, remaining: limit - spent },
    ...(active ? { querySupport, excursions, promotionAuthorized: false } : {}),
    ...(renewing ? { signalPersistence: persistenceRule,
      ...(guarded ? { signalGuard: guardRule, guardDecisions: guardSummary(rows, scopes) }
        : { rateDecisions: rateSummary(rows) }),
      persistenceForecasts: scorePersistenceForecasts(suffix, rows, panelSignals) } : {}),
    ...(trial ? { signalTrial: trialRule } : {}),
    ...(directed ? { signalAllocation: allocationRule, allocation } : {}),
    ...(signal ? { signalLearning, signalAudit: {
      estimand: 'selected-timely-reads-only', eligible: eligible.length, excluded: paid.length - eligible.length,
      sourceCounts: Object.fromEntries(scopes.map(s => [s, eligible.filter(r => r.measurement.source === s).length])),
      revisedBytes: eligible.filter(r => r.measurement.revised).length,
      changedBit: eligible.filter(r => r.measurement.early !== r.measurement.final).map(r => r.taskId),
      delayedChanges: eligible.filter(r => r.measurement.early < r.measurement.final).length,
      reversals: eligible.filter(r => r.measurement.early > r.measurement.final).length,
      posteriorBrier: eligible.length ? sum(eligible.map(r => r.measurement.posteriorBrier)) / eligible.length : null,
      naiveBrier: eligible.length ? sum(eligible.map(r => r.measurement.naiveBrier)) / eligible.length : null,
      boughtForLearning: guarded ? null : paid.filter(r => signalLearning === 'active' && (!trial || r.query === r.recommended)
        && r.immediateNet <= r.reserve + 1e-12).map(r => r.taskId),
    } } : {}),
    decisionDiagnostics: {
      priorSwitches: switches, returnsToInitialPreference: switches.filter((_, i) => i % 2 === 1),
      reserved: rows.filter(row => row.reason === 'reserve' && row.query === 'none').length,
      ...(trial ? { overrides: rows.filter(r => r.query !== r.recommended).map(r => r.taskId),
        paidAgainstRecommendation: paid.filter(r => r.recommended === 'none').map(r => r.taskId) } : {}),
      paidWithoutLawChange: paid.filter(row => row.probability === row.probabilityBefore).length,
      paidOnConcordantFiles: paid.filter(row => [0, 3].includes(row.observedCell)).length,
      paidLosses: paid.filter(r => r.sameDraw && r.sameDraw.goalDelta <= 0).map(r => r.taskId),
    },
    integrated: complete ? {
      assumption: 'fixed final bytes and timely valid execution of either action, conditional on logged history',
      causal: false, net: sum(rows.map(r => r.integratedNet)),
      readDelta: sum(rows.map(r => r.integratedReadDelta)), predictedReadDelta: sum(paid.map(r => r.immediateNet)),
    } : null,
    jointForecast: { unit: 'nats-per-evaluation-window', lowerIsBetter: true,
      adaptive: sum(rows.map(row => row.jointLogLoss)) / rows.length,
      recent32: sum(rows.map(row => row.referenceLogLoss)) / rows.length },
    lifetimeNet: (training?.realizedNet ?? 0) + score.realizedNet,
    support: { ...score.support, queryContrastCovered: false,
      ...(trial ? { randomizedPairStarts: querySupport.eligible, queryContrastScope: 'all-evaluation-tasks',
        eligiblePairAssignmentCovered: querySupport.eligible > 0
          && Object.values(querySupport.targets).every(target => target.coverage === 1) } : {}) },
    policyEffect: trial ? { identifiable: false, reason: querySupport.reason } : policyEffect(),
    sameDraw: diagnostic, rows };
}

/** Score a complete file-trajectory-export.v1, including the training prefix.
 * Score original predictions after checking their consistency with the prefix. */
export function scoreFileAdaptiveWindow(exported) {
  try { return audit(exported); } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) return refusal('malformed-adaptive-export');
    throw error;
  }
}

/**
 * Paired complete trajectories only. Require all five learning modes both with
 * and without the purchasing option. Fixed input files and common draws allow
 * a descriptive contrast, never a population estimate from deterministic logs.
 */
function matrix(signal, renewing = false, guarded = false) {
  const modes = ['full', 'frozen', 'reset', 'shuffled', 'static'];
  const arms = modes.flatMap(mode => ['none', 'value'].map(information => ({ mode, information })));
  if (signal) for (const control of ['fixed', 'passive']) arms.push({ mode: 'full', information: 'value', control });
  if (renewing) arms.push({ mode: 'full', information: 'value', control: 'renewing' });
  if (guarded) arms.push({ mode: 'full', information: 'value', control: 'guarded' });
  return arms;
}
const armKey = (mode, information, control) => [mode, information, control].filter(Boolean).join('/');
export function compareAdaptiveWindows(exports) {
  return compareMatrix(exports);
}

function comparisons(scores) {
  const contrast = (left, right) => {
    const a = scores.get(left), b = scores.get(right);
    const differences = a.rows.map((row, i) => ({
      taskId: row.taskId, net: row.net - b.rows[i].net,
      changedForecast: row.priorCells.some((p, j) => !near(p, b.rows[i].priorCells[j])),
      changedPreference: row.preferred !== b.rows[i].preferred,
      changedActionLaw: row.probability !== b.rows[i].probability,
      changedAction: row.action !== b.rows[i].action, changedRead: row.query !== b.rows[i].query,
    }));
    const net = a.realizedNet - b.realizedNet;
    return { left, right, net, verifiedGoalDelta: a.verifiedGoalCount - b.verifiedGoalCount,
      costDelta: a.costs.total - b.costs.total, integratedNet: a.integrated && b.integrated ? a.integrated.net - b.integrated.net : null,
      forecastChanges: differences.filter(d => d.changedForecast).length,
      priorPreferenceChanges: differences.filter(d => d.changedPreference).length,
      actionLawChanges: differences.filter(d => d.changedActionLaw).length,
      actionChanges: differences.filter(d => d.changedAction).length,
      readChanges: differences.filter(d => d.changedRead).length,
      losses: differences.filter(d => d.net < -1e-12),
      interpretation: !near(net, 0) ? net > 0 ? 'higher-recorded-net' : 'lower-recorded-net'
        : differences.some(d => d.changedAction || d.changedRead) ? 'net-tie-despite-different-decisions'
        : differences.some(d => d.changedActionLaw) ? 'same-draw-masked-law-change'
        : differences.some(d => d.changedPreference) ? 'same-final-law-despite-prior-switch'
        : differences.some(d => d.changedForecast) ? 'forecast-changed-only' : 'same-decisions' };
  };
  // A single predeclared chronological split at the first different control
  // choice. All later differences belong to the continuation of that pair.
  // Overlapping post-query windows would count the same gains many times.
  function signalContrast(left, right) {
    const comparison = contrast(left, right);
    const a = scores.get(left).rows, b = scores.get(right).rows;
    const changed = (xs, ys) => xs.some((x, i) => !near(x, ys[i]));
    const first = a.findIndex((row, i) => row.query !== b[i].query || row.probability !== b[i].probability);
    const quoteChanges = a.filter((r, i) => changed(r.quotes, b[i].quotes)).length;
    const responseChanges = a.filter((r, i) => changed(r.actionForecasts, b[i].actionForecasts)).length;
    const channelChanges = a.filter((r, i) => !equal(r.signalCounts, b[i].signalCounts)).length;
    const split = first < 0 ? null : {
      taskId: a[first].taskId, index: first, leftQuery: a[first].query, rightQuery: b[first].query,
      netBefore: sum(a.slice(0, first).map((r, i) => r.net - b[i].net)),
      netAtDecision: a[first].net - b[first].net,
      laterTasks: a.length - first - 1,
      laterNet: first + 1 < a.length
        ? sum(a.slice(first + 1).map((r, i) => r.net - b[first + 1 + i].net)) : null,
      laterGoals: first + 1 < a.length
        ? sum(a.slice(first + 1).map((r, i) => r.goal - b[first + 1 + i].goal)) : null,
    };
    return { ...comparison, quoteChanges, channelChanges, responseChanges, split,
      interpretation: first === -1 && near(comparison.net, 0)
        ? responseChanges ? 'response-forecast-only' : quoteChanges ? 'quote-only'
          : channelChanges ? 'channel-counts-only' : 'same-decisions'
        : comparison.interpretation };
  }
  return { contrast, signalContrast };
}

// Same dates, same host tapes. A program can spend its quota sooner, so
// compare the complete paths and retain asymmetric eligibility in the report.
function compareTrialChannels(scores, left = 'full/value/renewing-trial', right = 'full/value/trial') {
  const a = scores.get(left).rows, b = scores.get(right).rows;
  if (a.length !== b.length || a.some((row, i) => row.taskId !== b[i].taskId))
    return refusal('unmatched-trial-channel-histories');
  const comparison = comparisons(scores).signalContrast(left, right);
  if (comparison.forecastChanges || comparison.priorPreferenceChanges)
    return refusal('unmatched-trial-channel-histories');
  const ids = f => a.filter((r, i) => f(r, b[i])).map(r => r.taskId);
  const recommendationChanges = ids((u, v) => u.recommended !== v.recommended);
  return { ...comparison, estimand: 'paired-recorded-task-net', unit: 'work-credit',
    causal: false, policyValueIdentified: false, tasks: a.length, recommendationChanges,
    sharedRandomizedStarts: ids((u, v) => u.randomized && v.randomized),
    leftOnlyStarts: ids((u, v) => u.randomized && !v.randomized),
    rightOnlyStarts: ids((u, v) => !u.randomized && v.randomized),
    interpretation: !comparison.split && recommendationChanges.length
      ? 'recommendation-change-masked-by-query-draw' : comparison.interpretation };
}

function bindSwitches(pair, scores, runs, chainName = 'switches') {
  const { left, right } = pair;
  const nominal = scores.get(right), actual = scores.get(left);
  const directed = allocationRules.includes(actual.signalAllocation);
  const chain = actual.excursions?.panel?.suffix?.[chainName];
  // Bind the simulated endpoint to a separately collected policy, task
  // by task. Equal aggregate scores alone allow cancelling action errors.
  if (!chain || chain.baseline.length !== nominal.rows.length)
    return refusal(directed ? 'missing-directed-switch-trajectory' : 'missing-guard-switch-trajectory');
  for (const [i, step] of chain.baseline.entries()) {
    const row = nominal.rows[i], action = runs.get(right).events[nominal.training.samples + i]?.receipt;
    if (step.taskId !== row.taskId || step.query !== row.query || step.goal !== row.goal
      || step.action !== row.action || step.preferred !== action?.context.actionDistribution?.preferred
      || !near(step.integrated, row.integratedReadDelta)) return refusal('unmatched-nominal-switch', { taskId: row.taskId });
  }
  if (!Number.isFinite(pair.integratedNet) || Math.abs(pair.net - chain.net) > 1e-9
    || Math.abs(pair.integratedNet - chain.integrated) > 1e-9 || pair.verifiedGoalDelta !== chain.goalDelta
    || actual.budget.spent - nominal.budget.spent !== chain.readDelta)
    return refusal(directed ? 'directed-switch-endpoints-disagree' : 'guard-switch-endpoints-disagree');
  chain.matchedRecordedEndpoints = true;
  return bindActionLaw(pair, actual, nominal, actual.excursions.scopes,
    directed ? 'inconsistent-directed-action-distribution' : 'inconsistent-guarded-action-distribution', chain);
}

function bindActionLaw(pair, actual, nominal, scopes, reason, chain) {
  let law;
  try {
    law = pairedActionLaw(actual.rows, nominal.rows, scopes);
  } catch (error) {
    if (error instanceof RangeError) return refusal('unsupported-paired-action-law');
    throw error;
  }
  if (chain && (law.observed !== chain.net || Math.abs(law.mean - chain.integrated) > 1e-9)
    || !Number.isFinite(pair.integratedNet) || Math.abs(law.mean - pair.integratedNet) > 1e-9
    || Math.abs(law.observed - pair.net) > 1e-9 || law.readDelta !== actual.budget.spent - nominal.budget.spent)
    return refusal(reason);
  pair.actionDrawSensitivity = law;
}

// Two collected allocations can assign different probabilities for several
// dates before the common draw changes the selected source. Until that first
// purchase difference their prefixes, recommendations and skip mass coincide.
function compareAllocations(scores, runs) {
  const left = 'full/value/downstream-trial', right = 'full/value/directed-trial';
  const pair = compareTrialChannels(scores, left, right);
  if (pair.identifiable === false) return pair;
  const a = scores.get(left), b = scores.get(right);
  const failure = bindActionLaw(pair, a, b, a.excursions.scopes,
    'inconsistent-allocation-action-distribution');
  if (failure) return failure;
  const ratios = new Map(a.excursions.starts.map(s => [s.taskId, s.informationRatio]));
  const queries = key => runs.get(key).events.slice(scores.get(key).training.samples).map(e => e.queryReceipt);
  const x = queries(left), y = queries(right);
  const through = pair.split?.index ?? a.rows.length - 1;
  let queryLawSplit = null;
  for (let i = 0; i <= through; i++) {
    const u = x[i], v = y[i];
    const l = u.behaviorProbabilities, r = v.behaviorProbabilities;
    if (u.at !== v.at || l.none !== r.none || !equal(u.context.randomization, v.context.randomization)
      || a.rows[i].randomized && !equal(ratios.get(a.rows[i].taskId), v.context.windowPlan.directed?.allocation)
      || a.rows[i].recommended !== b.rows[i].recommended || !equal(a.rows[i].signalCounts, b.rows[i].signalCounts)
      || (u.chosenModel === 'none') !== (v.chosenModel === 'none'))
      return refusal('unmatched-allocation-prefix', { taskId: a.rows[i].taskId });
    if (!queryLawSplit && !equal(l, r)) queryLawSplit = {
      taskId: a.rows[i].taskId, index: i, at: u.at, leftProbabilities: l, rightProbabilities: r,
      leftQuery: u.chosenModel, rightQuery: v.chosenModel,
    };
  }
  if (pair.split) {
    const i = pair.split.index;
    if (!queryLawSplit || !a.rows[i].randomized || !b.rows[i].randomized || x[i].chosenModel === y[i].chosenModel
      || !near(pair.split.netBefore, 0)) return refusal('unexplained-allocation-split');
    pair.split.at = x[i].at;
  } else if (queryLawSplit) {
    pair.interpretation = 'different-allocations-same-draw';
  }
  return { ...pair, queryLawSplit, promotionAuthorized: false };
}

// Keep causal explanations distinct from descriptive path differences.
// The ordered decomposition uses the fixed action draw. The local mean
// instead integrates over that draw and holds today's history constant.
function describeDownstream(pair, leftResult, rightResult, resources, pinned) {
  const { excursions, allocation } = leftResult;
  const local = allocation?.sameHistoryVsDirected;
  const forecast = excursions?.downstreamForecasts;
  const stats = forecast?.panel?.meanScores;
  const route = excursions?.panel?.suffix?.ratioSwitches;
  if (!local?.panel || !stats || !route)
    return refusal('missing-downstream-panel-or-attribution');
  const delta = field => resources[pair.left].measured.eval[field] - resources[pair.right].measured.eval[field];
  const cpuMs = delta('cpuMs'), wallMs = delta('wallMs');
  const computeCost = .001 * cpuMs + .0001 * wallMs;
  const waitingDelta = leftResult.costs.waiting - rightResult.costs.waiting;
  if (!route.matchedRecordedEndpoints || Math.abs(pair.net + waitingDelta - computeCost - pair.measuredNet) > 1e-9
    || Math.abs(route.net - route.immediate - route.learning - route.quota) > 1e-9
    || Math.abs(stats.vsRatioDelta - local.panel.integrated) > 1e-9
    || (pair.queryLawSplit?.taskId ?? null) !== (local.changedLaw[0] ?? null)
    || (pair.split?.taskId ?? null) !== (local.changedSource[0] ?? null))
    return refusal('unmatched-downstream-attribution');
  const flags = [];
  if (!pair.queryLawSplit) flags.push('same-allocation');
  else if (!pair.split) flags.push('different-laws-same-draw');
  if (forecast.noPossibleEffect.length === forecast.trace.length) flags.push('no-successor-rule-change-possible');
  if (stats.improvementOverZero <= 1e-9) flags.push('gain-forecast-no-better-than-zero');
  if (stats.advantageImprovement <= 1e-9) flags.push('source-gap-no-better-than-immediate');
  if (stats.vsRatioNext <= 1e-9) flags.push('no-positive-local-successor-delta');
  if (route.learning <= 1e-9) flags.push('no-positive-later-path-contribution');
  if (pair.actionDrawSensitivity.mean <= 1e-9) flags.push('no-positive-action-averaged-delta');
  if (pair.net <= 1e-9) flags.push('no-positive-recorded-delta');
  else if (pair.measuredNet <= 1e-9) flags.push('compute-cost-erased-recorded-gain');
  if (pair.measuredNet <= 1e-9) flags.push('no-positive-metered-delta');
  if (pair.measuredLifetimeNet <= 1e-9) flags.push('no-positive-metered-lifetime-delta');
  if (!pinned) flags.push('panel-not-externally-pinned');
  return { flags, unit: 'work-credit', scope: 'one fixed release calendar and query tape',
    sameHistoryMean: { evaluatorOnly: true, actionDrawIntegrated: true, immediate: stats.vsRatioImmediate,
      next: stats.vsRatioNext, total: stats.vsRatioDelta, conditionalOrientation: local.conditionalOrientation },
    wholeCalendar: { order: route.order, immediate: route.immediate, learning: route.learning, quota: route.quota,
      net: route.net, cpuMs, wallMs, computeCost, waitingDelta, measuredNet: pair.measuredNet,
      measuredLifetimeNet: pair.measuredLifetimeNet, actionAveragedNet: pair.actionDrawSensitivity.mean },
    policyValueIdentified: false, promotionAuthorized: false };
}

// These are failure diagnostics on the fixed calendar. The measured costs
// belong only to actually collected programs, never to the simulated control.
function describeAllocation(pair, report, pinned, rule) {
  const ablation = report.informationAblation.path;
  const incremental = ablation.fullVsRegretOnly;
  const flags = [];
  if (!report.changed.length) flags.push('same-allocation');
  else if (!report.selected.length) flags.push('same-selected-sources');
  if (!report.informationAblation.changedLaw.length) flags.push('same-law-without-information-term');
  else if (!report.informationAblation.changedSource.length) flags.push('same-draw-without-information-term');
  if (incremental.learning <= 0) flags.push('no-positive-later-information-contribution');
  if (incremental.actionDrawSensitivity.observed <= 0) flags.push('no-positive-information-contribution');
  if (pair.actionDrawSensitivity.mean <= 1e-9) flags.push('no-positive-action-averaged-delta');
  if (pair.net <= 1e-9) flags.push('no-positive-recorded-delta');
  if (pair.measuredNet <= 1e-9) flags.push('no-positive-metered-delta');
  if (pair.measuredLifetimeNet <= 1e-9) flags.push('no-positive-metered-lifetime-delta');
  if (!pinned) flags.push('panel-not-externally-pinned');
  return {
    scope: 'one fixed release calendar and query tape', unit: 'work-credit', flags,
    ...(rule === downstreamRule ? { ablation: 'immediate-only' } : {}),
    recorded: { net: pair.net, measuredNet: pair.measuredNet, measuredLifetimeNet: pair.measuredLifetimeNet,
      actionAveragedNet: pair.actionDrawSensitivity.mean },
    evaluatorOnly: { informationNow: incremental.immediate, informationLater: incremental.learning,
      informationNet: incremental.actionDrawSensitivity.observed,
      preferenceNet: ablation.regretOnlyVsBaseline.actionDrawSensitivity.observed, measuredNet: null },
    policyValueIdentified: false, promotionAuthorized: false,
  };
}

function compareMatrix(exports, panelSignals) {
  const modes = ['full', 'frozen', 'reset', 'shuffled', 'static'];
  const signal = Array.isArray(exports) && exports.some(run => Array.isArray(run?.events)
    && run.events.some(e => e?.originalReceipt?.context?.acquisitionRule === signalRule));
  const renewing = signal && exports.some(run => Array.isArray(run?.events)
    && run.events.some(e => e?.originalReceipt?.context?.adaptiveWindow?.persistence !== undefined));
  const guarded = renewing && exports.some(run => Array.isArray(run?.events)
    && run.events.some(e => e?.originalReceipt?.context?.adaptiveWindow?.guard !== undefined));
  const arms = matrix(signal, renewing, guarded).map(({ mode, information, control }) => armKey(mode, information, control));
  if (!Array.isArray(exports) || exports.length !== arms.length) return refusal('incomplete-policy-matrix');
  const runs = new Map(), scores = new Map();
  for (const run of exports) {
    const score = panelSignals ? audit(run, panelSignals) : scoreFileAdaptiveWindow(run);
    if (!score.identifiable) return score;
    if (score.signalTrial) return refusal('trial-outside-deterministic-matrix');
    if (score.signalGuard === ageRule) return refusal('age-program-requires-dedicated-comparison');
    const key = armKey(score.mode, score.information,
      score.signalGuard ? 'guarded' : score.signalPersistence ? 'renewing' : score.signalLearning === 'active' ? undefined : score.signalLearning);
    if (runs.has(key) || !arms.includes(key)) return refusal('repeated-or-unexpected-branch');
    if (!score.training || score.samples < 2) return refusal('insufficient-chronological-split');
    runs.set(key, run);
    scores.set(key, score);
  }
  const reference = runs.get('full/value');
  const observed = new Map();
  for (const key of arms) {
    // Two branches reading the same source at the same scheduled time must
    // see the same release, even if neither sees the final bytes yet.
    if (signal) for (const event of runs.get(key).events) {
      const read = event.evidence.raw.query?.observation;
      if (!read) continue;
      const id = JSON.stringify([event.taskId, read.scope, read.at]);
      if (observed.has(id) && observed.get(id) !== read.bytes) return refusal('paired-early-revision-mismatch');
      observed.set(id, read.bytes);
    }
    if (key === 'full/value') continue;
    if (scores.get(key).acquisitionRule !== scores.get('full/value').acquisitionRule)
      return refusal('different-acquisition-versions');
    const pair = compareFileTrajectories(reference, runs.get(key), {
      strictPairing: true, minPairs: 2, artifactVersions: ['file-change.v1'],
    });
    if (!pair.identifiable) return refusal(pair.reason, { branch: key });
  }
  const { contrast, signalContrast } = comparisons(scores);
  const learning = ['none', 'value'].flatMap(info => modes.slice(1).map(mode => contrast('full/' + info, mode + '/' + info)));
  const acquisition = modes.map(mode => contrast(mode + '/value', mode + '/none'));
  const signalContrasts = signal ? [
    signalContrast('full/value', 'full/value/passive'),
    signalContrast('full/value/passive', 'full/value/fixed'),
    signalContrast('full/value', 'full/value/fixed'),
    ...(renewing ? [signalContrast('full/value/renewing', 'full/value')] : []),
    ...(guarded ? [signalContrast('full/value/guarded', 'full/value/renewing'),
      signalContrast('full/value/guarded', 'full/value')] : []),
  ] : [];
  if (signalContrasts.some(row => row.forecastChanges || row.priorPreferenceChanges))
    return refusal('terminal-forecast-differs-across-signal-controls');
  if (guarded && panelSignals) {
    const pair = signalContrasts.find(c => c.left === 'full/value/guarded' && c.right === 'full/value/renewing');
    const failure = bindSwitches(pair, scores, runs);
    if (failure) return failure;
  }
  const coupling = modes.slice(1).map((mode, i) => ({ mode,
    differenceInDifferences: acquisition[0].net - acquisition[i + 1].net }));
  const results = Object.fromEntries(arms.map(key => {
    const { rows, ...summary } = scores.get(key);
    return [key, { ...summary, head: runs.get(key).head }];
  }));
  return { identifiable: true, estimand: 'paired-recorded-task-net', unit: 'work-credit',
    results, learning, acquisition, coupling, ...(signal ? { signalContrasts } : {}),
    policyEffect: policyEffect(), promotionAuthorized: false };
}

const cpuFields = ['user', 'system'];
const validCpu = cpu => cpuFields.every(k => Number.isSafeInteger(cpu?.[k]) && cpu[k] >= 0)
  && Number.isSafeInteger(cpu.user + cpu.system);
const validWall = wall => Number.isFinite(wall) && wall >= 0;
// Actor CPU samples are cumulative at the instant each reply is prepared.
// Until the next reply the controller adds that same sample to its own CPU.
// Thus the difference must be a monotone *host* counter as well, including
// across task boundaries. A large shared startup offset cannot hide a delta.
function measuredCost(meter, budget, samples, previous, declaration) {
  const cpu = r => r.cpu.user + r.cpu.system;
  const ordered = (a, b) => b.wall >= a.wall && cpuFields.every(k => b.cpu[k] >= a.cpu[k]);
  const valid = r => validCpu(r?.cpu) && validWall(r.wall);
  const matches = row => valid(row.start) && valid(row.end) && ordered(row.start, row.end)
    && near(row.cpuMs, (cpu(row.end) - cpu(row.start)) / 1000)
    && near(row.elapsedMs, row.end.wall - row.start.wall);
  if (!equal(meter.budget, budget) || !matches(meter)
    || meter.cpuMs > budget.cpuMs || meter.elapsedMs > budget.wallMs || meter.withinBudget !== true
    || !equal(meter.phases.map(row => row.name), ['plan', 'prepare', 'execute'])) return null;
  let cursor = previous;
  function advance(reading, actorCpu) {
    const hostCpu = { user: reading.cpu.user - actorCpu.user, system: reading.cpu.system - actorCpu.system };
    if (!validCpu(actorCpu) || !validCpu(hostCpu) || cursor && (reading.wall < cursor.wall
      || cpuFields.some(k => actorCpu[k] < cursor.actorCpu[k] || hostCpu[k] < cursor.hostCpu[k]))) return false;
    cursor = { actorCpu, hostCpu, wall: reading.wall };
    return true;
  }
  // Only the first task in a legacy archive may lack the initial sample.
  // Its aggregate cost is still checked but cannot establish a matched budget.
  if (cursor && !advance(meter.start, cursor.actorCpu)) return null;
  const start = cursor;
  let last = meter.start, planEnd;
  let phaseCpuMs = 0, phaseWallMs = 0;
  for (const [i, phase] of meter.phases.entries()) {
    const actor = samples[i].actorCpu;
    if (phase.error || !matches(phase) || !ordered(last, phase.start)
      || (cursor && !advance(phase.start, cursor.actorCpu))) return null;
    if (i === 0 && declaration) {
      const { actorCpu, hostCpu, wall } = declaration;
      if (!validCpu(actorCpu) || !validCpu(hostCpu) || !validWall(wall)) return null;
      const cpu = Object.fromEntries(cpuFields.map(k => [k, actorCpu[k] + hostCpu[k]]));
      if (!validCpu(cpu) || !advance({ cpu, wall }, actorCpu)) return null;
    }
    if (!validCpu(actor) || !advance(phase.end, actor)) return null;
    if (i === 0) planEnd = cursor;
    phaseCpuMs += phase.cpuMs;
    phaseWallMs += phase.elapsedMs;
    last = phase.end;
  }
  if (!ordered(last, meter.end) || !advance(meter.end, cursor.actorCpu)
    || !near(meter.phaseCpuMs, phaseCpuMs) || !near(meter.phaseWallMs, phaseWallMs)
    || !near(meter.outsidePhaseCpuMs, meter.cpuMs - phaseCpuMs)
    || !near(meter.outsidePhaseWallMs, meter.elapsedMs - phaseWallMs)) return null;
  return { cpuMs: meter.cpuMs, wallMs: meter.elapsedMs, cursor, start, planEnd };
}

// Measured time replaces the simulated waiting charge. Any work between
// tasks, including route selection, is accounted for by the registry.
function measuredNets(score, { train, eval: evaluation }) {
  const adjusted = (value, meter) => value.realizedNet + value.costs.waiting - .001 * meter.cpuMs - .0001 * meter.wallMs;
  const measuredNet = adjusted(score, evaluation);
  return { measuredNet, measuredLifetimeNet: measuredNet + adjusted(score.training, train) };
}

const singleRules = ['single-route.v1', 'single-route.v2'];
const singleBranch = 'full-value-single-trial';

function singleInventory(directory, tasks) {
  const matches = (path, child, files) => {
    const entries = readdirSync(path, { withFileTypes: true });
    return equal(entries.map(e => e.name).sort(), [child, ...files].sort())
      && entries.every(e => e.name === child ? e.isDirectory() : e.isFile());
  };
  return matches(directory, singleBranch, ['panel.json', 'trial-tape.json', 'proposal.json', 'selection.json',
    'selection-applied.json', singleBranch + '.json.gz'])
    && matches(join(directory, singleBranch), 'actor', ['open.json', 'resources.json', ...tasks.flatMap(({ task }) =>
      ['prior', 'action', 'outcome', 'meter', ...(task.phase === 'eval' ? ['declaration'] : [])]
        .map(suffix => task.id + '-' + suffix + '.json'))]);
}

// Compare the independent export with the records that would be reopened
// after a crash. Require the exact on-disk effects, including paid reads.
function singleWorkspaceMatches(directory, trajectory, release, tasks, executions, windowTransfer) {
  const root = join(directory, singleBranch, 'actor');
  const inventory = (dir, files, dirs = []) => {
    const entries = readdirSync(dir, { withFileTypes: true });
    return equal(entries.map(e => e.name).sort(), [...files, ...dirs].sort())
      && entries.every(e => dirs.includes(e.name) ? e.isDirectory() : e.isFile());
  };
  const bounded = (path, bytes) => {
    if (statSync(path).size > bytes) throw Error('oversized-single-workspace-file');
    return readFileSync(path);
  };
  if (!inventory(root, ['state.json'], ['input', 'artifacts'])) return false;
  const state = JSON.parse(bounded(join(root, 'state.json'), 24 * 1024 * 1024));
  if (!equal(Object.keys(state).sort(), ['config', 'decisions', 'goals', 'initial', 'learner',
    'operations', 'prospective', 'records', 'version'])) return false;
  const prospective = JSON.parse(state.prospective);
  const { events } = trajectory;
  const config = { tenantId: trajectory.tenantId, scopes: ['root', 'secondary'], seed: 1, mode: 'full',
    ...(windowTransfer ? { windowTransfer } : {}),
    objective: 'change', forecast: 'task-window', information: 'value', trainingInformation: 'none',
    informationBudget: 10, byteChangeModel: 'joint-pair.v1', acquisitionRule: signalRule,
    signalPersistence: persistenceRule, signalGuard: guardRule, signalTrial: release,
    informationEntropy: { method: 'host-uniform-48.v1', sourceId: 'paired-query-tape.v1' },
    actionSampling: 'epsilon-uniform-48.v1', actionEntropy: { method: 'host-uniform-48.v1', sourceId: 'natural-file-action-tape.v1' } };
  if (state.version !== 'file-change-domain.v1' || !equal(state.config, config)
    || !equal(state.operations, trajectory.operations) || !Array.isArray(state.records)
    || !singleProspectiveMatches(prospective, events, state.operations)
    || !Array.isArray(state.goals) || state.goals.length !== events.length
    || state.records.length !== events.length || !equal(state.initial, events[0].evidence.raw.baseline)
    || !singleDecisionsMatch(state, events, executions)
    || !singleLearnerMatches(state, events)) return false;
  const goals = new Map(state.goals.map(goal => [goal.id, goal]));
  const subtasks = new Set();
  const artifacts = new Map();
  function expect(id, content, limit) {
    if (typeof id !== 'string' || !/^op1\.[a-f0-9]{64}$/.test(id) || artifacts.has(id)
      || typeof content !== 'string' || !content.length) throw Error('invalid-single-effect');
    artifacts.set(id, { content, limit });
  }
  for (const [i, event] of events.entries()) {
    const r = state.records[i], { raw, verdict } = event.evidence;
    const goal = goals.get(r.goalId), achieved = verdict.goalAchieved;
    if (!goal || !goals.delete(r.goalId) || typeof r.goalId !== 'string' || !r.goalId
      || typeof r.subtaskId !== 'string' || !r.subtaskId || subtasks.has(r.subtaskId)
      || goal.insightRef !== event.taskId || goal.taskType !== event.receipt.taskType || goal.nonExecution !== undefined
      || goal.status !== (achieved ? 'completed' : 'abandoned')
      // A failed subtask exhausts the sole attempt before acceptance is evaluated.
      || goal.acceptanceStatus !== (achieved ? 'met' : 'pending')
      || !equal(goal.acceptance, { criteria: [{ metric: 'verifiedChangedFile', min: 1 }] })
      || !equal(goal.kpis, { verifiedChangedFile: Number(achieved) })
      || !equal(goal.outcomes, { successes: Number(achieved), failures: Number(!achieved) })
      || !Array.isArray(goal.subtasks) || goal.subtasks.length !== 1 || goal.subtasks[0].id !== r.subtaskId
      || goal.subtasks[0].taskType !== event.receipt.taskType
      || goal.subtasks[0].signalId !== event.receipt.id || goal.subtasks[0].attempts !== 1
      || goal.subtasks[0].result !== verdict.reason
      || goal.subtasks[0].status !== (achieved ? 'done' : 'failed')) return false;
    subtasks.add(r.subtaskId);
    if (r.applied !== true || !equal(r.task, tasks[i].task) || r.operationId !== event.operationId
      || r.closure !== undefined || r.observationApplied !== undefined
      || r.resultQueries !== undefined || r.originalResult !== undefined
      || verdict.status !== (achieved ? 'goal-achieved' : 'goal-not-achieved')
      || !equal(verdict.changed, Object.fromEntries(config.scopes.map(s => [s, raw.baseline[s] !== raw.observation.files[s]])))
      || r.information.policy !== (r.task.phase === 'train' ? 'none' : 'value')
      || r.information.operationId !== 'op1.' + digest([event.tenantId, event.taskId, 'inspect-byte-change-v1'])
      || !equal(r.baseline, raw.baseline) || !equal(r.observation, raw.observation) || !equal(r.verdict, verdict)
      || !equal(r.decision, event.receipt) || !equal(r.priorDecision, event.originalReceipt)
      || !equal(r.information.decision, event.queryReceipt) || !equal(r.information.observation, raw.query?.observation)
      || r.information.attempts !== (raw.query ? 1 : 0)) return false;
    expect(event.operationId, raw.observation.artifact, 65536);
    if (raw.query) {
      if (r.information.operationId !== raw.query.operationId) return false;
      expect(raw.query.operationId, JSON.stringify(raw.query.observation), 128 * 1024);
    }
  }
  const effects = join(root, 'artifacts'), inputs = join(root, 'input');
  if (!inventory(effects, [...artifacts.keys()].map(id => id + '.json'))
    || !inventory(inputs, ['root.txt', 'secondary.txt'])) return false;
  for (const [id, { content, limit }] of artifacts)
    if (!bounded(join(effects, id + '.json'), limit).equals(Buffer.from(content))) return false;
  const final = events.at(-1).evidence.raw.observation.files;
  return ['root', 'secondary'].every(s => bounded(join(inputs, s + '.txt'), 128 * 1024).toString('base64') === final[s]);
}

// The worker is idle until the host commits the route. Its acknowledgement
// supplies the new actor CPU baseline for the first evaluation task.
function validRouteTransition(trainEnd, selection, applied, windowTransfer) {
  const { start } = selection;
  const cpu = ({ user, system }) => ({ user, system });
  const ordered = (a, b) => validWall(b?.wall) && a.wall <= b.wall && validCpu(b.hostCpu)
    && cpuFields.every(k => a.hostCpu[k] <= b.hostCpu[k]);
  return ordered(trainEnd, start) && equal(start.actorCpu, trainEnd.actorCpu)
    && ordered(start, selection) && ordered(selection, applied) && selection.wall < applied.wall
    && validCpu(applied.actorCpu) && cpuFields.every(k => applied.actorCpu[k] >= trainEnd.actorCpu[k])
    && equal(applied, { selectedRelease: selection.selected === 'priced' ? pricedReleaseRule : releaseRule,
      ...(windowTransfer ? { windowTransfer } : {}),
      actorCpu: cpu(applied.actorCpu), hostCpu: cpu(applied.hostCpu), wall: applied.wall, lockDigest: digest(selection) });
}

/** Audit the one executed calendar. The registry independently replays the
 * proposal and selection law using only the completed calendar prefix. */
export function scoreSingleArchive(directory, { expectedPanelDigest, expectedTransfer } = {}) {
  if (typeof expectedPanelDigest !== 'string' || !/^[a-f0-9]{64}$/.test(expectedPanelDigest))
    return refusal('missing-single-panel-pin');
  return scoreBoundArchive(directory, { expectedPanelDigest, expectedTransfer }, true);
}

export function scoreAdaptiveArchive(directory, options = {}) {
  return scoreBoundArchive(directory, options, false);
}

/** Bind every record to the historical panel outside the actor process.
 * A self-consistent export alone cannot establish which tasks it was given. */
function scoreBoundArchive(directory, { requireTrial = false, requireRenewal = false, requireGuard = false,
  requireDirected = false, requireDownstream = false, requireRelease = false, requireForecast = false,
  requireFirstVeto = false, expectedPanelDigest, expectedTransfer }, single) {
  try {
    const read = (...parts) => JSON.parse(readFileSync(join(directory, ...parts), 'utf8'));
    const panelBytes = readFileSync(join(directory, 'panel.json'));
    const panelDigest = createHash('sha256').update(panelBytes).digest('hex');
    if (expectedPanelDigest !== undefined && panelDigest !== expectedPanelDigest)
      return refusal('unexpected-panel-digest');
    const saved = JSON.parse(panelBytes);
    const { binding: current, tasks, scopes } = adaptiveReleasePanel(saved.panel);
    if (current.history && (!single || saved.singleRoute !== 'single-route.v2'))
      return refusal('chronological-panel-requires-adaptive-route');
    // The input, calendar, prices and random tape must still match exactly.
    // The actor may be historical. Derive its tenant in protocol field order,
    // independently of the archive's JSON key order and today's source digest.
    const binding = { ...current, program: saved.program };
    const staggered = binding.study === 'staggered-release-replay.v2';
    const trial = saved.signalTrial === trialRule;
    const renewing = saved.signalPersistence === persistenceRule;
    const guarded = saved.signalGuard === guardRule;
    const directed = saved.signalAllocation === directedRule;
    const downstream = saved.downstreamAllocation === downstreamRule;
    const release = saved.signalRelease === releaseRule;
    const priced = saved.forecastRelease === pricedReleaseRule;
    const fork = saved.firstVeto === firstVetoRule;
    const shadow = saved.shadowVeto === shadowRule;
    const routed = saved.routeVeto === routeRule;
    if (routed && !shadow) return refusal('invalid-routed-veto-declaration');
    if (shadow && (!fork || directed || downstream)) return refusal('invalid-shadow-veto-declaration');
    if (requireFirstVeto && !fork || fork && !priced) return refusal('invalid-first-veto-declaration');
    if (fork && saved.analysis !== firstVetoAnalysisDigest()) return refusal('different-first-veto-analysis');
    if (requireForecast && !priced || priced && (!release || typeof saved.runId !== 'string'
      || !/^[a-f0-9]{32}$/.test(saved.runId))) return refusal('invalid-priced-release-declaration');
    if (release && (!trial || !renewing || !guarded || !single && saved.ageGuard !== ageRule) || requireRelease && !release)
      return refusal('invalid-release-declaration');
    if (downstream && !directed || requireDownstream && !downstream) return refusal('invalid-downstream-declaration');
    if (directed && (!trial || !renewing) || requireDirected && !directed) return refusal('invalid-directed-declaration');
    if (guarded && !renewing || requireGuard && !guarded) return refusal('invalid-guard-declaration');
    const isolated = saved.earlyRelease === 'purchased-only.v1';
    if ((renewing && !isolated) || (isolated && !staggered)) return refusal('invalid-early-release-contract');
    if (requireRenewal && !renewing) return refusal('required-persistence-study-missing');
    if (requireTrial && !trial) return refusal('required-query-trial-missing');
    if (single && !singleRules.includes(saved.singleRoute)) return refusal('unknown-single-route-version');
    const declared = single ? { ...current, earlyRelease: 'purchased-only.v1', signalPersistence: persistenceRule,
      signalGuard: guardRule, signalRelease: releaseRule, forecastRelease: pricedReleaseRule, runId: saved.runId,
      analysis: firstVetoAnalysisDigest(), singleRoute: saved.singleRoute, signalTrial: trialRule,
      trialTapeDigest: saved.trialTapeDigest } : { ...binding, ...(isolated ? { earlyRelease: 'purchased-only.v1' } : {}),
      ...(renewing ? { signalPersistence: persistenceRule } : {}),
      ...(guarded ? { signalGuard: guardRule } : {}),
      ...(release ? { ageGuard: ageRule, signalRelease: releaseRule } : {}),
      ...(priced ? { forecastRelease: pricedReleaseRule, runId: saved.runId } : {}),
      ...(fork ? { firstVeto: firstVetoRule, analysis: saved.analysis } : {}),
      ...(shadow ? { shadowVeto: shadowRule } : {}),
      ...(routed ? { routeVeto: routeRule } : {}),
      ...(directed ? { signalAllocation: directedRule } : {}),
      ...(downstream ? { downstreamAllocation: downstreamRule } : {}),
      ...(trial ? { signalTrial: trialRule, trialTapeDigest: saved.trialTapeDigest } : {}) };
    if (typeof saved.program !== 'string' || !/^[a-f0-9]{64}$/.test(saved.program)
      || !equal(saved, declared) || (trial || renewing) && !staggered) return refusal('release-panel-binding-mismatch');
    const tenantId = 'release-replay-' + digest(priced ? [binding, saved.runId] : binding);
    const filesInArchive = readdirSync(directory);
    let selection, applied, proposal;
    if (single) {
      if (!singleInventory(directory, tasks)) return refusal('unexpected-single-archive-inventory');
      proposal = read('proposal.json');
      const transfer = proposal.windowTransfer;
      if (current.history?.index) {
        if (!(expectedTransfer?.version === 'window-transfer.v1'
          || current.history.index === 3
            && ['window-transfer.v2', 'window-transfer.v3', 'window-transfer.v4'].includes(expectedTransfer?.version))
          || !equal(transfer, expectedTransfer)
          || transfer.heads.length !== current.history.index)
          return refusal('unbound-calendar-transfer');
      } else if (transfer !== undefined || expectedTransfer !== undefined) return refusal('unexpected-calendar-transfer');
      selection = read('selection.json');
      applied = read('selection-applied.json');
      if (selection?.version !== saved.singleRoute || proposal?.version !== saved.singleRoute
        || selection.runId !== saved.runId || selection.panelDigest !== panelDigest
        || !['guarded', 'priced'].includes(selection.selected)) return refusal('invalid-single-selection');
    }
    if (filesInArchive.includes('first-veto.json') !== fork) return refusal('inconsistent-first-veto-lock');
    if (filesInArchive.includes('routed-outcome.json') !== routed) return refusal('inconsistent-route-receipt');
    if (!priced && filesInArchive.some(f => f.startsWith('full-value-priced')))
      return refusal('undeclared-priced-release-branch');
    if (!release && filesInArchive.some(f => f.startsWith('full-value-age') || f.startsWith('full-value-guarded-trial')))
      return refusal('undeclared-signal-release-branch');
    if (!downstream && filesInArchive.some(f => f.startsWith('full-value-downstream')))
      return refusal('undeclared-downstream-branch');
    if (!directed && filesInArchive.some(f => f.startsWith('full-value-directed')))
      return refusal('undeclared-directed-branch');
    if (!guarded && filesInArchive.some(f => f.startsWith('full-value-guarded')))
      return refusal('undeclared-guard-branch');
    if (!renewing && filesInArchive.some(f => f.startsWith('full-value-renewing'))
      || !trial && filesInArchive.some(f => f.startsWith('full-value-renewing-trial')))
      return refusal('undeclared-persistence-branch');
    if (!trial && ['trial-tape.json', 'full-value-trial', 'full-value-trial.json.gz'].some(f => filesInArchive.includes(f)))
      return refusal('undeclared-query-trial');
    let tape;
    if (trial) {
      const bytes = readFileSync(join(directory, 'trial-tape.json'));
      tape = JSON.parse(bytes);
      const ids = tasks.slice(binding.train).map(({ task }) => task.id);
      if (createHash('sha256').update(bytes).digest('hex') !== saved.trialTapeDigest
        || !equal(tape, { version: 'paired-query-tape.v1', panel: binding.panel, program: binding.program,
          tenantId, draws: tape.draws, ...(single ? { routeDraw: tape.routeDraw } : {}) })
        || single && (!Number.isSafeInteger(tape.routeDraw) || tape.routeDraw < 0 || tape.routeDraw >= Number(grid))
        || !equal(Object.keys(tape.draws).sort(), ids.sort())
        || Object.values(tape.draws).some(x => !Number.isSafeInteger(x) || x < 0 || x >= Number(grid)))
        return refusal('invalid-query-trial-tape');
    }
    const programComparison = { recorded: binding.program, current: current.program,
      matches: binding.program === current.program };
    const exports = [], resources = {};
    let runtime, hasBaseline;
    const trials = new Map();
    const releaseRuns = new Map();
    const otherOpens = [], declarations = new Map();
    let pricedEnd, pricedOpen, referenceOpen, referenceEnd;
    const programs = single ? [{ mode: 'full', information: 'value', control: selection.selected, paired: true }]
      : matrix(staggered, renewing, guarded);
    if (!single) {
      if (trial) programs.push({ mode: 'full', information: 'value', paired: true });
      if (trial && renewing) programs.push({ mode: 'full', information: 'value', control: 'renewing', paired: true });
      if (directed) programs.push({ mode: 'full', information: 'value', control: 'directed', paired: true });
      if (downstream) programs.push({ mode: 'full', information: 'value', control: 'downstream', paired: true });
      if (release) for (const paired of [false, true])
        programs.push({ mode: 'full', information: 'value', control: 'age', paired });
      if (release) programs.push({ mode: 'full', information: 'value', control: 'guarded', paired: true });
      if (priced) programs.push({ mode: 'full', information: 'value', control: 'priced', paired: true });
    }
    for (const { mode, information, control, paired } of programs) {
        const allocation = control === 'directed' ? directedRule : control === 'downstream' ? downstreamRule : undefined;
        const age = control === 'age';
        const forecast = control === 'priced';
        const timingTrial = paired && (age || control === 'guarded' || forecast);
        const renew = age || control === 'renewing' || control === 'guarded' || forecast || allocation !== undefined;
        const key = armKey(mode, information, paired ? control ? control + '-trial' : 'trial' : control);
        const branch = single ? singleBranch : key.replaceAll('/', '-');
        const exported = JSON.parse(gunzipSync(readFileSync(join(directory, branch + '.json.gz')), { maxOutputLength: 64 * 1024 * 1024 }));
        const first = exported.events[binding.train].receipt.context;
        if (exported.tenantId !== tenantId || exported.events.length !== tasks.length
          || first.mode !== mode || first.informationPolicy !== information
          || first.acquisitionRule !== (staggered ? signalRule : rule)
          || staggered && first.adaptiveWindow?.signalLearning !== (renew ? 'active' : (control ?? 'active'))
          || first.adaptiveWindow?.persistence?.version !== (renew ? persistenceRule : undefined)
          || first.adaptiveWindow?.guard?.version !== (age ? ageRule : control === 'guarded' || forecast ? guardRule : undefined)
          || first.signalTrial !== (paired ? (forecast ? pricedReleaseRule : timingTrial ? releaseRule : trialRule) : undefined)
          || first.signalAllocation !== allocation
          || paired && !equal(first.informationEntropy, { method: 'host-uniform-48.v1', sourceId: tape.version })
          || first.informationAllowance.limit !== binding.informationBudget)
          return refusal('release-contract-mismatch', { branch });
        const measured = { train: { cpuMs: 0, wallMs: 0 }, eval: { cpuMs: 0, wallMs: 0 } };
        let open;
        try { open = read(branch, 'open.json'); }
        catch (error) {
          if (error?.code !== 'ENOENT') throw error;
          if (programComparison.matches || binding.study !== 'adaptive-release-replay.v1')
            return refusal('missing-resource-baseline', { branch, computeBudgetMatched: false, programComparison });
        }
        if (open !== undefined && (open?.version !== 'adaptive-resource-open.v1' || open.branch !== branch
          || open.tenantId !== tenantId || open.program !== binding.program
          || !validCpu(open.actorCpu) || !validCpu(open.hostCpu) || !validWall(open.wall)))
          return refusal('invalid-resource-baseline', { branch, computeBudgetMatched: false, programComparison });
        hasBaseline ??= open !== undefined;
        if (hasBaseline !== (open !== undefined))
          return refusal('inconsistent-resource-baselines', { branch, computeBudgetMatched: false, programComparison });
        let previous = open, trainEnd, evalStart;
        const routeReference = routed && paired && control === 'guarded';
        if (routeReference) referenceOpen = open;
        else if (fork && (shadow || paired) && !forecast) otherOpens.push(open);
        if (fork && forecast) pricedOpen = open;
        const evaluationMeter = [], executions = [];
        for (const [index, { task, draw, earlyFiles, files, baseline }] of tasks.entries()) {
          const e = exported.events[index], raw = e.evidence.raw;
          const external = suffix => read(branch, task.id + '-' + suffix + '.json');
          const before = external('prior'), prepared = external('action'), after = external('outcome');
          const meter = external('meter');
          const barrier = priced && paired && task.phase === 'eval';
          const declaration = barrier ? external('declaration') : undefined;
          if (single && index === binding.train) {
            trainEnd = previous;
            if (!validRouteTransition(trainEnd, selection, applied, proposal.windowTransfer)) return refusal('invalid-single-transition');
            previous = applied;
          }
          const cost = measuredCost(meter, binding.taskBudget, [before, prepared, after], previous, declaration);
          if (!cost) return refusal('invalid-or-exceeded-resource-budget', { branch, taskId: task.id });
          if (single && index === binding.train) {
            evalStart = cost.start;
            if (evalStart.wall <= applied.wall || !equal(evalStart.actorCpu, applied.actorCpu))
              return refusal('invalid-single-evaluation-start');
          }
          if (fork && forecast && barrier) declarations.set(task.id, {
            declaration, planEnd: cost.planEnd, start: cost.start, end: cost.cursor,
          });
          measured[task.phase].cpuMs += cost.cpuMs;
          measured[task.phase].wallMs += cost.wallMs;
          if (task.phase === 'eval') evaluationMeter.push({ cpuMs: cost.cpuMs, wallMs: cost.wallMs });
          previous = cost.cursor;
          const { id, remainingTasks, ...timing } = task;
          const acquired = e.queryReceipt.chosenModel !== 'none';
          const source = acquired ? e.queryReceipt.chosenModel.slice(8) : null;
          const expectedVisibility = isolated ? {
            version: 'purchased-only.v1', acquired: source,
            beforePrepare: scopes.map(s => createHash('sha256')
              .update(Buffer.from((s === source ? earlyFiles : baseline)[s], 'base64')).digest('hex')),
          } : undefined;
          if (!equal(prepared.earlyRelease, expectedVisibility))
            return refusal('early-release-inventory-mismatch', { branch, taskId: id });
          const executionAt = task.windowEnd + (task.dispatchDelayMs ?? 0);
          const attempt = exported.operations.records.find(op => op.id === e.operationId)?.attempts?.[0];
          const window = e.originalReceipt.context.adaptiveWindow;
          const trialStart = paired && task.phase === 'eval' && (index - binding.train) % 2 === 0
            && remainingTasks > 1 && e.originalReceipt.context.informationAllowance.remaining > 0
            && (!timingTrial || window.guard.buy === true)
            && !window.hull?.decision?.skip
            && (!forecast || window.releaseForecast?.allow === true);
          if (barrier && (!declaration || !equal(declaration, {
            version: 'signal-prior.v1', taskId: id, prior: e.originalReceipt, needed: trialStart,
            actorCpu: declaration.actorCpu, hostCpu: declaration.hostCpu, wall: declaration.wall,
          }))) return refusal('unbound-pre-assignment-declaration', { branch, taskId: id });
          if (trialStart ? e.queryReceipt.context.randomization?.numerator !== tape.draws[id]
            : barrier && e.queryReceipt.context.randomization !== undefined)
            return refusal('query-trial-draw-mismatch', { branch, taskId: id });
          if (single) {
            const evidence = inspectTrajectoryOutcome(e, exported.operations);
            if (!equal(Object.keys(before).sort(), ['actorCpu', 'dispatch', 'operation', 'prior', 'query', 'queryOperation'])
              || !equal(Object.keys(prepared).sort(), ['action', 'actorCpu', 'earlyRelease', 'queryArtifact', 'queryReads'])
              || !equal(Object.keys(after).sort(), ['actionReads', 'actorCpu', 'artifact', 'attempts', 'dispatchSkipped',
                'execution', 'observedGoal', 'queryAttempts', 'reportedNet', 'restarted', 'verificationReads', 'verifiedAt']))
              return refusal('unexpected-single-receipt-fields', { branch, taskId: id });
            // The execution clock is in the worker reply and durable domain
            // record. It is not a field of a v1 trajectory settlement.
            const execution = after.execution;
            if (before.queryOperation !== 'op1.' + digest([tenantId, id, 'inspect-byte-change-v1'])
              || execution?.at !== executionAt || !Number.isFinite(execution.elapsedMs) || execution.elapsedMs < 0
              || execution.elapsedMs > meter.phases[2].elapsedMs + 1e-6)
              return refusal('single-execution-mismatch', { branch, taskId: id });
            executions.push(execution);
            if (!evidence.ok || before.dispatch !== null || after.dispatchSkipped !== false || after.restarted !== false
              || after.opportunityLoss !== undefined || e.evidence.verdict.opportunityLoss !== undefined
              || e.evidence.verdict.reason !== (evidence.goal ? 'verified-changed-content' : 'unchanged-file')
              || after.observedGoal !== Boolean(evidence.goal) || !near(after.reportedNet, evidence.net)
              || e.evidence.verdict.goalAchieved !== after.observedGoal || !near(e.evidence.verdict.netValue, evidence.net))
              return refusal('single-outcome-mismatch', { branch, taskId: id });
          }
          if (e.taskId !== id || !equal(raw.task, timing) || !equal(raw.baseline, baseline)
            || !equal(raw.observation.files, files) || !equal(e.receipt.candidates, scopes)
            || e.originalReceipt.context.remainingTasks !== remainingTasks
            || !equal(before.prior, e.originalReceipt) || !equal(before.query, e.queryReceipt)
            || !equal(prepared.action, e.receipt) || before.operation !== e.operationId
            || e.originalReceipt.context.actionRandomization.numerator !== draw.prior
            || e.receipt.context.actionRandomization.numerator !== draw.action
            || e.receipt.context.actionEntropy?.sourceId !== 'natural-file-action-tape.v1'
            || e.originalReceipt.at !== task.windowStart || e.queryReceipt.at !== task.windowStart
            || e.receipt.at !== task.windowEnd || attempt?.startedAt !== executionAt || raw.observation.at !== executionAt
            || !equal(prepared.queryReads, acquired ? [source] : [])
            || !equal(prepared.queryArtifact, raw.query?.observation ?? null)
            || acquired && (before.queryOperation !== e.evidence.queryOperationId || raw.query.observation.at !== task.windowEnd
              || !scopes.includes(source) || raw.query.observation.bytes !== (earlyFiles ?? files)[source])
            || !equal(after.actionReads, [e.receipt.chosenModel]) || !equal(after.verificationReads, scopes)
            || !equal(after.attempts, e.attemptIds) || !equal(after.queryAttempts, e.evidence.queryAttemptIds ?? [])
            || after.verifiedAt !== raw.observation.at || !equal(after.artifact, JSON.parse(raw.observation.artifact)))
            return refusal('release-evidence-mismatch', { branch, taskId: id });
        }
        const { cpuMs, wallMs, node } = read(branch, 'resources.json');
        if (![cpuMs, wallMs].every(x => Number.isFinite(x) && x >= 0) || typeof node !== 'string' || !node
          || open && cpuFields.reduce((n, k) => n + (previous.actorCpu[k] - open.actorCpu[k]), 0) / 1000 > cpuMs)
          return refusal('missing-resource-measurement', { branch });
        runtime ??= node;
        if (runtime !== node) return refusal('different-node-runtime', { branch });
        resources[key] = { actor: { cpuMs, wallMs, node }, ...(open ? { measured, evaluationMeter } : {}) };
        if (single) {
          const score = audit(exported, undefined, undefined, undefined, expectedTransfer);
          if (!score.identifiable || score.training?.samples !== binding.train || score.samples !== binding.evaluation
            || score.signalGuard !== guardRule || score.signalTrial !== applied.selectedRelease)
            return refusal(score.reason ?? 'invalid-single-trajectory', { branch });
          if (!singleWorkspaceMatches(directory, exported, applied.selectedRelease, tasks, executions, proposal.windowTransfer))
            return refusal('inconsistent-single-workspace', { branch });
          return { identifiable: true, binding: declared, panelDigest, tenantId, programComparison,
            score: { ...score, head: exported.head, ...measuredNets(score, measured) },
            trajectory: exported, resources: resources[key], open, trainEnd, evalStart, finish: previous,
            proposal, selection, applied, tape, independentTimingVerified: false, promotionAuthorized: false };
        }
        if (fork && forecast) pricedEnd = previous;
        if (routeReference) referenceEnd = previous;
        if (age || timingTrial) releaseRuns.set(key, exported);
        else if (paired) trials.set(key, exported);
        else exports.push(exported);
    }
    const panelSignals = staggered ? tasks.slice(binding.train).map(({ baseline, earlyFiles }) =>
      2 * Number(earlyFiles[scopes[0]] !== baseline[scopes[0]]) + Number(earlyFiles[scopes[1]] !== baseline[scopes[1]])) : undefined;
    const result = compareMatrix(exports, panelSignals);
    if (!result.identifiable) return { ...result, programComparison, promotionAuthorized: false };
    if (release) {
      const control = 'full/value/age', randomized = control + '-trial', legacy = 'full/value/guarded-trial';
      const primary = priced ? 'full/value/priced-trial' : legacy;
      for (const [key, run] of releaseRuns) {
        const score = audit(run);
        if (!score.identifiable || !score.training || score.signalGuard !== (key === primary || key === legacy ? guardRule : ageRule))
          return refusal(score.reason ?? 'invalid-release-branch', { branch: key });
        result.results[key] = { ...score, head: run.head };
      }
      // The deterministic age policy gets the same tasks and action draws as
      // each control. Keep descriptive contrasts separate from randomization.
      result.ageContrasts = [];
      for (const right of ['full/value/guarded', 'full/value/renewing', 'full/value', 'full/none', 'frozen/value', 'reset/value',
        'shuffled/value', 'static/value', 'static/none']) {
        const reference = exports.find(run => run.head === result.results[right].head);
        const comparison = compareFileTrajectories(releaseRuns.get(control), reference,
          { strictPairing: true, minPairs: 2, artifactVersions: ['file-change.v1'] });
        if (!comparison.identifiable) return refusal(comparison.reason, { branch: right });
        result.ageContrasts.push({ left: control, right, net: comparison.delta.realizedNet,
          verifiedGoalRateDelta: comparison.delta.verifiedChangeRate, pairs: comparison.pairs,
          interpretation: 'descriptive-matched-calendar', promotionAuthorized: false });
      }
      const ageEffect = result.results[randomized].scheduledReads.downstreamEffect;
      const { mechanism } = ageEffect;
      ageEffect.sensitivity = releaseSensitivity(ageEffect, tasks, scopes, releaseRuns.get(randomized).events);
      const modelEffect = result.results[primary].modelRelease;
      modelEffect.sensitivity = releaseSensitivity(modelEffect, tasks, scopes, releaseRuns.get(primary).events);
      const reachability = coldStartReachability(binding.informationBudget, binding.evaluation);
      if (reachability.positiveFloorRuledOut && (mechanism.possibleActionChanges
        || [control, randomized].some(k => result.results[k].scheduledReads.reads !== result.results[k].scheduledReads.audits)))
        return refusal('impossible-cold-start-response');
      const drawDigest = digest(tasks.slice(binding.train).map(({ task }) => tape.draws[task.id]));
      // The model-based guard is the sole registered primary analysis. Its
      // paired draws are shared with the age control, never pooled with it.
      const replay = priced ? scoreReleasePaths(tasks, scopes, releaseRuns.get(primary), releaseRuns.get(legacy), modelEffect)
        : undefined;
      const pairs = replay ? modelEffect.pairs.map(pair => ({ ...pair, support: replay.supports.get(pair.taskId) }))
        : modelEffect.pairs;
      const experiment = { panelDigest, tenantId, head: releaseRuns.get(primary).head, pairs,
        ...(priced ? { runId: saved.runId, version: pricedReleaseRule } : {}) };
      const inference = summarizeReleaseExperiments([experiment]);
      if (!inference.valid) return refusal(inference.reason, { branch: primary });
      if (replay) {
        if (!near(replay.report.net, result.results[primary].realizedNet - result.results[legacy].realizedNet))
          return refusal('inconsistent-priced-release-delta');
        result.forecastContrast = { left: primary, right: legacy, ...replay.report };
        if (fork) {
          let sample, lock, outcome;
          try {
            lock = read('first-veto.json');
            if (routed) outcome = read('routed-outcome.json');
            sample = scoreFirstVeto({ tasks, scopes, current: releaseRuns.get(primary), legacy: releaseRuns.get(legacy),
              report: replay.report, legacyPairs: result.results[legacy].modelRelease.pairs,
              meter: resources[legacy].evaluationMeter,
              route: routed ? { outcome, referenceOpen, referenceEnd } : undefined,
              panelDigest, runId: saved.runId, lock, shadowMode: shadow, otherOpens, pricedEnd, declarations });
            if (shadow) checkShadowLock(lock.shadow, sample.pair, pricedOpen);
          } catch (error) {
            return refusal('unmatched-first-veto', { detail: error.message });
          }
          const forkInference = summarizeFirstVetoes([sample], { validateOnly: shadow });
          if (!forkInference.valid) return refusal(forkInference.reason);
          result.firstVeto = { sample, inference: shadow ? null : forkInference, independentTimingVerified: false,
            ...(shadow ? { shadow: lock.shadow, learningStatus: 'requires-pinned-registry' } : {}),
            ...(routed ? { route: lock.route, outcome, randomizedReference: legacy } : {}),
            primary: routed && lock.route.selected === 'priced' ? primary : legacy, selectorBranch: primary,
            hostOrder: routed ? 'selected-path-first' : shadow ? 'priced-first' : 'priced-priors-before-other-paired-open-receipts',
            promotionAuthorized: false };
        }
      }
      result.releaseTrial = { version: priced ? pricedReleaseRule : releaseRule, primary, control: randomized,
        tapeDigest: saved.trialTapeDigest, drawDigest, ageReachability: reachability,
        usedDraws: fork ? tasks.slice(binding.train).map(({ task }) => tape.draws[task.id])
          : pairs.map(p => tape.draws[p.taskId]),
        ...(priced ? { priorBarrier: 'matched-host-prior-and-meter', independentTimingVerified: false } : {}),
        assignmentsMatched: true, experiment, inference };
    }
    const trialScores = new Map();
    for (const [key, trialRun] of trials) {
      const score = audit(trialRun, panelSignals, tape.draws, trials.size);
      if (!score.identifiable) return { ...score, branch: key, programComparison, promotionAuthorized: false };
      const { rows, ...summary } = score;
      trialScores.set(key, score);
      // Keep the experiment out of every deterministic matrix contrast.
      result.results[key] = { ...summary, head: trialRun.head,
        tape: { digest: saved.trialTapeDigest, assignmentsMatched: true, independentRandomnessVerified: false } };
    }
    if (trialScores.size >= 2) {
      const paired = compareTrialChannels(trialScores);
      if (paired.identifiable === false) return paired;
      result.signalTrialContrast = paired;
    }
    const allocations = [];
    if (directed) allocations.push(['allocationContrast', 'full/value/directed-trial']);
    if (downstream) allocations.push(['downstreamContrast', 'full/value/downstream-trial']);
    for (const [name, key] of allocations) {
      const pair = compareTrialChannels(trialScores, key, 'full/value/renewing-trial');
      if (pair.identifiable === false) return pair;
      const failure = bindSwitches(pair, trialScores, trials);
      if (failure) return failure;
      result[name] = pair;
    }
    if (downstream) {
      const pair = compareAllocations(trialScores, trials);
      if (pair.identifiable === false) return pair;
      result.downstreamVsDirected = pair;
    }
    // Both early and final inventories are privileged host observations.
    // Only the scorer sees the unpurchased early inputs. Coverage indicates
    // which failure modes this calendar can actually exercise.
    if (staggered) result.releaseCoverage = scopes.map(scope => {
      const cells = [0, 0, 0, 0];
      let revisions = 0;
      for (const { task, baseline, earlyFiles, files } of tasks) {
        if (task.phase !== 'eval') continue;
        const early = Number(earlyFiles[scope] !== baseline[scope]);
        const final = Number(files[scope] !== baseline[scope]);
        cells[2 * early + final]++;
        if (earlyFiles[scope] !== files[scope]) revisions++;
      }
      return { scope, windows: sum(cells), revisedBytes: revisions,
        unchanged: cells[0], delayedChange: cells[1], reverted: cells[2], stillChanged: cells[3],
        delayedChangePresent: cells[1] > 0, reversionPresent: cells[2] > 0,
        evaluatorOnly: true };
    });
    const provenance = { binding: declared, panelDigest, panelDigestPinned: expectedPanelDigest !== undefined,
      ...(staggered ? { earlyVisibility: isolated ? 'matched-host-inventory' : 'no-host-inventory' } : {}),
      programComparison, resources, permissionScope: 'local-two-file-replay',
      computeBudgetMatched: hasBaseline, unseenTransferEstablished: false, promotionAuthorized: false };
    if (!hasBaseline) return { ...result, ...provenance, resourceEvidence: 'missing-open-baseline' };
    for (const [key, score] of Object.entries(result.results)) {
      Object.assign(score, measuredNets(score, resources[key].measured));
    }
    const recordedTrials = [...(result.ageContrasts ?? []), result.forecastContrast, result.signalTrialContrast, result.allocationContrast,
      result.downstreamContrast, result.downstreamVsDirected].filter(Boolean);
    for (const contrast of [...result.learning, ...result.acquisition, ...(result.signalContrasts ?? []), ...recordedTrials]) {
      const a = result.results[contrast.left], b = result.results[contrast.right];
      contrast.measuredNet = a.measuredNet - b.measuredNet;
      contrast.measuredLifetimeNet = a.measuredLifetimeNet - b.measuredLifetimeNet;
      if (contrast.split) {
        const split = contrast.split;
        const costs = side => resources[side].evaluationMeter.map(m => .001 * m.cpuMs + .0001 * m.wallMs);
        const right = costs(contrast.right);
        const delta = costs(contrast.left).map((cost, i) => cost - right[i]);
        if (contrast === result.downstreamVsDirected)
          split.measuredNetBefore = split.netBefore - sum(delta.slice(0, split.index));
        split.measuredNetAtDecision = split.netAtDecision - delta[split.index];
        split.measuredLaterNet = split.laterNet === null ? null : split.laterNet - sum(delta.slice(split.index + 1));
      }
    }
    for (const [name] of allocations) {
      const pair = result[name];
      const report = result.results[pair.left].allocation;
      if (!report?.informationAblation?.path) return refusal('missing-allocation-ablation');
      pair.diagnostics = describeAllocation(pair, report, provenance.panelDigestPinned, result.results[pair.left].signalAllocation);
    }
    if (downstream) {
      // Both comparisons used the same independently recorded renewing arm.
      // Their difference must recover the direct contrast, including costs.
      const direct = result.downstreamVsDirected;
      const closes = (x, y) => Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= 1e-9;
      for (const field of ['net', 'verifiedGoalDelta', 'costDelta', 'integratedNet', 'measuredNet', 'measuredLifetimeNet'])
        if (!closes(direct[field], result.downstreamContrast[field] - result.allocationContrast[field]))
          return refusal('inconsistent-allocation-contrasts', { field });
      const split = direct.split;
      if (split && !closes(direct.measuredNet, split.measuredNetBefore + split.measuredNetAtDecision + (split.measuredLaterNet ?? 0)))
        return refusal('inconsistent-allocation-metered-split');
      const diagnostics = describeDownstream(direct, result.results[direct.left], result.results[direct.right],
        resources, provenance.panelDigestPinned);
      if (diagnostics.identifiable === false) return diagnostics;
      direct.diagnostics = diagnostics;
    }
    return { ...result, ...provenance, resourceEvidence: 'verified-host-and-actor-deltas' };
  } catch (error) {
    return refusal(error?.code === 'ENOENT' ? 'incomplete-release-archive' : 'invalid-release-archive');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [file, ...flags] = process.argv.slice(2);
  const requireTrial = flags.includes('--require-paired-query-trial');
  const requireRenewal = flags.includes('--require-renewing-channel');
  const requireGuard = flags.includes('--require-guarded-query');
  const requireDirected = flags.includes('--require-directed-query');
  const requireDownstream = flags.includes('--require-downstream-query');
  const requireRelease = flags.includes('--require-signal-release-trial');
  const requireForecast = flags.includes('--require-forecast-release');
  const requireFirstVeto = flags.includes('--require-first-veto');
  const pin = flags.find(f => f.startsWith('--panel-sha256='));
  if (flags.length !== [requireTrial, requireRenewal, requireGuard, requireDirected, requireDownstream, requireRelease, requireForecast, requireFirstVeto, pin].filter(Boolean).length
    || pin && !/^--panel-sha256=[a-f0-9]{64}$/.test(pin)) throw Error('invalid archive scoring options');
  const input = statSync(file).isDirectory() ? null : JSON.parse(readFileSync(file, 'utf8'));
  if (input !== null && flags.length) throw Error('trial binding requires an archive directory');
  const result = input === null ? scoreAdaptiveArchive(file, { requireTrial, requireRenewal, requireGuard, requireDirected, requireDownstream, requireRelease, requireForecast, requireFirstVeto,
    expectedPanelDigest: pin?.split('=')[1] })
    : Array.isArray(input) ? compareAdaptiveWindows(input) : scoreFileAdaptiveWindow(input);
  console.log(JSON.stringify(result, null, 2));
  if (!result.identifiable) process.exitCode = 1;
}
