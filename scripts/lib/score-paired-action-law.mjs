// Fixed release panel, mandatory timely actions, complete terminal labels.
// With the query tape fixed, both policies are deterministic functions of
// earlier inventories and paid signals. Neither consumes the action draw or selected reward
// when forming the next query. Only this restricted comparison can integrate
// over a replacement tape without rebuilding both histories for every draw.
const grid = 2 ** 48;
const p = Number(19n * (2n ** 48n) / 20n);
const q = Number((2n ** 48n) / 20n);
const changed = (cell, first) => first ? cell >> 1 : cell & 1;

export function pairedActionLaw(left, right, scopes) {
  if (!left.length || left.length > 128 || left.length !== right.length || scopes.length !== 2)
    throw RangeError('unpaired action histories');
  const [first] = scopes;
  let mass = new Map([[0, 1n]]), exponent = 0, readDelta = 0, realizedGoals = 0;
  const sensitive = [];
  for (const [i, a] of left.entries()) {
    const b = right[i];
    const x = a.probability * grid, y = b.probability * grid;
    const cell = a.observedCell;
    if (a.taskId !== b.taskId || cell !== b.observedCell || ![0, 1, 2, 3].includes(cell)
      || ![p, q].includes(x) || ![p, q].includes(y)
      || [a, b].some(r => !r.sameDraw || !scopes.includes(r.action) || r.goal !== changed(cell, r.action === first)))
      throw RangeError('unsupported paired action law');
    readDelta += Number(a.query !== 'none') - Number(b.query !== 'none');
    const gain = Math.sign(x - y) * (changed(cell, true) - changed(cell, false));
    const actual = a.goal - b.goal;
    if (actual !== 0 && actual !== gain) throw RangeError('inconsistent common draw');
    realizedGoals += actual;
    if (!gain) continue;
    sensitive.push({ taskId: a.taskId, possibleGoalDelta: gain, observedGoalDelta: actual });
    // Under the shared draw, actions differ precisely between thresholds.
    // Integer path counts prevent tiny loss tails from rounding to zero.
    const n = BigInt(Math.abs(x - y)), same = BigInt(grid) - n;
    const next = new Map();
    for (const [goals, paths] of mass) {
      next.set(goals, (next.get(goals) ?? 0n) + paths * same);
      next.set(goals + gain, (next.get(goals + gain) ?? 0n) + paths * n);
    }
    mass = next;
    exponent += 48;
  }
  const denominator = 1n << BigInt(exponent);
  const asProbability = count => {
    if (!count) return 0;
    const bits = count.toString(2).length;
    const shift = Math.max(0, bits - 53);
    return Number(count >> BigInt(shift)) * 2 ** (shift - exponent);
  };
  let wins = 0n, losses = 0n, ties = 0n, mean = 0;
  const support = [...mass.entries()].sort(([a], [b]) => a - b).map(([goals, count]) => {
    const ticks = 105 * goals - 4 * readDelta;
    if (ticks > 0) wins += count;
    else if (ticks < 0) losses += count;
    else ties += count;
    const probability = asProbability(count);
    mean += probability * ticks / 10;
    return { goals, net: ticks / 10, numerator: count.toString(), probability };
  });
  if (wins + ties + losses !== denominator || !mass.has(realizedGoals))
    throw RangeError('unreachable common-draw contrast');
  return { estimand: 'fixed-panel net delta under independent uniform shared action draws',
    unit: 'work-credit', conditionalOn: 'fixed early and final files, any query tape held fixed, timely valid manifests on both actions',
    samplingAssumptionVerified: false, policyValueIdentified: false, promotionAuthorized: false,
    sensitive, readDelta, observed: (105 * realizedGoals - 4 * readDelta) / 10, mean,
    win: asProbability(wins), tie: asProbability(ties), loss: asProbability(losses),
    denominatorPowerOfTwo: exponent, support };
}
