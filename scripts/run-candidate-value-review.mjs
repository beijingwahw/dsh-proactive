// Independent finite counterexamples for the batch56 research decision.
// No planner, learner, production scorer, model API, or business tool is imported.
import fs from 'node:fs';
import assert from 'node:assert/strict';

const [output] = process.argv.slice(2);
assert.ok(output && !fs.existsSync(output), 'provide a fresh report path');
const results = [];
const close = (a, b) => assert.ok(Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 1e-12, `${a} != ${b}`);
const sum = xs => xs.reduce((a, b) => a + b, 0);
function probability(p) { assert.ok(p.every(x => Number.isFinite(x) && x >= 0 && x <= 1)); close(sum(p), 1); }
function js(p, q) {
  probability(p); probability(q); assert.equal(p.length, q.length);
  return sum(p.map((x, i) => {
    const y = q[i], m = (x + y) / 2;
    return (x === 0 ? 0 : x * Math.log2(x / m) / 2) + (y === 0 ? 0 : y * Math.log2(y / m) / 2);
  }));
}
const value = (p, q) => sum(p.map((x, i) => x * q[i]));
function check(name, f) {
  try { results.push({name, passed: true, ...f()}); }
  catch (error) { results.push({name, passed: false, error: String(error.stack ?? error)}); }
}

check('a-shared-action-prefix-hides-both-benefit-and-harm', () => {
  const actions = ['write valid', 'write invalid'];
  const before = [.9, .1], after = [.1, .9];
  const coarseBefore = [sum(before)], coarseAfter = [sum(after)];
  const coarseJS = js(coarseBefore, coarseAfter), completeJS = js(before, after);
  const changes = [[1, 0], [0, 1]].map(q => value(after, q) - value(before, q));
  close(coarseJS, 0); assert.ok(completeJS > .5); close(changes[0], -.8); close(changes[1], .8);
  return {actions, before, after, coarseJS, completeJS, changes, unit: 'synthetic-utility', inference: 'A zero prefix shift supplies neither a full-action bound nor a safe rejection rule.'};
});

check('source-reinforcement-can-pass-a-local-gate-and-lose-value', () => {
  const before = [.4, .2, .35, .05], after = [.5, .1, .05, .35], q = [1, 0, 10, -10];
  probability(before); probability(after);
  const margin = after[0] - before[0], tv = sum(before.map((p, i) => Math.abs(after[i] - p))) / 2;
  const magnitude = js(before, after), kappa = 1, range = 20;
  // Move .1 from action 1 to source action 0 (gain +.1), and .3 from 2 to 3 (loss -6).
  const transfers = [{from: 1, to: 0, mass: .1}, {from: 2, to: 3, mass: .3}];
  for (const t of transfers.filter(t => t.to === 0)) assert.ok(q[t.to] - q[t.from] >= kappa);
  const gate = magnitude >= .05 && after.indexOf(Math.max(...after)) === 0 && margin >= .04;
  const change = value(after, q) - value(before, q), lowerBound = kappa * margin - range * (tv - margin);
  assert.equal(gate, true); close(margin, .1); close(tv, .4); close(change, -5.9); close(lowerBound, -5.9);
  return {before, after, q, transfers, magnitude, margin, tv, gate, change, lowerBound, unit: 'synthetic-utility', inference: 'The conditional value bound holds; the measured local gate does not establish a positive lower bound.'};
});

check('prefix-probe-probability-is-not-an-executed-action-propensity', () => {
  // A specified two-stage sampling law, not a model likelihood estimate.
  const prefixes = [.6, .4], suffixes = [[.25, .75], [.75, .25]];
  probability(prefixes); suffixes.forEach(probability);
  const behavior = prefixes.flatMap((p, i) => suffixes[i].map(x => p * x)); probability(behavior);
  const target = [.25, .25, .25, .25]; probability(target);
  const actualWeight = target[0] / behavior[0], wrongWeight = target[0] / prefixes[0];
  close(behavior[0], .15); close(actualWeight / wrongWeight, 4);
  return {prefixes, suffixes, behavior, target, actualWeight, wrongWeight, inference: 'A diagnostic softmax must not populate the original behavior-probability field; this is one weight, not an identified policy-value estimate.'};
});

check('cheaper-screening-can-lose-more-value-than-it-saves', () => {
  const candidates = [60, 4, -5, 0, 0, 0, 0, 0, 0, 0], kept = [1, 2];
  const screenCost = 1, finalTestCost = 5, totalBudget = 50;
  // An intentionally perfect final test isolates the cheap screen's false-negative cost.
  const allCost = candidates.length * finalTestCost;
  const cascadeCost = candidates.length * screenCost + kept.length * finalTestCost;
  const allBenefit = sum(candidates.filter(x => x > 0));
  const cascadeBenefit = sum(kept.map(i => Math.max(0, candidates[i])));
  const allNet = allBenefit - allCost, cascadeNet = cascadeBenefit - cascadeCost;
  assert.ok(allCost <= totalBudget && cascadeCost <= totalBudget);
  close(allCost - cascadeCost, 30); close(allNet, 14); close(cascadeNet, -16); close(cascadeNet - allNet, -30);
  return {candidates, kept, screenCost, finalTestCost, totalBudget, allCost, cascadeCost, allBenefit, cascadeBenefit, allNet, cascadeNet, unit: 'synthetic-utility', inference: 'Audit missed useful candidates; screening cost alone cannot establish net improvement.'};
});

check('outcome-selected-forecasts-cannot-replace-original-predictions', () => {
  let firstCorrect = 0, retained = 0, retainedErrors = 0, attempts = 0;
  // Enumerate truth and all four-draw tapes; every predictor draw is an independent fair bit.
  for (let truth = 0; truth <= 1; truth++) for (let tape = 0; tape < 16; tape++) {
    const draws = Array.from({length: 4}, (_, i) => (tape >> i) & 1);
    firstCorrect += Number(draws[0] === truth);
    const chosen = draws.findIndex(x => x === truth);
    attempts += chosen < 0 ? 4 : chosen + 1;
    if (chosen >= 0) { retained++; retainedErrors += Number(draws[chosen] !== truth); }
  }
  const originalAccuracy = firstCorrect / 32, retention = retained / 32;
  const retainedAccuracy = 1 - retainedErrors / retained, expectedAttempts = attempts / 32;
  close(originalAccuracy, .5); close(retention, 15 / 16); close(retainedAccuracy, 1); close(expectedAttempts, 1.875);
  return {originalAccuracy, retention, retainedAccuracy, expectedAttempts, inference: 'Outcome-filtered training examples can be useful, but their conditional accuracy does not measure the original forecaster. Keep all original attempts and costs.'};
});

check('better-deployment-accuracy-can-lose-under-the-whole-process-budget', () => {
  const budget = 40, trainingCost = 16, perTaskCost = 1, baselineAccuracy = .6, learnedAccuracy = .8;
  const baselineTasks = Math.floor(budget / perTaskCost), learnedTasks = Math.floor((budget - trainingCost) / perTaskCost);
  const baselineSuccesses = baselineTasks * baselineAccuracy, learnedSuccesses = learnedTasks * learnedAccuracy;
  const continuousBreakEvenBudget = learnedAccuracy * trainingCost / (learnedAccuracy - baselineAccuracy);
  close(baselineSuccesses, 24); close(learnedSuccesses, 19.2); close(continuousBreakEvenBudget, 64);
  return {budget, trainingCost, perTaskCost, baselineAccuracy, learnedAccuracy, baselineTasks, learnedTasks, baselineSuccesses, learnedSuccesses, continuousBreakEvenBudget, costUnit: 'synthetic-resource-credit', outcomeUnit: 'expected-success-count', inference: 'The break-even calculation assumes constant accuracy and costs; a deployment horizon must be declared, not retrospectively chosen.'};
});

check('rewinding-a-working-path-does-not-undo-an-external-effect', () => {
  let remoteCounter = 0;
  const checkpoint = {steps: []}, working = structuredClone(checkpoint), facts = [];
  const execute = () => { remoteCounter++; working.steps.push('increment'); };
  execute(); facts.push({operation: 'tenant/instance/occurrence', state: 'outcome-unknown'}); // reply lost
  working.steps = structuredClone(checkpoint.steps); // context rewind, not an external transaction
  const afterRewind = remoteCounter; close(afterRewind, 1); assert.equal(working.steps.length, 0);
  execute(); const afterBlindRetry = remoteCounter; close(afterBlindRetry, 2);
  assert.equal(facts[0].state, 'outcome-unknown');
  return {afterRewind, afterBlindRetry, retainedFact: facts[0], inference: 'Resettable-simulator recovery needs an explicit adapter capability before transfer to remote actions; context rollback is not no-effect evidence.'};
});

const report = {version: 'candidate-value-review.v1', kind: 'independent-finite-mechanism-diagnostics', results,
  passed: results.every(r => r.passed), paperReproduction: false, productionImprovementEstablished: false,
  llmCalls: 0, businessActions: 0, empiricalClaim: 'None: examples are specified finite mechanisms, not measured paper or deployment results.'};
fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', {flag: 'wx'});
console.log(JSON.stringify({checks: results.length, passed: report.passed, productionImprovementEstablished: false}));
if (!report.passed) process.exitCode = 1;
