import type { FileFiniteWorld } from './file-finite-evidence.js';

// Every nonnegative binary64 probability is an integer multiple of 2^-1074.
// Products therefore share one denominator, including subnormal inputs.
const bits = new DataView(new ArrayBuffer(8));
const hiddenBit = 1n << 52n;
function units(probability: number): bigint {
  bits.setFloat64(0, probability);
  const word = bits.getBigUint64(0), exponent = Number(word >> 52n);
  const fraction = word & (hiddenBit - 1n);
  return exponent === 0 ? fraction : (hiddenBit + fraction) << BigInt(exponent - 1);
}

/** Round a probability to binary64 once, resolving exact half cells to even. */
function roundedFraction(n: bigint, d: bigint): number {
  if (n === 0n) return 0;
  let exponent = n.toString(2).length - d.toString(2).length;
  if ((n << BigInt(-exponent)) < d) exponent--;
  const shift = Math.min(1074, 52 - exponent);
  const scaled = n << BigInt(shift);
  let rounded = scaled / d;
  const twiceRemainder = 2n * (scaled % d);
  if (twiceRemainder > d || (twiceRemainder === d && rounded % 2n === 1n)) rounded++;
  return Number(rounded) * 2 ** -shift;
}

/** Original weights and joint rows, before per-row multiplication, summation
 * or conditioning rounds away a difference. Call only for supported branches. */
export function finiteMarginals(world: FileFiniteWorld, weights: readonly number[], context: string,
  part: 'goal' | 'query', query?: {scope: string; label: boolean}): Record<string, number> {
  let total = 0n;
  const accepted = [0n, 0n], qi = query ? world.scopes.indexOf(query.scope) : -1;
  for (const [i, model] of world.models.entries()) {
    if (weights[i] === 0) continue;
    const weight = units(weights[i]);
    for (const row of model.contexts[context]) {
      if (query && row.query[qi] !== query.label) continue;
      const mass = weight * units(row.probability);
      total += mass;
      if (row[part][0]) accepted[0] += mass;
      if (row[part][1]) accepted[1] += mass;
    }
  }
  if (total === 0n) throw new Error('finite marginal requires a supported observation');
  return Object.fromEntries(world.scopes.map((scope, i) => [scope, roundedFraction(accepted[i], total)]));
}
