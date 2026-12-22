// Single-execution study. Only the selected calendar is ever executed.
// No alternative trajectory, self-reported utility or modelled outcome is
// admissible as learning feedback. Never score an incomplete prefix.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { scoreSingleArchive } from '../score-file-adaptive-window.mjs';
import { adaptiveReleasePanel, chronologicalBinding, chronologicalPanels, firstVetoAnalysisDigest } from './adaptive-release-panel.mjs';
import { createHistoryTransfer } from './score-history-transfer.mjs';
import { scorePairedSources } from './score-paired-source.mjs';
import { settleHistoryReview } from './score-history-acquisition.mjs';
import { preparePriorSelection, verifyPriorSelection } from './score-history-selection.mjs';
import { createSingleReplay } from './score-single-memory.mjs';
import { createSingleSupport } from './score-single-support.mjs';
import { singleFamily, adaptiveFamily, singleFeasibility, summarizeSingleContrasts } from './score-single-contrasts.mjs';
import { summarizeRouteHorizons } from './score-route-horizons.mjs';
import { summarizeSelectedReleases } from './score-release-inference.mjs';
import { pricedReleaseRule, releaseRule } from './score-age-guard.mjs';

const versions = new Map([['single-route-registry.v1', 'single-route.v1'], ['single-route-registry.v2', 'single-route.v2']]);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = value => sha(JSON.stringify(value));
const isSha = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const requireFact = (ok, code) => { if (!ok) throw Error(code); };
const validTime = t => Number.isFinite(t) && t >= 0;
const validCpu = t => Number.isSafeInteger(t) && t >= 0;
const cpu = ({ user, system }) => user + system;
const ordered = (a, b) => validTime(a.wall) && validTime(b.wall) && a.wall <= b.wall
  && ['user', 'system'].every(k => validCpu(a.hostCpu[k]) && validCpu(b.hostCpu[k]) && a.hostCpu[k] <= b.hostCpu[k]);
const clock = ({ hostCpu: { user, system }, wall }) => ({ hostCpu: { user, system }, wall });
const restoredClock = ({ user, system, wall }) => ({ hostCpu: { user, system }, wall });
const armNames = ['guarded', 'priced'];
const tariff = (cpuMs, wallMs) => cpuMs * .001 + wallMs * .0001;
const money = n => Math.round(20 * n) / 20;

function schedule(path, expectedDigest) {
  const file = realpathSync(path);
  requireFact(isSha(expectedDigest) && statSync(file).size <= 4 * 1024 * 1024, 'invalid-single-registry');
  const bytes = readFileSync(file);
  requireFact(sha(bytes) === expectedDigest, 'unmatched-registry-digest');
  const manifest = JSON.parse(bytes), { runs, version: scheme, supportTarget } = manifest;
  const version = versions.get(scheme);
  const chronological = manifest.history === 'release-history.v1';
  const prospective = chronological && manifest.priorSelection === 'prior-selection.v1';
  const tracking = prospective && manifest.memoryTracking === 'switching-memory.v1';
  const monitored = tracking && manifest.sourceSelection === 'paired-source.v2';
  const paired = monitored || tracking && manifest.sourceSelection === 'paired-source.v1';
  const optional = chronological ? { history: manifest.history, ...(prospective ? { priorSelection: manifest.priorSelection } : {}),
    ...(tracking ? { memoryTracking: manifest.memoryTracking } : {}),
    ...(paired ? { sourceSelection: manifest.sourceSelection } : {}) }
    : Object.hasOwn(manifest, 'supportTarget') ? { supportTarget } : {};
  if (chronological) requireFact(version === 'single-route.v2' && runs?.length === chronologicalPanels.length,
    'invalid-history-schedule');
  requireFact(version && equal(manifest, { version: scheme, runs, ...optional }) && Array.isArray(runs)
    && runs.length > 0 && runs.length <= 10_000, 'invalid-single-schedule');
  const roots = new Set(), ids = new Set(), pins = new Set(), panels = new Map();
  const analysis = firstVetoAnalysisDigest();
  return runs.map((entry, index) => {
    const { directory, panelDigest } = entry;
    requireFact(equal(entry, { directory, panelDigest }) && typeof directory === 'string'
      && directory.trim() && isSha(panelDigest), 'invalid-single-registration');
    const registryRoot = realpathSync(dirname(file));
    requireFact(!isAbsolute(directory), 'single-registration-must-be-relative');
    const root = realpathSync(resolve(registryRoot, directory));
    const rel = relative(registryRoot, root);
    requireFact(rel && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel),
      'single-registration-outside-registry');
    const data = readFileSync(join(root, 'panel.json'));
    const panelData = JSON.parse(data), { runId, panel, trialTapeDigest } = panelData;
    requireFact(chronological ? panel === chronologicalPanels[index]
      : ['staggered-eslint-late', 'staggered-webpack-late'].includes(panel), 'unregistered-or-misordered-calendar');
    requireFact(!roots.has(root) && !ids.has(runId) && !pins.has(trialTapeDigest) && sha(data) === panelDigest
      && typeof runId === 'string' && /^[a-f0-9]{32}$/.test(runId) && isSha(trialTapeDigest),
    'duplicate-or-unbound-single-calendar');
    // Only public declarations are read for future registrations. Verify
    // their exact protocol before spending the first task budget.
    if (!panels.has(panel)) panels.set(panel, chronological ? chronologicalBinding(panel) : adaptiveReleasePanel(panel).binding);
    requireFact(equal(panelData, { ...panels.get(panel), earlyRelease: 'purchased-only.v1',
      signalPersistence: 'renewing-channel.v1', signalGuard: 'guarded-query.v1',
      signalRelease: 'paired-signal-release.v1', forecastRelease: 'paired-signal-release.v2',
      singleRoute: version, analysis, runId, signalTrial: 'paired-query.v1', trialTapeDigest }),
    'unmatched-single-declaration');
    roots.add(root); ids.add(runId); pins.add(trialTapeDigest);
    return { root, panel, panelDigest, runId, version, scheme, supportTarget, chronological, trialTapeDigest,
      prospective, tracking, paired, monitored, registryRoot };
  });
}

function readCalendar(slot, registryDigest, index, totalRuns, prefixHead, seen, history, commitment) {
  const { root, panelDigest, runId, panel, version } = slot;
  const expectedTransfer = commitment?.receipt.windowTransfer ?? history?.expect();
  const report = scoreSingleArchive(root, { expectedPanelDigest: panelDigest, expectedTransfer });
  requireFact(report.identifiable, report.reason ?? 'rejected-single-archive');
  const { binding, trajectory, score, proposal, selection, applied, open, finish, tape, resources } = report;
  const { train, evaluation } = binding;
  requireFact(resources.actor.node === process.version && train === 10 && evaluation === 21,
    'incompatible-single-runtime');
  const { plans, restored } = proposal;
  const { start, end } = restored;
  const stamp = ({ user, system, wall }) => ({ user, system, wall });
  requireFact(equal(restored, { start: stamp(start), end: stamp(end) })
    && ordered(restoredClock(start), restoredClock(end)) && ordered(restoredClock(end), open),
  'invalid-single-recovery-meter');
  const before = trajectory.events.slice(0, train);
  const changes = before.map(({ evidence: { raw: { baseline, observation } } }) =>
    (baseline.root === observation.files.root ? 0 : 2) + Number(baseline.secondary !== observation.files.secondary));
  const rootOnly = changes.filter(x => x === 2).length, secondOnly = changes.filter(x => x === 1).length;
  const context = rootOnly === secondOnly ? 'tie' : rootOnly > secondOnly ? 'root' : 'secondary';
  const contract = { candidates: { guarded: releaseRule, priced: pricedReleaseRule },
    metric: 'file-change.v1', evaluationTasks: 21, actionAttemptsPerTask: 1,
    modelTokens: 0, remainingReads: 10, perTask: binding.taskBudget, selection: binding.taskBudget,
    returnBounds: [-51.25, 173.25] };
  requireFact(plans.context === context && equal(proposal, { version, runId, panelDigest, index, totalRuns,
    registryDigest, prefixHead, restored, trainingHead: before.at(-1).hash, changes, contract, plans,
    ...(commitment ? { priorReceiptDigest: commitment.digest } : {}),
    ...(expectedTransfer ? { windowTransfer: proposal.windowTransfer } : {}), ...clock(proposal) }),
  'unbound-training-context');
  const { routeDraw: draw } = tape;
  // Independent integer draws may coincide. Bind identities and reject a
  // copied calendar of query tickets, never condition on a single draw value.
  const ticketSequence = digest(trajectory.events.slice(train).map(event => tape.draws[event.taskId]));
  requireFact(!seen.has(ticketSequence), 'reused-single-calendar-tape');
  seen.add(ticketSequence);
  const p = plans.probabilities.full;
  const selected = draw < p * 2 ** 48 ? 'guarded' : 'priced';
  const propensity = selected === 'guarded' ? p : 1 - p;
  requireFact(ordered(selection.start, proposal) && ordered(proposal, selection) && proposal.wall < selection.wall
    && equal(selection, { version, runId, panelDigest,
      start: { actorCpu: report.trainEnd.actorCpu, ...clock(selection.start) }, proposalDigest: digest(proposal),
      selected, propensity, routeDraw: draw, ...clock(selection) }), 'unmatched-single-assignment');
  const selectionCpuMs = (cpu(applied.hostCpu) + cpu(applied.actorCpu)
    - cpu(selection.start.hostCpu) - cpu(selection.start.actorCpu)) / 1000;
  const selectionWallMs = applied.wall - selection.start.wall;
  requireFact(selectionCpuMs >= 0 && selectionCpuMs <= binding.taskBudget.cpuMs
    && selectionWallMs <= binding.taskBudget.wallMs, 'selection-over-budget');
  const goals = score.verifiedGoalCount, reads = score.budget.spent;
  // Count every realized read, including ones not reflected in a success.
  const reward = (210 * goals - 45 * evaluation - 8 * reads) / 20;
  requireFact(score.training.costs.action === train && score.training.costs.information === 0
    && score.costs.action === evaluation && reads >= 0 && reads <= binding.informationBudget
    && Math.abs(score.costs.information - .4 * reads) < 1e-9
    && Math.abs(score.realizedNet - reward) < 1e-9, 'unmatched-single-cost-or-outcome');
  const feedback = { index, runId, context, selected, propensity, reward, head: trajectory.head };
  const head = digest([prefixHead, panelDigest, selection, applied, feedback]);
  const host = cpu(finish.hostCpu) - cpu(open.hostCpu), actor = cpu(finish.actorCpu) - cpu(open.actorCpu);
  const cpuMs = (host + actor) / 1000, wallMs = finish.wall - open.wall;
  const recoveryCpuMs = (cpu(end) - cpu(start)) / 1000, recoveryWallMs = end.wall - start.wall;
  const machineCost = tariff(cpuMs + recoveryCpuMs, wallMs + recoveryWallMs);
  const cost = { cpuMs, wallMs, recoveryCpuMs, recoveryWallMs, selectionCpuMs, selectionWallMs,
    actionAttempts: train + evaluation, earlyReads: reads, machineCost,
    trainingNet: score.training.realizedNet, evaluationNet: reward,
    meteredLifetimeNet: score.training.realizedNet + reward + score.training.costs.waiting + score.costs.waiting - machineCost };
  requireFact(Object.values(cost).every(Number.isFinite), 'invalid-single-meter');
  const { pairs, mechanism, version: policy } = score.modelRelease;
  requireFact(policy === applied.selectedRelease && policy === (selected === 'priced' ? pricedReleaseRule : releaseRule),
    'unmatched-release-version');
  const release = { runId, panelDigest, tenantId: trajectory.tenantId, version: policy, head: trajectory.head, pairs };
  const sensitivity = { paid: mechanism.evaluable, queryChanges: mechanism.queryChanges,
    possibleActionChanges: mechanism.possibleActionChanges, unchangedRules: mechanism.unchangedRules };
  const taskCosts = { training: score.training.costs, evaluation: score.costs };
  const forecasts = { beforeRead: score.priorBrier, afterDecision: score.brier };
  requireFact(Object.values(forecasts).every(x => Number.isFinite(x) && x >= 0 && x <= 1),
    'invalid-task-forecast-score');
  const terminal = history && trajectory.events.map(({ evidence: { raw: { baseline, observation } } }) =>
    2 * Number(baseline.root !== observation.files.root) + Number(baseline.secondary !== observation.files.secondary));
  return { draw, plans, feedback, head, panel, cost, goals, reads, categories: score.categories, taskCosts, forecasts,
    ...(commitment?.plan.sourceSelection
      ? { sourceCalibration: scorePairedSources(trajectory.events, policy, pairs, tape.draws) } : {}),
    ...(history ? { terminal, windowTransfer: proposal.windowTransfer,
      verifiedCalendar: { events: trajectory.events, calendar: binding.history, tickets: tape.draws } } : {}),
    policy, release, sensitivity, trainingHead: proposal.trainingHead, changes, proposalDigest: selection.proposalDigest };
}

function session(slots, registryDigest, diagnostics = false) {
  const replay = createSingleReplay(slots.length, slots[0].version), seen = new Set();
  const { prospective, tracking, paired, monitored, registryRoot } = slots[0];
  const history = slots[0].chronological ? createHistoryTransfer(diagnostics, prospective) : null;
  const support = createSingleSupport(slots.length, slots[0].version, slots[0].supportTarget);
  let index = 0, prefixHead = registryDigest, failed = false, pending, commitment;
  let bound = support?.report();
  function admit() {
    if (failed || index >= slots.length) throw Error('single registry closed');
    requireFact(!bound?.impossible, 'support-target-unreachable');
    failed = true;
    if (prospective && index === 3)
      commitment = verifyPriorSelection(registryRoot, pending.plan);
    const row = readCalendar(slots[index], registryDigest, index, slots.length, prefixHead, seen, history, commitment);
    replay.accept(row.plans, row.feedback);
    if (history) {
      const { events, calendar, tickets } = row.verifiedCalendar;
      history.accept(events, calendar, row.feedback.head, tickets, row.feedback.reward, commitment?.receipt.after.choice,
        tracking && commitment ? commitment.plan.decision.before.choice : undefined,
        paired && index === 3, monitored && index === 3);
      delete row.verifiedCalendar;
    }
    support?.observe(row);
    bound = support?.report();
    prefixHead = row.head;
    index++;
    if (prospective && index === 3)
      pending = preparePriorSelection(history, registryDigest, prefixHead, slots[index].panelDigest,
        tracking, paired, monitored);
    failed = false;
    return row;
  }
  const position = () => ({ index, prefixHead, totalRuns: slots.length, registryDigest,
    ...(prospective && index === 3 ? { priorSelection: { ...structuredClone(pending), registryRoot } } : {}),
    ...(history && index < slots.length ? { expectedTransfer: history.expect() } : {}),
    ...(bound ? { supportBound: structuredClone(bound) } : {}) });
  return { admit, position, snapshot: replay.snapshot, checkpoint: replay.checkpoint,
    report: () => history ? { temporalTransfer: history.report(registryDigest),
      ...(commitment ? { priorSelection: commitment } : {}) } : {} };
}

function requireUnstartedSuffix(slots, stop, verifyTickets = false) {
  for (const { root, trialTapeDigest } of slots.slice(stop)) {
    const files = readdirSync(root, { withFileTypes: true });
    requireFact(equal(files.map(f => f.name).sort(), ['panel.json', 'trial-tape.json'])
      && files.every(f => f.isFile()), 'partial-or-out-of-order-single-calendar');
    if (verifyTickets) {
      const file = join(root, 'trial-tape.json');
      requireFact(statSync(file).size < 65536 && sha(readFileSync(file)) === trialTapeDigest,
        'unmatched-unexecuted-ticket-digest');
    }
  }
}

// Recovery never reads any unexecuted arm. The initial external pin fixes
// the total, ordering and train/evaluation boundary even for a short prefix.
export function recoverSinglePrefix(path, expectedDigest, directory, panelDigest) {
  const slots = schedule(path, expectedDigest);
  const stop = slots.findIndex(s => s.panelDigest === panelDigest);
  requireFact(stop >= 0 && slots[stop].root === realpathSync(directory), 'unregistered-single-destination');
  requireUnstartedSuffix(slots, stop);
  const audit = session(slots, expectedDigest), history = [];
  for (let i = 0; i < stop; i++) {
    const { draw, plans, feedback, terminal, windowTransfer } = audit.admit();
    history.push({ draw, plans, feedback, terminal, windowTransfer });
  }
  function advance() {
    const { feedback, terminal, windowTransfer } = audit.admit();
    const position = audit.position(), next = slots[position.index];
    return { ...position, feedback, terminal, windowTransfer, next, snapshot: next ? audit.checkpoint() : audit.snapshot() };
  }
  return { ...audit.position(), snapshot: audit.snapshot(), advance, history, prospective: slots[0].prospective,
    tracking: slots[0].tracking, paired: slots[0].paired, monitored: slots[0].monitored,
    feasibility: singleFeasibility(slots.length) };
}

function observed(rows, phase) {
  const totals = () => ({ calendars: 0, goals: 0, reads: 0, net: 0 });
  const selected = { guarded: totals(), priced: totals() };
  const actual = totals(), cost = {}, outcomes = {}, taskCosts = { training: {}, evaluation: {} };
  const goalBrier = { beforeRead: 0, afterDecision: 0 };
  for (const row of rows) {
    for (const target of [actual, selected[row.feedback.selected]]) {
      target.calendars++;
      target.goals += row.goals;
      target.reads += row.reads;
      target.net = money(target.net + row.feedback.reward);
    }
    for (const [k, value] of Object.entries(row.cost)) cost[k] = (cost[k] ?? 0) + value;
    for (const [period, parts] of Object.entries(row.taskCosts))
      for (const [k, value] of Object.entries(parts)) taskCosts[period][k] = (taskCosts[period][k] ?? 0) + value;
    for (const k of Object.keys(goalBrier)) goalBrier[k] += row.forecasts[k];
    for (const [k, count] of Object.entries(row.categories)) outcomes[k] = (outcomes[k] ?? 0) + count;
  }
  const unpaired = rows.length % 2;
  for (const k of Object.keys(goalBrier)) goalBrier[k] = rows.length ? goalBrier[k] / rows.length : null;
  return { actual, selected, outcomes, cost, taskCosts, goalBrier,
    forecastScope: 'Both forecasts score the finally selected file on the same 21 tasks of each calendar.',
    ...(phase === 'training' || phase === 'evaluation' ? { incorporated: rows.length - unpaired,
      excludedAtSplit: phase === 'training' ? unpaired : 0, pending: phase === 'evaluation' ? unpaired : 0 } : {}),
    interpretation: 'realized totals, assignment mixture can vary by context' };
}

function informationValue(rows, policy, family) {
  const selected = rows.filter(r => r.policy === policy);
  if (!selected.length) return { version: policy, experiments: 0, inferenceReady: false,
    reason: 'no-executed-calendars', contrasts: null, promotionAuthorized: false };
  const result = summarizeSelectedReleases(selected.map(r => r.release), policy, family.perIntervalAlpha);
  requireFact(result.valid, result.reason);
  const sensitivity = { paid: 0, queryChanges: 0, possibleActionChanges: 0, unchangedRules: 0 };
  for (const row of selected)
    for (const k of Object.keys(sensitivity)) sensitivity[k] += row.sensitivity[k];
  return { ...result, sensitivity };
}

function summarize(rows, version) {
  const adaptive = version === 'single-route.v2', family = adaptive ? adaptiveFamily : singleFamily;
  const cut = Math.floor(rows.length / 2), training = rows.slice(0, cut), evaluation = rows.slice(cut);
  const logged = evaluation.map(({ plans, feedback: { index, context, selected, reward } }) =>
    ({ index, context, selected, reward, probabilities: plans.probabilities, estimates: plans.full.estimates }));
  const inference = summarizeSingleContrasts(logged, version);
  requireFact(inference.valid, inference.reason);
  const exposure = {}, earlier = new Set(training.map(row => row.panel));
  const panelCounts = {};
  const accuracy = {}, misses = [], schedule = [];
  for (const row of rows) {
    const { plans, panel, feedback, reads, goals, trainingHead, proposalDigest, changes, policy } = row;
    const { index, context, selected, propensity, reward } = feedback;
    const phase = index < cut ? 'training' : 'evaluation';
    const groupCounts = panelCounts[context] ??= {};
    const counts = groupCounts[panel] ??= { training: 0, evaluation: 0 };
    counts[phase]++;
    schedule.push({ ...feedback, panel, trainingHead, proposalDigest, changes, policy, reads, goals, phase,
      eligiblePairs: row.release.pairs.length, goalBrier: row.forecasts, cost: row.cost,
      probabilities: plans.probabilities, estimates: plans.full.estimates,
      ...(adaptive ? { baseline: plans.full.baseline, gap: plans.full.gap, experts: plans.full.experts,
        equalWeightGap: plans.full.equalWeightGap, legacy: plans.legacy.estimates } : { recentWeight: plans.full.recentWeight }) });
    if (index < cut) continue;
    const group = exposure[context] ??= { calendars: 0, selected: { guarded: 0, priced: 0 },
      previouslyTrainedPanel: 0, insufficientHistory: 0, differentForecast: 0, differentLaw: 0, changedDraw: 0 };
    group.calendars++;
    group.selected[selected]++;
    group.previouslyTrainedPanel += Number(earlier.has(panel));
    group.insufficientHistory += Number(armNames.some(a => plans.full.counts[a] < 2));
    group.differentForecast += Number(adaptive
      ? Math.round(plans.full.gap * 1e9) !== Math.round(plans.full.equalWeightGap * 1e9)
      : armNames.some(a => Math.abs(plans.full.estimates[a] - plans.full.equalWeight[a]) > 1e-9));
    group.differentLaw += Number(plans.probabilities.full !== plans.probabilities.equalWeight);
    group.changedDraw += Number((row.draw < plans.probabilities.equalWeight * 2 ** 48) !== (selected === 'guarded'));
    const candidates = { full: plans.full.estimates, frozen: plans.frozen.estimates, shuffled: plans.shuffled.estimates,
      ...(adaptive ? { legacy: plans.legacy.estimates } : {
        recent: plans.full.recent, allHistory: plans.full.allHistory, equalWeight: plans.full.equalWeight }) };
    for (const [rule, forecast] of Object.entries(candidates)) {
      const error = forecast[selected] - reward;
      const stats = accuracy[rule] ??= { absolute: 0, squared: 0, error: 0 };
      stats.error += error; stats.absolute += Math.abs(error); stats.squared += error * error;
    }
    const predicted = plans.full.estimates[selected];
    if (predicted - reward > 10.5 && misses.length < 5)
      misses.push({ index, panel, context, selected, propensity, predicted, reward, reads, goals, head: feedback.head });
  }
  for (const [name, { absolute, squared, error }] of Object.entries(accuracy)) {
    const n = evaluation.length;
    accuracy[name] = { meanError: error / n, mae: absolute / n, rmse: Math.sqrt(squared / n) };
  }
  return { training: observed(training, 'training'), evaluation: observed(evaluation, 'evaluation'),
    schedule, inference, exposure, simultaneousFamily: family, feasibility: singleFeasibility(rows.length),
    ...(adaptive ? { routeMemory: summarizeRouteHorizons(evaluation) } : {}),
    informationValue: { guarded: informationValue(evaluation, releaseRule, family),
      priced: informationValue(evaluation, pricedReleaseRule, family),
      scope: 'Randomized eligible pairs on the selected version only. Successor immediate-minus-delayed measures earlier access to paid feedback. Rule sensitivity is not a realized effect.' },
    contextOverlap: { panelCounts,
      contextIdentifiesPanelInRegistry: Object.values(panelCounts).every(group => Object.keys(group).length === 1),
      evaluationOnlyPanels: [...new Set(evaluation.filter(r => !earlier.has(r.panel)).map(r => r.panel))],
      scope: 'Repeated draws on the same historical dates are not independent task domains.' },
    observedForecasts: { accuracy, firstOverestimatesOverOneGoal: misses,
      scope: 'Only the executed route. Unchosen rewards are unknown. In v2 frozen fixes the gap and law, but its arm forecasts use the current full propensity.' },
    costs: { unit: 'work-credit', perCpuMs: .001, perWallMs: .0001,
      scope: 'training and evaluation from worker open to last task, plus host recovery or previous admission',
      selectionIncluded: true, simulatedWaitReplacedByMeterForLifetimeOnly: true,
      excluded: ['startup before open', 'worker shutdown', 'archive compression', 'last admission per invocation', 'independent scoring'],
      completeCostKnown: false },
    distinctCalendars: new Set(rows.map(r => r.panel)).size, independentRandomnessVerified: false,
    preregistrationTimeVerified: false, independentTimingVerified: false, unseenTransferEstablished: false,
    equalTotalBudgetEstablished: false, deploymentAuthorized: false, promotionAuthorized: false };
}

// The third calendar selected a prior. Never reuse it as a held-out
// outcome, or credit its retrospective regret reduction to calendar 4.
function prospectiveReport(rows, { temporalTransfer: { heldOut }, priorSelection: { plan, receipt } }) {
  const { actual, comparison, controls } = heldOut.longitudinal;
  const before = plan.decision.before.choice, chosen = receipt.after.choice;
  const dynamic = plan.memoryTracking === 'switching-memory.v1';
  const monitored = plan.sourceSelection === 'paired-source.v2';
  const paired = monitored || plan.sourceSelection === 'paired-source.v1';
  const executed = dynamic ? 'tracking' : chosen, debited = receipt.feeTicks;
  const changedWeights = !equal(plan.priors[before].weights, receipt.windowTransfer.weights);
  requireFact(rows.length === 4 && rows[2].reads === plan.reads && rows[2].reads + receipt.reads <= 10
    && executed === actual.policy && chosen === heldOut.selectedPolicy
    && (!dynamic || heldOut.executed === executed && heldOut.unreviewed === before && heldOut.switchingLoss.count === 21)
    && heldOut.sourceSelection === plan.sourceSelection
    && (!paired || dynamic && heldOut.longitudinal.version === (monitored ? 'history-paths.v4' : 'history-paths.v3')
      && rows[3].sourceCalibration?.version === plan.sourceSelection)
    && rows[3].feedback.reward === actual.net && rows[3].reads === actual.reads
    && receipt.reads * 8 === debited, 'invalid-prospective-budget');
  if (paired) {
    // Prior to the first changed physical read, both histories and quotas
    // coincide. The frozen local comparison and the full replay must agree.
    const local = rows[3].sourceCalibration.decisions.find(row => row.sameHistory.changedQuery);
    const fork = heldOut.longitudinal.firstSourceChange;
    const trace = heldOut.longitudinal.sourceTraces.legacySource;
    requireFact(local ? fork?.taskId === local.taskId && fork.originalQuery === local.sameHistory.originalQuery
      && fork.actualQuery === local.realizedQuery && trace.find(row => row.taskId === local.taskId)?.file === local.sameHistory.file
      : fork === null && controls.legacySource.difference.sign === 'tie', 'inconsistent-first-source-change');
    const override = rows[3].sourceCalibration.decisions.find(row =>
      monitored ? row.nominalSource.changedQuery : row.robustOverride && row.paid);
    const first = heldOut.longitudinal.firstChanges.nominalSource.query;
    requireFact(override ? first.firstCertain === override.taskId
      : first.firstCertain === null && first.firstUnresolved === null && controls.nominalSource.difference.sign === 'tie',
    'inconsistent-first-source-override');
    if (monitored) {
      const { decisions, terminalEvidence } = rows[3].sourceCalibration;
      requireFact(terminalEvidence.count === 21, 'incomplete-hull-score');
      for (const name of ['pairedOriginal', 'skipOnly', 'alwaysChallenge']) {
        const change = decisions.find(row => row[name].changedQuery);
        const path = heldOut.longitudinal.sourceTraces[name].find(row => row.query !== 'same');
        requireFact(change ? path?.taskId === change.taskId && path.query === 'changed' && path.file === change[name].file
          : !path && controls[name].difference.sign === 'tie', 'inconsistent-first-hull-change');
        if (name === 'skipOnly') {
          const fork = heldOut.longitudinal.firstChallengeChange;
          requireFact(change ? fork?.taskId === change.taskId && fork.originalQuery === change[name].originalQuery
            && fork.actualQuery === change.realizedQuery : fork === null, 'inconsistent-hull-fork');
        }
      }
    }
  }
  function difference(reference, candidate = executed, fee = debited) {
    // Comparisons to the executed model come from the trajectory bounds.
    // Other fixed rules share the same completion in the comparison matrix.
    const path = candidate === 'tracking' ? controls[reference].difference : undefined;
    const low = ((path ? Math.round(20 * path.low) : 0 - comparison.maximum[candidate][reference]) - fee) / 20;
    const high = ((path ? Math.round(20 * path.high) : comparison.maximum[reference][candidate]) - fee) / 20;
    const sameRule = candidate === 'tracking' ? reference === 'unreviewedTracking' && !changedWeights
      : equal(plan.priors[candidate].weights, plan.priors[reference]?.weights);
    requireFact(low <= high && (!sameRule
      || low === -fee / 20 && high === low), 'inconsistent-prior-difference');
    return { candidate, reference, fee: fee / 20, low, high, sign: low > 0 ? 'gain' : high < 0 ? 'loss'
      : low === 0 && high === 0 ? 'tie' : 'unresolved' };
  }
  const reads = rows.reduce((total, row) => total + row.reads, 0);
  const netTicks = rows.reduce((total, row) => total + Math.round(20 * row.feedback.reward), 0);
  const measured = rows.reduce((total, row) => total + row.cost.meteredLifetimeNet, 0);
  return { training: observed(rows.slice(0, 2), 'training'),
    selectionCalendar: observed(rows.slice(2, 3), 'selection'),
    finalCalendar: observed(rows.slice(3), 'held-out'),
    ...(paired ? { sourceCalibration: rows[3].sourceCalibration } : {}),
    routeFeedback: 'The router incorporates calendars 3 and 4 together only after both finish. Prior selection uses calendar 3 before calendar 4.',
    schedule: rows.map(({ panel, policy, feedback, reads, goals, cost }) => ({ panel, policy, feedback, reads, goals, cost })),
    prospectiveValue: { executed, changedWeights,
      ...(dynamic ? { withoutReview: 'unreviewedTracking', unreviewedSlowPrior: before, changedSlowPrior: before !== chosen }
        : { withoutReview: before, changedChoice: before !== chosen }),
      reviewCost: debited / 20, chargedFinalNet: money(actual.net - debited / 20),
      selectionWithoutReviewVsTransfer: difference('transfer', before, 0),
      ...(paired ? { againstLegacySource: difference('legacySource', executed, 0),
        againstNominalSource: difference('nominalSource', executed, 0),
        nominalVsLegacy: { ...heldOut.longitudinal.nominalVsLegacy, fee: 0 } } : {}),
      ...(monitored ? { againstPairedOriginal: difference('pairedOriginal', executed, 0),
        againstSkipOnly: difference('skipOnly', executed, 0),
        againstAlwaysChallenge: difference('alwaysChallenge', executed, 0),
        skipVsPaired: { ...heldOut.longitudinal.skipVsPaired, fee: 0 } } : {}),
      ...(dynamic ? {
        slowPrior: chosen, fixedReviewVsNoReview: difference(before, chosen),
        againstSamePriorFixed: difference(chosen, executed, 0),
        againstClockOnly: difference('clockOnly', executed, 0),
        againstClockReplan: difference('clockReplan', executed, 0),
        planningOnly: { ...heldOut.longitudinal.planningOnly, fee: 0 },
        againstTrackingNoRead: difference('trackingNoRead', executed, 0),
        againstConstantMix: difference('constantMix', executed, 0), againstFast: difference('fast'),
      } : {}),
      againstUnreviewedChoice: difference(dynamic ? 'unreviewedTracking' : before), againstTransfer: difference('transfer'),
      againstReset: difference('reset'), againstFrozen: difference('frozen'), againstShuffled: difference('shuffled'),
      againstStatic: difference('static'), againstNoRead: difference('noRead'),
      scope: 'Only calendar 4. Candidate minus reference less fee in work-credits. Same-action delivery and fixed non-read costs assumed. Never sum endpoints from different pairs.' },
    budget: { unit: 'work-credit', allowance: 40, calendarReads: reads, reviewReads: receipt.reads,
      totalReads: reads + receipt.reads, calendarNetExcludingTrainingAfterReview: (netTicks - debited) / 20,
      meteredLifetimeNetAfterReview: measured - debited / 20,
      scope: 'Reference read fee charged once. Meter includes continuous admission or prefix recovery. Startup, shutdown, interrupted runs, final admission and independent scoring are incomplete.' },
    inference: null, reason: 'one-post-selection-calendar', promotionAuthorized: false, deploymentAuthorized: false,
    independentRandomnessVerified: false, preregistrationTimeVerified: false, completeCostKnown: false,
    equalTotalBudgetEstablished: false, independentTimingVerified: false, unseenTransferEstablished: false };
}

export function scoreSingleRegistry(path, expectedDigest, reviewPin) {
  let index, scheme = null;
  try {
    const slots = schedule(path, expectedDigest);
    if (reviewPin !== undefined) requireFact(slots[0].chronological && !slots[0].prospective && isSha(reviewPin),
      'invalid-history-review-request');
    scheme = slots[0].scheme;
    const audit = session(slots, expectedDigest, true);
    const rows = [];
    for (index = 0; index < slots.length; index++) {
      const position = audit.position();
      if (position.supportBound?.impossible) {
        requireUnstartedSuffix(slots, index, true);
        const incurred = { actionAttempts: 0, earlyReads: 0, machineCost: 0 };
        for (const { cost } of rows)
          for (const k of Object.keys(incurred)) incurred[k] += cost[k];
        return { valid: false, version: scheme, ...position, reason: 'support-target-unreachable',
          incurred, completeCostKnown: false, inference: null, promotionAuthorized: false };
      }
      rows.push(audit.admit());
    }
    index = undefined;
    const diagnostics = audit.report();
    const result = slots[0].prospective ? prospectiveReport(rows, diagnostics) : summarize(rows, slots[0].version);
    const report = { valid: true, version: scheme, ...audit.position(), ...result, ...diagnostics };
    if (reviewPin !== undefined) report.offlineReview = settleHistoryReview(
      report.temporalTransfer.reviewPlan, reviewPin, adaptiveReleasePanel);
    return report;
  } catch (error) {
    const message = String(error?.message);
    return { valid: false, version: scheme, index, reason: /^[a-z][a-z0-9-]{2,100}$/.test(message)
      ? message : error?.code === 'ENOENT' ? 'missing-single-archive' : 'invalid-single-archive',
      inference: null, promotionAuthorized: false };
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [file, pin, review, ...extra] = process.argv.slice(2);
  if (!file || extra.length || !/^--registry-sha256=[a-f0-9]{64}$/.test(pin)
    || review !== undefined && !/^--review-sha256=[a-f0-9]{64}$/.test(review))
    throw Error('expected <registry.json> --registry-sha256=<external digest> [--review-sha256=<plan digest>]');
  const report = scoreSingleRegistry(file, pin.split('=')[1], review?.split('=')[1]);
  console.log(JSON.stringify(report, null, 2));
  if (!report.valid) process.exitCode = 1;
}
