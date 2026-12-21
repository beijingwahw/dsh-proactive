import {declarationStatus, type TriageWindow} from './release-triage.js';
import {SKIP_REVIEW} from './selective-release-review.js';

type Arm = 'range' | 'range-major' | 'bit' | 'frozen' | 'reset' | 'shuffled' | 'frequency' | 'always' | 'never';
interface PaidDeclaration {
  receipt: string;
  consumer: string;
  consumerVersion?: string;
  upstream: string;
  range?: unknown;
  hit: 0 | 1;
  evaluation: boolean;
}
interface Example { slot: PaidDeclaration; source: PaidDeclaration }

function historyKey(scoped: boolean, name: string, version?: string): string | undefined {
  if (!scoped) return name;
  const match = version?.match(/^(0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/);
  return match ? JSON.stringify([name,match[1]]) : undefined;
}

function signal(sample: PaidDeclaration, upstream: string, arm: Arm): number {
  if (arm === 'bit') return sample.hit;
  if (!Object.hasOwn(sample, 'range')) throw new Error('missing verified declaration');
  return Number(declarationStatus(sample.range, upstream) === 'excluded');
}

/** A carried declaration predicts a new revision. Only a fresh paid verdict supplies its target. */
export function selectTransportReview(window: TriageWindow, paid: readonly PaidDeclaration[], options: {arm: Arm; price: number}) {
  const {arm, price} = options;
  const scoped = arm === 'range-major';
  const candidateKeys = new Map(window.candidates.map(c => [c.name,historyKey(scoped,c.name,c.version)]));
  const names = window.candidates.map(c => c.name).sort();
  if (!names.length || names.includes(SKIP_REVIEW) || new Set(names).size !== names.length || !Number.isFinite(price) || price < 0)
    throw new Error('invalid review choices or price');

  const staticArm = arm === 'always' || arm === 'never';
  const frozen = arm === 'frozen' || arm === 'frequency';
  const slots = arm === 'reset' || staticArm ? [] : paid.filter(s => !frozen || !s.evaluation);
  const sources = [...slots];
  if (arm === 'shuffled') {
    const first = slots.findIndex(s => s.evaluation);
    if (first >= 0) {
      for (let i = first; i + 4 <= slots.length; i += 4)
        sources.splice(i, 4, ...slots.slice(i, i + 4).reverse());
    }
  }
  const history = new Map<string, Example[]>();
  const globalOrigins: string[][] = [];
  const localOrigins: Record<string, string[][]> = Object.fromEntries(staticArm ? [] : names.map(name => [name, []]));
  const predictions: Record<string, number | null> = Object.fromEntries(names.map(name => [name, null]));
  predictions[SKIP_REVIEW] = 0;
  const hits = [1, 2], totals = [3, 3];
  let allHits = 0;
  for (const [i, slot] of slots.entries()) {
    const source = sources[i];
    if (source.hit !== 0 && source.hit !== 1) throw new Error('missing verified outcome');
    allHits += source.hit;
    globalOrigins.push([slot.receipt, source.receipt]);
    const key = historyKey(scoped,slot.consumer,slot.consumerVersion);
    if (key === undefined) continue;
    const examples = history.get(key) ?? [];
    const previous = examples.at(-1);
    if (previous && arm !== 'frequency') {
      const bin = signal(previous.source, slot.upstream, arm);
      hits[bin] += source.hit;
      totals[bin]++;
    }
    examples.push({slot, source});
    history.set(key, examples);
  }
  let best = names[0], least = names[0], leastCount = Infinity;
  for (const name of names) {
    const key = candidateKeys.get(name);
    const examples = key === undefined ? [] : history.get(key) ?? [];
    const last = examples.at(-1);
    const count = paid.filter(s => s.consumer === name).length;
    if (count < leastCount) { least = name; leastCount = count; }
    if (staticArm) {
      predictions[name] = null;
      continue;
    }
    if (arm === 'frequency') {
      predictions[name] = (1 + examples.reduce((sum, e) => sum + e.source.hit, 0)) / (2 + examples.length);
      localOrigins[name] = examples.map(e => [e.slot.receipt, e.source.receipt]);
    } else if (last) {
      const bin = signal(last.source, window.version, arm);
      predictions[name] = hits[bin] / totals[bin];
      localOrigins[name] = [[last.slot.receipt, last.source.receipt]];
    } else {
      predictions[name] = (1 + allHits) / (2 + slots.length);
      localOrigins[name] = [];
    }
    if (predictions[name]! > predictions[best]! + 1e-12) best = name;
  }
  let chosen = SKIP_REVIEW, reason = 'price';
  if (!window.evaluation) { chosen = least; reason = 'training'; }
  else if (staticArm) { chosen = arm === 'always' ? names[0] : SKIP_REVIEW; reason = 'static'; }
  else if (predictions[best]! > price + 1e-12) { chosen = best; reason = 'positive-margin'; }
  const scope = scoped ? {kind:'consumer-major.v1', pooledLabels:slots.length, pooledHits:allHits,
    sources:Object.fromEntries(names.map(n=>[n,localOrigins[n][0]?.[0] ?? null])), calibration:{hits,totals}} : undefined;
  return {chosen, reason, predictions, globalOrigins, localOrigins, ...(scope ? {scope} : {})};
}
