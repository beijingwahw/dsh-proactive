// Independent renewal calculation. Marginalize over the START of the last
// segment using prefix likelihoods. No online run-length state is imported.
export const hazards = [0, 1 / 64, 1 / 8, 1 / 2];
const sum = numbers => numbers.reduce((a, b) => a + b, 0);
export function empty(prior = undefined) {
  if (prior !== undefined && (!Array.isArray(prior) || prior.length !== hazards.length
    || [...prior].some(p => !Number.isFinite(p) || !Number.isSafeInteger(p * 2 ** 32) || p < 1 / 16 || p > 13 / 16)
    || sum(prior) !== 1)) throw Error('invalid-window-transfer-weights');
  const initial = prior === undefined ? [1, 1, 1, 1] : prior.map(p => p * 4);
  return { labels: [], evidence: [initial], cells: [.25, .25, .25, .25],
    singletons: initial.map(p => [p / 4, p / 4]), retained: [null, null, null] };
}
export function extend(prefix, y) {
  const labels = [...prefix.labels, y];
  const weights = [0, 0, 0, 0], counts = [0, 0, 0, 0], joint = [0, 0, 0, 0];
  const singletons = hazards.map(() => [0, 0]);
  const ages = [1, 4, 16], retained = [0, 0, 0];
  let likelihood = 1;
  for (let start = labels.length - 1; start >= 0; --start) {
    const size = labels.length - start;
    const observed = labels[start];
    likelihood *= (counts[observed] + .5) / (size + 1);
    counts[observed]++;
    let carry = 0, reset = 0;
    for (const [i, h] of hazards.entries()) {
      const last = prefix.evidence[start][i] * (start ? h : 1) * (1 - h) ** (size - 1) * likelihood;
      weights[i] += last;
      for (const j of [0, 1]) singletons[i][j] += last * (h / 4 + (1 - h) * (counts[j + 1] + .5) / (size + 2));
      carry += last * (1 - h);
      reset += last * h;
    }
    for (let c = 0; c < 4; c++) joint[c] += carry * (counts[c] + .5) / (size + 2) + reset / 4;
    for (const [i, age] of ages.entries()) if (size >= age) retained[i] += carry;
  }
  const mass = sum(weights);
  return { labels, evidence: [...prefix.evidence, weights], cells: joint.map(x => x / mass), singletons,
    retained: retained.map((x, i) => ages[i] > labels.length ? null : x / mass) };
}
