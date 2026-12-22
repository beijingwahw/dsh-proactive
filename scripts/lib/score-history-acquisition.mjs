// Post-collection decision under missing evidence. No archive reader,
// likelihood over missing bits or rollout outcomes enter the planner.
import { createHash } from 'node:crypto';
import { policyNames } from './score-history-policies.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fee = 8; // twentieths of one work-credit, the registered read tariff
const amount = ticks => ticks / 20;
const integer = x => Math.round(x * 20);

// Both calendars must face the SAME fixed rival. Their latent file bits
// are disjoint and neither the frozen route nor the terminal sequence is
// changed by the hypothetical readings. Sum each pair before maximizing.
function decide(a, b) {
  const byPolicy = {};
  let choice, worst = Infinity;
  for (const p of policyNames) {
    const losses = policyNames.map(q => {
      const x = a[p][q], y = b[p][q];
      if (![x, y].every(v => Number.isSafeInteger(v) && Math.abs(v) <= 4490 && (p !== q || v === 0)))
        throw Error('invalid-history-policy-advantage');
      return x + y;
    });
    const value = Math.max(...losses);
    if (!losses.every(Number.isSafeInteger) || value < 0) throw Error('invalid-history-policy-regret');
    byPolicy[p] = { worstRegret: amount(value), rival: policyNames[losses.indexOf(value)] };
    if (value < worst) { choice = p; worst = value; }
  }
  return { choice, worstRegret: amount(worst), byPolicy };
}

export function planHistoryReview(evaluation, calendars, registryDigest) {
  const comparisons = evaluation.map(({ longitudinal }) => longitudinal.comparison);
  if (comparisons.length !== 2 || calendars.length !== 4 || typeof registryDigest !== 'string'
    || !/^[a-f0-9]{64}$/.test(registryDigest)
    || evaluation.some((e, i) => e.index !== i + 2 || e.panel !== calendars[i + 2].panel))
    throw Error('incomplete-history-review');
  const before = decide(comparisons[0].maximum, comparisons[1].maximum);
  const candidates = [];
  for (const [i, { queries }] of comparisons.entries()) for (const query of queries) {
    const { taskId, scope } = query, index = i + 2;
    if (!Array.isArray(query.answers) || query.answers.length !== 2
      || !/^window-(1[1-9]|2[0-9]|3[01])$/.test(taskId) || !['root', 'secondary'].includes(scope))
      throw Error('invalid-history-review-question');
    const answers = [0, 1].map(bit => decide(query.answers[bit], comparisons[1 - i].maximum));
    for (const p of policyNames) for (const q of policyNames)
      if (Math.max(query.answers[0][p][q], query.answers[1][p][q]) !== comparisons[i].maximum[p][q])
        throw Error('invalid-history-review-partition');
    const worst = Math.max(...answers.map(a => integer(a.worstRegret)));
    const saving = integer(before.worstRegret) - worst - fee;
    candidates.push({ index, panel: calendars[index].panel, taskId, scope, answers,
      worstRegretWithFee: amount(worst + fee), guaranteedReductionAfterFee: amount(saving) });
  }
  // Tie-break without using the answer. A reduction equal to the fee is
  // insufficient. Each candidate competes for the SAME single audit read.
  candidates.sort((a, b) => b.guaranteedReductionAfterFee - a.guaranteedReductionAfterFee
    || a.index - b.index || Number(a.taskId.slice(7)) - Number(b.taskId.slice(7))
    || Number(a.scope === 'secondary') - Number(b.scope === 'secondary'));
  const selected = candidates[0]?.guaranteedReductionAfterFee > 0 ? candidates[0] : null;
  const plan = { version: 'history-review.v1', registryDigest, heads: calendars.map(c => c.head),
    target: 'minimum worst regret among six fixed policies across both evaluation calendars, holding the assigned release version fixed',
    policies: policyNames, comparisonDigest: digest(comparisons),
    unit: 'work-credit', allowance: 1, referenceFee: amount(fee), before,
    candidateCount: candidates.length, candidateDigest: digest(candidates), selected,
    reason: selected ? 'positive-minimax-reduction' : 'no-guaranteed-benefit-after-fee',
    promotionAuthorized: false };
  return { ...plan, planDigest: digest(plan) };
}

// Recompute the entire score and plan from bound inputs before permitting
// a separate evaluator-only reveal. Never accept a caller-selected bit.
export function settleHistoryReview(plan, pin, loadPanel) {
  const { planDigest, ...body } = plan;
  if (pin !== planDigest || digest(body) !== pin) throw Error('unmatched-history-review-pin');
  if (!plan.selected) return { planDigest, disclosedBits: 0, referenceCost: 0, after: plan.before,
    decisionChanged: false, conditionalRegretReductionAfterFee: 0, usedForLearning: false, promotionAuthorized: false };
  const { index, panel, taskId, scope, answers } = plan.selected;
  const { binding, tasks } = loadPanel(panel);
  const row = tasks.find(({ task }) => task.id === taskId);
  if (binding.history?.index !== index || binding.panel !== panel || row?.task.phase !== 'eval'
    || !['root', 'secondary'].includes(scope) || typeof row.earlyFiles?.[scope] !== 'string'
    || typeof row.baseline?.[scope] !== 'string') throw Error('unavailable-history-review-input');
  const bit = Number(row.earlyFiles[scope] !== row.baseline[scope]);
  const after = answers[bit];
  return { planDigest, index, panel, taskId, scope, inputDigest: binding.input,
    disclosedBits: 1, referenceCost: plan.referenceFee, bit, after,
    decisionChanged: plan.before.choice !== after.choice,
    conditionalRegretReductionAfterFee: amount(integer(plan.before.worstRegret) - integer(after.worstRegret) - fee),
    usedForLearning: false, promotionAuthorized: false };
}
