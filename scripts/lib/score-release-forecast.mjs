// Reconstruct a two-task forecast from the verified pre-draw prefix. There
// is no event, realized assignment, or observed file in this interface.
import { projectPersistence, stepPersistence } from './score-channel-persistence.mjs';
import { signalBranches } from './score-file-signal.mjs';
import { guardDecision } from './score-guard-decision.mjs';
import { extend, hazards } from './score-terminal-prefix.mjs';

const version = 'release-forecast.v1';
const bits = [0, 1];
const grid = 2n ** 48n;
const probabilityA = [19n, 1n].map(n => Number(n * grid / 20n) / Number(grid));
const truthAt = (cell, source) => source === 0 ? cell >> 1 : cell & 1;
const blind = cells => Number(cells[1] > cells[2]);
const near = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1e-9;
// Only the persistence projection determines likelihoods in this protocol.
const unusedCounts = bits.map(() => bits.map(() => [0, 0]));

function hit(cell, preferred) {
  const a = probabilityA[preferred];
  return a * truthAt(cell, 0) + (1 - a) * truthAt(cell, 1);
}

// Integrate the action actually selected by the frozen response map. The
// controller's visible channel and the outcome-generating channel may differ.
function success(cells, rule, projection) {
  let goal = 0;
  for (const [cell, mass] of cells.entries()) {
    const p = rule.query < 0 ? 0 : projection[rule.query][truthAt(cell, rule.query)];
    goal += mass * ((1 - p) * hit(cell, rule.actions[0]) + p * hit(cell, rule.actions[1]));
  }
  return goal;
}

export function reconstructReleaseForecast(input) {
  return reconstructReleasePrices(input, [input.source])[0].forecast;
}

// The terminal transition and the two policies that cannot see a first
// signal are common to both probes.
export function reconstructReleasePrices({ prefix, memory, scopes, slots, remaining, shift, delay }, sources) {
  if (!Array.isArray(scopes) || scopes.length !== 2 || scopes[0] === scopes[1]
    || !Array.isArray(sources) || !sources.length || [...sources].some(source => !bits.includes(source))
    || !Number.isSafeInteger(slots) || slots < 1 || slots > 128
    || !Number.isSafeInteger(remaining) || remaining < 2 || remaining > 128
    || !Number.isSafeInteger(delay) || delay < 1 || delay > 1000
    || !Array.isArray(prefix.cells) || prefix.cells.length !== 4 || !memory || memory.windows % 2 !== 0)
    throw RangeError('invalid release forecast opportunity');
  function actions(cells, query, projection) {
    if (query < 0) return [blind(cells), blind(cells)];
    return signalBranches(scopes, cells, unusedCounts, query, projection).map(row => scopes.indexOf(row.action));
  }
  // The guards traverse the same terminal tree with different channel
  // memories. Share only its immutable prefixes within this quotation.
  const children = new Map();
  function child(world, cell) {
    if (!children.has(world)) children.set(world, []);
    return children.get(world)[cell] ??= extend(world, cell);
  }
  function successor(next, visible, quota, projection) {
    const guard = guardDecision({ prefix: next, extend: child, hazards, slots: quota,
      remaining: remaining - 1, shift, memory: visible });
    const query = guard.buy ? guard.probe : -1;
    return { query, actions: actions(next.cells, query, projection) };
  }
  const prior = projectPersistence(memory);
  const clock = stepPersistence(memory);
  const hidden = projectPersistence(clock);
  const paths = prefix.cells.map((weight, cell) => {
    const next = extend(prefix, cell);
    const delayed = successor(next, clock, slots - 1, hidden);
    const skip = successor(next, clock, slots, hidden);
    return { cell, weight, next, delayed, skip, skipGoal: success(next.cells, skip, hidden) };
  });
  return sources.map(source => priceSource({ scopes, source, delay, memory, slots, prior, paths, successor,
    paid: actions(prefix.cells, source, prior), preferred: blind(prefix.cells) }));
}

function priceSource({ scopes, source, delay, memory, slots, prior, paths, successor, paid, preferred }) {
  const branches = [];
  const delta = [];
  const total = () => ({ first: 0, successor: 0, reads: 0 });
  const sums = { immediate: total(), delayed: total(), skip: total() };
  let probability = 0;
  for (const { cell, weight, next, delayed, skip, skipGoal } of paths) {
    const truth = truthAt(cell, source);
    const conditional = { immediate: 0, delayed: 0, skip: 0 };
    for (const bit of bits) {
      const likelihood = bit ? prior[source][truth] : 1 - prior[source][truth];
      const mass = weight * likelihood;
      if (!(mass > 0 && mass <= 1)) throw RangeError('invalid release forecast mass');
      probability += mass;
      const admitted = stepPersistence(memory, { source, truth, signal: bit });
      const measured = projectPersistence(admitted);
      const immediate = successor(next, admitted, slots - 1, measured);
      branches.push({ cell, bit, mass, immediate, delayed, skip });
      // Marginalize the unused bit in the skip arm. Both paid arms face
      // the same conditional distribution even if only one learns now.
      for (const [arm, rule] of Object.entries({ immediate, delayed, skip })) {
        const first = hit(cell, arm === 'skip' ? preferred : paid[bit]);
        const second = arm === 'skip' ? skipGoal : success(next.cells, rule, measured);
        const read = Number(rule.query >= 0);
        sums[arm].first += mass * first;
        sums[arm].successor += mass * second;
        sums[arm].reads += mass * read;
        // Condition on the current cell only. The two fixed task costs
        // cancel, but today's read and the successor's read both count.
        conditional[arm] += likelihood * (10.5 * (first + second) - .4 * (Number(arm !== 'skip') + read));
      }
    }
    delta.push((2 * conditional.immediate + conditional.delayed) / 3 - conditional.skip);
  }
  if (!near(probability, 1)) throw RangeError('incomplete release forecast');
  function stage(goal, read) {
    const net = 10.5 * goal - 2.2 - .0001 * delay - .4 * read;
    if (!Number.isFinite(net) || goal < -1e-12 || goal > 1 + 1e-12 || read < 0 || read > 1 + 1e-12)
      throw RangeError('invalid release forecast payoff');
    return { goal, read, net };
  }
  function summarize(row, paid) {
    const first = stage(row.first, paid);
    const successor = stage(row.successor, row.reads);
    return { first, successor, net: first.net + successor.net };
  }
  const immediate = summarize(sums.immediate, 1);
  const delayed = summarize(sums.delayed, 1);
  const skip = summarize(sums.skip, 0);
  const learningNet = immediate.net - delayed.net;
  const paidNet = (2 * immediate.net + delayed.net) / 3 - skip.net;
  if (!near(paths.reduce((sum, { weight, cell }) => sum + weight * delta[cell], 0), paidNet))
    throw RangeError('inconsistent conditional release payoff');
  const allow = Math.round(paidNet * 1e9) > 0;
  const forecast = { version, source: scopes[source], delayMs: delay, immediate, delayed, skip,
    learningNet, paidNet, allow, branches,
    assignmentLaw: allow ? { skip: .25, delayed: .25, immediate: .5 } : { skip: 1, delayed: 0, immediate: 0 } };
  return { forecast, delta };
}

// The second input comes from the independent reconstruction above. Only
// continuous quantities admit numerical tolerance, never indices or labels.
const continuous = new Set(['mass', 'goal', 'read', 'net', 'learningNet', 'paidNet']);
function same(actual, expected, key) {
  if (continuous.has(key)) return near(actual, expected);
  if (expected === null || typeof expected !== 'object') return actual === expected;
  if (!actual || typeof actual !== 'object' || Array.isArray(actual) !== Array.isArray(expected)) return false;
  const keys = Reflect.ownKeys(expected);
  return Reflect.ownKeys(actual).length === keys.length
    && keys.every(k => Object.hasOwn(actual, k) && same(actual[k], expected[k], k));
}

export function matchesReleaseForecast(actual, expected) {
  return expected?.version === version && same(actual, expected)
    && actual.allow === (Math.round(actual.paidNet * 1e9) > 0);
}

// Score the frozen forecast, never the reconstruction. This also checks
// that the recorded second policy implements the branch announced before
// the first lottery. Skipped/vetoed reads expose no first bit. Both possible
// bits must imply exactly the same skip rule.
export function scoreFrozenRelease(scored, fromMenu = false) {
  const rows = [];
  for (const [index, first] of scored.entries()) {
    const prior = first.event.originalReceipt, window = prior.context.adaptiveWindow;
    const decision = window.hull?.decision;
    const option = fromMenu ? window.pairedSource?.options[decision?.probe ?? window.pairedSource.probe] : undefined;
    const forecast = fromMenu ? option?.forecast : window.releaseForecast;
    if (!forecast) continue;
    const second = scored[index + 1], assignment = first.event.queryReceipt.context.windowPlan.release;
    // The guarded route does not veto an otherwise approved purchase on
    // price. A nested quote's priced law is never a behavior propensity.
    const allowed = !decision?.skip && (fromMenu ? option.eligible : forecast.allow);
    const law = decision?.assignmentLaw ?? (fromMenu ? { skip: .25, delayed: .25, immediate: .5 } : forecast.assignmentLaw);
    if (index % 2 || !second || allowed !== Boolean(assignment)
      || decision && !same(law, allowed ? { skip: .25, delayed: .25, immediate: .5 } : { skip: 1, delayed: 0, immediate: 0 })
      || assignment && !same(assignment.law, law)) return null;
    // With the last read spent, both paid paths must implement the same
    // blind successor. A direct hit cannot count as learning in this pair.
    if (prior.context.informationAllowance.remaining === 1 && (!near(forecast.learningNet, 0)
      || forecast.branches.some(row => row.immediate.query !== -1 || !same(row.immediate, row.delayed))))
      return null;
    const { baseline, observation, task, query } = first.event.evidence.raw;
    if (observation.at > task.deadlineAt) return null;
    const scopes = prior.candidates;
    const y = 2 * Number(baseline[scopes[0]] !== observation.files[scopes[0]])
      + Number(baseline[scopes[1]] !== observation.files[scopes[1]]);
    const arm = assignment?.arm ?? 'skip';
    if ((arm === 'skip') !== !query?.observation) return null;
    const bit = arm === 'skip' ? null : Number(query.observation.qualifies);
    const branch = forecast.branches[2 * y + (bit ?? 0)][arm];
    if (bit === null && !same(branch, forecast.branches[2 * y + 1].skip)) return null;
    const successor = second.event, context = successor.originalReceipt.context;
    const nextQuery = successor.queryReceipt;
    const actual = nextQuery.chosenModel === 'none' ? -1 : scopes.indexOf(nextQuery.chosenModel.slice(8));
    const actions = actual < 0 ? bits.map(() => scopes.indexOf(context.actionDistribution.preferred))
      : nextQuery.context.windowPlan.options[actual].responses.map(r => scopes.indexOf(r.action));
    if (actual !== branch.query || !same(actions, branch.actions)) return null;
    const predicted = forecast[arm];
    const measure = (real, stage) => ({
      brier: (stage.goal - real.target) ** 2,
      readBrier: (stage.read - Number(real.event.queryReceipt.chosenModel !== 'none')) ** 2,
      error: stage.net - real.net, predictedNet: stage.net, realizedNet: real.net,
    });
    rows.push({ taskId: first.event.taskId, successorId: successor.taskId, priorId: prior.id,
      arm, randomized: !!assignment, propensity: assignment?.propensity ?? null, cell: y, bit,
      paidNet: forecast.paidNet, learningNet: forecast.learningNet,
      first: measure(first, predicted.first), successor: measure(second, predicted.successor),
      error: predicted.net - (first.net + second.net) });
  }
  return { version, unit: 'work-credit', errorSign: 'prediction-minus-realized', rows,
    ...summarizeFrozenErrors(rows) };
}

export function summarizeFrozenErrors(rows) {
  const averages = sample => {
    if (!sample.length) return { count: 0, meanError: null, rmse: null, first: null, successor: null };
    const mean = fn => sample.reduce((s, r) => s + fn(r), 0) / sample.length;
    const stage = name => ({ goalBrier: mean(r => r[name].brier), readBrier: mean(r => r[name].readBrier),
      meanError: mean(r => r[name].error), rmse: Math.sqrt(mean(r => r[name].error ** 2)) });
    return { count: sample.length, meanError: mean(r => r.error), rmse: Math.sqrt(mean(r => r.error ** 2)),
      first: stage('first'), successor: stage('successor') };
  };
  return { randomized: averages(rows.filter(r => r.randomized)), vetoes: averages(rows.filter(r => !r.randomized)),
    byArm: Object.fromEntries(['immediate', 'delayed', 'skip'].map(arm =>
      [arm, averages(rows.filter(r => r.randomized && r.arm === arm))])) };
}
