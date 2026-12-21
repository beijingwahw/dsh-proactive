import { forecastHorizonHitFrequencyBlend } from './horizon-hit-candidate.mjs';

export function forecastHorizonHitProductionBlend(history, atMs, productionForecasts, config) {
  const horizonHitFrequency = forecastHorizonHitFrequencyBlend(history, atMs, {
    clusterGapMs: config.clusterGapMs,
    horizonMs: config.horizonMs,
    horizonHitPriorStrength: config.horizonHitPriorStrength,
    horizonHitWeight: config.horizonHitWeight,
    frequencyWeight: config.frequencyWeight,
  });
  const horizonByScope = new Map(horizonHitFrequency.map((forecast) => [forecast.scope, forecast]));
  const productionByScope = new Map(productionForecasts.map((forecast) => [forecast.scope, forecast]));
  const scopes = new Set([...horizonByScope.keys(), ...productionByScope.keys()]);

  return [...scopes].map((scope) => {
    const horizon = horizonByScope.get(scope);
    const production = productionByScope.get(scope);
    const horizonHitFrequencyProbability = horizon?.probability ?? 0;
    const productionProbability = production?.probability ?? 0;
    return {
      scope,
      probability: config.horizonHitFrequencyBlendWeight * horizonHitFrequencyProbability
        + config.productionBlendWeight * productionProbability,
      horizonHitFrequencyProbability,
      productionProbability,
      horizonHits: horizon?.horizonHits ?? 0,
      priorChangeCount: horizon?.priorChangeCount ?? 0,
      completedWindows: horizon?.completedWindows ?? 0,
    };
  }).sort((left, right) => right.probability - left.probability
    || right.horizonHits - left.horizonHits
    || right.priorChangeCount - left.priorChangeCount
    || left.scope.localeCompare(right.scope));
}
