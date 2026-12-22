// Reopen every archive in the requested prefix. No report, event sample
// or list of favorable pairs supplied by the actor is ever an input.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { scoreAdaptiveArchive } from './score-file-adaptive-window.mjs';
import { summarizeReleaseExperiments, summarizeFirstVetoes, shadowFeasibility } from './lib/score-release-inference.mjs';
import { releaseRule, pricedReleaseRule } from './lib/score-age-guard.mjs';
import { summarizeFrozenErrors } from './lib/score-release-forecast.mjs';
import { shadowRule, createShadowAudit, describeShadowDecisions } from './lib/score-shadow-veto.mjs';
import { routeRule } from './lib/score-release-fork.mjs';
import { createRouteAudit, summarizeRoutes } from './lib/score-veto-router.mjs';

const legacyRegistry = 'signal-release-registry.v1';
const pricedRegistry = 'signal-release-registry.v2';
const forkRegistry = 'signal-release-registry.v3';
const shadowRegistry = 'signal-release-registry.v4';
const routeRegistry = 'signal-release-registry.v5';
const isSha = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const refusal = (reason, index) => ({ valid: false, reason, identifiable: false,
  inferenceReady: false, contrasts: null, promotionAuthorized: false,
  ...(index === undefined ? {} : { experimentIndex: index }) });

// Descriptive, paired policy comparison over the entire calendar. A veto
// has no assignment propensity. It can never enter randomized inference.
function summarizePricing(reports, forecasts) {
  const totals = { matchedDates: 0, net: 0, measuredNet: 0, measuredLifetimeNet: 0,
    changedActions: 0, changedReads: 0, verifiedGoalDelta: 0, vetoes: 0,
    vetoDatesWithOldPurchase: 0, vetoDatesDelta: 0, vetoedPaymentLow: 0, vetoedPaymentHigh: 0,
    vetoesWithPositiveLowerBound: 0, vetoesWithNegativeUpperBound: 0 };
  const learning = { assumption: reports[0].contrast.conditionalLearning.assumption, count: 0, low: 0, high: 0 };
  let noRemainingReadAfterPayment = 0, unchangedPaths = 0, losingPaths = 0;
  const losses = [];
  for (const [index, { panel, contrast }] of reports.entries()) {
    for (const key of Object.keys(totals)) {
      if (!Number.isFinite(contrast[key])) throw Error('missing matched contrast');
      totals[key] += contrast[key];
    }
    for (const key of ['count', 'low', 'high']) learning[key] += contrast.conditionalLearning[key];
    if (!contrast.firstDivergence) unchangedPaths++;
    if (contrast.net < -1e-9) losingPaths++;
    for (const row of contrast.opportunities) if (row.noRemainingReadAfterPayment) noRemainingReadAfterPayment++;
    for (const row of contrast.rows) {
      if (losses.length < 5 && row.delta < -1e-9) losses.push({ index, panel, ...row });
    }
  }
  return { unit: 'work-credit', aggregation: 'sum over registered histories including repetitions',
    left: reports[0].contrast.left, right: reports[0].contrast.right,
    ...totals, unchangedPaths, losingPaths, firstLosses: losses, noRemainingReadAfterPayment,
    conditionalLearning: learning, calibration: { errorSign: 'prediction-minus-realized',
      ...summarizeFrozenErrors(forecasts) },
    interpretation: 'descriptive matched paths including downstream differences in quota and history',
    causalVetoEffectIdentifiable: false, promotionAuthorized: false };
}

// The policy comparisons reuse the same two executions. For research
// expenditure count every physical program in the panel exactly once.
function collectionCost({ results, resources }) {
  const names = Object.keys(results).sort();
  if (names.length !== 20 || !equal(names, Object.keys(resources).sort())) throw Error('unmatched route meters');
  const cost = { branches: names.length, actionAttempts: 0, earlyReads: 0,
    cpuMs: 0, wallMs: 0, contractCost: 0, simulatedWaiting: 0 };
  for (const key of names) {
    const score = results[key], reads = score.budget.spent;
    if (!Number.isSafeInteger(reads) || reads < 0 || score.training.costs.information !== 0
      || Math.abs(score.costs.information - .4 * reads) > 1e-9) throw Error('unmatched route reads');
    cost.earlyReads += reads;
    for (const [phase, sample] of [['train', score.training], ['eval', score]]) {
      const { cpuMs, wallMs } = resources[key].measured[phase];
      const { action, total, waiting } = sample.costs;
      if (sample.samples !== (phase === 'train' ? 10 : 21) || action !== sample.samples
        || ![cpuMs, wallMs, action, total, waiting].every(n => Number.isFinite(n) && n >= 0))
        throw Error('invalid collection cost');
      cost.actionAttempts += action;
      cost.cpuMs += cpuMs;
      cost.wallMs += wallMs;
      cost.contractCost += total;
      cost.simulatedWaiting += waiting;
    }
  }
  return cost;
}

// The comparison scorer has already read the raw bytes and checked the
// original query, action and operation receipts on both paths. Preserve
// paired outcomes even when the guarded lottery produced no read.
function routeObservation(report) {
  const { sample: { pair }, route: record, shadow, outcome } = report.firstVeto;
  const { rows, left, right } = report.forecastContrast;
  const suffix = pair ? rows.slice(pair.evalIndex) : [];
  const total = (dates, side) => dates.reduce((s, day) => s + day[side].net, 0);
  function observed(branch, side) {
    const score = report.results[branch];
    const { train, eval: evaluation } = report.resources[branch].measured;
    const goals = rows.reduce((s, day) => s + day[side].goal, 0);
    const reads = rows.filter(day => day[side].read !== 'none').length;
    const net = total(rows, side);
    if (rows.length !== 21 || goals !== score.verifiedGoalCount || reads !== score.budget.spent
      || Math.abs(net - score.realizedNet) > 1e-9) throw Error('unmatched route outcome');
    return { goals, reads, net, measuredLifetimeNet: score.measuredLifetimeNet,
      cpuMs: train.cpuMs + evaluation.cpuMs, wallMs: train.wallMs + evaluation.wallMs };
  }
  const feedback = pair ? { input: pair.policyInput, priorId: pair.priorId, decisionId: pair.decisionId,
    index: shadow.index, estimates: {
      allHistory: record.plans.allHistory.gain, recent: record.plans.recent.gain,
      shuffledAllHistory: record.plans.shuffled.allHistoryGain, shuffledRecent: record.plans.shuffled.recentGain,
    },
    guardedNet: total(suffix, 'old'), pricedNet: total(suffix, 'current') } : null;
  const prefix = rows.slice(0, rows.length - suffix.length);
  if (prefix.some(({ old, current }) => old.action !== current.action || old.read !== current.read))
    throw Error('unequal decisions before first veto');
  if (pair && (suffix.length !== pair.policyInput.remaining || suffix[0].taskId !== pair.taskId
    || suffix[1]?.taskId !== pair.successorId
    || Math.abs(feedback.guardedNet - (pair.firstNet + pair.successorNet + pair.tailNet)) > 1e-9
    || suffix[0].old.arm !== pair.arm || suffix[0].current.read !== 'none'))
    throw Error('unmatched routed suffix');
  const { start, end } = shadow.restore;
  const overhead = { cpuMs: (end.user - start.user + end.system - start.system) / 1000, wallMs: end.wall - start.wall };
  function segment(days) {
    const result = { dates: days.length, goals: 0, reads: 0, net: 0,
      changedActions: 0, changedQueries: 0, changedGoals: 0 };
    for (const { old, current } of days) {
      result.goals += old.goal - current.goal;
      result.reads += Number(old.read !== 'none') - Number(current.read !== 'none');
      result.net += old.net - current.net;
      result.changedActions += Number(old.action !== current.action);
      result.changedQueries += Number(old.read !== current.read);
      result.changedGoals += Number(old.goal !== current.goal);
    }
    return result;
  }
  const segments = { prefix: segment(prefix), first: segment(suffix.slice(0, 1)),
    successor: segment(suffix.slice(1, 2)), tail: segment(suffix.slice(2)) };
  return { panel: report.binding.panel, record, feedback, arm: pair?.arm ?? null, overhead,
    segments, collection: collectionCost(report),
    guarded: observed(right, 'old'), priced: observed(left, 'current'), outcome };
}

export function scoreReleaseRegistry(path, expectedDigest) {
  return readRegistry(path, expectedDigest);
}

// Deliberately separate from the scoring API. A prefix cannot be presented
// as a complete study, even when every previous archive has been admitted.
export function recoverShadowPrefix(path, expectedDigest, directory, panelDigest) {
  const result = readRegistry(path, expectedDigest, { root: realpathSync(directory), panelDigest });
  if (!result.recovered) throw Error('shadow recovery refused: ' + (result.reason ?? 'invalid prefix')
    + (result.experimentIndex === undefined ? '' : ' at index ' + result.experimentIndex));
  return result.recovered;
}

function readRegistry(path, expectedDigest, request) {
  if (!isSha(expectedDigest)) return refusal('external-registry-digest-required');
  let index;
  try {
    const file = resolve(path), info = statSync(file);
    if (!info.isFile() || info.size > 4 * 1024 * 1024) return refusal('invalid-release-registry-size');
    const bytes = readFileSync(file);
    const registryDigest = createHash('sha256').update(bytes).digest('hex');
    if (registryDigest !== expectedDigest) return refusal('unexpected-registry-digest');
    const registry = JSON.parse(bytes), { version, runs } = registry;
    const routed = version === routeRegistry;
    const shadow = routed || version === shadowRegistry;
    const fork = shadow || version === forkRegistry;
    const priced = version === pricedRegistry || fork;
    if ((!priced && version !== legacyRegistry) || !equal(registry, { version, runs })
      || !Array.isArray(runs) || !runs.length || runs.length > 10_000)
      return refusal('invalid-release-registry');
    const stop = request ? runs.findIndex(row => row?.panelDigest === request.panelDigest) : runs.length;
    if (request && (!shadow || stop < 0)) return refusal('missing-shadow-registration');
    const randomized = priced ? 'full/value/priced-trial' : 'full/value/guarded-trial';
    const reports = [], forecasts = [], forks = [];
    const slots = [], feedback = [], heads = new Set();
    const audit = shadow ? createShadowAudit(registryDigest, runs.length) : undefined;
    const routeAudit = routed ? createRouteAudit(runs.length) : undefined;
    const routes = [], routeFeedback = [];
    const directories = new Set(), declarations = new Set(), tapes = new Set(), vectors = new Set();
    const runIds = new Set(), tapePins = new Set();
    let declaredContract;
    const draws = new Set(), histories = new Map(), experiments = [];
    const mechanism = { evaluable: 0, queryChanges: 0, possibleActionChanges: 0, unchangedRules: 0 };
    let actionChanges = 0, preferenceChanges = 0;
    let contract, reachability, currentProgram = true;
    for (const [i, entry] of runs.entries()) {
      index = i;
      const { directory, panelDigest } = entry ?? {};
      if (!equal(entry, { directory, panelDigest }) || typeof directory !== 'string' || !directory.trim()
        || !isSha(panelDigest)) return refusal('invalid-release-registration', i);
      const root = realpathSync(resolve(dirname(file), directory));
      if (!statSync(root).isDirectory() || directories.has(root) || declarations.has(panelDigest))
        return refusal('duplicate-or-invalid-release-registration', i);
      directories.add(root);
      declarations.add(panelDigest);
      if (shadow) {
        // Check the complete schedule without opening any future tape,
        // outcome, score, or policy snapshot. Later slots must be unused.
        const bytes = readFileSync(resolve(root, 'panel.json'));
        const panel = JSON.parse(bytes);
        if (createHash('sha256').update(bytes).digest('hex') !== panelDigest
          || panel.shadowVeto !== shadowRule || panel.firstVeto !== 'first-veto.v1'
          || (routed ? panel.routeVeto !== routeRule : Object.hasOwn(panel, 'routeVeto'))
          || typeof panel.runId !== 'string' || !/^[a-f0-9]{32}$/.test(panel.runId) || runIds.has(panel.runId)
          || !['staggered-eslint-late', 'staggered-webpack-late'].includes(panel.panel)
          || !isSha(panel.input) || !isSha(panel.tape)
          || !isSha(panel.trialTapeDigest) || tapePins.has(panel.trialTapeDigest))
          return refusal('invalid-shadow-panel', i);
        runIds.add(panel.runId);
        tapePins.add(panel.trialTapeDigest);
        const { panel: calendar, input: inputHash, tape: actionHash, trialTapeDigest, runId, ...common } = panel;
        declaredContract ??= common;
        if (!equal(declaredContract, common)) return refusal('different-shadow-contract', i);
        slots.push({ root, panelDigest, panel: calendar });
        if (i >= stop) {
          if (i === stop && request.root !== root) return refusal('wrong-shadow-directory', i);
          if (!equal(readdirSync(root).sort(), ['panel.json', 'trial-tape.json']))
            return refusal('out-of-order-shadow-collection', i);
          continue;
        }
      }
      const result = admit(i, root, panelDigest);
      if (result.valid === false) return result;
      if (request) feedback.push(result.feedback);
      if (request && routed) routeFeedback.push(result.routeFeedback);
    }

    function admit(i, root, panelDigest) {
      const report = scoreAdaptiveArchive(root, { requireRelease: true, requireForecast: priced,
        requireFirstVeto: fork, expectedPanelDigest: panelDigest });
      if (!report.identifiable) return refusal(report.reason ?? 'invalid-release-archive', i);
      if (request && (!report.programComparison.matches || report.resources[randomized].actor.node !== process.version))
        return refusal('different-shadow-recovery-runtime', i);
      const trial = report.releaseTrial;
      if (fork !== !!report.firstVeto || shadow !== !!report.firstVeto?.shadow || routed !== !!report.firstVeto?.route)
        return refusal('mixed-first-veto-archives', i);
      if (!report.panelDigestPinned || report.panelDigest !== panelDigest || !report.computeBudgetMatched
        || report.resourceEvidence !== 'verified-host-and-actor-deltas'
        || report.earlyVisibility !== 'matched-host-inventory' || trial?.version !== (priced ? pricedReleaseRule : releaseRule)
        || trial.primary !== randomized || !trial.assignmentsMatched || trial.experiment.panelDigest !== panelDigest)
        return refusal('unverified-release-archive', i);
      const { program, study, train, evaluation, informationBudget, taskBudget, modelTokens,
        actionAttempts, panel, input, catalog, tape } = report.binding;
      const row = { program, study, train, evaluation, informationBudget, taskBudget, modelTokens,
        ...(fork ? { analysis: report.binding.analysis, signalAllocation: report.binding.signalAllocation ?? null,
          downstreamAllocation: report.binding.downstreamAllocation ?? null } : {}),
        actionAttempts, permissionScope: report.permissionScope, node: report.resources[randomized].actor.node };
      contract ??= row;
      reachability ??= trial.ageReachability;
      if (!equal(contract, row) || !equal(reachability, trial.ageReachability))
        return refusal('different-release-program-or-budget', i);
      currentProgram &&= report.programComparison.matches;

      // Catch a copied vector even when wrapped in new panel metadata, or
      // when only unused entries were redrawn. Reject collisions conservatively.
      if (tapes.has(trial.tapeDigest) || vectors.has(trial.drawDigest))
        return refusal('repeated-release-tape', i);
      tapes.add(trial.tapeDigest);
      vectors.add(trial.drawDigest);
      for (const draw of trial.usedDraws) {
        if (draws.has(draw)) return refusal('repeated-release-draw', i);
        draws.add(draw);
      }
      const effect = report.results[randomized].modelRelease;
      if (fork) {
        const { sample, hostOrder } = report.firstVeto;
        if (hostOrder !== (routed ? 'selected-path-first' : shadow ? 'priced-first' : 'priced-priors-before-other-paired-open-receipts')
          || sample.runId !== trial.experiment.runId
          || sample.panelDigest !== panelDigest || sample.selectorHead !== trial.experiment.head
          || sample.head !== report.results['full/value/guarded-trial'].head
          || trial.usedDraws.length !== evaluation)
          return refusal('unbound-first-veto', i);
        if (heads.has(sample.head) || heads.has(sample.selectorHead) || sample.head === sample.selectorHead)
          return refusal('duplicate-first-veto-head', i);
        heads.add(sample.head);
        heads.add(sample.selectorHead);
        if (!request) forks.push(shadow ? { ...sample, shadow: report.firstVeto.shadow } : sample);
      }
      if (priced) {
        if (trial.priorBarrier !== 'matched-host-prior-and-meter' || !report.forecastContrast || report.forecastContrast.left !== randomized
          || report.forecastContrast.right !== 'full/value/guarded-trial'
          || effect.calibration.rows.length !== trial.experiment.pairs.length + report.forecastContrast.vetoes)
          return refusal('unmatched-priced-forecasts', i);
        if (!request) {
          forecasts.push(...effect.calibration.rows);
          reports.push({ panel, contrast: report.forecastContrast });
        }
      }
      for (const key of Object.keys(mechanism)) mechanism[key] += effect.mechanism[key];
      actionChanges += effect.sensitivity.actionChanges;
      preferenceChanges += effect.sensitivity.preferenceChanges;
      // Never count one historical calendar as several independent tasks.
      // Machine timing can vary. Compare only the fixed contract outcomes.
      const controls = report.ageContrasts.map(({ left, right, net, verifiedGoalRateDelta, pairs }) =>
        ({ left, right, net, verifiedGoalRateDelta, pairs }));
      const history = { panel, input, catalog, tape, controls };
      const prior = histories.get(panel);
      if (prior && !equal(prior.history, history)) return refusal('inconsistent-fixed-history', i);
      histories.set(panel, { history, repetitions: (prior?.repetitions ?? 0) + 1 });
      if (!request) experiments.push(trial.experiment);
      if (shadow) {
        try {
          const route = routed ? routeObservation(report) : undefined;
          if (routed) {
            routeAudit.accept(route);
            if (!request) routes.push(route);
          }
          const feedback = audit.accept({ ...report.firstVeto.sample, shadow: report.firstVeto.shadow }, route);
          return { feedback, ...(routed ? { routeFeedback: route.feedback } : {}) };
        }
        catch { return refusal(routed ? 'unmatched-route-learning-history' : 'unmatched-shadow-learning-history', i); }
      }
      return {};
    }

    if (request) {
      // A session consumes only the next registered archive. All dedup
      // sets and the independent replay stay local. Failure poisons it.
      let failed = false;
      function advance() {
        const { index: i } = audit.status();
        if (failed || i >= slots.length) throw Error('shadow session closed');
        failed = true;
        const { root, panelDigest } = slots[i];
        const result = admit(i, root, panelDigest);
        if (result.valid === false) throw Error('shadow collection refused at ' + i + ': ' + result.reason);
        failed = false;
        return { ...audit.status(), feedback: result.feedback, checkpoint: audit.checkpoint(),
          ...(routed ? { routeFeedback: result.routeFeedback, routeCheckpoint: routeAudit.checkpoint(),
            ...(i + 1 === slots.length ? { finalRouteSnapshot: routeAudit.snapshot() } : {}) } : {}),
          ...(i + 1 === slots.length ? { finalSnapshot: audit.snapshot() } : {}), next: slots[i + 1] };
      }
      return { recovered: { ...audit.status(), feasibility: shadowFeasibility(runs.length),
        ...(routed ? { routeFeedback, routeSnapshot: routeAudit.snapshot() } : {}),
        feedback, snapshot: audit.snapshot(), advance } };
    }
    const verified = audit?.status();
    const inference = summarizeReleaseExperiments(experiments);
    if (!inference.valid) return inference;
    const primary = fork ? summarizeFirstVetoes(forks) : inference;
    if (!primary.valid) return primary;
    if (fork) {
      const split = primary.learning.trainingRuns;
      const schedule = runs.map(({ panelDigest }, i) => ({ panelDigest, phase: i < split ? 'training' : 'evaluation',
        panel: reports[i].panel, taskId: forks[i].pair?.taskId ?? null, funnel: forks[i].funnel,
        head: forks[i].head, selectorHead: forks[i].selectorHead }));
      const seen = new Set(schedule.slice(0, split).map(row => row.panel));
      primary.learning.schedule = schedule;
      if (shadow) primary.learning.shadow = { ...describeShadowDecisions(primary.learning, verified, contract),
        feasibility: shadowFeasibility(runs.length) };
      primary.learning.repeatedTrainingCalendars = schedule.slice(split).filter(row => seen.has(row.panel)).length;
      const observed = forks.flatMap(row => row.pair ? [row.pair.calibration] : []);
      const { randomized: overall, byArm } = summarizeFrozenErrors(observed);
      primary.firstVetoCalibration = { forecastVersion: pricedReleaseRule, behaviorVersion: releaseRule,
        errorSign: 'prediction-minus-realized', overall, byArm };
    }
    const approvedMechanism = { ...mechanism,
      sameDrawReplay: { evaluatorOnly: true, actionChanges, preferenceChanges } };
    const reference = { ...primary, registryDigest, registryVersion: version, contract, currentProgram,
      ...(fork ? { pricedStarts: { ...inference, mechanism: approvedMechanism, primary: randomized,
          interpretation: 'separate exploratory family on approved starts' },
        assignmentDeduplication: 'entire registered tape, once per date',
        firstVetoSelection: 'earliest nonpositive rounded priced prior', selectorBranch: randomized }
        : { mechanism: approvedMechanism }),
      ...(priced ? { forecastContrast: summarizePricing(reports, forecasts),
        priorBarrier: 'matched-host-prior-and-meter', independentTimingVerified: false } : {}),
      histories: [...histories.values()], distinctHistories: histories.size,
      primary: fork ? 'full/value/guarded-trial' : randomized, ageReachability: reachability,
      registryPinned: true, preregistrationTimeVerified: false, unseenTransferEstablished: false };
    if (!routed) return reference;
    // The v1 conditional inference remains a separate research question.
    // The route itself is deterministic and has no off-policy support for
    // an unexecuted alternative. Both paths here were actually collected.
    return { valid: true, primary: routeRule, registryDigest, registryVersion: version, registryPinned: true,
      currentProgram, contract, prefixHead: verified.prefixHead, cursor: verified.index,
      routing: summarizeRoutes(routes), reference,
      identifiable: false, inferenceReady: false, contrasts: null, reason: 'paired-replay-only',
      independentTimingVerified: false, preregistrationTimeVerified: false,
      promotionAuthorized: false, unseenTransferEstablished: false };
  } catch (error) {
    return refusal(error?.code === 'ENOENT' ? 'missing-release-registration' : 'invalid-release-registration', index);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [path, pin, ...extra] = process.argv.slice(2);
  if (!path || extra.length || !/^--registry-sha256=[a-f0-9]{64}$/.test(pin))
    throw Error('expected <registry.json> --registry-sha256=<external digest>');
  const report = scoreReleaseRegistry(path, pin.split('=')[1]);
  console.log(JSON.stringify(report, null, 2));
  if (!report.valid) process.exitCode = 1;
}
