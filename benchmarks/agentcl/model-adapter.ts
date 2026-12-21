import type { ModelAdapter } from '../../src/benchmark/benchmark-engine.js';
import { BenchmarkBudgetExceededError } from '../../dist/index.mjs';
import type { BenchmarkResourceBudget } from '../../src/benchmark/benchmark-engine.js';
import type { ChatMessage, ChatOptions, LLMResponse } from '../../src/llm-client.js';

export interface AgentCLModelHost {
  chat(modelId: string, messages: ChatMessage[], options?: ChatOptions): Promise<LLMResponse & { outputTokens?: number }>;
}

export interface AgentCLModelResources {
  readonly budget: BenchmarkResourceBudget;
}

export const AGENTCL_MODEL_ADAPTER_ID = 'agentcl-host-llm';
export const AGENTCL_MODEL_ADAPTER_VERSION = '1.0.0';

export function createAgentCLModelAdapter(host: AgentCLModelHost, resources?: AgentCLModelResources): ModelAdapter {
  return Object.freeze({
    id: AGENTCL_MODEL_ADAPTER_ID,
    version: AGENTCL_MODEL_ADAPTER_VERSION,
    async call(
      modelId: string,
      messages: ChatMessage[],
      options: ChatOptions = {},
      signal?: AbortSignal,
    ): Promise<LLMResponse> {
      signal?.throwIfAborted();
      if (!modelId) throw new TypeError('modelId is required');
      if (!resources) return host.chat(modelId, messages, { ...options, signal });

      const remaining = resources.budget.snapshot().remaining;
      const outputTokens = Math.min(options.maxTokens ?? remaining.outputTokens, remaining.outputTokens);
      const reservation = resources.budget.reserve({
        steps: 1,
        outputTokens,
        costUsd: remaining.costUsd,
        wallMs: remaining.wallMs,
      });
      const startedAt = performance.now();
      let response: Awaited<ReturnType<AgentCLModelHost['chat']>>;
      try {
        response = await host.chat(modelId, messages, {
          ...options,
          maxTokens: outputTokens,
          timeout: Math.min(options.timeout ?? remaining.wallMs, remaining.wallMs),
          signal,
        });
      } catch (error) {
        const elapsedMs = performance.now() - startedAt;
        const wallExceeded = elapsedMs > remaining.wallMs;
        try {
          resources.budget.commit(reservation, {
            steps: 1,
            wallMs: Math.min(Math.floor(elapsedMs), reservation.resources.wallMs),
          });
        } catch (commitError) {
          resources.budget.release(reservation);
          throw commitError;
        }
        if (wallExceeded) throw new BenchmarkBudgetExceededError('wallMs', elapsedMs, remaining.wallMs);
        throw error;
      }

      const actualOutputTokens = response.outputTokens;
      const actualWallMs = performance.now() - startedAt;
      let failure: Error | undefined;
      if (signal?.aborted) {
        failure = signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError');
      } else if (actualWallMs > reservation.resources.wallMs) {
        failure = new BenchmarkBudgetExceededError('wallMs', actualWallMs, reservation.resources.wallMs);
      } else if (!Number.isFinite(actualOutputTokens) || actualOutputTokens < 0) {
        failure = new TypeError('outputTokens is required for resource-governed model calls');
      } else if (actualOutputTokens > reservation.resources.outputTokens) {
        failure = new RangeError('usage.outputTokens exceeds reservation');
      } else if (!Number.isFinite(response.cost) || response.cost < 0) {
        failure = new TypeError('cost must be a finite non-negative number');
      } else if (response.cost > reservation.resources.costUsd) {
        failure = new RangeError('usage.costUsd exceeds reservation');
      }

      if (failure) {
        try {
          resources.budget.commit(reservation, {
            steps: 1,
            outputTokens: Number.isFinite(actualOutputTokens) && actualOutputTokens >= 0
              ? Math.min(actualOutputTokens, reservation.resources.outputTokens)
              : 0,
            costUsd: Number.isFinite(response.cost) && response.cost >= 0
              ? Math.min(response.cost, reservation.resources.costUsd)
              : 0,
            wallMs: Math.min(Math.floor(actualWallMs), reservation.resources.wallMs),
          });
        } catch (commitError) {
          resources.budget.release(reservation);
          throw commitError;
        }
        throw failure;
      }

      resources.budget.commit(reservation, {
        steps: 1,
        outputTokens: actualOutputTokens!,
        costUsd: response.cost,
        wallMs: Math.floor(actualWallMs),
      });
      return response;
    },
  });
}
