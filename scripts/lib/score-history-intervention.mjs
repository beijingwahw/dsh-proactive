// One decision at a time. Hold the dated, *factual* visible channel, budget,
// release policy and both tickets fixed. Never request another early file.
import { buildPersistence, checkPersistence, projectPersistence } from './score-channel-persistence.mjs';
import { guardDecision } from './score-guard-decision.mjs';
import { signalBranches } from './score-file-signal.mjs';
import { reconstructReleaseForecast } from './score-release-forecast.mjs';
import { pairedDecision } from './score-paired-source.mjs';
import { hullForecast, challengeDecision } from './score-hull-monitor.mjs';
import { isReleaseRule, pricedReleaseRule } from './score-age-guard.mjs';
import { extend, hazards } from './score-terminal-prefix.mjs';

const scopes = ['root', 'secondary'];
const grid = 2 ** 48;
const cuts = { root: Math.floor(19 * grid / 20), secondary: Math.floor(grid / 20) };
const shift = (cuts.root - cuts.secondary) / grid;
const unusedCounts = scopes.map(() => scopes.map(() => [0, 0]));

// This interface cannot see today's truth, its paid observation, the factual
// plan or any future task. The same rule serves local and longitudinal audits.
export function historyRule({ prefix, memory, slots, remaining, version, delay, ticket, sourceMode }) {
  if (!isReleaseRule(version) || !Number.isSafeInteger(ticket) || ticket < 0 || ticket >= grid)
    throw Error('invalid-history-assignment');
  const blind = scopes[Number(prefix.cells[1] > prefix.cells[2])];
  const input = { prefix, extend, hazards, slots, remaining, shift, memory };
  const guard = guardDecision(input);
  const randomized = memory.windows % 2 === 0 && remaining > 1 && slots > 0;
  const challenge = ['adaptive', 'skipOnly', 'always'].includes(sourceMode);
  const menu = sourceMode && pairedDecision({ ...input, scopes, delay }, guard, version === pricedReleaseRule,
    challenge ? 'robust' : sourceMode);
  const decision = challenge && menu.pairedSource
    ? challengeDecision(hullForecast(prefix), menu.pairedSource, sourceMode) : undefined;
  const probe = decision?.probe ?? menu?.pairedSource?.probe ?? guard.probe;
  const veto = menu ? decision?.skip || menu.pairedSource?.options[probe].eligible === false
    : guard.buy && randomized && version === pricedReleaseRule
    && !reconstructReleaseForecast({ ...input, scopes, source: guard.probe, delay }).allow;
  const recommended = guard.buy && !veto ? 'inspect:' + scopes[probe] : 'none';
  const arm = randomized && recommended !== 'none'
    ? ['skip', 'delayed', 'immediate', 'immediate'][Math.floor(ticket / (grid / 4))] : null;
  const executed = arm === 'skip' ? 'none' : recommended;
  const source = executed === 'none' ? null : probe;
  // With a renewal projection the conditional response does not use counts.
  const responses = source === null ? null : signalBranches(scopes, prefix.cells, unusedCounts,
    source, projectPersistence(memory)).map(row => row.action);
  return { blind, recommended, arm, executed, source, responses };
}

export function historyChoices({ source, blind, responses }, draw, read) {
  if (!Number.isSafeInteger(draw) || draw < 0 || draw >= grid) throw Error('invalid-history-action-draw');
  const choose = preferred => scopes[Number(draw >= cuts[preferred])];
  if (source === null) return [{ action: choose(blind), bit: null, unknown: false }];
  const unknown = read?.scope !== scopes[source];
  const bits = unknown ? [0, 1] : [Number(read.qualifies)];
  // The two bits may choose the same file but train different channels.
  return bits.map(bit => ({ bit, unknown, action: choose(responses[bit]) }));
}

// Score only after both rules' choices are fixed. If the action differs,
// changed bytes are necessary but insufficient for a verified delivery.
// Integer tenths preserve exact zero and sign at the fee boundary.
function conditionalDifference(event, executed, possible) {
  const { baseline, observation } = event.evidence.raw;
  const goal = Number(event.evidence.verdict.goalAchieved);
  const fee = 4 * (Number(event.queryReceipt.chosenModel !== 'none') - Number(executed !== 'none'));
  const outcomes = possible.flatMap(scope => scope === event.receipt.chosenModel ? [goal]
    : [0, Number(observation.files[scope] !== baseline[scope])]);
  return { low: (105 * (goal - Math.max(...outcomes)) - fee) / 10,
    high: (105 * (goal - Math.min(...outcomes)) - fee) / 10 };
}

export function compareHistoryDecision(event, prefix, visible, ticket) {
  const { originalReceipt: prior, queryReceipt: query, receipt: action } = event;
  const p = prior.context, plan = query.context.windowPlan;
  const slots = p.informationAllowance.remaining, remaining = p.remainingTasks;
  const memory = buildPersistence(visible);
  if (!checkPersistence(memory, p.adaptiveWindow.persistence) || p.informationPolicy !== 'value')
    throw Error('inconsistent-history-intervention');
  const rule = historyRule({ prefix, memory, slots, remaining, version: p.signalTrial, delay: p.dispatchDelayMs, ticket });
  const { recommended, executed } = rule;
  const choices = historyChoices(rule, action.context.actionRandomization.numerator, event.evidence.raw.query?.observation);
  const unobserved = choices[0].unknown;
  const possible = [...new Set(choices.map(row => row.action))];
  const resetAction = possible.length === 1 ? possible[0] : null;
  return {
    releasePolicy: p.signalTrial,
    actual: { recommended: plan.recommended, executed: query.chosenModel, action: action.chosenModel },
    reset: { recommended, executed, unobserved, possibleActions: possible, action: resetAction },
    changedRecommendation: plan.recommended !== recommended,
    changedExecutedQuery: query.chosenModel !== executed,
    changedFinalAction: resetAction === null ? null : action.chosenModel !== resetAction,
    conditionalDifference: conditionalDifference(event, executed, possible),
  };
}
