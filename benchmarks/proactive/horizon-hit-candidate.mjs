function clusterHistory(history, clusterGapMs) {
  const ordered = [...history].sort((left, right) => left.observedAtMs - right.observedAtMs || left.scope.localeCompare(right.scope));
  const latestByScope = new Map();
  const clustersByScope = new Map();
  const changeTimesByScope = new Map();
  for (const event of ordered) {
    const changeTimes = changeTimesByScope.get(event.scope) ?? new Set();
    changeTimes.add(event.observedAtMs);
    changeTimesByScope.set(event.scope, changeTimes);
    const clusters = clustersByScope.get(event.scope) ?? [];
    const previous = latestByScope.get(event.scope);
    if (previous !== undefined && event.observedAtMs - previous.endMs <= clusterGapMs) {
      previous.endMs = event.observedAtMs;
      previous.eventCount += 1;
    } else {
      const cluster = { scope: event.scope, startMs: event.observedAtMs, endMs: event.observedAtMs, eventCount: 1 };
      clusters.push(cluster);
      clustersByScope.set(event.scope, clusters);
      latestByScope.set(event.scope, cluster);
    }
  }
  return { clustersByScope, changeTimesByScope };
}

export function forecastHorizonHitFrequencyBlend(history, atMs, config) {
  if (history.length === 0) return [];
  const { clustersByScope, changeTimesByScope } = clusterHistory(history, config.clusterGapMs);
  const origin = Math.min(...history.map((event) => event.observedAtMs));
  const completedWindows = Math.max(0, Math.floor((atMs - origin) / config.horizonMs));
  const rows = [];
  let totalHits = 0;
  for (const [scope, clusters] of clustersByScope) {
    const hitWindows = new Set();
    for (const cluster of clusters) {
      if (cluster.startMs >= origin + completedWindows * config.horizonMs) continue;
      const windowIndex = Math.floor((cluster.startMs - origin) / config.horizonMs);
      if (windowIndex >= 0 && windowIndex < completedWindows) hitWindows.add(windowIndex);
    }
    const changeCount = changeTimesByScope.get(scope).size;
    rows.push({ scope, hits: hitWindows.size, changeCount, clusters: clusters.length });
    totalHits += hitWindows.size;
  }
  const pooledHitRate = completedWindows === 0 ? 0.5 : totalHits / (completedWindows * rows.length);
  return rows.map((row) => {
    const horizonHitProbability = (row.hits + config.horizonHitPriorStrength * pooledHitRate)
      / (completedWindows + config.horizonHitPriorStrength);
    const frequencyProbability = row.changeCount / (row.changeCount + 2);
    return {
      scope: row.scope,
      probability: config.horizonHitWeight * horizonHitProbability + config.frequencyWeight * frequencyProbability,
      horizonHitProbability,
      frequencyProbability,
      horizonHits: row.hits,
      completedWindows,
      priorChangeCount: row.changeCount,
      pooledHitRate,
    };
  }).sort((left, right) => right.probability - left.probability
    || right.horizonHits - left.horizonHits
    || right.priorChangeCount - left.priorChangeCount
    || left.scope.localeCompare(right.scope));
}

export function coldStartInclusiveBrier(forecasts, actualScopes) {
  const probabilities = new Map(forecasts.map((forecast) => [forecast.scope, forecast.probability]));
  const actual = new Set(actualScopes);
  const universe = new Set([...probabilities.keys(), ...actual]);
  if (universe.size === 0) return null;
  let total = 0;
  for (const scope of universe) total += ((probabilities.get(scope) ?? 0) - (actual.has(scope) ? 1 : 0)) ** 2;
  return total / universe.size;
}

export function knownScopeBrier(forecasts, actualScopes) {
  if (forecasts.length === 0) return null;
  const actual = new Set(actualScopes);
  return forecasts.reduce((sum, forecast) => sum + (forecast.probability - (actual.has(forecast.scope) ? 1 : 0)) ** 2, 0) / forecasts.length;
}
