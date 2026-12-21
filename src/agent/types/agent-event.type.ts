import type { AgentTokenUsage } from './agent-run.type.js';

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
    | ({
        type: 'llm_call_completed';
        iteration: number;
        durationMs: number;
        stopReason: string | null;
    } & AgentTokenUsage)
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
    | {
        /**
         * Appended by the durable run worker, not the orchestration: the
         * attempt failed, either in the agent (after `agent_failed`) or in
         * the workflow's own validation of a completed agent run (after
         * `agent_completed`). `agent_completed` alone therefore does not
         * mean that the run succeeded.
         */
        type: 'attempt_failed';
        /** The delivery's receive count, from 1. */
        attempt: number;
        maxAttempts: number;
        /** True when the run was queued again for another attempt. */
        retryScheduled: boolean;
        /** User-facing; never the raw error of an unexpected failure. */
        error: string;
    }
);

export type AgentEventHandler = (
    event: AgentEvent,
) => void | Promise<void>;