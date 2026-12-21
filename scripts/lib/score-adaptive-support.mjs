import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { persistenceRule, signalRule } from './score-file-signal.mjs';
import { directedRule, matchesDirected } from './score-directed-query.mjs';
import { downstreamRule } from './score-downstream-query.mjs';

const reject = (reason, taskId) => ({ valid: false, identifiable: false, reason, taskId });

// Input is the entire eval suffix after the independent adaptive-window audit.
// A target intervenes on ONE query at a logged history, keeping the downstream
// action rule fixed. It does not regenerate future histories or restore quota.
export function auditSignalSupport(events) {
  if (!Array.isArray(events) || !events.length) return reject('missing-signal-evaluation');
  const prior = events[0]?.originalReceipt;
  const scopes = prior?.candidates, delay = prior?.context?.dispatchDelayMs;
  const limit = prior?.context?.informationAllowance?.limit;
  if (!Array.isArray(scopes) || scopes.length !== 2 || new Set(scopes).size !== 2
    || !scopes.every(s => typeof s === 'string' && s.length)
    || !Number.isSafeInteger(limit) || limit < 0
    || !Number.isSafeInteger(delay) || delay <= 0 || delay > 1000) return reject('invalid-signal-contract');

  const keys = ['none', ...scopes.map(s => 'inspect:' + s)];
  const seen = new Set(), contexts = [];
  let spent = 0;
  for (const [i, event] of events.entries()) {
    const { taskId, originalReceipt: d, queryReceipt: query } = event ?? {};
    const p = d?.context, window = p?.adaptiveWindow, q = query?.context;
    if (typeof taskId !== 'string' || !taskId || seen.has(taskId) || d?.nodeId !== taskId
      || query?.nodeId !== taskId || !d.id || q?.parentDecisionId !== d.id
      || p?.phase !== 'eval' || p.mode !== 'full' || p.informationPolicy !== 'value'
      || p.acquisitionRule !== signalRule || window?.version !== signalRule || window.signalLearning !== 'active'
      || window.remainingTasks !== events.length - i || !equal(d.candidates, scopes)
      || p.metric !== 'file-change.v1' || p.dispatchPolicy !== undefined || p.dispatchDelayMs !== delay
      || p.informationAccess === 'unavailable' || p.resourceBudget?.actionAttempts !== 1 || p.resourceBudget.resultQueries
      || p.windowEnd - p.windowStart !== 1000 || q.quotedCost !== .4 || q.unit !== 'work-credit')
      return reject('invalid-signal-context', taskId);
    seen.add(taskId);
    const remainingReads = limit - spent;
    const contextDigest = createHash('sha256').update(JSON.stringify([d.id, scopes, window])).digest('hex');
    if (q.windowPlan?.contextDigest !== contextDigest || window.remainingReads !== remainingReads
      || p.resourceBudget.informationAttempts !== Number(remainingReads > 0)
      || !equal(p.informationAllowance, { version: 'file-information-budget.v1', limit, spent, remaining: remainingReads })
      || !equal(q.informationAllowance, p.informationAllowance))
      return reject('unbound-signal-budget-or-history', taskId);

    const { chosenModel: chosen, behaviorProbabilities: law } = query;
    if (!keys.includes(chosen) || !equal(query.candidates, keys) || q.windowPlan.selected !== chosen
      || q.randomization !== undefined || !remainingReads && chosen !== 'none'
      || !law || Object.keys(law).length !== keys.length
      || keys.some(k => !Object.hasOwn(law, k) || law[k] !== Number(k === chosen)))
      return reject('invalid-signal-query-law', taskId);
    if (!remainingReads) continue;
    contexts.push({ taskId, contextDigest, remainingReads, chosen, probabilities: { ...law },
      priorId: d.id, queryId: query.id });
    if (chosen !== 'none') spent++;
  }

  const eligible = contexts.length;
  const targets = Object.fromEntries(keys.map(key => {
    const gapTaskIds = contexts.filter(c => c.probabilities[key] === 0).map(c => c.taskId);
    const matches = contexts.filter(c => c.chosen === key).length;
    // V2's deterministic query law makes every matching inverse propensity 1.
    // ESS describes only those matches and cannot repair zero support elsewhere.
    // Contract costs in ten-thousandths: reasoning, action, verification, wait, optional read.
    const cost = 2000 + 10000 + 4000 + 1000 + delay + (key === 'none' ? 0 : 4000);
    return [key, {
      supported: eligible - gapTaskIds.length, gapTaskIds, matches, ess: matches,
      minPropensity: eligible ? Number(!gapTaskIds.length) : null,
      maxPossibleWeight: eligible && !gapTaskIds.length ? 1 : null,
      maxObservedWeight: matches ? 1 : null,
      maxNormalizedWeight: matches ? 1 / matches : null,
      netBounds: { lower: -(cost + 5000) / 10000, upper: (100000 - cost) / 10000 },
      reason: !eligible ? 'no-eligible-contexts' : gapTaskIds.length ? 'zero-query-propensity' : 'on-policy-only',
    }];
  }));
  return {
    valid: true, identifiable: false, reason: eligible ? 'no-within-context-query-overlap' : 'no-eligible-contexts',
    eligible, excluded: events.length - eligible, unit: 'work-credit', contexts, targets,
  };
}

// Local receipt invariants. The sequence audit separately reconstructs
// the advantages, regret, information and optimizing split from past data.
function validAllocation(design, advantages, baseline, slots, downstream) {
  const allocation = design?.allocation;
  if (!Array.isArray(allocation) || allocation.length !== 3 || !allocation.every(Number.isSafeInteger)
    || allocation[0] !== baseline[0] || allocation[1] < 2 || allocation[2] < 2
    || allocation[1] + allocation[2] !== 16 - baseline[0] || !equal(design.advantages, advantages)
    || !Array.isArray(design.regret) || !Array.isArray(design.information) || design.information[0] !== 0
    || [...design.regret, ...design.information].some(x => !Number.isFinite(x) || x < 0)) return false;
  const winners = advantages.map(([a, b]) => {
    const scores = [0, Math.round(a * 1e9), Math.round(b * 1e9)];
    return scores.indexOf(Math.max(...scores));
  });
  const fallback = slots === 1 ? 'last-read'
    : !downstream && design.information.every(x => Math.round(x * 1e9) === 0) ? 'no-decision-information' : null;
  const unchanged = equal(allocation, baseline);
  if (fallback && !unchanged) return false;
  if (downstream && !equal(design.downstream, downstream)) return false;
  return matchesDirected(design, { version: downstream ? downstreamRule : directedRule,
    downstream, advantages, winners, baseline, allocation,
    regret: design.regret, information: design.information,
    reason: fallback ?? (unchanged ? 'unchanged' : 'redirected') });
}

// Verify the draw against frozen recommendation and candidate order. This
// reconstructs the assignment, but cannot attest to the source of randomness.
export function validTrialAssignment(event, evalIndex, eligible, recommendation) {
  const d = event?.originalReceipt, q = event?.queryReceipt, p = d?.context;
  const scopes = d?.candidates, plan = q?.context?.windowPlan, draw = q?.context?.randomization;
  if (!Number.isSafeInteger(evalIndex) || evalIndex < 0 || p?.signalTrial !== 'paired-query.v1'
    || !Array.isArray(scopes) || scopes.length !== 2 || new Set(scopes).size !== 2
    || !scopes.every(s => typeof s === 'string' && s.length)
    || !['value', 'none'].includes(p.informationPolicy)
    || p.informationPolicy === 'none' && (recommendation !== 'none' || plan?.reason !== 'disabled')
    || eligible !== (p.informationPolicy === 'value' && evalIndex % 2 === 0
      && p.remainingTasks > 1 && p.informationAllowance?.remaining > 0)
    || !plan || plan.trialIndex !== evalIndex || !scopes.includes(plan.probe) || plan.recommended !== recommendation
    || recommendation !== 'none' && recommendation !== 'inspect:' + plan.probe) return false;
  const keys = ['none', ...scopes.map(s => 'inspect:' + s)];
  const entropy = p.informationEntropy;
  if (entropy !== undefined && (entropy?.method !== 'host-uniform-48.v1' || typeof entropy.sourceId !== 'string'
    || !/^[a-zA-Z0-9._/-]{1,128}$/.test(entropy.sourceId) || entropy.sourceId === p.actionEntropy?.sourceId
    || !equal(entropy, { method: entropy.method, sourceId: entropy.sourceId }))) return false;
  const downstream = p.signalAllocation === downstreamRule;
  const directed = downstream || p.signalAllocation === directedRule, window = p.adaptiveWindow;
  const opportunity = evalIndex % 2 === 0 && p.remainingTasks > 1 && p.informationAllowance?.remaining > 0;
  const advantages = window?.directedAdvantages;
  if (p.signalAllocation !== undefined && !directed || event.receipt?.context?.signalAllocation !== p.signalAllocation
    || (downstream && opportunity ? window?.downstream?.version !== downstreamRule : window?.downstream !== undefined)
    || directed && (p.phase !== 'eval' || window?.persistence?.version !== persistenceRule
      || window.persistence.windows !== evalIndex || window.guard !== undefined || plan.nominalQuery !== undefined)
    || (directed && opportunity ? !Array.isArray(advantages) || advantages.length !== 16
      || Array.from(advantages).some(row => !Array.isArray(row) || row.length !== 2
        || !Number.isFinite(row[0]) || !Number.isFinite(row[1])) : advantages !== undefined)) return false;
  const baseline = keys.map(k => k === recommendation ? 8 : 4);
  if (directed && eligible
    ? !validAllocation(plan.directed, advantages, baseline, p.informationAllowance.remaining, window.downstream)
    : plan.directed !== undefined) return false;
  const cells = plan.directed?.allocation ?? baseline;
  const probabilities = keys.map((k, i) => eligible ? cells[i] / 16 : Number(k === recommendation));
  if (!equal(q.candidates, keys)
    || !equal(q.behaviorProbabilities, Object.fromEntries(keys.map((k, i) => [k, probabilities[i]])))) return false;
  let selected = recommendation;
  if (eligible) {
    const grid = 2 ** 48, numerator = draw?.numerator;
    if (!Number.isSafeInteger(numerator) || numerator < 0 || numerator >= grid
      || !equal(draw, { ...(entropy ?? { method: 'crypto-uniform-48' }), numerator })) return false;
    let threshold = 0;
    selected = keys.find((_, i) => (threshold += probabilities[i] * grid) > numerator);
  } else if (draw !== undefined) return false;
  return selected === q.chosenModel && selected === plan.selected;
}

// A single intervention at pair start. Its successor follows the resulting
// history and quota. Only the query draw, never the action draw, is weighted.
function trialTarget(pairs, key, delay) {
  const gapTaskIds = [];
  let matches = 0, weightSum = 0, squares = 0, maxWeight = 0, matchedNetSum = 0;
  let minPropensity = Infinity;
  let lower = Infinity, upper = -Infinity;
  for (const pair of pairs) {
    const target = key === 'recommended' ? pair.recommended : key;
    const probability = pair.probabilities[target];
    minPropensity = Math.min(minPropensity, probability);
    // The successor may spend one read only if the intervention leaves quota.
    const read = Number(target !== 'none'), possibleReads = read + Number(pair.remainingReads > read);
    lower = Math.min(lower, -(2 * (22000 + delay) + 4000 * possibleReads) / 10000);
    upper = Math.max(upper, (2 * (83000 - delay) - 4000 * read) / 10000);
    if (!probability) gapTaskIds.push(pair.taskId);
    else if (pair.chosen === target) {
      const weight = 1 / probability;
      matches++;
      weightSum += weight;
      squares += weight * weight;
      maxWeight = Math.max(maxWeight, weight);
      matchedNetSum += pair.net;
    }
  }
  const supported = pairs.length - gapTaskIds.length;
  return {
    supported, coverage: pairs.length ? supported / pairs.length : null, gapTaskIds, matches,
    matchedFraction: pairs.length ? matches / pairs.length : null,
    minPropensity: pairs.length ? minPropensity : null, maxPossibleWeight: pairs.length && minPropensity ? 1 / minPropensity : null,
    maxObservedWeight: matches ? maxWeight : null,
    weightSum, ess: squares ? weightSum ** 2 / squares : 0,
    maxNormalizedWeight: weightSum ? maxWeight / weightSum : null,
    netBounds: pairs.length ? { lower, upper } : null,
    matchedNetSum: matches ? matchedNetSum : null, matchedNetMean: matches ? matchedNetSum / matches : null,
    reason: !pairs.length ? 'no-eligible-pairs' : gapTaskIds.length ? 'zero-query-propensity'
      : !matches ? 'no-matching-draws' : 'descriptive-matches-only',
  };
}

// Use independently verified per-task net and goal, aligned to the full eval
// suffix. Never drop a successor because it failed or used the last read.
export function auditSignalTrial(events, rows) {
  if (!Array.isArray(events) || !events.length || !Array.isArray(rows) || rows.length !== events.length)
    return reject('incomplete-signal-trial');
  const first = events[0]?.originalReceipt, scopes = first?.candidates;
  const delay = first?.context?.dispatchDelayMs, limit = first?.context?.informationAllowance?.limit;
  if (!Number.isSafeInteger(limit) || limit < 0 || !Number.isSafeInteger(delay) || delay <= 0 || delay > 1000)
    return reject('invalid-signal-trial-contract');
  const pairs = [], seen = new Set();
  let spent = 0;
  for (const [i, event] of events.entries()) {
    const { taskId, originalReceipt: d, queryReceipt: q } = event ?? {};
    const row = rows[i], p = d?.context, window = p?.adaptiveWindow, plan = q?.context?.windowPlan;
    const remainingReads = limit - spent;
    if (typeof taskId !== 'string' || !taskId || seen.has(taskId) || row?.taskId !== taskId
      || d?.nodeId !== taskId || q?.nodeId !== taskId || !d.id || q.context?.parentDecisionId !== d.id
      || p?.phase !== 'eval' || p.mode !== 'full' || p.informationPolicy !== 'value'
      || p.acquisitionRule !== signalRule || window?.version !== signalRule || window.signalLearning !== 'active'
      || p.remainingTasks !== events.length - i || window.remainingTasks !== p.remainingTasks
      || !equal(d.candidates, scopes) || !equal(p.informationEntropy, first.context.informationEntropy)
      || p.signalAllocation !== first.context.signalAllocation
      || p.metric !== 'file-change.v1' || p.dispatchPolicy !== undefined || p.dispatchDelayMs !== delay
      || p.windowEnd - p.windowStart !== 1000 || q.context.quotedCost !== .4 || q.context.unit !== 'work-credit'
      || p.informationAccess === 'unavailable' || p.resourceBudget?.actionAttempts !== 1 || p.resourceBudget.resultQueries
      || p.resourceBudget.informationAttempts !== Number(remainingReads > 0)
      || window.remainingReads !== remainingReads || !equal(q.context.informationAllowance, p.informationAllowance)
      || !equal(p.informationAllowance, { version: 'file-information-budget.v1', limit, spent, remaining: remainingReads }))
      return reject('invalid-signal-trial-context', taskId);
    seen.add(taskId);
    const contextDigest = createHash('sha256').update(JSON.stringify([d.id, scopes, window])).digest('hex');
    const eligible = i % 2 === 0 && i + 1 < events.length && remainingReads > 0;
    if (plan?.contextDigest !== contextDigest || !Number.isFinite(plan.total))
      return reject('invalid-signal-trial-plan', taskId);
    const recommended = remainingReads > 0 && plan.total > 1e-12 ? 'inspect:' + plan.probe : 'none';
    if (!validTrialAssignment(event, i, eligible, recommended)) return reject('invalid-signal-trial-assignment', taskId);
    const chosen = q.chosenModel, read = Number(chosen !== 'none');
    if (row.query !== chosen || ![0, 1].includes(row.goal) || !Number.isFinite(row.net)
      || Math.abs(row.net - (105000 * row.goal - 22000 - delay - 4000 * read) / 10000) > 1e-12)
      return reject('invalid-signal-trial-outcome', taskId);
    if (eligible) {
      const propensity = q.behaviorProbabilities[chosen];
      pairs.push({ taskId, contextDigest, remainingReads, recommended, chosen, priorId: d.id, queryId: q.id,
        probabilities: { ...q.behaviorProbabilities }, propensity, weight: 1 / propensity });
    } else if (i % 2 === 1 && pairs.at(-1)?.taskId === rows[i - 1].taskId) {
      const start = rows[i - 1];
      Object.assign(pairs.at(-1), { successorId: taskId, goalCount: start.goal + row.goal,
        firstNet: start.net, successorNet: row.net, net: start.net + row.net });
    }
    spent += read;
  }
  const keys = ['none', ...scopes.map(s => 'inspect:' + s), 'recommended'];
  return {
    valid: true, identifiable: false, reason: pairs.length ? 'randomness-not-independently-verified' : 'no-eligible-pairs',
    eligible: pairs.length, excluded: Math.floor(events.length / 2) - pairs.length, unpairedTasks: events.length % 2,
    unit: 'work-credit', pairs, targets: Object.fromEntries(keys.map(k => [k, trialTarget(pairs, k, delay)])),
  };
}
