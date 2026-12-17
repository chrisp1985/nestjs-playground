import type Anthropic from '@anthropic-ai/sdk';
import type { PrivateToolEvidence } from './private-tool-evidence.js';

export interface AgentToolOutput<Result = unknown, Evidence = unknown> {
    /** The LLM-facing result: the only part that is sent to the LLM. */
    result: Result;
    /** Application-side only; absent for tools that retain none. */
    evidence?: PrivateToolEvidence<Evidence>;
}

export interface AgentTool {
    readonly definition: Anthropic.Tool;

    /** The LLM-facing result. */
    execute(input: unknown): Promise<unknown>;

    /**
     * Optional: the same result as `execute`, with private evidence. When
     * present it is called INSTEAD of `execute`, so the tool's work is done
     * once. Evidence is returned, never kept on the (singleton) tool.
     */
    executeWithEvidence?(input: unknown): Promise<AgentToolOutput>;
}
