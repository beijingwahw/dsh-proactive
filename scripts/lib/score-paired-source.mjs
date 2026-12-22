// Reprice both admissible probes from the verified prefix. Neither expert
// can change the response to a bit or replan after the terminal label.
import { matchesReleaseForecast, reconstructReleasePrices, scoreFrozenRelease } from './score-release-forecast.mjs';
import { pricedReleaseRule, releaseRule } from './score-age-guard.mjs';
import { challengeDecision, scoreHullCalendar } from './score-hull-monitor.mjs';

export const pairedSourceRule = 'paired-source.v1';
const sources = [0, 1];
const rank = x => Math.round(x * 1e9);
const near = (x, y) => Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= 1e-9;

function reweight(delta, cells) {
  if (!Array.isArray(cells) || cells.length !== 4 || [...cells].some(p => !Number.isFinite(p) || p < 0)
    || !near(cells.reduce((sum, p) => sum + p, 0), 1)) throw RangeError('invalid paired source expert');
  return delta.reduce((sum, gain, y) => sum + cells[y] * gain, 0);
}

// Skipping is worth zero under either expert. Even a vetoed probe retains
// its diagnostic loss, but cannot set the benchmark faced by the others.
function regrets(options) {
  const eligible = options.filter(o => o?.eligible);
  const slow = Math.max(0, ...eligible.map(o => o.slowNet));
  const fast = Math.max(0, ...eligible.map(o => o.fastNet));
  return options.map(o => o && Math.max(slow - o.slowNet, fast - o.fastNet));
}

function choices(options, originalProbe, losses) {
  const available = sources.filter(i => options[i]?.eligible);
  const nominal = (i, j) => rank(options[j].forecast.paidNet) - rank(options[i].forecast.paidNet)
    || Number(j === originalProbe) - Number(i === originalProbe);
  const nominalProbe = available.sort(nominal)[0] ?? originalProbe;
  const probe = available.sort((i, j) => rank(losses[i]) - rank(losses[j]) || nominal(i, j))[0] ?? originalProbe;
  return { probe, nominalProbe };
}

export function pairedDecision(input, guard, priced, mode = 'robust') {
  const { prefix, memory, remaining, slots } = input;
  if (!guard.buy || memory.windows % 2 !== 0 || !(remaining > 1 && slots > 0))
    return { guard, pairedSource: undefined, forecast: undefined };
  const originalProbe = guard.probe;
  const safe = sources.filter(i => rank(guard.floor[i]) > 0);
  if (!prefix.models || !safe.includes(originalProbe) || typeof priced !== 'boolean'
    || !['robust', 'nominal'].includes(mode)) throw RangeError('invalid paired source opportunity');
  const { slow, fast } = prefix.models;
  const options = [null, null];
  const prices = reconstructReleasePrices(input, safe);
  for (const [index, { forecast, delta }] of prices.entries()) {
    const slowNet = reweight(delta, slow.cells), fastNet = reweight(delta, fast.cells);
    options[safe[index]] = { forecast, delta, slowNet, fastNet, regret: 0, eligible: !priced || forecast.allow };
  }
  const losses = regrets(options);
  for (const i of safe) options[i].regret = losses[i];
  const { probe: robust, nominalProbe } = choices(options, originalProbe, losses);
  const probe = mode === 'nominal' ? nominalProbe : robust;
  const pairedSource = { version: pairedSourceRule, priced, originalProbe, probe, nominalProbe, options };
  return { guard, pairedSource, forecast: priced ? options[probe].forecast : undefined };
}

const fields = (obj, keys) => obj !== null && typeof obj === 'object' && !Array.isArray(obj)
  && Reflect.ownKeys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));
const vector = (actual, expected, compare) => Array.isArray(actual) && actual.length === expected.length
  && Reflect.ownKeys(actual).length === expected.length + 1
  && expected.every((target, i) => Object.hasOwn(actual, i) && compare(actual[i], target));

export function matchesPairedSource(actual, expected) {
  if (expected === undefined) return actual === undefined;
  if (expected?.version !== pairedSourceRule
    || !fields(actual, ['version', 'priced', 'originalProbe', 'probe', 'nominalProbe', 'options'])
    || actual.version !== pairedSourceRule || actual.priced !== expected.priced
    || actual.originalProbe !== expected.originalProbe || actual.probe !== expected.probe
    || actual.nominalProbe !== expected.nominalProbe) return false;
  const { options, priced, originalProbe } = actual;
  if (!vector(options, expected.options, (o, target) => target === null ? o === null
    : fields(o, ['forecast', 'delta', 'slowNet', 'fastNet', 'regret', 'eligible'])
      && matchesReleaseForecast(o.forecast, target.forecast) && vector(o.delta, target.delta, near)
      && near(o.slowNet, target.slowNet) && near(o.fastNet, target.fastNet) && near(o.regret, target.regret)
      && o.eligible === target.eligible && o.eligible === (!priced || o.forecast.allow))) return false;

  // A small numerical discrepancy must not move a decision across a grid
  // boundary, whether reading the stored losses or deriving them afresh.
  const derived = regrets(options);
  if (sources.some(i => options[i] && !near(options[i].regret, derived[i]))) return false;
  return [options.map(o => o?.regret), derived].every(losses => {
    const { probe, nominalProbe } = choices(options, originalProbe, losses);
    return probe === actual.probe && nominalProbe === actual.nominalProbe;
  });
}

// Hold the *actual* prefix, quota, action ticket and release ticket fixed.
// A different source's bit remains unknown, including if neither possible
// answer could have redirected the final file on this ticket.
function localChange(event, originalProbe, oldPaid) {
  const { candidates, context } = event.originalReceipt;
  const source = candidates[originalProbe];
  const originalQuery = oldPaid ? 'inspect:' + source : 'none';
  const changedQuery = originalQuery !== event.queryReceipt.chosenModel;
  const actual = event.receipt.chosenModel;
  if (!changedQuery) return { originalQuery, changedQuery, possibleFiles: [actual], file: 'same' };
  const preferences = oldPaid
    ? event.queryReceipt.context.windowPlan.options[originalProbe].responses.map(r => r.action)
    : [context.actionDistribution.preferred];
  const draw = event.receipt.context.actionRandomization.numerator;
  const possibleFiles = [...new Set(preferences.map(arm => {
    const cut = Number((arm === candidates[0] ? 19n : 1n) * (2n ** 48n) / 20n);
    return candidates[Number(draw >= cut)];
  }))];
  const file = !possibleFiles.includes(actual) ? 'changed' : possibleFiles.length === 1 ? 'same' : 'unresolved';
  return { originalQuery, changedQuery, possibleFiles, file };
}

// Only called on the independently admitted final calendar. The chosen
// branch is scored with the original receipt, including guarded-route
// purchases whose priced counterpart would have abstained.
export function scorePairedSources(events, policy, pairs, tickets) {
  if (events.length !== 31 || ![releaseRule, pricedReleaseRule].includes(policy))
    throw Error('invalid-paired-source-calendar');
  const monitored = events[10].originalReceipt.context.adaptiveWindow.windowTransfer.version === 'window-transfer.v4';
  const scored = events.slice(10).map((event, i) => {
    const p = event.originalReceipt.context, w = p.adaptiveWindow;
    const target = Number(event.evidence.verdict.goalAchieved);
    const paid = event.queryReceipt.chosenModel !== 'none';
    const opportunity = i % 2 === 0 && i < 20 && w.remainingReads > 0 && w.guard.buy;
    if (event.taskId !== 'window-' + (i + 11) || p.phase !== 'eval' || p.signalTrial !== policy
      || p.dispatchDelayMs !== 500 || w.windowTransfer.version !== (monitored ? 'window-transfer.v4' : 'window-transfer.v3')
      || !!w.hull !== monitored || !!w.hull?.decision !== (monitored && opportunity)
      || typeof event.evidence.verdict.goalAchieved !== 'boolean' || opportunity !== !!w.pairedSource
      || opportunity && (w.pairedSource.version !== pairedSourceRule || w.pairedSource.priced !== (policy === pricedReleaseRule)))
      throw Error('unbound-paired-source-calendar');
    return { event, target, net: (210 * target - 45 - 8 * Number(paid)) / 20 };
  });
  const calibration = scoreFrozenRelease(scored, true);
  if (!calibration || calibration.randomized.count !== pairs.length) throw Error('invalid-source-calibration');
  let assigned = 0;
  const decisions = [];
  for (const { event } of scored) {
    const { pairedSource: menu, tracking, cells, hull } = event.originalReceipt.context.adaptiveWindow;
    if (!menu) continue;
    const { options, nominalProbe, originalProbe } = menu;
    const probe = hull?.decision.probe ?? menu.probe;
    const selected = options[probe], original = options[originalProbe];
    const frame = calibration.rows[decisions.length];
    const { candidates } = event.originalReceipt, query = event.queryReceipt;
    const source = candidates[probe], randomized = selected.eligible && !hull?.decision.skip;
    const probability = randomized ? .75 : 0;
    if (frame?.taskId !== event.taskId || randomized !== frame.randomized || selected.forecast.source !== source
      || query.context.windowPlan.probe !== source || query.behaviorProbabilities.none !== 1 - probability
      || candidates.some((scope, i) => query.behaviorProbabilities['inspect:' + scope] !== (i === probe ? probability : 0)))
      throw Error('wrong-source-propensity');
    if (randomized) {
      const pair = pairs[assigned++];
      if (pair?.taskId !== frame.taskId || pair.successorId !== frame.successorId || pair.source !== source
        || pair.arm !== frame.arm || pair.propensity !== frame.propensity
        || !near(pair.firstNet, frame.first.realizedNet) || !near(pair.successorNet, frame.successor.realizedNet))
        throw Error('unmatched-paired-settlement');
    }
    const slowShare = tracking.joint.reduce((sum, row) => sum + row[0], 0);
    const quotes = options.map((o, i) => {
      if (!o) return null;
      const f = o.forecast;
      if (!near(reweight(o.delta, cells), f.paidNet) || !near(reweight(o.delta, tracking.slowCells), o.slowNet)
        || !near(reweight(o.delta, tracking.fastCells), o.fastNet)
        || !near(slowShare * o.slowNet + (1 - slowShare) * o.fastNet, f.paidNet)
        || !near(f.skip.net, selected.forecast.skip.net) || f.source !== candidates[i]
        || !near(f.immediate.first.net, f.delayed.first.net)
        || !near(f.learningNet, f.immediate.successor.net - f.delayed.successor.net)
        || !near(f.paidNet, f.delayed.net - f.skip.net + 2 * f.learningNet / 3)
        || event.originalReceipt.context.informationAllowance.remaining === 1 && !near(f.learningNet, 0))
        throw Error('inconsistent-source-quote');
      return { source: f.source, eligible: o.eligible, slowNet: o.slowNet, fastNet: o.fastNet,
        regret: o.regret, paidNet: f.paidNet, today: f.immediate.first.net - f.skip.first.net,
        successorWithheld: f.delayed.successor.net - f.skip.successor.net, learningNet: f.learningNet };
    });
    const disagree = options.every(o => o?.eligible)
      && Math.sign(rank(options[0].slowNet) - rank(options[1].slowNet))
        * Math.sign(rank(options[0].fastNet) - rank(options[1].fastNet)) < 0;
    // These two accounting identities concern the original two-expert
    // ranking only. A new stress scenario may reverse that ordering.
    const nominal = options[nominalProbe], baseline = options[menu.probe];
    const regretReduction = nominal.regret - baseline.regret;
    const nominalCost = nominal.forecast.paidNet - baseline.forecast.paidNet;
    if (regretReduction < -1e-9 || nominalCost < -1e-9) throw Error('dominated-source-ranking');
    const paid = frame.bit !== null;
    const ticket = tickets?.[event.taskId];
    if (monitored && (!Number.isSafeInteger(ticket) || ticket < 0 || ticket >= 2 ** 48
      || paid !== (randomized && ticket >= 2 ** 46))) throw Error('unbound-source-ticket');
    const paidTicket = monitored ? ticket >= 2 ** 46 : paid;
    const alternative = (i, skip = false) => localChange(event, i, !skip && paidTicket && options[i].eligible);
    const skipOnly = hull && challengeDecision(hull, menu, 'skipOnly');
    const always = hull && challengeDecision(hull, menu, 'always');
    decisions.push({ taskId: event.taskId, original: candidates[originalProbe], nominal: candidates[nominalProbe],
      sameHistory: alternative(originalProbe),
      ...(hull ? { riskSkip: hull.decision.skip, strength: hull.strength,
        nominalSource: alternative(nominalProbe), pairedOriginal: alternative(menu.probe),
        skipOnly: alternative(skipOnly.probe, skipOnly.skip), alwaysChallenge: alternative(always.probe, always.skip),
        preStressSource: candidates[menu.probe], stressNet: hull.decision.stressNet, regrets: hull.decision.regrets } : {}),
      source, slowShare, quotes, disagree, regretReduction, nominalCost,
      rerouted: probe !== originalProbe && !hull?.decision.skip, restored: randomized && !original.eligible,
      robustOverride: menu.probe !== nominalProbe, paid, arm: frame.arm, randomized, sourceReadProbability: probability,
      actualArmProbability: randomized ? frame.propensity : 1, realizedQuery: query.chosenModel });
  }
  if (assigned !== pairs.length || decisions.length !== calibration.rows.length) throw Error('missing-paired-source-decision');
  const count = key => decisions.filter(row => row[key]).length;
  const starts = scored.filter((_, i) => i % 2 === 0 && i < 20).map(r => r.event.originalReceipt.context.adaptiveWindow);
  const eligibleCounts = decisions.map(row => row.quotes.filter(o => o?.eligible).length);
  const funnel = { starts: starts.length, exhausted: starts.filter(w => !w.remainingReads).length,
    guardRefused: starts.filter(w => w.remainingReads && !w.guard.buy).length,
    pricedVeto: eligibleCounts.filter(n => !n).length, single: eligibleCounts.filter(n => n === 1).length,
    two: eligibleCounts.filter(n => n === 2).length, twoWithoutStrictConflict: eligibleCounts.filter(n => n === 2).length - count('disagree'),
    reroutedButSkipped: decisions.filter(r => r.rerouted && !r.paid).length,
    ...(monitored ? { riskSkips: count('riskSkip'),
      changedByRiskSkip: decisions.filter(r => r.riskSkip && r.pairedOriginal.changedQuery).length,
      riskSkipsAgainstLegacy: decisions.filter(r => r.riskSkip && r.sameHistory.changedQuery).length,
      changedByChallenge: decisions.filter(r => r.skipOnly.changedQuery).length } : {}),
    changedQueryByFile: Object.fromEntries(['same', 'changed', 'unresolved'].map(status => [status,
      decisions.filter(r => r.sameHistory.changedQuery && r.sameHistory.file === status).length])) };
  if (funnel.starts !== funnel.exhausted + funnel.guardRefused + funnel.pricedVeto + funnel.single + funnel.two
    || count('rerouted') + (funnel.riskSkipsAgainstLegacy ?? 0)
      !== funnel.reroutedButSkipped + Object.values(funnel.changedQueryByFile).reduce((a, b) => a + b, 0))
    throw Error('inconsistent-source-funnel');
  return { version: monitored ? 'paired-source.v2' : pairedSourceRule, policy, opportunities: decisions.length, paid: count('paid'),
    ...(monitored ? { terminalEvidence: scoreHullCalendar(events),
      rankingScope: 'robustOverride, regretReduction and nominalCost describe pairedOriginal versus nominalSource before stress. On a risk skip, source indexes the retained quote only.' } : {}),
    disagreements: count('disagree'), rerouted: count('rerouted'), restored: count('restored'),
    robustOverrides: count('robustOverride'), funnel, decisions, calibration,
    scope: 'Forecast errors score only the realized arm. Unchosen sources have zero read probability at this decision.',
    alternativeSourceValueIdentified: false, promotionAuthorized: false };
}
