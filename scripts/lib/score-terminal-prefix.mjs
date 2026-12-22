// Independent renewal calculation. Marginalize over the START of the last
// segment using prefix likelihoods. No online run-length state is imported.
export const hazards = [0, 1 / 64, 1 / 8, 1 / 2];
const sum = numbers => numbers.reduce((a, b) => a + b, 0);
export function empty(prior = undefined) {
  if (prior !== undefined && (!Array.isArray(prior) || prior.length !== hazards.length
    || [...prior].some(p => !Number.isFinite(p) || !Number.isSafeInteger(p * 2 ** 32) || p < 1 / 16 || p > 13 / 16)
    || sum(prior) !== 1)) throw Error('invalid-window-transfer-weights');
  return initialPrefix(prior === undefined ? [1, 1, 1, 1] : prior.map(p => p * 4));
}

function initialPrefix(initial) {
  return { labels: [], evidence: [initial], cells: [.25, .25, .25, .25],
    singletons: initial.map(p => [p / 4, p / 4]), retained: [null, null, null] };
}

export function windowPrefix(transfer) {
  if (transfer === undefined || transfer?.version === 'window-transfer.v1') return empty(transfer?.weights);
  if (!['window-transfer.v2', 'window-transfer.v3', 'window-transfer.v4'].includes(transfer?.version)
    || Object.keys(transfer).sort().join(',') !== 'heads,version,weights'
    || !Array.isArray(transfer.heads) || transfer.heads.length !== 3 || new Set(transfer.heads).size !== 3
    || [...transfer.heads].some(h => typeof h !== 'string' || !/^[a-f0-9]{64}$/.test(h))
    || !Array.isArray(transfer.weights)) throw Error('invalid-switching-window-transfer');
  return switchingPrefix(transfer.weights);
}

const switches = [0, 1 / 16, 1 / 4];
function clockJoint(n) {
  return switches.map((rate, i) => {
    const row = i === 0 ? .5 : .25, share = .5 + .25 * (1 - 2 * rate) ** n;
    return [row * share, row * (1 - share)];
  });
}

// At each real decision discard the mixture's accumulated likelihoods.
// Keep both fitted experts and permit ordinary feedback inside the plan.
export function replanFromClock(prefix) {
  if (prefix?.models?.mode !== 'clockOnly' || prefix.labels.length < 10)
    throw Error('invalid-clock-replan-prefix');
  const { slow, fast } = prefix.models;
  return combine('tracking', slow, fast, clockJoint(prefix.labels.length - 10), prefix.evidence.slice(0, -1));
}

export function switchingPrefix(weights, mode = 'tracking') {
  if (!['tracking', 'fast', 'constantMix', 'clockOnly'].includes(mode)) throw Error('invalid-switching-mode');
  const joint = [[3 / 8, 1 / 8], [3 / 16, 1 / 16], [3 / 16, 1 / 16]];
  return combine(mode, empty(weights), initialPrefix([0, 0, 0, 1]), joint, []);
}

// The two renewal calculations have separate likelihood scales. Mix their
// normalized forecasts and hazard-specific singleton masses, never their
// unnormalized evidence. Keep both histories for each hypothetical child.
function combine(mode, slow, fast, joint, history) {
  const updates = Math.max(0, slow.labels.length - 10);
  // Without likelihood feedback the rate prior stays fixed. After n ticks
  // a symmetric chain retains (1 - 2r)^n of its initial bias above 1/2.
  const share = mode === 'fast' ? 0 : mode === 'constantMix' ? .75
    : mode === 'clockOnly' ? sum(clockJoint(updates).map(row => row[0]))
    : sum(joint.map(row => row[0]));
  const mix = (x, y) => share * x + (1 - share) * y;
  const a = slow.evidence.at(-1), b = fast.evidence.at(-1);
  const massA = sum(a), massB = sum(b);
  const weights = a.map((x, i) => mix(x / massA, b[i] / massB));
  const singletons = slow.singletons.map((row, i) => row.map((x, j) => mix(x / massA, fast.singletons[i][j] / massB)));
  const retained = slow.retained.map((x, i) => x === null ? null : mix(x, fast.retained[i]));
  const cells = slow.cells.map((x, i) => mix(x, fast.cells[i]));
  return { labels: slow.labels, evidence: [...history, weights], cells, singletons, retained,
    models: { mode, slow, fast, share },
    ...(mode === 'tracking' ? { tracking: { version: 'switching-memory.v1',
      updates, joint, slowCells: slow.cells, fastCells: fast.cells } } : {}) };
}

function nextMixture(prefix, y) {
  if (!Number.isSafeInteger(y) || y < 0 || y > 3) throw Error('invalid-switching-label');
  const { mode, slow, fast } = prefix.models;
  let joint = prefix.tracking?.joint;
  // Training advances both predictors. Starting with the first evaluation
  // label, score the predictions made before this label, then switch.
  if (joint && prefix.labels.length >= 10) {
    const rows = joint.map(([s, f], i) => {
      const a = s * slow.cells[y], b = f * fast.cells[y], rate = switches[i];
      return [(1 - rate) * a + rate * b, rate * a + (1 - rate) * b];
    });
    const mass = sum(rows.map(sum));
    joint = rows.map(row => row.map(x => x / mass));
  }
  return combine(mode, extend(slow, y), extend(fast, y), joint, prefix.evidence);
}

export function matchesTracking(actual, expected) {
  if (expected === undefined) return actual === undefined;
  const array = (xs, n) => Array.isArray(xs) && xs.length === n && Reflect.ownKeys(xs).length === n + 1;
  const vector = (xs, ys) => array(xs, ys.length) && ys.every((y, i) =>
    Object.hasOwn(xs, i) && Number.isFinite(xs[i]) && Math.abs(xs[i] - y) <= 1e-12);
  return !!actual && typeof actual === 'object' && Reflect.ownKeys(actual).length === 5
    && ['version', 'updates', 'joint', 'slowCells', 'fastCells'].every(key => Object.hasOwn(actual, key))
    && actual.version === expected.version && actual.updates === expected.updates
    && array(actual.joint, 3) && expected.joint.every((row, i) => Object.hasOwn(actual.joint, i) && vector(actual.joint[i], row))
    && vector(actual.slowCells, expected.slowCells) && vector(actual.fastCells, expected.fastCells);
}

export function extend(prefix, y) {
  if (prefix.models) return nextMixture(prefix, y);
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
