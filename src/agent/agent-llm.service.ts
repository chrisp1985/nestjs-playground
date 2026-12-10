import type Anthropic from '@anthropic-ai/sdk';

export type AgentLlmRequest = {
    systemPrompt: string;
    messages: Anthropic.MessageParam[];
    tools: Anthropic.Tool[];
    maxOutputTokens: number;
};

export type AgentLlmResponse = Pick<
    Anthropic.Message,
    'content' | 'stop_reason' | 'usage'
>;

export abstract class AgentLlmService {
    abstract complete(
        request: AgentLlmRequest,
        signal?: AbortSignal,
    ): Promise<AgentLlmResponse>;
}