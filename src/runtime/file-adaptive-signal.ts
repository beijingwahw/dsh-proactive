import { isDeepStrictEqual as equal } from 'node:util';
import { FILE_CHANGE_CONTRACT, FILE_INFORMATION_COST as fee, type FileChangeRecord } from './file-change-contract.js';
import { fileActionDistribution } from './file-action-sampling.js';
import { priceActiveInformation } from './active-information-value.js';
import { guardedQuery, queryAdvantages, AGE_GUARD, SIGNAL_GUARD, type SignalGuard } from './file-guarded-query.js';
import { ageGuard, scheduledBucket, type ScheduledRead } from './file-age-guard.js';
import { directQuery, DIRECTED_QUERY, type SignalAllocation } from './file-directed-query.js';
import { downstreamValue, DOWNSTREAM_QUERY } from './file-downstream-query.js';
import { FORECAST_RELEASE_TRIAL, pairedSourceDecision, releaseForecast, releaseLaw } from './file-release-forecast.js';
import { chooseUnderStress } from './file-terminal-hull.js';
import { advanceMemory, coldMemory, holdSourceRates, persistenceReceipt, signalProbabilities,
  type SignalMemory, type SignalPair } from './file-signal-persistence.js';
import { ADAPTIVE_SIGNAL, actionModel, adaptivePrefix, advance, digest, predictive, risks, rowsOf,
  type Filter, type WindowInput } from './file-adaptive-window-budget.js';

export { AGE_GUARD, SIGNAL_GUARD, type SignalGuard, DIRECTED_QUERY, DOWNSTREAM_QUERY, type SignalAllocation };

// Rows are [source][final changed bit][early changed bit]. These counts
// describe the measurement channel, not the success rate of the action.
export type Counts = number[][][];
export type SignalLearning = 'fixed' | 'passive';
export const SIGNAL_TRIAL = 'paired-query.v1' as const;
export const SIGNAL_RELEASE_TRIAL = 'paired-signal-release.v1' as const;
export { FORECAST_RELEASE_TRIAL };
export type ReleaseTrial = typeof SIGNAL_RELEASE_TRIAL | typeof FORECAST_RELEASE_TRIAL;
export type SignalTrial = typeof SIGNAL_TRIAL | ReleaseTrial;
export function isReleaseTrial(version: unknown): version is ReleaseTrial {
  return version === SIGNAL_RELEASE_TRIAL || version === FORECAST_RELEASE_TRIAL;
}
export const RENEWING_CHANNEL = 'renewing-channel.v1' as const;
export type SignalPersistence = typeof RENEWING_CHANNEL;
const pair = [0, 1] as const;
const bit = (cell: number, source: number) => source === 0 ? cell >> 1 : cell & 1;
const probability = (counts: Counts, source: number, truth: number) => {
  const [zeros, ones] = counts[source][truth];
  return ((truth ? 3 : 1) + ones) / (4 + zeros + ones);
};

export type SignalHistoryRow = Pick<FileChangeRecord,
  'task' | 'baseline' | 'decision' | 'observation' | 'verdict' | 'applied' | 'information'>;
function channelEvidence(input: WindowInput, history: readonly SignalHistoryRow[], persistence?: SignalPersistence,
  delay?: number) {
  const counts = pair.map(() => pair.map(() => [0, 0]));
  let memory = persistence ? coldMemory() : undefined;
  const sources: [string, string, number, number, number, number, number][] = [];
  const scheduled: ScheduledRead[] = [];
  const seen = new Set<string>();
  for (const row of history) {
    const info = row.information, read = info?.observation, final = row.observation;
    // The paid read and the terminal file window remain in the ledger.
    // Only the paired signal is masked, for exactly the successor decision.
    // Rebuilding the next prefix re-admits it at its original event time.
    if (row === history.at(-1) && row.task.phase === 'eval'
      && isReleaseTrial(row.decision.context.signalTrial)
      && (info?.decision.context.windowPlan as { release?: { arm: string } } | undefined)?.release?.arm === 'delayed') {
      if (!memory) throw Error('signal release requires a renewing channel');
      memory = advanceMemory(memory);
      continue;
    }
    if (delay !== undefined && read && row.task.phase === 'eval') {
      if (!info || info.attempts !== 1 || read.decisionId !== info.decision.id || read.operationId !== info.operationId
        || info.decision.chosenModel !== 'inspect:' + read.scope || read.taskId !== row.task.id
        || read.qualifies !== (read.bytes !== row.baseline[read.scope])) throw Error('unbound scheduled file measurement');
      const settled = row.applied && row.verdict?.goalAchieved != null && final && final.at <= row.task.deadlineAt;
      scheduled.push([read.decisionId, row.decision.id, read.at, final?.at ?? null, input.scopes.indexOf(read.scope),
        settled ? Number(final!.files[read.scope] !== row.baseline[read.scope]) : null,
        Number(read.qualifies), row.task.windowEnd, row.task.dispatchDelayMs!]);
    }
    if (!read || !info || !final || !row.applied || row.verdict?.goalAchieved == null
      || final.at > row.task.deadlineAt || input.mode === 'reset'
      || delay !== undefined && (final.at >= input.before || scheduledBucket(row.task.dispatchDelayMs!) !== scheduledBucket(delay))
      || row.task.phase === 'eval' && (input.mode === 'static' || input.mode === 'frozen')) {
      if (memory && row.task.phase === 'eval') memory = advanceMemory(memory);
      continue;
    }
    const i = input.scopes.indexOf(read.scope);
    if (i < 0 || info.attempts !== 1 || read.decisionId !== info.decision.id || read.operationId !== info.operationId
      || info.decision.chosenModel !== 'inspect:' + read.scope || read.taskId !== row.task.id
      || read.at < row.task.windowEnd || read.at > row.decision.at || row.decision.at > final.at || final.at > input.before
      || seen.has(read.decisionId) || read.qualifies !== (read.bytes !== row.baseline[read.scope])) {
      throw Error('invalid paired file measurement');
    }
    seen.add(read.decisionId);
    // Ablate only the arriving supervision. The planner is blind to this
    // intervention when it generates hypothetical future outcomes.
    const target = input.scopes[input.mode === 'shuffled' && row.task.phase === 'eval' ? 1 - i : i];
    const truth = Number(final.files[target] !== row.baseline[target]);
    const signal = Number(read.qualifies);
    if (memory) {
      if (row.task.phase !== 'eval') throw Error('unexpected training query for renewing channel');
      memory = advanceMemory(memory, { source: i, truth, signal });
    }
    counts[i][truth][signal]++;
    sources.push([read.decisionId, row.decision.id, read.at, final.at, i, truth, signal]);
  }
  return { memory, scheduled, channel: { counts, pairs: sources.length, sourceDigest: digest([input.scopes, sources]) } };
}

// A read is an observation about a future event. The posterior for *both*
// actions integrates the four final states consistent with that signal.
export function signalResponses(scopes: string[], p: number[], counts: Counts, source: number, forecast?: number[][]) {
  const [a, b] = scopes;
  return pair.map(z => {
    const joint = p.map((mass, y) => {
      const truth = bit(y, source);
      const one = forecast ? forecast[source][truth] : probability(counts, source, truth);
      return mass * (z ? one : 1 - one);
    });
    const mass = joint.reduce((n, x) => n + x, 0);
    const predictions = { [a]: (joint[2] + joint[3]) / mass, [b]: (joint[1] + joint[3]) / mass };
    // Independent marginalization orders may differ in the last bit. Keep
    // the unrounded forecasts, with an explicit tie rule for renewal only.
    const action = predictions[b] > predictions[a] + (forecast ? 1e-12 : 0) ? b : a;
    const law = fileActionDistribution(scopes, action).probabilities;
    const success = law[a] * predictions[a] + law[b] * predictions[b];
    return { changed: Boolean(z), mass, predictions, action, success };
  });
}

// Future values are premiums over the blind controller on the same
// trajectory. Only the discordant cells can affect that premium.
function continuation(input: WindowInput, counts: Counts, fixed: number | undefined, fixedChannel: boolean) {
  const { remainingReads: slots, remainingTasks, mode, scopes } = input;
  const learns = mode === 'full' || mode === 'shuffled';
  const { uplift } = actionModel(scopes);
  const tailLength = remainingTasks - 2;
  const transitions = new Map<Filter, Filter[]>();
  const dates = new Map<Filter, number[][]>();
  // Query choice affects the next channel through the observed (Y,Z) pair.
  // The clock advances even when a query is skipped. Reuse a transition
  // across terminal cells sharing the same source bit and across budgets.
  type Channel = { counts: Counts; memory?: SignalMemory; forecasts: number[][][] };
  const roots = new Map<SignalMemory | undefined, Channel>();
  const branches = new Map<Channel, Channel[]>();
  function evolve(c: Channel, evidence?: SignalPair, hold = false): Channel {
    if (!c.memory && !evidence) return c;
    const index = evidence ? (hold ? 9 : 1) + evidence.source * 4 + evidence.truth * 2 + evidence.signal : 0;
    let children = branches.get(c);
    if (!children) branches.set(c, children = []);
    if (children[index]) return children[index];
    if (hold && evidence && c.memory) {
      const updated = evolve(c, evidence).memory!;
      const held = holdSourceRates(c.memory, updated, evidence.source);
      return children[index] = { counts: c.counts, memory: held, forecasts: [] };
    }
    const next = c.memory ? advanceMemory(c.memory, evidence) : undefined;
    const n = evidence && !next ? c.counts.map(rows => rows.map(row => row.slice())) : c.counts;
    if (evidence && !next) n[evidence.source][evidence.truth][evidence.signal]++;
    return children[index] = { counts: n, memory: next, forecasts: [] };
  }
  function one(c: Channel, lag = 0) {
    const date = c.memory ? lag : 0;
    return c.forecasts[date] ??= c.memory ? signalProbabilities(c.memory, date)
      : pair.map(source => pair.map(y => probability(c.counts, source, y)));
  }
  const prices = (a: number, b: number, forecast: number[][]) => {
    const gap = fixed === 1 || fixed === undefined && b > a ? -1 : 1;
    return pair.map(i => {
      const diff = a * forecast[i][1 - i] - b * forecast[i][i];
      // Switching on z=1 and z=0 can each have a different value.
      return uplift * (Math.max(0, -gap * diff) + Math.max(0, -gap * (a - b - diff))) - fee;
    });
  };
  function calendar(f: Filter) {
    const known = dates.get(f);
    if (known) return known;
    const rows = Array.from({ length: tailLength }, () => [.25, .25]);
    const posterior = rowsOf(f);
    for (const [j, h] of risks.entries()) {
      let a = 0, b = 0;
      for (let r = 0; r < posterior.length; r++) {
        const row = posterior[r];
        a += row.weights[j] * ((row.counts[2] + .5) / (r + 2) - .25);
        b += row.weights[j] * ((row.counts[1] + .5) / (r + 2) - .25);
      }
      for (const row of rows) {
        row[0] += a;
        row[1] += b;
        if (learns) { a *= 1 - h; b *= 1 - h; }
      }
    }
    dates.set(f, rows);
    return rows;
  }
  // A calendar depends on the terminal prefix, a channel on the ordered
  // measurements. Cache capacities only within this fixed-horizon call.
  const schedules = new Map<Filter, Map<Channel, number[]>>();
  function tail(f: Filter, n: Channel, k: number) {
    if (!k || !tailLength) return 0;
    let table = schedules.get(f);
    if (!table) schedules.set(f, table = new Map());
    let sums = table.get(n);
    if (!sums) {
      const gains = calendar(f).map(([a, b], lag) => Math.max(0, ...prices(a, b, one(n, lag))));
      gains.sort((a, b) => b - a);
      sums = [0];
      for (let j = 0; j < Math.min(slots, tailLength); j++) sums.push(sums[j] + gains[j]);
      table.set(n, sums);
    }
    return sums[Math.min(tailLength, k)];
  }
  type Next = (f: Filter, channel: Channel, quota: number) => number;
  function integrate(f: Filter, n: Channel, k: number, source: number | null, next: Next, hold = false) {
    if (!k) return 0;
    if (!learns) return next(f, n, k);
    const p = predictive(f);
    const children = transitions.get(f) ?? p.map((_, y) => advance(f, y));
    transitions.set(f, children);
    return children.reduce((v, child, y) => {
      if (source === null || fixedChannel) return v + p[y] * next(child, evolve(n), k);
      const truth = bit(y, source), positive = one(n)[source][truth];
      let total = 0;
      for (const z of pair) {
        const updated = evolve(n, { source, truth, signal: z }, hold);
        total += (z ? positive : 1 - positive) * next(child, updated, k);
      }
      return v + p[y] * total;
    }, 0);
  }
  function tomorrow(f: Filter, n: Channel, k: number) {
    const p = predictive(f), gains = prices(p[2], p[1], one(n));
    return Math.max(integrate(f, n, k, null, tail),
      ...pair.map(i => gains[i] + integrate(f, n, k - 1, i, tail)));
  }
  return (first: Filter, memory?: SignalMemory, includeHeld = true) => {
    if (!slots || remainingTasks === 1)
      return { keep: 0, spend: 0, after: [0, 0], ...(memory && includeHeld ? { held: [0, 0] } : {}) };
    const initial: Channel = roots.get(memory) ?? { counts, memory, forecasts: [] };
    roots.set(memory, initial);
    return {
      keep: integrate(first, initial, slots, null, tomorrow),
      spend: integrate(first, initial, slots - 1, null, tomorrow),
      after: pair.map(i => integrate(first, initial, slots - 1, i, tomorrow)),
      ...(memory && includeHeld ? { held: pair.map(i => integrate(first, initial, slots - 1, i, tomorrow, true)) } : {}),
    };
  };
}
type FutureValue = ReturnType<ReturnType<typeof continuation>>;

export function forecastSignalWindow(input: WindowInput, history: readonly SignalHistoryRow[],
  signalLearning: SignalLearning | undefined, dispatchDelayMs: number, persistence?: SignalPersistence, guard?: SignalGuard,
  allocation?: SignalAllocation, trial?: SignalTrial) {
  const paired = input.windowTransfer?.version === 'window-transfer.v3' || input.windowTransfer?.version === 'window-transfer.v4';
  if ((paired || input.windowTransfer?.version === 'window-transfer.v2') && (!isReleaseTrial(trial)
    || guard !== SIGNAL_GUARD || allocation !== undefined))
    throw Error('switching memory requires the historical release trial');
  if (trial === FORECAST_RELEASE_TRIAL && guard !== SIGNAL_GUARD)
    throw Error('release forecast requires fixed-delay model guard');
  if (allocation !== undefined && (allocation !== DIRECTED_QUERY && allocation !== DOWNSTREAM_QUERY
    || persistence !== RENEWING_CHANNEL || guard !== undefined))
    throw Error('directed allocation requires the renewing trial without a guard');
  if (guard !== undefined && (guard !== SIGNAL_GUARD && guard !== AGE_GUARD || persistence !== RENEWING_CHANNEL))
    throw Error('guard requires source persistence');
  if (persistence !== undefined && (persistence !== RENEWING_CHANNEL || input.mode !== 'full' || signalLearning !== undefined))
    throw Error('renewing channel requires active full learning');
  const { filter, fixed, summary, hull } = adaptivePrefix(input);
  const { channel, memory, scheduled } = channelEvidence(input, signalLearning === 'fixed' ? [] : history, persistence,
    guard === AGE_GUARD ? dispatchDelayMs : undefined);
  const future = continuation(input, channel.counts, fixed, signalLearning === 'fixed')(filter, memory);
  const { remainingTasks, remainingReads } = input;
  const horizon = Math.min(remainingTasks, 2);
  const funded = memory && trialOpportunity(memory.windows, remainingTasks, remainingReads);
  const reserve = Math.max(0, future.keep - future.spend);
  const one = memory && guard === AGE_GUARD ? signalProbabilities(memory) : undefined;
  const guardDecision = guard && memory ? guard === AGE_GUARD
    ? ageGuard(input, dispatchDelayMs, memory.windows, scheduled, summary.cells, summary.preferred,
      pair.map(i => signalResponses(input.scopes, summary.cells, channel.counts, i, one)), reserve,
      memory.sources.map(source => source.lastAge))
    : guardedQuery(input.scopes, filter, memory, remainingReads, remainingTasks) : undefined;
  const downstream = allocation === DOWNSTREAM_QUERY && memory && funded
    ? forecastDownstream(input, filter, channel, memory, future, dispatchDelayMs) : undefined;
  const response = (cells: number[], source: number, projection: number[][]) =>
    signalResponses(input.scopes, cells, channel.counts, source, projection).map(r => input.scopes.indexOf(r.action));
  const pairedSource = paired && funded && memory && guardDecision?.version === SIGNAL_GUARD && guardDecision.buy
    ? pairedSourceDecision(input.scopes, filter, memory, remainingReads, remainingTasks, dispatchDelayMs,
      response, guardDecision, trial === FORECAST_RELEASE_TRIAL)
    : undefined;
  const decision = hull && pairedSource ? chooseUnderStress(hull, pairedSource) : undefined;
  const forecast = trial === FORECAST_RELEASE_TRIAL && funded && memory && guardDecision?.buy
    ? pairedSource ? pairedSource.options[decision?.probe ?? pairedSource.probe]!.forecast
      : releaseForecast(input.scopes, filter, memory, guardDecision.probe, remainingReads, remainingTasks,
        dispatchDelayMs, response)
    : undefined;
  return { version: ADAPTIVE_SIGNAL, ...summary, channel, future, remainingTasks, remainingReads,
    ...(trial === FORECAST_RELEASE_TRIAL ? { releaseVersion: FORECAST_RELEASE_TRIAL, ...(forecast ? { releaseForecast: forecast } : {}) } : {}),
    ...(memory ? { persistence: persistenceReceipt(memory) } : {}),
    ...(guardDecision ? { guard: guardDecision } : {}),
    ...(pairedSource ? { pairedSource } : {}),
    ...(hull ? { hull: { ...hull, ...(decision ? { decision } : {}) } } : {}),
    ...(allocation && memory && funded
      ? { directedAdvantages: queryAdvantages(input.scopes, filter, memory, remainingReads, remainingTasks) } : {}),
    ...(downstream ? { downstream } : {}),
    signalLearning: signalLearning ?? 'active', dispatchDelayMs,
    horizon, tailTasks: remainingTasks - horizon, reserve };
}
export type SignalWindow = ReturnType<typeof forecastSignalWindow>;

// Reserve the second task for an ordinary decision after the first outcome.
// Membership is fixed by the evaluation prefix, even after an unsuccessful read.
export function trialOpportunity(index: number, remainingTasks: number, remainingReads: number) {
  return index % 2 === 0 && remainingTasks > 1 && remainingReads > 0;
}

export function needsTrialDraw(version: SignalTrial, index: number, window: SignalWindow) {
  return trialOpportunity(index, window.remainingTasks, window.remainingReads)
    && (version === SIGNAL_TRIAL || isReleaseTrial(version) && window.guard?.buy === true
      && !window.hull?.decision?.skip && (version !== FORECAST_RELEASE_TRIAL || window.releaseForecast?.allow === true));
}

/** A local transition must also match the assignment law, including skips.
 * The full checkpoint replay independently rebuilds the prefix and quota. */
export function matchesTrialQuery(scopes: string[], window: SignalWindow, decisionId: string, index: number,
  enabled: boolean, entropy: unknown, query: {
    candidates: string[] | null; chosenModel: string; behaviorProbabilities: Record<string, number> | null;
    predictions: Record<string, number | null>; context: Record<string, unknown>;
  }) {
  const host = entropy as { method: string; sourceId: string } | undefined;
  if (host !== undefined && (!host || host.method !== 'host-uniform-48.v1' || typeof host.sourceId !== 'string'
    || !/^[a-zA-Z0-9._/-]{1,128}$/.test(host.sourceId)
    || !equal(host, { method: host.method, sourceId: host.sourceId }))) return false;
  const draw = query.context.randomization as { numerator: number } | undefined;
  if (draw !== undefined && (!draw || !Number.isSafeInteger(draw.numerator)
    || !equal(draw, { ...(host ?? { method: 'crypto-uniform-48' }), numerator: draw.numerator }))) return false;
  const plan = planSignalRead(scopes, window, enabled, decisionId, {
    version: window.releaseVersion ?? (window.guard ? SIGNAL_RELEASE_TRIAL : SIGNAL_TRIAL), index, draw: draw?.numerator,
  });
  return query.chosenModel === plan.selected && equal(query.candidates, plan.candidates)
    && equal(query.context.windowPlan, plan.windowPlan) && equal(query.context.predictedGain, plan.predictedGain)
    && equal(query.behaviorProbabilities, plan.probabilities) && equal(query.predictions, plan.predictions);
}

// The original paired allocation uses four equal intervals. The directed
// trial splits them into sixteenths without changing the skip probability.
export type QueryDraw = number | (() => number);

// The query receipt records the marginal chance of a physical read. The
// nested assignment records the joint intervention, including its timing.
function assignRelease(candidates: string[], recommended: string, sample: QueryDraw, index: number, version: ReleaseTrial) {
  if (recommended === 'none' || !candidates.includes(recommended) || candidates.length !== 3)
    throw Error('release trial cannot introduce an unapproved read');
  const law = releaseLaw;
  const probabilities = Object.fromEntries(candidates.map(k =>
    [k, k === 'none' ? law.skip : k === recommended ? law.delayed + law.immediate : 0]));
  const draw = typeof sample === 'function' ? sample() : sample;
  if (!Number.isSafeInteger(draw) || draw < 0 || draw >= 2 ** 48) throw Error('invalid signal release draw');
  const arm = draw < law.skip * 2 ** 48 ? 'skip'
    : draw < (law.skip + law.delayed) * 2 ** 48 ? 'delayed' : 'immediate';
  return { selected: arm === 'skip' ? 'none' : recommended, probabilities,
    release: { version, arm, law, propensity: law[arm], successorIndex: index + 1 } };
}

function assign(candidates: string[], recommended: string, sample?: QueryDraw, allocation?: number[]) {
  if (sample === undefined) return {
    selected: recommended, probabilities: Object.fromEntries(candidates.map(k => [k, Number(k === recommended)])),
  };
  if (candidates.length !== 3 || !candidates.includes(recommended)) throw Error('invalid query trial');
  const probabilities = Object.fromEntries(candidates.map((k, i) =>
    [k, allocation ? allocation[i] / 16 : k === recommended ? .5 : .25]));
  // A live source is called only after the complete assignment law exists.
  // Replay supplies the original integer and never consults the source.
  const draw = typeof sample === 'function' ? sample() : sample;
  if (!Number.isSafeInteger(draw) || draw < 0 || draw >= 2 ** 48) throw Error('invalid query trial');
  let upper = 0;
  const selected = candidates.find(k => {
    upper += probabilities[k] * 2 ** 48;
    return draw < upper;
  });
  if (!selected) throw Error('unallocated query draw');
  return { selected, probabilities };
}

// Live pricing and hypothetical next-task decisions share the same response
// map, tie tolerance, acquisition cost and finite-budget recommendation.
function priceOptions(scopes: string[], cells: number[], preferred: string,
  channel: ReturnType<typeof channelEvidence>['channel'], future: FutureValue,
  dispatchDelayMs: number, contextDigest: string, one?: number[][], passive = false) {
  const reserve = Math.max(0, future.keep - future.spend);
  const { hit, net } = actionModel(scopes);
  const blind = hit(cells, scopes.indexOf(preferred));
  const wait = dispatchDelayMs * FILE_CHANGE_CONTRACT.waitPerMs;
  const point = (x: number) => ({ low: x - wait, high: x - wait });
  const options = pair.map(i => {
    const responses = signalResponses(scopes, cells, channel.counts, i, one);
    const price = priceActiveInformation({
      version: 'active-information-value.v1', contextDigest, candidates: scopes,
      acquisitionSource: ADAPTIVE_SIGNAL, acquisitionCost: fee,
      baseline: { action: preferred, downstreamNetReturn: point(net(blind)) },
      branches: responses.map(row => ({
        id: String(Number(row.changed)), probability: row.mass, probabilitySource: ADAPTIVE_SIGNAL,
        evidenceDigest: channel.sourceDigest, action: row.action, downstreamNetReturn: point(net(row.success)),
      })),
    });
    if (price.expectedDelta === null) throw Error('unidentified signal branch');
    const immediateNet = price.expectedDelta;
    const learning = future.after[i] - future.spend;
    const appliedLearning = passive ? 0 : learning;
    const total = immediateNet + appliedLearning - reserve;
    return { probe: scopes[i], responses, immediateNet, learning, appliedLearning, total,
      ...(future.held ? { rateLearning: future.after[i] - future.held[i],
        withinRateLearning: future.held[i] - future.spend } : {}),
      success: responses.reduce((n, row) => n + row.mass * row.success, 0) };
  });
  const nominal = options[Number(options[1].total > options[0].total + 1e-12)];
  return { options, nominal, blind };
}

function forecastDownstream(input: WindowInput, filter: Filter, channel: ReturnType<typeof channelEvidence>['channel'],
  memory: SignalMemory, future: FutureValue, delay: number) {
  if (!Array.isArray(filter)) throw Error('downstream allocation requires a single filter');
  const { scopes, remainingReads, remainingTasks } = input;
  const next = { ...input, remainingReads: remainingReads - 1, remainingTasks: remainingTasks - 1 };
  const tomorrow = continuation(next, channel.counts, undefined, false);
  const cells = predictive(filter);
  const { options } = priceOptions(scopes, cells, scopes[Number(cells[1] > cells[2])], channel, future,
    delay, channel.sourceDigest, signalProbabilities(memory));
  return downstreamValue(scopes, filter, memory, options.map(option => option.immediateNet),
    (child, state, forecast, blind) => {
      const skip = { query: -1, actions: [blind, blind] };
      if (!next.remainingReads) return skip;
      // For renewal, the posterior state is sufficient. Raw lifetime counts
      // and the provenance digest do not enter any branch probability.
      const prices = tomorrow(child, state, false);
      const { nominal } = priceOptions(scopes, forecast, scopes[blind], channel, prices,
        delay, channel.sourceDigest, signalProbabilities(state));
      return nominal.total > 1e-12 ? { query: scopes.indexOf(nominal.probe),
        actions: nominal.responses.map(row => scopes.indexOf(row.action)) } : skip;
    });
}

export function planSignalRead(scopes: string[], window: SignalWindow, enabled: boolean, decisionId: string,
  trial?: { version?: SignalTrial; index: number; draw?: QueryDraw }) {
  const { cells, preferred, channel, future, reserve, remainingReads } = window;
  const contextDigest = digest([decisionId, scopes, window]);
  const { options, nominal, blind } = priceOptions(scopes, cells, preferred, channel, future,
    window.dispatchDelayMs, contextDigest, window.persistence?.one, window.signalLearning === 'passive');
  if (reserve !== Math.max(0, future.keep - future.spend)) throw Error('inconsistent signal reserve');
  if (window.downstream && (!window.directedAdvantages || window.downstream.version !== DOWNSTREAM_QUERY
    || options.some((option, i) => option.immediateNet !== window.downstream!.immediate[i])))
    throw Error('inconsistent downstream quote');
  const guard = window.guard;
  const trialVersion = trial?.version;
  const releaseTrial = isReleaseTrial(trialVersion) ? trialVersion : undefined;
  if (releaseTrial && (!guard || trial?.index !== window.persistence?.windows)
    || window.releaseVersion !== (releaseTrial === FORECAST_RELEASE_TRIAL ? releaseTrial : undefined)
    || guard && (guard.version !== SIGNAL_GUARD && guard.version !== AGE_GUARD || trial && !releaseTrial || !window.persistence))
    throw Error('incompatible guarded signal program');
  const menu = window.pairedSource;
  const monitored = window.windowTransfer?.version === 'window-transfer.v4';
  const paired = trial && (monitored || window.windowTransfer?.version === 'window-transfer.v3') && guard?.buy
    && trialOpportunity(trial.index, window.remainingTasks, remainingReads);
  const decision = window.hull && menu ? chooseUnderStress(window.hull, menu) : undefined;
  const probe = decision?.probe ?? menu?.probe ?? guard?.probe ?? scopes.indexOf(nominal.probe);
  if (monitored !== !!window.hull || !equal(decision, window.hull?.decision)
    || !!paired !== !!menu || menu && (!releaseTrial || menu.version !== 'paired-source.v1'
    || menu.originalProbe !== guard?.probe || menu.priced !== (releaseTrial === FORECAST_RELEASE_TRIAL)
    || menu.options[probe]?.forecast.source !== scopes[probe]
    || menu.priced && !equal(window.releaseForecast, menu.options[probe]?.forecast)))
    throw Error('unbound paired source');
  const best = guard ? options[probe] : nominal;
  const mustForecast = trial !== undefined && releaseTrial === FORECAST_RELEASE_TRIAL && !!guard?.buy
    && trialOpportunity(trial.index, window.remainingTasks, remainingReads);
  if (mustForecast !== !!window.releaseForecast || window.releaseForecast && window.releaseForecast.source !== best.probe)
    throw Error('unbound release forecast');
  const veto = window.releaseForecast?.allow === false;
  if (window.releaseForecast && !equal(window.releaseForecast.assignmentLaw,
    veto ? { skip: 1, delayed: 0, immediate: 0 } : releaseLaw)) throw Error('invalid prior release law');
  const buy = enabled && !veto && !decision?.skip && remainingReads > 0 && (guard ? guard.buy : best.total > 1e-12);
  const recommended = buy ? 'inspect:' + best.probe : 'none';
  const candidates = ['none', ...scopes.map(s => 'inspect:' + s)];
  if (trial && (!Number.isSafeInteger(trial.index) || trial.index < 0 || window.mode !== 'full'
    || window.signalLearning !== 'active' || (enabled && needsTrialDraw(trial.version ?? SIGNAL_TRIAL, trial.index, window))
      !== (trial.draw !== undefined))) throw Error('inconsistent query trial opportunity');
  if (window.directedAdvantages && (!trial || !window.persistence || trial.index !== window.persistence.windows
    || !trialOpportunity(trial.index, window.remainingTasks, remainingReads))) throw Error('invalid directed query opportunity');
  const directed = window.directedAdvantages && window.persistence && trial?.draw !== undefined
    ? directQuery(cells, window.persistence, window.directedAdvantages, remainingReads, candidates.indexOf(recommended),
      window.downstream)
    : undefined;
  const intervention = releaseTrial && trial?.draw !== undefined
    ? assignRelease(candidates, recommended, trial.draw, trial.index, releaseTrial) : undefined;
  if (decision && enabled && !equal(decision.assignmentLaw, intervention?.release.law ?? { skip: 1, delayed: 0, immediate: 0 }))
    throw Error('mismatched terminal assignment law');
  const { selected, probabilities } = intervention ?? assign(candidates, recommended, trial?.draw, directed?.allocation);
  const audit = buy && guard?.version === AGE_GUARD && guard.reason === 'scheduled-audit';
  const auditIndex = audit ? scopes.indexOf(best.probe) + 1 : -1;
  return {
    candidates, selected, probabilities,
    predictions: Object.fromEntries(candidates.map((k, i) => [k, i && i !== auditIndex ? options[i - 1].success : blind])),
    predictedGain: Object.fromEntries(candidates.map((k, i) => [k, i === auditIndex ? -fee : i ? options[i - 1].immediateNet : 0])),
    windowPlan: { version: ADAPTIVE_SIGNAL, contextDigest, options, selected, probe: best.probe,
      ...(audit ? { audit: { lockedTo: decisionId, immediateNet: -fee, opportunityCost: reserve } } : {}),
      ...(guard ? { nominalQuery: enabled && remainingReads > 0 && nominal.total > 1e-12
        ? 'inspect:' + nominal.probe : 'none' } : {}),
      ...(trial ? { recommended, trialIndex: trial.index } : {}),
      ...(intervention ? { release: intervention.release } : {}),
      ...(directed ? { directed } : {}),
      horizon: window.horizon, tailTasks: window.tailTasks, reserve, immediateNet: audit ? -fee : best.immediateNet,
      learning: audit ? 0 : best.learning, total: audit ? -fee - reserve : best.total, reason: !enabled ? 'disabled' : !remainingReads ? 'exhausted'
        : buy ? 'buy' : veto ? 'release-value' : decision?.skip ? 'model-risk' : guard ? 'guard'
          : best.immediateNet + best.appliedLearning <= 0 ? 'nonpositive' : 'reserve' },
  };
}

export type Plan = ReturnType<typeof planSignalRead>['windowPlan'];
export function signalResponse(plan: Plan, scope: string, changed: boolean) {
  if (plan.version !== ADAPTIVE_SIGNAL || (plan.recommended === undefined && plan.probe !== scope)
    || plan.selected !== 'inspect:' + scope)
    throw Error('inspection differs from the selected signal model');
  const branch = plan.options.find(row => row.probe === scope)?.responses[Number(changed)];
  if (!branch || branch.changed !== changed) throw Error('absent signal branch');
  return branch.predictions;
}

/** Validate the local response independently of training or the filesystem.
 * The sequence scorer also reconstructs the counts from earlier records. */
export function matchesSignalResponse(scopes: string[], window: SignalWindow, plan: Plan,
  decisionId: string, scope: string, changed: boolean, predictions: unknown, trial?: unknown) {
  if ((trial !== undefined && trial !== (window.releaseVersion ?? (window.guard ? SIGNAL_RELEASE_TRIAL : SIGNAL_TRIAL)))
    || (trial !== undefined) !== (plan.recommended !== undefined)
    || scopes.length !== 2 || window.version !== ADAPTIVE_SIGNAL || window.cells.length !== 4
    || !window.cells.every(p => Number.isFinite(p) && p > 0 && p < 1)
    || Math.abs(window.cells.reduce((s, p) => s + p, 0) - 1) > 1e-12
    || window.channel.counts.length !== 2 || !window.channel.counts.every(c => c.length === 2
      && c.every(row => row.length === 2 && row.every(n => Number.isSafeInteger(n) && n >= 0 && n <= 128)))
    || plan.contextDigest !== digest([decisionId, scopes, window])) return false;
  const i = scopes.indexOf(scope);
  return i >= 0 && plan.options.length === 2 && plan.options.every((option, index) => option.probe === scopes[index]
    && equal(option.responses, signalResponses(scopes, window.cells, window.channel.counts, index, window.persistence?.one)))
    && equal(predictions, signalResponse(plan, scope, changed));
}
