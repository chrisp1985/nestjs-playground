import type Anthropic from '@anthropic-ai/sdk';

export type AgentLlmRequest = {
    systemPrompt: string;
    messages: Anthropic.MessageParam[];
    tools: Anthropic.Tool[];
    maxOutputTokens: number;
    /** Overrides the client's default timeout for this call. */
    timeoutMs?: number;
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