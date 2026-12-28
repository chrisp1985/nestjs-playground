import { AGENT_RUN_PROCESSING_LEASE_MS } from '../../agent/runs/agent-run.lease.js';
import type { AgentRunOptions } from '../../agent/types/agent-run.type.js';

/** Injection token of the execution limits; override it to configure them. */
export const TRANSFER_ANALYSIS_EXECUTION_LIMITS = Symbol(
  'TRANSFER_ANALYSIS_EXECUTION_LIMITS',
);

/**
 * Limits of the club analysis run, except that `timeoutMs` is the deadline of
 * the whole workflow, of which `reservedMs` is kept for what follows the run.
 */
export type TransferAnalysisExecutionLimits = Required<
  Pick<
    AgentRunOptions,
    | 'maxIterations'
    | 'maxToolCalls'
    | 'maxOutputTokensPerCall'
    | 'timeoutMs'
    | 'llmCallTimeoutMs'
  >
> & { reservedMs: number };

/*
 * - maxIterations, maxToolCalls: the Anthropic adapter disables parallel tool
 *   use, so every tool call takes an iteration and the last iteration must be
 *   the answer. At most maxIterations - 1 tool calls can ever run, so a larger
 *   maxToolCalls would be no limit at all. 15 allow the two club tools and
 *   the statistics of a full starting line-up.
 * - maxOutputTokensPerCall: covers the model's thinking (on by default in
 *   current Claude models) as well as the draft. Truncation fails the run.
 *   Only tokens used are billed; the timeouts bound the rest.
 * - llmCallTimeoutMs: the shared client's default is 20 seconds, which a
 *   non-streamed draft of several thousand tokens exceeds.
 * - reservedMs: time left for retrieving and ranking the pool and for the
 *   explanations. The searches of every role take some 20 seconds at worst on
 *   the present data; the explanations use what remains.
 * - timeoutMs: the whole workflow, including any call in flight. At least
 *   TRANSFER_ANALYSIS_LEASE_MARGIN_MS below the processing lease of
 *   agent runs, so that a durable execution can still record the outcome.
 */
export const DEFAULT_TRANSFER_ANALYSIS_EXECUTION_LIMITS: TransferAnalysisExecutionLimits =
  {
    maxIterations: 16,
    maxToolCalls: 15,
    maxOutputTokensPerCall: 16_000,
    timeoutMs: 210_000,
    reservedMs: 60_000,
    llmCallTimeoutMs: 120_000,
  };

/**
 * Time a durable execution keeps for itself within its lease: claiming the
 * run before the agent starts, and assembling and storing the result after.
 */
export const TRANSFER_ANALYSIS_LEASE_MARGIN_MS = 30_000;

/** Tool calls the agent can really make: see maxIterations above. */
export function toolCallBudget(
  limits: Pick<
    TransferAnalysisExecutionLimits,
    'maxIterations' | 'maxToolCalls'
  >,
): number {
  return Math.min(limits.maxToolCalls, limits.maxIterations - 1);
}

/** The deadline of the club analysis run. */
export function clubAnalysisTimeoutMs(
  limits: Pick<TransferAnalysisExecutionLimits, 'timeoutMs' | 'reservedMs'>,
): number {
  return limits.timeoutMs - limits.reservedMs;
}

/**
 * Fails at start-up unless every limit is a positive integer and the run
 * fits in an agent run's processing lease.
 */
export function validateExecutionLimits(
  limits: TransferAnalysisExecutionLimits,
): void {
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new Error(
        `Transfer analysis limit ${name} must be a positive integer`,
      );
    }
  }

  const maxTimeoutMs =
    AGENT_RUN_PROCESSING_LEASE_MS - TRANSFER_ANALYSIS_LEASE_MARGIN_MS;

  if (limits.timeoutMs > maxTimeoutMs) {
    throw new Error(
      `Transfer analysis limit timeoutMs must be at most ${maxTimeoutMs}, to fit the agent run processing lease`,
    );
  }

  if (limits.reservedMs >= limits.timeoutMs) {
    throw new Error(
      'Transfer analysis limit reservedMs must be less than timeoutMs',
    );
  }

  if (limits.llmCallTimeoutMs > clubAnalysisTimeoutMs(limits)) {
    throw new Error(
      'Transfer analysis limit llmCallTimeoutMs must not exceed timeoutMs less reservedMs',
    );
  }
}
