import type Anthropic from '@anthropic-ai/sdk';
import {
    AgentLlmService,
    type AgentLlmRequest,
    type AgentLlmResponse,
} from './agent-llm.service.js';

export class AnthropicAgentLlmService extends AgentLlmService {
    constructor(
        private readonly client: Anthropic,
        private readonly model: string,
    ) {
        super();
    }

    async complete(
        request: AgentLlmRequest,
        signal?: AbortSignal,
    ): Promise<AgentLlmResponse> {
        const response = await this.client.messages.create(
            {
                model: this.model,
                max_tokens: request.maxOutputTokens,
                system: request.systemPrompt,
                messages: request.messages,
                // Without tools both are left out: a tool choice only makes
                // sense alongside tools.
                ...(request.tools.length > 0 && {
                    tools: request.tools,
                    tool_choice: {
                        type: 'auto' as const,
                        disable_parallel_tool_use: true,
                    },
                }),
                // Automatic caching: a top-level marker the API applies to
                // the last cacheable block. Absent unless the run asks.
                ...(request.promptCaching !== undefined && {
                    cache_control: {
                        type: 'ephemeral',
                        ttl: request.promptCaching.ttl,
                    },
                }),
                // Structured output: constrains the final text answer, not
                // tool calls. Absent unless the run asks for it.
                ...(request.outputSchema !== undefined && {
                    output_config: {
                        format: {
                            type: 'json_schema',
                            schema: { ...request.outputSchema },
                        },
                    },
                }),
            },
            {
                signal,
                ...(request.timeoutMs !== undefined && {
                    timeout: request.timeoutMs,
                }),
            },
        );

        return {
            content: response.content,
            stop_reason: response.stop_reason,
            usage: response.usage,
        };
    }
}