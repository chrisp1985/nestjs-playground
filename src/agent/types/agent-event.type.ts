import type { AgentTokenUsage } from './agent-run.type.js';

/**
 * Phases of a workflow that is more than one agent run (the transfer
 * analysis). Such a workflow emits one `agent_started` per attempt, and
 * `agent_completed` only once its result is final.
 */
export type AgentWorkflowPhase =
    | 'club_analysis'
    | 'candidate_selection'
    | 'explanation';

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
        type: 'phase_started';
        phase: AgentWorkflowPhase;
    }
    | {
        type: 'phase_completed';
        phase: AgentWorkflowPhase;
        durationMs: number;
        /** What the phase did, in brief; user-facing. */
        detail: string;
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
         * attempt failed, normally after `agent_failed`. Runs recorded
         * before the transfer analysis had phases may have it after
         * `agent_completed`, when their output failed validation.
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