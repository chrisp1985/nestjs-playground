import type Anthropic from '@anthropic-ai/sdk';
import type {
    AgentOutputSchema,
    AgentPromptCaching,
} from './types/agent-run.type.js';

export type AgentLlmRequest = {
    systemPrompt: string;
    messages: Anthropic.MessageParam[];
    tools: Anthropic.Tool[];
    maxOutputTokens: number;
    /** Overrides the client's default timeout for this call. */
    timeoutMs?: number;
    /** Constrains the final text answer; see AgentRunOptions.outputSchema. */
    outputSchema?: AgentOutputSchema;
    /** See AgentRunOptions.promptCaching; omit for no caching. */
    promptCaching?: AgentPromptCaching;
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