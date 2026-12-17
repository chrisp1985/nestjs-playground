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
                tools: request.tools,
                tool_choice: {
                    type: 'auto',
                    disable_parallel_tool_use: true,
                },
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