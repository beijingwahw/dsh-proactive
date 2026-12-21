// Specified finite mechanisms for batch59; not paper reproductions or deployment estimates.
// Deliberately independent of production planners, learners, model APIs and scorers.
import assert from 'node:assert/strict';
import fs from 'node:fs';

const [output] = process.argv.slice(2);
assert.ok(output && !fs.existsSync(output), 'provide a fresh output path');
const results = [];
const sum = xs => xs.reduce((a, b) => a + b, 0);
const close = (a, b) => assert.ok(Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 1e-12, `${a} != ${b}`);
function check(name, run) {
  try { results.push({name, passed: true, ...run()}); }
  catch (error) { results.push({name, passed: false, error: String(error.stack ?? error)}); }
}

check('information-value-depends-on-the-executing-version', () => {
  const worlds = [0, 1], cost = .1;
  const score = choose => sum(worlds.map(z => Number(choose(z) === z))) / worlds.length;
  const baseline = score(() => 0), understands = score(z => z), misinterprets = score(z => 1 - z);
  const gains = [understands - baseline - cost, misinterprets - baseline - cost];
  close(baseline, .5); close(gains[0], .4); close(gains[1], -.6);
  return {baseline, understands, misinterprets, cost, gains, observedBits: 1,
    inference: 'Identical evidence can have opposite net value for two executor versions. Freeze and validate the actual consumer.'};
});

check('positive-myopic-value-can-lose-scarce-future-budget', () => {
  // A single consultation may be used at stage 0 or stage 1, not both.
  const gains = [2, 6], queryCost = .25, budget = 1;
  const policies = [[0, 0], [1, 0], [0, 1]];
  const values = policies.map(p => {
    assert.ok(sum(p) <= budget);
    return sum(p.map((q, t) => q * (gains[t] - queryCost)));
  });
  const consultNow = values[1], skipNowAndAllocateLater = Math.max(values[0], values[2]);
  const continuationIncrement = consultNow - skipNowAndAllocateLater;
  close(consultNow, 1.75); close(skipNowAndAllocateLater, 5.75); close(continuationIncrement, -4);
  return {gains, queryCost, budget, policies, values, continuationIncrement,
    inference: 'The no-query comparator must retain its future budget; it is not forced to stop learning.'};
});

check('individually-useless-observations-can-be-complementary', () => {
  const worlds = [0, 1].flatMap(x => [0, 1].map(y => ({x, y, goal: x ^ y})));
  function accuracy(keys) {
    const buckets = new Map();
    for (const w of worlds) {
      const key = JSON.stringify(keys.map(k => w[k]));
      const counts = buckets.get(key) ?? [0, 0]; counts[w.goal]++; buckets.set(key, counts);
    }
    return sum([...buckets.values()].map(counts => Math.max(...counts))) / worlds.length;
  }
  const sets = [[], ['x'], ['y'], ['x', 'y']], queryCost = .1;
  const accuracies = sets.map(accuracy), netIncrements = sets.map((s, i) => accuracies[i] - accuracies[0] - s.length * queryCost);
  assert.deepEqual(accuracies, [.5, .5, .5, 1]);
  close(netIncrements[1], -.1); close(netIncrements[2], -.1); close(netIncrements[3], .3);
  return {sets, queryCost, accuracies, netIncrements,
    inference: 'A singleton-only screen can miss complementary evidence. This does not justify unrestricted exponential search.'};
});

check('a-masked-prompt-is-not-necessarily-the-feedback-marginal', () => {
  const observations = [0, 1], factual = [[.5, .5], [.5, .5]], mask = [.9, .1];
  const marginal = [0, 1].map(a => sum(factual.map(p => p[a])) / observations.length);
  const kl = (p, q) => sum(p.map((x, i) => x * Math.log(x / q[i])));
  const mutualInformation = sum(factual.map(p => kl(p, marginal))) / observations.length;
  const proxy = sum(factual.map(p => kl(p, mask))) / observations.length;
  close(mutualInformation, 0); close(proxy, Math.log(5 / 3));
  const expectedTaskGain = 0, evaluationCost = .05;
  assert.ok(proxy > 0); close(expectedTaskGain - evaluationCost, -.05);
  return {factual, mask, marginal, mutualInformation, proxy, unit: 'nats', expectedTaskGain, evaluationCost,
    inference: 'Placeholder-induced likelihood shift can be positive without information or task benefit. The example uses one-token actions, so length normalization is not involved.'};
});

check('branch-specific-process-cost-can-reverse-query-selection', () => {
  const successBefore = .5, successAfter = .9, goalCredit = 10;
  const tariff = 1.5, extraCPUms = 2500, extraWallMs = 5000;
  const extraProcessCost = extraCPUms * .001 + extraWallMs * .0001;
  const grossIncrement = (successAfter - successBefore) * goalCredit;
  const tariffOnlyIncrement = grossIncrement - tariff;
  const measuredScopeIncrement = tariffOnlyIncrement - extraProcessCost;
  close(grossIncrement, 4); close(tariffOnlyIncrement, 2.5); close(measuredScopeIncrement, -.5);
  return {successBefore, successAfter, goalCredit, tariff, extraCPUms, extraWallMs, extraProcessCost,
    grossIncrement, tariffOnlyIncrement, measuredScopeIncrement, unit: 'synthetic-work-credit',
    inference: 'These costs are specified, not newly measured. A constant cost shared by both branches cannot correct an omitted query-specific cost.'};
});

check('shared-hidden-world-does-not-license-splicing-execution-prefixes', () => {
  // The second action only works if stage 0 actually established its prerequisite.
  function execute(actions) {
    let ready = false, goal = false;
    const states = [];
    for (const a of actions) {
      if (a === 'prepare') ready = true;
      if (a === 'finish') goal = ready;
      states.push({ready, goal});
    }
    return {actions, states, goal};
  }
  const a = execute(['skip', 'finish']), b = execute(['prepare', 'finish']);
  const spliced = {actions: [a.actions[0], b.actions[1]], states: [a.states[0], b.states[1]], goal: b.goal};
  const chronological = execute(spliced.actions);
  assert.equal(a.goal, false); assert.equal(b.goal, true); assert.equal(spliced.goal, true);
  assert.equal(chronological.goal, false); assert.notDeepEqual(spliced.states, chronological.states);
  return {a, b, spliced, chronological,
    inference: 'A counterfactual branch needs its own valid chronological prefix. Shared labels or hidden worlds are insufficient.'};
});

check('a-valid-exact-cache-can-explain-an-apparent-learning-gain', () => {
  const tasks = ['a', 'b', 'a', 'b', 'a', 'b'].map(context => ({tenant: 'one', context, revision: 'v1', contract: 'c1'}));
  const oracle = t => Number(t.context === 'b'), cache = new Map();
  const key = t => JSON.stringify([t.tenant, t.context, t.revision, t.contract]);
  let cachedGoals = 0, cacheQueries = 0, repeatedQueryGoals = 0;
  for (const task of tasks) {
    const target = oracle(task); repeatedQueryGoals += Number(target === oracle(task));
    if (!cache.has(key(task))) { cache.set(key(task), target); cacheQueries++; }
    cachedGoals += Number(cache.get(key(task)) === target);
  }
  const staticGoals = tasks.filter(t => oracle(t) === 0).length;
  const queryCost = 1, reward = 10;
  const repeatNet = repeatedQueryGoals * reward - tasks.length * queryCost;
  const cacheNet = cachedGoals * reward - cacheQueries * queryCost;
  assert.equal(staticGoals, 3); assert.equal(cachedGoals, 6); assert.equal(cacheQueries, 2);
  close(repeatNet, 54); close(cacheNet, 58);
  for (const changed of [{...tasks[0], tenant: 'two'}, {...tasks[0], revision: 'v2'}, {...tasks[0], contract: 'c2'}]) assert.equal(cache.has(key(changed)), false);
  return {staticGoals, repeatedQueryGoals, cachedGoals, cacheQueries, repeatNet, cacheNet,
    inference: 'Constructed exact-repeat mechanism only. A real cache must validate scope, current revision and expiry; the current no-query control is not this baseline.'};
});

check('resetting-explicit-memory-does-not-remove-history-aliases', () => {
  // A fair historical cue was encoded by a previous wait; the clock is visible later.
  const trials = [0, 1].map(cue => ({cue, memory: {}, visibleTick: 10 + cue}));
  const viaClock = sum(trials.map(t => Number(t.visibleTick - 10 === t.cue))) / trials.length;
  const withoutAlias = sum(trials.map(t => Number(0 === t.cue))) / trials.length;
  close(viaClock, 1); close(withoutAlias, .5);
  return {trials, viaClock, withoutAlias,
    inference: 'A memory ablation must audit every policy-visible channel, including timing and artifacts. Preserve real audit facts; isolate evaluator visibility instead of deleting facts.'};
});

const report = {version: 'consultation-value-review.v1', kind: 'independent-finite-mechanism-diagnostics', results,
  passed: results.every(x => x.passed), paperReproduction: false, productionImprovementEstablished: false,
  llmCalls: 0, businessActions: 0, empiricalClaim: 'None; all mechanisms, rewards and costs are specified examples.'};
fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', {flag: 'wx'});
console.log(JSON.stringify({checks: results.length, passed: report.passed, productionImprovementEstablished: false}));
if (!report.passed) process.exitCode = 1;
