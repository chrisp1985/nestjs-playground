import type Anthropic from '@anthropic-ai/sdk';
import type { AgentTokenUsage } from './types/agent-run.type.js';

/** The usage fields read from a provider response. */
export type ProviderTokenUsage = Pick<
    Anthropic.Usage,
    'input_tokens' | 'output_tokens'
> &
    Partial<
        Pick<
            Anthropic.Usage,
            'cache_creation_input_tokens' | 'cache_read_input_tokens'
        >
    >;

/**
 * The token usage of one LLM call. Anthropic's `input_tokens` excludes cached
 * input: it is only what follows the last cache breakpoint. The cache counts
 * are null or absent when caching is not used, and count as 0.
 */
export function llmCallTokenUsage(
    usage: ProviderTokenUsage,
): AgentTokenUsage {
    const uncachedInputTokens = usage.input_tokens;
    const cacheCreationInputTokens =
        usage.cache_creation_input_tokens ?? 0;
    const cacheReadInputTokens = usage.cache_read_input_tokens ?? 0;

    return {
        inputTokens:
            uncachedInputTokens +
            cacheCreationInputTokens +
            cacheReadInputTokens,
        uncachedInputTokens,
        cacheCreationInputTokens,
        cacheReadInputTokens,
        outputTokens: usage.output_tokens,
    };
}

export function emptyTokenUsage(): AgentTokenUsage {
    return {
        inputTokens: 0,
        uncachedInputTokens: 0,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
        outputTokens: 0,
    };
}

/** Adds one call's usage to a running total, in place. */
export function addTokenUsage(
    total: AgentTokenUsage,
    call: AgentTokenUsage,
): void {
    total.inputTokens += call.inputTokens;
    total.uncachedInputTokens += call.uncachedInputTokens;
    total.cacheCreationInputTokens += call.cacheCreationInputTokens;
    total.cacheReadInputTokens += call.cacheReadInputTokens;
    total.outputTokens += call.outputTokens;
}
