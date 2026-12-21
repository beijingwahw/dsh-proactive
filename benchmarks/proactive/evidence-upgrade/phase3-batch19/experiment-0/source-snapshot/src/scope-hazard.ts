import {
  cloneSnapshotJson,
  invalidSnapshot,
  snapshotArray,
  snapshotNumber,
  snapshotObject,
  snapshotString,
} from './runtime/persisted-state-validation.js';

export const SCOPE_HAZARD_SNAPSHOT_VERSION = 'dsh.scope-hazard.v2' as const;
export const SCOPE_HAZARD_MAX_EVENTS = 2000;

export interface ScopeHazardConfig {
  clusterGapMs: number;
  forecastHorizonMs: number;
  topK: number;
  hazardPriorAlpha: number;
  periodicForecastEnabled: boolean;
  periodicMinIntervals: number;
  periodicToleranceMs: number;
  maxEvents: number;
}

export interface ScopeHazardEvent {
  scope: string;
  observedAt: number;
}

export interface ScopeHazardForecast {
  scope: string;
  probability: number;
  posteriorRatePerSecond: number;
  priorChangeCount: number;
  lastObservedAt: number;
}

export interface ScopeHazardPrediction {
  atMs: number;
  horizonEndMs: number;
  priorChangeCount: number;
  knownScopeCount: number;
  globalRatePerSecond: number;
  forecasts: ScopeHazardForecast[];
}

export interface ScopeHazardSnapshot {
  schemaVersion: typeof SCOPE_HAZARD_SNAPSHOT_VERSION;
  config: ScopeHazardConfig;
  events: ScopeHazardEvent[];
}

interface ScopeCluster {
  scope: string;
  startMs: number;
  endMs: number;
  eventCount: number;
}

const DEFAULT_CONFIG: ScopeHazardConfig = {
  clusterGapMs: 2000,
  forecastHorizonMs: 120000,
  topK: 3,
  hazardPriorAlpha: 2,
  periodicForecastEnabled: false,
  periodicMinIntervals: 5,
  periodicToleranceMs: 1000,
  maxEvents: 1000,
};

function boundedInteger(value: unknown, label: string, min: number, max: number): number {
  return snapshotNumber(value, label, { min, max, integer: true });
}

function validateConfig(value: unknown, legacy = false): ScopeHazardConfig {
  const fields = legacy
    ? ['clusterGapMs', 'forecastHorizonMs', 'topK', 'hazardPriorAlpha', 'maxEvents']
    : ['clusterGapMs', 'forecastHorizonMs', 'topK', 'hazardPriorAlpha', 'periodicForecastEnabled', 'periodicMinIntervals', 'periodicToleranceMs', 'maxEvents'];
  const root = snapshotObject(value, 'scopeHazard.config', fields);
  const periodicForecastEnabled = legacy ? DEFAULT_CONFIG.periodicForecastEnabled : root.periodicForecastEnabled;
  if (typeof periodicForecastEnabled !== 'boolean') invalidSnapshot('periodicForecastEnabled must be a boolean');
  return {
    clusterGapMs: boundedInteger(root.clusterGapMs, 'clusterGapMs', 0, 60000),
    forecastHorizonMs: boundedInteger(root.forecastHorizonMs, 'forecastHorizonMs', 1, 86400000),
    topK: boundedInteger(root.topK, 'topK', 1, 100),
    hazardPriorAlpha: snapshotNumber(root.hazardPriorAlpha, 'hazardPriorAlpha', { min: 0.000001, max: 1000000 }),
    periodicForecastEnabled,
    periodicMinIntervals: legacy ? DEFAULT_CONFIG.periodicMinIntervals : boundedInteger(root.periodicMinIntervals, 'periodicMinIntervals', 2, 100),
    periodicToleranceMs: legacy ? DEFAULT_CONFIG.periodicToleranceMs : boundedInteger(root.periodicToleranceMs, 'periodicToleranceMs', 0, 86400000),
    maxEvents: boundedInteger(root.maxEvents, 'maxEvents', 1, SCOPE_HAZARD_MAX_EVENTS),
  };
}

export class ScopeHazardModel {
  private config: ScopeHazardConfig;
  private events: ScopeHazardEvent[] = [];

  constructor(config: Partial<ScopeHazardConfig> = {}) {
    this.config = validateConfig({ ...DEFAULT_CONFIG, ...config });
  }

  observeScopeEvent(scope: string, observedAt: number): void {
    const validatedScope = snapshotString(scope, 'scope', 256, { singleLine: true });
    const timestamp = snapshotNumber(observedAt, 'observedAt', { min: 0, max: 8640000000000000, integer: true });
    if (this.events.length > 0 && timestamp < this.events[this.events.length - 1].observedAt) {
      invalidSnapshot('scope hazard events must be chronological');
    }
    if (this.events.length >= this.config.maxEvents) {
      this.events.splice(0, this.events.length - this.config.maxEvents + 1);
    }
    this.events.push({ scope: validatedScope, observedAt: timestamp });
  }

  predictScopeChanges(atMs = Date.now()): ScopeHazardForecast[] {
    return this.forecastScopeChanges(atMs).forecasts.slice(0, this.config.topK);
  }

  forecastScopeChanges(atMs = Date.now()): ScopeHazardPrediction {
    const timestamp = snapshotNumber(atMs, 'atMs', { min: 0, max: 8640000000000000, integer: true });
    const clusters = this.clusters();
    const prior = clusters.filter((cluster) => cluster.endMs <= timestamp);
    const firstSeen = new Map<string, number>();
    const lastSeen = new Map<string, number>();
    const counts = new Map<string, number>();
    const clustersByScope = new Map<string, ScopeCluster[]>();
    for (const cluster of prior) {
      if (!firstSeen.has(cluster.scope)) firstSeen.set(cluster.scope, cluster.startMs);
      lastSeen.set(cluster.scope, cluster.endMs);
      counts.set(cluster.scope, (counts.get(cluster.scope) ?? 0) + 1);
      const scopeClusters = clustersByScope.get(cluster.scope) ?? [];
      scopeClusters.push(cluster);
      clustersByScope.set(cluster.scope, scopeClusters);
    }
    const globalExposureSeconds = prior.length === 0 ? 1 : Math.max((timestamp - prior[0].startMs) / 1000, 1);
    const globalRate = prior.length / globalExposureSeconds;
    const forecasts = [...firstSeen.keys()].map((scope) => {
      const exposureSeconds = Math.max((timestamp - firstSeen.get(scope)!) / 1000, 1);
      const priorChangeCount = counts.get(scope)!;
      const posteriorRate = (priorChangeCount + this.config.hazardPriorAlpha * globalRate)
        / (exposureSeconds + this.config.hazardPriorAlpha);
      let probability = 1 - Math.exp(-posteriorRate * this.config.forecastHorizonMs / 1000);
      if (this.config.periodicForecastEnabled) {
        const scopeClusters = clustersByScope.get(scope)!;
        const recent = scopeClusters.slice(-this.config.periodicMinIntervals - 1);
        const intervals = recent.slice(1).map((cluster, index) => cluster.startMs - recent[index].startMs);
        if (intervals.length >= this.config.periodicMinIntervals) {
          const sorted = [...intervals].sort((left, right) => left - right);
          const middle = Math.floor(sorted.length / 2);
          const periodMs = sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
          const nextDueMs = scopeClusters[scopeClusters.length - 1].startMs + periodMs;
          if (sorted[sorted.length - 1] - sorted[0] <= this.config.periodicToleranceMs
            && timestamp < nextDueMs && nextDueMs <= timestamp + this.config.forecastHorizonMs) {
            probability = Math.max(probability, 0.9);
          }
        }
      }
      return {
        scope,
        probability,
        posteriorRatePerSecond: posteriorRate,
        priorChangeCount,
        lastObservedAt: lastSeen.get(scope)!,
      };
    }).sort((left, right) => right.probability - left.probability
      || right.priorChangeCount - left.priorChangeCount
      || left.scope.localeCompare(right.scope));
    return {
      atMs: timestamp,
      horizonEndMs: timestamp + this.config.forecastHorizonMs,
      priorChangeCount: prior.length,
      knownScopeCount: forecasts.length,
      globalRatePerSecond: globalRate,
      forecasts,
    };
  }

  serialize(): ScopeHazardSnapshot {
    return {
      schemaVersion: SCOPE_HAZARD_SNAPSHOT_VERSION,
      config: { ...this.config },
      events: this.events.map((event) => ({ ...event })),
    };
  }

  deserialize(snapshot: unknown): void {
    const raw = cloneSnapshotJson(snapshot, 'scopeHazard', { maxBytes: 1048576, maxNodes: 25000, maxDepth: 8 });
    const root = snapshotObject(raw, 'scopeHazard', ['schemaVersion', 'config', 'events']);
    const legacy = root.schemaVersion === 'dsh.scope-hazard.v1';
    if (!legacy && root.schemaVersion !== SCOPE_HAZARD_SNAPSHOT_VERSION) invalidSnapshot('unsupported scope hazard snapshot version');
    const config = validateConfig(root.config, legacy);
    const records = snapshotArray(root.events, 'scopeHazard.events', config.maxEvents);
    const events: ScopeHazardEvent[] = [];
    let previous = -1;
    for (const [index, value] of records.entries()) {
      const label = `scopeHazard.events[${index}]`;
      const record = snapshotObject(value, label, ['scope', 'observedAt']);
      const observedAt = boundedInteger(record.observedAt, `${label}.observedAt`, 0, 8640000000000000);
      if (observedAt < previous) invalidSnapshot('scope hazard snapshot events must be chronological');
      events.push({
        scope: snapshotString(record.scope, `${label}.scope`, 256, { singleLine: true }),
        observedAt,
      });
      previous = observedAt;
    }
    this.config = config;
    this.events = events;
  }

  private clusters(): ScopeCluster[] {
    const clusters: ScopeCluster[] = [];
    const latestByScope = new Map<string, ScopeCluster>();
    for (const event of this.events) {
      const previous = latestByScope.get(event.scope);
      if (previous && event.observedAt - previous.endMs <= this.config.clusterGapMs) {
        previous.endMs = event.observedAt;
        previous.eventCount += 1;
      } else {
        const cluster = { scope: event.scope, startMs: event.observedAt, endMs: event.observedAt, eventCount: 1 };
        clusters.push(cluster);
        latestByScope.set(event.scope, cluster);
      }
    }
    return clusters;
  }
}
