import type { Insight } from '../goal-engine.js';
import type { ScopeHazardConfig } from '../scope-hazard.js';
import type { Signal } from '../sentinel.js';
import type { WorldModel } from '../world-model.js';

export interface ScopeHazardPolicyConfig {
  model?: Partial<ScopeHazardConfig>;
  minProbability: number;
  minPriorChanges: number;
  maxScopeAgeMs: number;
  cooldownMs: number;
  maxInsightsPerTick: number;
}

const DEFAULT_POLICY_CONFIG: ScopeHazardPolicyConfig = {
  model: undefined,
  minProbability: 0.5,
  minPriorChanges: 1,
  maxScopeAgeMs: 3_600_000,
  cooldownMs: 300_000,
  maxInsightsPerTick: 3,
};

function finiteNumber(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new TypeError(`${field} must be a finite number in [${min}, ${max}]`);
  }
  return value;
}

function integer(value: unknown, field: string, min: number, max: number): number {
  const resolved = finiteNumber(value, field, min, max);
  if (!Number.isInteger(resolved)) throw new TypeError(`${field} must be an integer`);
  return resolved;
}

export function resolveScopeHazardPolicyConfig(
  value: Partial<ScopeHazardPolicyConfig> = {},
): ScopeHazardPolicyConfig {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('scopeHazard must be an object');
  }
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(DEFAULT_POLICY_CONFIG, key)) throw new TypeError(`Unknown scopeHazard field: ${key}`);
  }
  if (value.model !== undefined && (value.model === null || typeof value.model !== 'object' || Array.isArray(value.model))) {
    throw new TypeError('scopeHazard.model must be an object');
  }
  return {
    model: value.model === undefined ? undefined : { ...value.model },
    minProbability: finiteNumber(value.minProbability ?? DEFAULT_POLICY_CONFIG.minProbability, 'scopeHazard.minProbability', 0, 1),
    minPriorChanges: integer(value.minPriorChanges ?? DEFAULT_POLICY_CONFIG.minPriorChanges, 'scopeHazard.minPriorChanges', 1, 1_000_000),
    maxScopeAgeMs: integer(value.maxScopeAgeMs ?? DEFAULT_POLICY_CONFIG.maxScopeAgeMs, 'scopeHazard.maxScopeAgeMs', 1, 604_800_000),
    cooldownMs: integer(value.cooldownMs ?? DEFAULT_POLICY_CONFIG.cooldownMs, 'scopeHazard.cooldownMs', 0, 86_400_000),
    maxInsightsPerTick: integer(value.maxInsightsPerTick ?? DEFAULT_POLICY_CONFIG.maxInsightsPerTick, 'scopeHazard.maxInsightsPerTick', 1, 100),
  };
}

export function filesystemExtension(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096 || /[\u0000-\u001f\u007f]/.test(value)) return null;
  const basename = value.replace(/\\/g, '/').split('/').pop() ?? '';
  if (basename.lastIndexOf('.') <= 0) return null;
  const match = /\.([A-Za-z0-9][A-Za-z0-9_-]{0,31})$/.exec(basename);
  if (!match || /^(?:\d{10,}|tmp|swp)$/i.test(match[1])) return null;
  return `.${match[1].toLowerCase()}`;
}

export function ingestScopeHazardSignal(
  policy: ScopeHazardPolicy | null,
  signal: Signal,
  reportError: (error: unknown) => void,
): void {
  if (policy === null) return;
  try {
    policy.ingest(signal);
  } catch (error) {
    reportError(error);
  }
}

export class ScopeHazardPolicy {
  readonly config: ScopeHazardPolicyConfig;
  private readonly worldModel: WorldModel;
  private readonly clock: () => number;
  private readonly lastNotifiedAt = new Map<string, number>();

  constructor(worldModel: WorldModel, config: Partial<ScopeHazardPolicyConfig> = {}, clock = Date.now) {
    this.worldModel = worldModel;
    this.config = resolveScopeHazardPolicyConfig(config);
    this.clock = clock;
  }

  attach(): void {
    this.worldModel.attachScopeHazard(this.config.model);
  }

  reattach(): void {
    if (this.worldModel.forecastScopeChanges(0) === null) this.attach();
  }

  ingest(signal: Signal): number {
    if (!signal.source.startsWith('fs:')) return 0;
    const files = signal.payload?.files;
    if (!Array.isArray(files)) return 0;
    let observed = 0;
    for (const file of files.slice(0, 256)) {
      const scope = filesystemExtension(file);
      if (scope === null) continue;
      this.worldModel.observeScopeEvent(scope, signal.receivedAt);
      observed += 1;
    }
    return observed;
  }

  advise(): Insight[] {
    const prediction = this.worldModel.forecastScopeChanges(this.clock());
    if (prediction === null) return [];
    const now = prediction.atMs;
    const insights: Insight[] = [];
    for (const forecast of prediction.forecasts) {
      if (insights.length >= this.config.maxInsightsPerTick) break;
      if (forecast.probability < this.config.minProbability || forecast.priorChangeCount < this.config.minPriorChanges) continue;
      if (now - forecast.lastObservedAt > this.config.maxScopeAgeMs) continue;
      const lastNotifiedAt = this.lastNotifiedAt.get(forecast.scope);
      if (lastNotifiedAt !== undefined && now - lastNotifiedAt < this.config.cooldownMs) continue;
      this.lastNotifiedAt.set(forecast.scope, now);
      insights.push({
        source: 'meta-cognition',
        category: 'scope-change-forecast',
        taskType: forecast.scope,
        severity: Math.min(0.95, Math.max(0.5, forecast.probability)),
        message: `预计未来窗口内「${forecast.scope}」范围再次变化（概率 ${forecast.probability.toFixed(3)}，历史变化 ${forecast.priorChangeCount} 次）`,
        suggestion: `检查「${forecast.scope}」相关文件的近期变更与验证状态，并在执行前确认影响范围`,
      });
    }
    return insights;
  }
}
