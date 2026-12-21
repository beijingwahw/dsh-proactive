// Independent replay. A v4 report must score the recorded plans after
// comparison, never substitute a prediction reconstructed from outcomes.
import { isDeepStrictEqual as equal } from 'node:util';
const arms = ['immediate', 'delayed', 'skip'];
const payment = { immediate: 2 / 3, delayed: 1 / 3, skip: 0 };
const skip = { immediate: 0, delayed: 0, skip: 1 };
const priorCount = 4;
const version = 'first-veto-residual.v1';
const names = ['full', 'frozen', 'reset', 'shuffled', 'staticSkip', 'staticPay'];
const controls = names.slice(1);
const key = input => JSON.stringify([input.source, input.preferred, input.remaining,
  input.slots === 1 ? 'last' : 'more']);
const empty = () => Object.fromEntries(arms.map(arm => [arm, { count: 0, sum: 0 }]));

// A shared tail baseline cancels from each contrast. Extend the frozen
// two-date skip rate, without seeing the terminal calendar.
const tailBaseline = input => (input.remaining - 2) * input.forecasts.skip / 2;
function recommend(state, input) {
  const context = key(input), group = state.get(context) ?? empty();
  const scores = {}, counts = {};
  const baseline = tailBaseline(input);
  for (const arm of arms) {
    const { sum, count } = group[arm];
    counts[arm] = count;
    scores[arm] = input.forecasts[arm] + baseline + sum / (priorCount + count);
  }
  // Cancel the common baseline analytically, avoiding a spurious first
  // switch near a tie when the horizon is long.
  const gain = (2 * input.forecasts.immediate + input.forecasts.delayed) / 3 - input.forecasts.skip
    + ((2 * group.immediate.sum / (priorCount + counts.immediate)
      + group.delayed.sum / (priorCount + counts.delayed)) / 3 - group.skip.sum / (priorCount + counts.skip));
  const covered = arms.every(arm => counts[arm] > 0);
  const pay = covered && Math.round(gain * 1e9) > 0;
  return { context, counts, scores, gain, covered, pay, law: pay ? payment : skip };
}

function admit(state, row, reward) {
  const { context, arm, input } = row;
  if (!state.has(context)) state.set(context, empty());
  const record = state.get(context)[arm];
  record.count++;
  record.sum += reward - input.forecasts[arm] - tailBaseline(input);
}

// Use the next two observations with the same number of remaining dates.
// Swapping rewards in a completed block preserves their marginal values
// and never lets a future result influence an earlier recommendation.
export function replayFirstVetoLearning(runs, onEvaluation) {
  const replay = createFirstVetoReplay(runs.length, runs.some(run => Object.hasOwn(run, 'shadow')), onEvaluation);
  for (const run of runs) replay.accept(run);
  return replay.summarize();
}

export function createFirstVetoReplay(totalRuns, captured, onEvaluation, onBoundary) {
  if (!Number.isSafeInteger(totalRuns) || totalRuns < 1 || totalRuns > 10_000)
    throw Error('invalid first-veto schedule');
  const cut = Math.floor(totalRuns / 2);
  let cursor = 0;
  const live = new Map(), shuffled = new Map(), cold = new Map();
  const pending = new Map();
  let frozen, learned = 0, training = 0, changedLabels = 0;
  const history = { unseenContext: 0, incompleteArmCoverage: 0, completeArmCoverage: 0, positiveButUncovered: 0,
    differentScoresFromReset: 0, differentScoresFromFrozen: 0, differentScoresFromShuffled: 0 };
  const decisions = [], evidence = new Set();
  const changes = Object.fromEntries(controls.map(name => [name, 0]));
  const purchases = Object.fromEntries(names.map(name => [name, 0]));
  const errors = Object.fromEntries(names.slice(0, 4).map(name => [name, 0]));
  function state() {
    return { version, cursor, totalRuns, trainingRuns: cut, trainedRows: learned,
      full: [...live], frozen: frozen ? [...frozen] : null, shuffled: [...shuffled],
      pending: [...pending].map(([horizon, { input, arm, reward, priorId, decisionId }]) =>
        [horizon, { input, arm, reward, priorId, decisionId }]) };
  }
  function freeze() {
    // An odd trailing training record cannot cross the phase boundary.
    pending.clear();
    frozen = structuredClone(live);
  }
  if (!cut) freeze();
  function accept(run) {
    if (cursor >= totalRuns || captured !== !!run.shadow) throw Error('unexpected first-veto archive');
    const i = cursor, pair = run.pair;
    if (pair === null) {
      if (captured && run.shadow.plans !== null) throw Error('plans without a veto');
      onBoundary?.(run, null, state(), evidence.size);
      if (++cursor === cut) freeze();
      return;
    }
    const input = pair.policyInput;
    if (!input || input.source !== pair.source || input.remaining !== pair.tailDates + 2
      || input.slots !== pair.slots || !['root', 'secondary'].includes(input.preferred)
      || !arms.every(arm => Number.isFinite(input.forecasts?.[arm]) && input.forecasts[arm] >= -5.3 - 1e-9
        && input.forecasts[arm] <= 16.5 + 1e-9)
      || Math.abs((2 * input.forecasts.immediate + input.forecasts.delayed) / 3 - input.forecasts.skip - pair.paidNet) > 1e-9
      || Math.abs(input.forecasts.immediate - input.forecasts.delayed - pair.learningNet) > 1e-9)
      throw Error('invalid frozen first-veto features');
    const expected = i < cut ? null : {
      full: recommend(live, input), frozen: recommend(frozen, input),
      reset: recommend(cold, input), shuffled: recommend(shuffled, input),
      staticSkip: { pay: false, law: skip }, staticPay: { pay: true, law: payment },
    };
    if (captured && !equal(run.shadow.plans, expected)) throw Error('different pre-assignment plans');
    const plans = captured ? run.shadow.plans : expected;
    onBoundary?.(run, plans, state(), evidence.size);
    for (const id of [pair.priorId, pair.decisionId]) {
      if (typeof id !== 'string' || !id || evidence.has(id)) throw Error('missing or repeated first-veto receipt');
      evidence.add(id);
    }
    const reward = pair.firstNet + pair.successorNet + pair.tailNet;
    const context = key(input);
    if (plans) {
      onEvaluation(pair, plans);
      const counts = Object.values(plans.full.counts);
      if (!plans.full.covered && Math.round(plans.full.gain * 1e9) > 0) history.positiveButUncovered++;
      if (counts.every(n => !n)) history.unseenContext++;
      else if (counts.some(n => !n)) history.incompleteArmCoverage++;
      else history.completeArmCoverage++;
      for (const name of ['reset', 'frozen', 'shuffled']) {
        if (arms.some(a => Math.abs(plans.full.scores[a] - plans[name].scores[a]) > 1e-9))
          history['differentScoresFrom' + name[0].toUpperCase() + name.slice(1)]++;
      }
      for (const name of names) purchases[name] += Number(plans[name].pay);
      for (const name of controls) changes[name] += Number(plans[name].pay !== plans.full.pay);
      for (const name of Object.keys(errors)) errors[name] += (plans[name].scores[pair.arm] - reward) ** 2;
    } else training++;
    const row = { index: i, phase: plans ? 'evaluation' : 'training', panelDigest: run.panelDigest,
      taskId: pair.taskId, successorId: pair.successorId, remainingVerifiedGoals: pair.firstGoal + pair.successorGoal + pair.tailGoals,
      firstNet: pair.firstNet, successorNet: pair.successorNet, tailNet: pair.tailNet,
      loggedMeter: { cpuMs: pair.cpuMs, wallMs: pair.wallMs, measuredNet: pair.measured },
      priorId: pair.priorId, decisionId: pair.decisionId, input, context, trainingExamplesAvailable: learned,
      ...(plans ? { plans } : {}), arm: pair.arm, propensity: pair.propensity, reward };
    decisions.push(row);
    const previous = pending.get(input.remaining);
    if (!previous) pending.set(input.remaining, row);
    else {
      admit(live, previous, previous.reward);
      admit(live, row, reward);
      admit(shuffled, previous, reward);
      admit(shuffled, row, previous.reward);
      if (Math.abs(previous.reward - reward) > 1e-9) changedLabels += 2;
      row.closedBlockWith = previous.decisionId;
      learned += 2;
      pending.delete(input.remaining);
    }
    if (++cursor === cut) freeze();
  }
  function snapshot() {
    return structuredClone({ ...state(), evidence: [...evidence] });
  }
  const checkpoint = () => structuredClone({ ...state(), evidenceCount: evidence.size });
  function summarize() {
    if (cursor !== totalRuns) throw Error('incomplete first-veto replay');
    const evaluation = decisions.length - training;
    const rmse = Object.fromEntries(Object.entries(errors).map(([k, v]) => [k, evaluation ? Math.sqrt(v / evaluation) : null]));
    return { version, trainingRuns: cut, evaluationRuns: totalRuns - cut, training, evaluation,
      trainedRows: learned, unpairedForUpdate: decisions.length - learned, changedLabels, history,
      priorCount, blockSize: 2, blockKey: 'remaining dates within phase',
      purchases, changes, loggedArmReturnRmse: rmse, decisions, unit: 'work-credit',
      ordering: 'registered run order, past completed blocks only', randomizedBehavior: 'paired-signal-release.v1',
      forecastSource: captured ? 'host-recorded-before-assignment' : 'offline-reconstruction',
      offlineOnly: true, deploymentAuthorized: false, generalizationEstablished: false };
  }
  return { accept, snapshot, checkpoint, summarize };
}
