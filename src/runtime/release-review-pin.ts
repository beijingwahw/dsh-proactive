import {SKIP_REVIEW} from './selective-release-review.js';

interface Candidate {name: string; version: string}
interface PaidDeclaration {receipt: string; consumer: string; consumerVersion?: string; range?: unknown}
interface PinEstimate {sources: [string, boolean][]; weight: number; conditionalHit: number}

/** Prior paid, adjudicated declarations can predict a new manifest. Only a fresh grant verifies it. */
export function pinForecast(upstream: string, offered: readonly Candidate[], facts: readonly PaidDeclaration[],
  fallback: Record<string, number | null>) {
  const lines = new Map(offered.map(c => [c.name, c.version.split('.')[0]]));
  const evidence = new Map<string, [string, boolean][]>();
  for (const fact of facts) {
    const v = fact.consumerVersion;
    if (typeof v !== 'string' || !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(v) ||
        v.split('.')[0] !== lines.get(fact.consumer)) continue;
    const sources = evidence.get(fact.consumer) ?? [];
    sources.push([fact.receipt, fact.range === v]);
    evidence.set(fact.consumer, sources);
  }
  const candidates: Record<string,PinEstimate> = Object.fromEntries(offered.map(c => {
    const base = fallback[c.name];
    if (base == null || !Number.isFinite(base) || base < 0 || base > 1) throw Error('invalid conditional lag forecast');
    const sources = evidence.get(c.name) ?? [];
    const weight = sources.filter(([,matches]) => matches).length / (sources.length+2);
    const conditionalHit = weight * Number(c.version !== upstream) + (1-weight) * base;
    return [c.name,{sources,weight,conditionalHit}];
  }));
  return {version:'self-pin.v1',candidates};
}

export function discoverRevision(upstream: string, offered: readonly Candidate[], committed: ReadonlyMap<string,string>,
  available: number, pricedChoice: string) {
  const firstChoices = Object.fromEntries(offered.map(c => [c.name, committed.get(c.name) ?? null]));
  const major = upstream.split('.')[0];
  const probe = available >= 2 && pricedChoice === SKIP_REVIEW ? offered
    .filter(c => !committed.has(c.name) && c.version !== upstream && c.version.split('.')[0] === major)
    .map(c=>c.name).sort()[0] ?? null : null;
  return {version:'revision-discovery.v1', firstChoices, pricedChoice, probe};
}
