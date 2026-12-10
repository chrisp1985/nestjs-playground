export type AgentRunOptions = {
    systemPrompt: string;
    userPrompt: string;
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