// Local frozen-branch audit. No import from the runtime policy.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { policyTags } from './score-policy-tags.mjs';
import { ageRule, isReleaseRule } from './score-age-guard.mjs';
export const signalRule = 'adaptive-window-budget.v2';
export const persistenceRule = 'renewing-channel.v1';
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const near = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 1e-12;
const grid = 2n ** 48n;

// Ease of seeing an early change depends on the eventual changed bit of
// this source. Compute the two joint marginals before conditioning.
export function signalBranches(scopes, cells, counts, i, projection) {
  const [a, b] = scopes;
  const [none, onlyB, onlyA, both] = cells;
  return [0, 1].map(z => {
    // Match the contract's binary arithmetic at ties. Dividing the negative
    // count directly can move a marginal by one ulp and flip a strict choice.
    const [absent, present] = counts[i].map(([no, yes], y) => {
      const positive = projection ? projection[i][y] : (yes + (y ? 3 : 1)) / (no + yes + 4);
      return z ? positive : 1 - positive;
    });
    const aOnly = onlyA * (i === 0 ? present : absent);
    const bOnly = onlyB * (i === 0 ? absent : present);
    const common = both * present;
    const mass = none * absent + bOnly + aOnly + common;
    const predictions = { [a]: (aOnly + common) / mass, [b]: (bOnly + common) / mass };
    const action = predictions[b] > predictions[a] + (projection ? 1e-12 : 0) ? b : a;
    const p = Number((action === a ? 19n : 1n) * grid / 20n) / Number(grid);
    return { mass, predictions, action, success: p * predictions[a] + (1 - p) * predictions[b] };
  });
}

// Independent pricing for both factual and intervened histories. Discrete
// choices must be made on these totals before comparing to any receipt.
export function quoteSignalRead({ scopes, cells, counts, preferred, projection, future, signalLearning }) {
  const [a, b] = scopes;
  const p = Number((preferred === a ? 19n : 1n) * grid / 20n) / Number(grid);
  const blind = cells[3] + p * cells[2] + (1 - p) * cells[1];
  const reserve = Math.max(0, future.keep - future.spend);
  const options = [a, b].map((probe, i) => {
    const responses = signalBranches(scopes, cells, counts, i, projection);
    const success = responses.reduce((sum, row) => sum + row.mass * row.success, 0);
    const immediateNet = 10.5 * (success - blind) - .4;
    const learning = future.after[i] - future.spend;
    const appliedLearning = signalLearning === 'passive' ? 0 : learning;
    const total = immediateNet + appliedLearning - reserve;
    if (!Number.isFinite(total)) throw RangeError('invalid continuation value');
    return { probe, responses, success, immediateNet, learning, appliedLearning, total,
      ...(future.held ? { rateLearning: future.after[i] - future.held[i],
        withinRateLearning: future.held[i] - future.spend } : {}) };
  });
  const best = Number(options[1].total > options[0].total + 1e-12);
  return { options, reserve, best, recommend: options[best].total > 1e-12 ? best : -1 };
}

export function validSignalResponses(scopes, recorded, model) {
  return recorded?.length === 2 && model.every((expected, z) => {
    const row = recorded[z];
    return row?.changed === Boolean(z) && near(row.mass, expected.mass) && near(row.success, expected.success)
      && row.action === expected.action && scopes.every(s => near(row.predictions[s], expected.predictions[s]));
  });
}

export function validSignalRead(event) {
  try {
    const { originalReceipt: before, receipt: action, queryReceipt: query, evidence } = event;
    const scopes = before.candidates, read = evidence.raw.query.observation, i = scopes.indexOf(read.scope);
    const window = before.context.adaptiveWindow, plan = query.context.windowPlan;
    const counts = window.channel.counts;
    if (scopes.length !== 2 || i < 0 || before.context.metric !== 'file-change.v1' || before.context.phase !== 'eval'
      || ![before, action].every(d => d.context.acquisitionRule === signalRule && d.context.predictionComposition === signalRule)
      || !equal(action.context.adaptiveWindow, window) || window.version !== signalRule || plan.version !== signalRule
      || (!policyTags(before).includes(signalRule)
        && !(typeof before.context.policyDefinitionHash === 'string' && /^[0-9a-f]{64}$/.test(before.context.policyDefinitionHash)))
      || query.policyVersion !== 'file-byte-change-information.v1/value/joint-pair.v1/' + signalRule + '/' + before.policyVersion
      || plan.contextDigest !== hash([before.id, scopes, window])
      || plan.selected !== query.chosenModel || plan.selected !== 'inspect:' + read.scope
      || (before.context.signalTrial === 'paired-query.v1' || isReleaseRule(before.context.signalTrial)
        ? !policyTags(before).includes(before.context.signalTrial) && !before.context.policyDefinitionHash
        : plan.probe !== read.scope || plan.recommended !== undefined)
      || plan.options[i].probe !== read.scope
      || !Array.isArray(counts) || counts.length !== 2 || !counts.every(c => Array.isArray(c) && c.length === 2
        && c.every(pair => Array.isArray(pair) && pair.length === 2
          && pair.every(n => Number.isSafeInteger(n) && n >= 0 && n <= 128)))
      || window.cells.length !== 4 || !window.cells.every(x => x > 0 && x < 1)
      || !near(window.cells.reduce((s, x) => s + x, 0), 1)) return false;
    if (window.persistence !== undefined && (window.persistence?.version !== persistenceRule
      || window.mode !== 'full' || window.signalLearning !== 'active'
      || window.persistence.one?.length !== 2 || !window.persistence.one.every(row => row.length === 2
        && row.every(p => Number.isFinite(p) && p > 0 && p < 1)))) return false;
    const branches = signalBranches(scopes, window.cells, counts, i, window.persistence?.one);
    const saved = plan.options[i].responses;
    const response = saved[Number(read.qualifies)];
    const audit = window.guard?.version === ageRule && window.guard.reason === 'scheduled-audit';
    return validSignalResponses(scopes, saved, branches)
      && equal(response.predictions, action.predictions)
      && (audit ? action.context.actionLawSource === before.id && equal(action.behaviorProbabilities, before.behaviorProbabilities)
        && equal(action.context.actionDistribution, before.context.actionDistribution)
        : response.action === action.context.actionDistribution.preferred);
  } catch { return false; }
}
