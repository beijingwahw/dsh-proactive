import { InspectionReview, type InspectionContrast, type InspectionWitness } from './file-inspection-review.js';

export type ReviewMethod = 'arrival' | 'width' | 'forecast' | 'uniform' | 'exhaustive' | 'pooled' | 'symmetric' | 'threshold';
export interface ReviewProblem extends InspectionContrast {
  /** Numerator over 1024 for P(qualifies). A forecast is never a witness. */
  forecasts: { revision: string; numerator: number }[];
}
type Item = { revision: string; operation: string; weight: number; probability: number; inverted: boolean };
type Value = { cost: bigint; index: number };
const classify = (lo: number, hi: number) =>
  lo > 0 ? 'positive' : hi < 0 ? 'negative' : lo === 0 && hi === 0 ? 'equal' : 'inconclusive';
const byWidth = (a: Item, b: Item) =>
  b.weight - a.weight || (a.revision < b.revision ? -1 : a.revision === b.revision ? 0 : 1);

/** In tenths of a credit. Unknown, unobtainable witnesses always span [0, gap].
 * Normalize negative coefficients by replacing Y with 1-Y. For a remaining
 * total shift s, full-read lower endpoints range from lo to lo+s. Their
 * verdict is monotone (negative, ambiguous/equal, positive). Both extremes
 * are attainable, so agreement is necessary AND sufficient for stopping. */
function settled(lo: number, gap: number, s: number) {
  const left = classify(lo, lo + gap);
  return left === classify(lo + s, lo + s + gap) ? left : null;
}

/** Minimize expected remaining reads, conditional on an independent forecast.
 * Memoized states discard the order of observations and their identities once
 * observed. Costs are scaled by 1024^numberRemaining for exact tie breaking. */
function solve(items: Item[], initial: number, gap: number) {
  const memo = new Map<number, Value>();
  const visit = (mask: number, lo: number, shift: number, count: number): Value => {
    if (settled(lo, gap, shift)) return { cost: 0n, index: -1 };
    const key = lo * 16384 + mask;
    const cached = memo.get(key);
    if (cached) return cached;
    let best: Value | undefined;
    const fee = 1n << BigInt(10 * count);
    for (let i = 0; i < items.length; i++) {
      if (!(mask & (1 << i))) continue;
      const item = items[i], next = mask ^ (1 << i), rest = shift - item.weight;
      const fail = visit(next, lo, rest, count - 1);
      const pass = visit(next, lo + item.weight, rest, count - 1);
      const p = BigInt(item.probability);
      const cost = fee + p * pass.cost + (1024n - p) * fail.cost;
      if (!best || cost < best.cost || (cost === best.cost && byWidth(item, items[best.index]) < 0))
        best = { cost, index: i };
    }
    if (!best) throw Error('unresolved review without a variable');
    memo.set(key, best);
    return best;
  };
  const n = items.length;
  if (n > 14) throw Error('review planning capacity exceeded');
  const value = visit((1 << n) - 1, initial, items.reduce((s, x) => s + x.weight, 0), n);
  return { revision: items[value.index].revision, numerator: String(value.cost), exponent: 10 * n };
}

/** Quotient by interchangeable tests. Round success odds on the original
 * orientation before complementing. Exact for this discretized product law.
 * Hard capacity guards limit work on unrelated instances. */
function pooled(items: Item[], initial: number, gap: number) {
  if (items.length > 32) return null;
  const groups: { weight:number; p:number; indices:number[]; stride:number }[] = [];
  let shift = 0;
  for (const [i, q] of items.entries()) {
    const original = q.inverted ? 1024 - q.probability : q.probability;
    const bucket = Math.min(15, Math.max(1, Math.round(original / 64)));
    const p = q.inverted ? 16 - bucket : bucket;
    const g = groups.find(x => x.p === p && x.weight === q.weight);
    if (g) g.indices.push(i);
    else groups.push({ weight:q.weight, p, indices:[i], stride:0 });
    shift += q.weight;
  }
  let size = 1;
  for (const g of groups) {
    g.stride = size;
    g.indices.sort((i, j) => byWidth(items[i], items[j]));
    size *= g.indices.length + 1;
    if (size * (1 + shift / 105) > 250_000) return null;
  }
  const memo = new Map<number, Value>();
  function visit(code:number, lo:number, width:number, count:number): Value {
    if (settled(lo, gap, width)) return { cost:0n, index:-1 };
    const key = lo * size + code;
    const cached = memo.get(key);
    if (cached) return cached;
    let best: Value | undefined;
    const fee = 1n << BigInt(count * 4);
    for (const g of groups) {
      const n = Math.floor(code / g.stride) % (g.indices.length + 1);
      if (!n) continue;
      const k = g.indices[g.indices.length - n];
      const fail = visit(code - g.stride, lo, width - g.weight, count - 1);
      const pass = visit(code - g.stride, lo + g.weight, width - g.weight, count - 1);
      const cost = fee + BigInt(g.p) * pass.cost + BigInt(16 - g.p) * fail.cost;
      if (!best || cost < best.cost || (cost === best.cost && byWidth(items[k], items[best.index]) < 0))
        best = { cost, index:k };
    }
    if (!best) throw Error('empty review state');
    memo.set(key, best);
    return best;
  }
  const value = visit(size - 1, initial, shift, items.length);
  return { revision:items[value.index].revision, numerator:String(value.cost), exponent:4 * items.length };
}

/** Equal-shift specialization of the Salloum-Breuer-Ben-Dov test order.
 * For strictly positive results we must see a successes, and for strictly
 * negative ones b failures. With at most one intervening count, that count
 * requires every bit. A pivot in both prefixes attains both verification
 * orders. Multiple ambiguous counts or mixed weights use the width rule. */
function threshold(items: Item[], lo: number, gap: number) {
  const n = items.length, w = items[0].weight;
  if (!items.every(q => q.weight === w)) return items.sort(byWidth)[0];
  const a = Math.floor(-lo / w) + 1;
  const b = Math.floor((lo + gap + n * w) / w) + 1;
  if (a + b > n + 2) return items.sort(byWidth)[0];
  const order = items.sort((x,y) => y.probability - x.probability || byWidth(x,y));
  const start = Math.max(0, n - b);
  const end = Math.min(n, a);
  return order.slice(start, end).sort(byWidth)[0];
}

/** A finite, verified archive only. No execution authority. Hosts must authenticate
 * witnesses before delivery, including immutable version and original operation.
 * Read limits cause abstention even when the model assigns near-certain odds. */
export class InspectionStopping {
  private readonly items: Item[] = [];
  private readonly history = new Map<string, InspectionWitness>();
  private readonly gap: number;
  private lo: number;
  private readonly limit: number;
  private readonly method: ReviewMethod;
  private cached?: ReturnType<InspectionStopping['decide']>;

  constructor(input: ReviewProblem, method: ReviewMethod, limit: number) {
    // Reuse the file-domain identity, duplicate, conflict, fee and budget checks.
    new InspectionReview(input, limit);
    if(input.maskReads>input.retainReads) throw Error('mask reads exceed retained reads');
    if (!['width', 'arrival', 'forecast', 'uniform', 'exhaustive', 'pooled', 'symmetric', 'threshold'].includes(method))
      throw Error('unknown stopping method');
    this.limit = limit;
    this.method = method;
    const labels = new Map(input.direct.map(x => [x.revision, x.qualifies]));
    const coeff = new Map<string, number>();
    const priors = new Map<string, number>();
    for (const { revision, sign } of input.terms)
      coeff.set(revision, (coeff.get(revision) ?? 0) + sign);
    if (!Array.isArray(input.forecasts)) throw Error('missing forecast table');
    for (const { revision, numerator } of input.forecasts) {
      if (priors.has(revision) || !coeff.has(revision) || !Number.isSafeInteger(numerator) ||
          numerator < 1 || numerator > 1023) throw Error('inconsistent review forecast');
      priors.set(revision, numerator);
    }
    if (priors.size !== coeff.size) throw Error('incomplete review forecasts');
    const available = new Map<string, string>();
    for (const { revision, operation } of input.available)
      if (!available.has(revision)) available.set(revision, operation);
    this.lo = -4 * (input.retainReads - input.maskReads);
    let gap = 0;
    for (const [r, c] of coeff) {
      if (labels.has(r)) this.lo += 105 * c * Number(labels.get(r));
      else {
        this.lo += 105 * Math.min(0, c);
        if (!available.has(r)) gap += 105 * Math.abs(c);
      }
    }
    this.gap = gap;
    for (const [revision, operation] of available) {
      const c = coeff.get(revision);
      if (!c || labels.has(revision)) continue;
      const p = method === 'uniform' || method === 'symmetric' ? 512 : priors.get(revision)!;
      this.items.push({ revision, operation, weight: 105 * Math.abs(c), inverted: c < 0,
        probability: c < 0 ? 1024 - p : p });
    }
  }

  private decide() {
    const left = this.items.filter(q => !this.history.has(q.operation));
    const shift = left.reduce((s, q) => s + q.weight, 0);
    const bounds = { lower: this.lo / 10, upper: (this.lo + this.gap + shift) / 10,
      used: this.history.size, remaining: left.length };
    const verdict = settled(this.lo, this.gap, shift);
    if (verdict && (!left.length || this.method !== 'exhaustive'))
      return { ...bounds, reason: verdict, next: null, expected: null };
    if (this.history.size >= this.limit)
      return { ...bounds, reason: 'budget' as const, next: null, expected: null };
    const optimal = (this.method === 'uniform' || this.method === 'forecast') && left.length <= 14;
    const expected = optimal ? solve(left, this.lo, this.gap) :
      this.method === 'pooled' || this.method === 'symmetric' ? pooled(left, this.lo, this.gap) : null;
    const q = expected ? left.find(x => x.revision === expected.revision)! :
      this.method === 'threshold' ? threshold(left, this.lo, this.gap) :
      this.method === 'arrival' || this.method === 'exhaustive' ? left[0] : left.sort(byWidth)[0];
    return { ...bounds, reason: 'review' as const, next: { operation: q.operation, revision: q.revision }, expected };
  }

  status() {
    return structuredClone(this.cached ??= this.decide());
  }

  accept(w: InspectionWitness) {
    const { revision, operation, qualifies } = w;
    if (typeof qualifies !== 'boolean') throw Error('unknown verification result');
    const prior = this.history.get(operation);
    if (prior) {
      if (prior.revision !== revision || prior.qualifies !== qualifies) throw Error('contradictory receipt');
      return this.status();
    }
    const { next } = this.status();
    if (!next || next.revision !== revision || next.operation !== operation) throw Error('unexpected receipt');
    const q = this.items.find(x => x.operation === operation)!;
    if (qualifies !== q.inverted) this.lo += q.weight;
    this.history.set(operation, { revision, operation, qualifies });
    this.cached = undefined;
    return this.status();
  }
}
