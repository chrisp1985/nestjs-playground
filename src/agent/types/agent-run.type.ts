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
};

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
};

export type AgentToolExecution = {
    toolCallId: string;
    toolName: string;
    input: unknown;
    result: unknown;
};