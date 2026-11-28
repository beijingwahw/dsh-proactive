import type { ModelAdapter } from '../../src/benchmark/benchmark-engine.js';
import type { ChatMessage, ChatOptions, LLMResponse } from '../../src/llm-client.js';

export interface AgentCLModelHost {
  chat(modelId: string, messages: ChatMessage[], options?: ChatOptions): Promise<LLMResponse>;
}

export const AGENTCL_MODEL_ADAPTER_ID = 'agentcl-host-llm';
export const AGENTCL_MODEL_ADAPTER_VERSION = '1.0.0';

export function createAgentCLModelAdapter(host: AgentCLModelHost): ModelAdapter {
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
      return host.chat(modelId, messages, { ...options, signal });
    },
  });
}
