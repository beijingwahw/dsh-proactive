interface VersionedCandidate { name: string; version: string }
interface PaidOutcome { receipt: string; consumer: string; consumerVersion?: string; upstream: string; hit: 0 | 1 }
interface Stratum { behind: boolean; hits: number; observed: number; probability: number; sources: string[] }

function major(version?: string) {
  const match = version?.match(/^(0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/);
  return match ? BigInt(match[1]) : undefined;
}

export function lagSlate(upstream: string, candidates: readonly VersionedCandidate[]): Record<string, boolean> {
  const current = major(upstream);
  if (current === undefined) throw Error('invalid upstream version');
  return Object.fromEntries(candidates.map(c => {
    const consumer = major(c.version);
    if (consumer === undefined) throw Error('invalid consumer version');
    return [c.name, consumer < current];
  }));
}

export function lagForecast(upstream: string, offered: readonly VersionedCandidate[], paid: readonly PaidOutcome[]) {
  const slate = lagSlate(upstream, offered);
  const candidates: Record<string, Stratum> = Object.fromEntries(Object.entries(slate).map(([name, behind]) =>
    [name, {behind, hits: 0, observed: 0, sources: [], probability: behind ? .5 : .1}]));
  for (const fact of paid) {
    const item = Object.hasOwn(candidates, fact.consumer) && candidates[fact.consumer];
    if (!item) continue;
    const consumer = major(fact.consumerVersion), previous = major(fact.upstream);
    if (consumer === undefined || previous === undefined || (consumer < previous) !== item.behind) continue;
    item.hits += fact.hit;
    item.sources.push(fact.receipt);
    item.observed++;
    item.probability = (1 + item.hits) / (item.observed + (item.behind ? 2 : 10));
  }
  return {version: 'paid-major-lag.v1', candidates};
}

/** Price the information from one usable label on one future repeat of the same public slate. */
export function lagInformation(target: ReturnType<typeof lagForecast>, joint: Record<string, number | null>,
  futurePrice: number, available: number, weeksLeft: number, sampleWeeks: number, slates: readonly Record<string, boolean>[]) {
  const entries = Object.entries(target.candidates);
  const matchedWeeks = slates.filter(s => Object.keys(s).length === entries.length &&
    entries.every(([name, item]) => Object.hasOwn(s, name) && s[name] === item.behind)).length;
  const repeatProbability = sampleWeeks > 0 ? 1 - (1 - matchedWeeks / sampleWeeks) ** weeksLeft : 0;
  const bonuses: Record<string, number> = Object.fromEntries(entries.map(([name]) => [name, 0]));
  if (available >= 2 && repeatProbability > 0) {
    for (const [name, item] of entries) {
      const p = item.probability, q = joint[name]! / p;
      const mass = item.observed + (item.behind ? 2 : 10);
      const onHit = q * (2 + item.hits) / (mass + 1), onMiss = q * (1 + item.hits) / (mass + 1);
      let outside = futurePrice;
      for (const [other] of entries) if (other !== name) outside = Math.max(outside, joint[other]!);
      const after = p * Math.max(outside, onHit) + (1-p) * Math.max(outside, onMiss);
      bonuses[name] = repeatProbability * q * Math.max(0, after - Math.max(outside, joint[name]!));
    }
  }
  return {version: 'one-repeat.v1', sampleWeeks, matchedWeeks, repeatProbability, futurePrice, bonuses};
}
