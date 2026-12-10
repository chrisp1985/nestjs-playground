export type AgentEvent = {
    timestamp: string;
} & (
    | {
        type: 'agent_started';
    }
    | {
        type: 'llm_call_started';
        iteration: number;
    }
    | {
        type: 'llm_call_completed';
        iteration: number;
        durationMs: number;
        stopReason: string | null;
        inputTokens: number;
        outputTokens: number;
    }
    | {
        type: 'tool_requested';
        toolCallId: string;
        toolName: string;
        input: unknown;
    }
    | {
        type: 'tool_started';
        toolCallId: string;
        toolName: string;
    }
    | {
        type: 'tool_completed';
        toolCallId: string;
        toolName: string;
        durationMs: number;
    }
    | {
        type: 'tool_failed';
        toolCallId: string;
        toolName: string;
        durationMs: number;
        error: string;
    }
    | {
        type: 'agent_completed';
        durationMs: number;
    }
    | {
        type: 'agent_failed';
        error: string;
    }
);

export type AgentEventHandler = (
    event: AgentEvent,
) => void | Promise<void>;