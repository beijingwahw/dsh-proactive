// One decision at a time. Hold the dated, *factual* visible channel, budget,
// release policy and both tickets fixed. Never request another early file.
import { buildPersistence, checkPersistence, projectPersistence } from './score-channel-persistence.mjs';
import { guardDecision } from './score-guard-decision.mjs';
import { signalBranches } from './score-file-signal.mjs';
import { reconstructReleaseForecast } from './score-release-forecast.mjs';
import { pricedReleaseRule } from './score-age-guard.mjs';
import { extend, hazards } from './score-terminal-prefix.mjs';

const scopes = ['root', 'secondary'];
const grid = 2 ** 48;
const cuts = { root: Math.floor(19 * grid / 20), secondary: Math.floor(grid / 20) };
const shift = (cuts.root - cuts.secondary) / grid;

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
  if (!checkPersistence(memory, p.adaptiveWindow.persistence)
    || !Number.isSafeInteger(ticket) || ticket < 0 || ticket >= grid)
    throw Error('inconsistent-history-intervention');
  const input = { prefix, extend, hazards, slots, remaining, shift, memory };
  const guard = guardDecision(input);
  const randomized = memory.windows % 2 === 0 && remaining > 1 && slots > 0;
  const veto = guard.buy && randomized && p.signalTrial === pricedReleaseRule
    && !reconstructReleaseForecast({ ...input, scopes, source: guard.probe, delay: p.dispatchDelayMs }).allow;
  const recommended = p.informationPolicy === 'value' && guard.buy && !veto ? 'inspect:' + scopes[guard.probe] : 'none';
  const executed = randomized && ticket < grid / 4 ? 'none' : recommended;
  const read = event.evidence.raw.query?.observation;
  const unobserved = executed !== 'none' && read?.scope !== scopes[guard.probe];
  const draw = action.context.actionRandomization.numerator;
  const choose = preferred => scopes[Number(draw >= cuts[preferred])];
  let possible;
  if (executed === 'none') {
    possible = [choose(scopes[Number(prefix.cells[1] > prefix.cells[2])])];
  } else {
    const branches = signalBranches(scopes, prefix.cells, p.adaptiveWindow.channel.counts,
      guard.probe, projectPersistence(memory));
    const bits = unobserved ? [0, 1] : [Number(read.qualifies)];
    possible = [...new Set(bits.map(bit => choose(branches[bit].action)))];
  }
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
