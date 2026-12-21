// Joint law of A1 A2 A3 B1 B2 B3. Each signed block shares a fresh fair
// bit each group. A hazard redraws the partition after observing a group.
export type PartitionKind = 'stable' | 'fixed' | 'adaptive';
export interface PartitionProfile {
  version: 'signed-partition.v1';
  scopes: string[];
  groups: number;
  /** 1e14 times the likelihood ratio to a fair six-bit path. */
  ratios: number[];
  /** Posterior over redraw rates [0, 1/16, 1/4], rounded to 12 places. */
  hazards: number[];
}

type Labels = Record<string, (boolean | null)[]>;
type Groups = Record<string, string[]>;
type Hypothesis = { weight: bigint; positive: number[]; negative: number[] };
const redraw = [0n, 1n, 4n];
const active = {stable: [0], fixed: [1], adaptive: [0, 1, 2]};
const denominator = 8 ** 6;
const rounded = (n: bigint, d: bigint) => Number((2n * n + d) / (2n * d));

// In the Walsh basis a fair latent bit kills every product containing
// an odd number of its copies. A surviving term of degree k contributes
// (7/8)^k from the k independent sign errors, with one minus per inversion.
function compileKernel() {
  const population = Array<number>(64).fill(0);
  for (let m = 1; m < 64; m++) population[m] = 1 + population[m & (m - 1)];
  const coefficients = population.map(k => 7 ** k * 8 ** (6 - k));
  const states: Hypothesis[] = [];
  const blocks: number[] = [];
  function visit(remaining: number, inversions: number, weight: number) {
    if (!remaining) {
      const positive: number[] = [], negative: number[] = [];
      for (let m = 1; m < 64; m++) {
        if (blocks.some(block => population[block & m] % 2)) continue;
        (population[inversions & m] % 2 ? negative : positive).push(m);
      }
      states.push({weight: BigInt(weight), positive, negative});
      return;
    }
    // The lowest free bit anchors a block. Its sign fixes the orientation.
    // CRP concentration 2 and fair signs yield weight 4^b * product((size-1)!).
    const anchor = remaining & -remaining;
    const rest = remaining ^ anchor;
    for (let extras = rest; ; extras = (extras - 1) & rest) {
      blocks.push(anchor | extras);
      let next = 4 * weight;
      for (let i = 2; i <= population[extras]; i++) next *= i;
      for (let signs = extras; ; signs = (signs - 1) & extras) {
        visit(rest ^ extras, inversions | signs, next);
        if (!signs) break;
      }
      blocks.pop();
      if (!extras) break;
    }
  }
  visit(63, 0, 1);
  const total = states.reduce((sum, s) => sum + s.weight, 0n);
  if (states.length !== 1539 || total !== 322560n) throw Error('invalid signed partition prior');
  return {states, total, coefficients, population};
}
type Kernel = ReturnType<typeof compileKernel>;
let compiled: Kernel | undefined;

function history(scopes: readonly string[], labels: Labels, groups: Groups) {
  if (!Array.isArray(scopes) || scopes.length !== 2 || scopes[0] === scopes[1] ||
      Array.from(scopes).some(s => typeof s !== 'string' || !s.length)) throw Error('invalid partition roles');
  const [a, b] = scopes.map(s => {
    const ys = labels?.[s], xs = groups?.[s];
    if (!Array.isArray(ys) || ys.length !== 32 || Array.from(ys).some(v => v !== null && typeof v !== 'boolean') ||
        !Array.isArray(xs) || xs.length > 42 || Array.from(xs).some(w => typeof w !== 'string' || !/^[01?]{3}$/.test(w)))
      throw Error('invalid partition history');
    // Training has four windows per group. Evaluation uses its first three positions.
    const train = ys.map(v => v === null ? '?' : Number(v)).join('');
    return [...Array.from({length: 8}, (_, i) => train.slice(4 * i, 4 * i + 3)), ...xs];
  });
  if (a.length !== b.length) throw Error('unaligned partition groups');
  return a.map((x, i) => x + b[i]);
}

type Stratum = { index: number; mass: bigint[]; total: bigint };
function update(kernel: Kernel, rows: Stratum[], word: string) {
  let hidden = 0, ones = 0;
  for (const c of word) {
    hidden = 2 * hidden + Number(c === '?');
    ones = 2 * ones + Number(c === '1');
  }
  // Partial observations cancel all terms that involve a hidden position.
  // These integer sums have at most 32 terms with absolute value <= 8^6.
  const basis = kernel.coefficients.map((v, m) =>
    m & hidden ? 0 : kernel.population[m & ones] % 2 ? -v : v);
  const likelihood = kernel.states.map(state => {
    let value = denominator;
    for (const m of state.positive) value += basis[m];
    for (const m of state.negative) value -= basis[m];
    return BigInt(value);
  });
  for (const row of rows) {
    const {mass, index} = row;
    let evidence = 0n;
    for (let j = 0; j < mass.length; j++) evidence += (mass[j] *= likelihood[j]);
    const keep = (16n - redraw[index]) * kernel.total;
    const reset = redraw[index] * evidence;
    // The same omitted denominator in every stratum preserves the likelihood
    // of the hazard itself, including groups with no newly visible labels.
    for (let j = 0; j < mass.length; j++)
      mass[j] = keep * mass[j] + reset * kernel.states[j].weight;
    row.total = 16n * kernel.total * evidence;
  }
}

function predict(kernel: Kernel, rows: Stratum[]) {
  const total = rows.reduce((sum, row) => sum + row.total, 0n);
  const hazards = [0, 0, 0];
  for (const row of rows) hazards[row.index] = rounded(row.total * 1_000_000_000_000n, total) / 1e12;
  const terms = Array<bigint>(64).fill(0n);
  terms[0] = total;
  for (let j = 0; j < kernel.states.length; j++) {
    let mass = 0n;
    for (const row of rows) mass += row.mass[j];
    for (const m of kernel.states[j].positive) terms[m] += mass;
    for (const m of kernel.states[j].negative) terms[m] -= mass;
  }
  for (let m = 0; m < 64; m++) terms[m] *= BigInt(kernel.coefficients[m]);
  // Evaluate the polynomial at all 64 words by Walsh-Hadamard transform.
  for (let bit = 1; bit < 64; bit *= 2) for (let j = 0; j < 64; j++) if (!(bit & j)) {
    const x = terms[j], y = terms[j + bit];
    terms[j] = x + y;
    terms[j + bit] = x - y;
  }
  const z = total * BigInt(denominator);
  const ratios = terms.map(v => rounded(v * 100_000_000_000_000n, z));
  return {ratios, hazards};
}

/** One private cursor per domain. Rebuild only from acquired labels on restart,
 * history edits, rewinds or model changes. No posterior mass enters receipts. */
export function createPartitionProfiler() {
  let key = '', seen: string[] = [], rows: Stratum[] = [];
  let law: ReturnType<typeof predict> | undefined;
  return (scopes: readonly string[], labels: Labels, groups: Groups, kind: PartitionKind = 'adaptive'): PartitionProfile => {
    if (typeof kind !== 'string' || !Object.hasOwn(active, kind)) throw Error('unknown partition hazard model');
    const words = history(scopes, labels, groups);
    const kernel = compiled ??= compileKernel();
    const next = JSON.stringify([scopes, kind]);
    if (key !== next || seen.some((word, i) => word !== words[i])) {
      rows = active[kind].map(index => ({index, mass: kernel.states.map(s => s.weight), total: kernel.total}));
      key = next;
      seen = [];
    }
    if (!law || words.length > seen.length) {
      for (let i = seen.length; i < words.length; i++) update(kernel, rows, words[i]);
      law = predict(kernel, rows);
      seen = words;
    }
    return {version: 'signed-partition.v1', scopes: [...scopes], groups: seen.length,
      ratios: law.ratios.slice(), hazards: law.hazards.slice()};
  };
}
