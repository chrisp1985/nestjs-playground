import {
  addTokenUsage,
  emptyTokenUsage,
} from '../../agent/agent-token-usage.js';
import type {
  AgentEvent,
  AgentEventHandler,
  AgentWorkflowPhase,
} from '../../agent/types/agent-event.type.js';
import type { AgentRunUsage } from '../../agent/types/agent-run.type.js';

/** The part of an event that is not its timestamp. */
type EventBody = AgentEvent extends infer E
  ? E extends AgentEvent
    ? Omit<E, 'timestamp'>
    : never
  : never;

/**
 * The event stream and usage of one transfer analysis, which is up to two
 * agent runs with application work between them. To a reader it stays one
 * execution:
 *
 * - `agent_started` once, from the club analysis;
 * - `agent_completed` once, only when the result is final, with the duration
 *   of the whole workflow. The agent runs' own are withheld;
 * - `agent_failed` once, for whatever ended the workflow. A failed explanation
 *   run ends nothing, so its event is withheld;
 * - LLM calls numbered through, since a reader may key them by iteration.
 */
export class TransferAnalysisProgress {
  private readonly startedAt = performance.now();
  private readonly phaseStartedAt = new Map<AgentWorkflowPhase, number>();
  private readonly usage: AgentRunUsage = {
    llmCalls: 0,
    toolCalls: 0,
    ...emptyTokenUsage(),
    durationMs: 0,
  };
  private lastIteration = 0;
  private failureReported = false;
  private deliveryFailure: { error: unknown } | null = null;

  constructor(private readonly onEvent?: AgentEventHandler) {}

  /** For the club analysis run, which may fail the workflow. */
  readonly clubAnalysis: AgentEventHandler = async (event) => {
    this.count(event);

    if (event.type === 'agent_completed') {
      return;
    }

    if (event.type === 'agent_failed') {
      this.failureReported = true;
    }

    await this.deliver(event);

    // After agent_started, which begins an attempt for a reader.
    if (event.type === 'agent_started') {
      await this.startPhase('club_analysis');
    }
  };

  /** For the explanation run, which cannot. */
  readonly explanation: AgentEventHandler = async (event) => {
    const offset = this.explanationOffset;

    this.count(event);

    if (
      event.type === 'agent_started' ||
      event.type === 'agent_completed' ||
      event.type === 'agent_failed'
    ) {
      return;
    }

    await this.deliver(
      'iteration' in event
        ? { ...event, iteration: event.iteration + offset }
        : event,
    );
  };

  private explanationOffset = 0;

  async startPhase(phase: AgentWorkflowPhase): Promise<void> {
    this.phaseStartedAt.set(phase, performance.now());

    if (phase === 'explanation') {
      this.explanationOffset = this.lastIteration;
    }

    await this.emit({ type: 'phase_started', phase });
  }

  async completePhase(
    phase: AgentWorkflowPhase,
    detail: string,
  ): Promise<void> {
    await this.emit({
      type: 'phase_completed',
      phase,
      durationMs: Math.round(
        performance.now() -
          (this.phaseStartedAt.get(phase) ?? performance.now()),
      ),
      detail,
    });
  }

  /** The usage of every phase, failed calls included. */
  async complete(): Promise<AgentRunUsage> {
    const usage = { ...this.usage, durationMs: this.elapsedMs() };

    await this.emit({ type: 'agent_completed', durationMs: usage.durationMs });

    return usage;
  }

  /** Reports the failure unless it was, or events cannot be delivered. */
  async fail(error: string): Promise<void> {
    if (!this.failureReported && !this.deliveryFailure) {
      this.failureReported = true;
      await this.emit({ type: 'agent_failed', error });
    }
  }

  elapsedMs(): number {
    return Math.round(performance.now() - this.startedAt);
  }

  /**
   * An event that could not be stored means that the run's lease was lost.
   * That must end the workflow even in a phase that tolerates failure.
   */
  throwIfUndelivered(): void {
    if (this.deliveryFailure) {
      throw this.deliveryFailure.error;
    }
  }

  private async emit(event: EventBody): Promise<void> {
    await this.deliver({
      ...event,
      timestamp: new Date().toISOString(),
    } as AgentEvent);
  }

  private async deliver(event: AgentEvent): Promise<void> {
    try {
      await this.onEvent?.(event);
    } catch (error: unknown) {
      this.deliveryFailure ??= { error };
      throw error;
    }
  }

  private count(event: AgentEvent): void {
    switch (event.type) {
      case 'llm_call_started':
        this.usage.llmCalls++;
        this.lastIteration = Math.max(this.lastIteration, event.iteration);
        break;
      case 'llm_call_completed':
        addTokenUsage(this.usage, event);
        break;
      case 'tool_started':
        this.usage.toolCalls++;
        break;
    }
  }
}
