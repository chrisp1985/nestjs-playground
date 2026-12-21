import type { AgentToolErrorCode } from './agent-tool-error.js';
import type { PrivateToolEvidence } from './private-tool-evidence.js';

export type AgentRunOptions = {
    systemPrompt: string;
    userPrompt: string;
    /**
     * The registered tools this run may use. Only these are presented to
     * the LLM and only these can be dispatched; required so that no
     * workflow is given every registered tool by default.
     */
    allowedTools: readonly string[];
    maxIterations: number;
    maxOutputTokensPerCall: number;
    maxToolCalls: number;
    timeoutMs: number;
    /**
     * Timeout of a single LLM call; omit for the LLM client's default. A
     * workflow with a long final answer needs more than the default.
     */
    llmCallTimeoutMs?: number;
    /**
     * JSON Schema the final answer must follow, sent as a structured output
     * format; omit for free text. It shapes only the final text answer, not
     * tool calls, and must use only the JSON Schema features the provider
     * supports. The answer still needs the workflow's own validation: a
     * truncated or refused response is not schema-checked.
     */
    outputSchema?: AgentOutputSchema;
};

/** A JSON Schema object, as the provider accepts it. */
export type AgentOutputSchema = Readonly<Record<string, unknown>>;

export type AgentRunUsage = {
    llmCalls: number;
    toolCalls: number;
    inputTokens: number;
    outputTokens: number;
    durationMs: number;
};

export type AgentRunResult = {
    response: string;
    usage: AgentRunUsage;
    successfulTools: AgentToolExecution[];
    /** Failed tool calls, including those the LLM then recovered from. */
    failedTools?: AgentToolFailure[];
};

export type AgentToolFailure = {
    toolCallId: string;
    toolName: string;
    input: unknown;
    /**
     * Why a tool refused the call, or `internal` for an unexpected failure
     * (e.g. the database), whose details are not exposed.
     */
    code: AgentToolErrorCode | 'internal';
};

export type AgentToolExecution = {
    toolCallId: string;
    toolName: string;
    /** The tool arguments exactly as the LLM supplied them. */
    input: unknown;
    /** The LLM-facing result, as sent to the LLM. */
    result: unknown;
    /**
     * Application-side evidence behind the result, for tools that retain
     * it. Belongs to this run only and must not be exposed.
     */
    evidence?: PrivateToolEvidence;
};