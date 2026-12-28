import { Inject, Injectable, Logger } from '@nestjs/common';
import { AgentOrchestrationService } from '../../../agent/agent-orchestration.service.js';
import type { AgentEventHandler } from '../../../agent/types/agent-event.type.js';
import type { NarrativeFallbackReason } from '../selection/recruitment-selection.dto.js';
import type { ReportFacts } from './recommendation-facts.js';
import {
  RECOMMENDATION_NARRATIVE_SYSTEM_PROMPT,
  recommendationNarrativeUserPrompt,
} from './recommendation-narrative.prompt.js';
import { RECOMMENDATION_NARRATIVE_SCHEMA } from './recommendation-narrative.schema.js';
import {
  decodeNarrative,
  type Narrative,
} from './recommendation-narrative.validation.js';

/** Injection token: whether an LLM explains the final list. */
export const TRANSFER_ANALYSIS_NARRATIVE = Symbol(
  'TRANSFER_ANALYSIS_NARRATIVE',
);

/** Below this there is no point in starting the call. */
export const MIN_NARRATIVE_TIME_MS = 15_000;

/** Enough for ten players, thinking included. */
const MAX_NARRATIVE_OUTPUT_TOKENS = 12_000;

export type NarrativeOutcome =
  | { status: 'written'; narrative: Narrative }
  | { status: 'fallback'; reason: NarrativeFallbackReason };

/**
 * The optional last phase: one LLM call without tools that puts the final,
 * already decided list into prose. It never rejects. Whatever goes wrong, the
 * finished recommendations stand and the application explains them itself.
 */
@Injectable()
export class RecommendationNarrativeService {
  private readonly logger = new Logger(RecommendationNarrativeService.name);

  constructor(
    @Inject(AgentOrchestrationService)
    private readonly agent: Pick<AgentOrchestrationService, 'run'>,
    @Inject(TRANSFER_ANALYSIS_NARRATIVE)
    private readonly enabled: boolean,
  ) {}

  async write(
    facts: ReportFacts,
    poolNames: ReadonlyMap<string, string>,
    {
      timeoutMs,
      structuredOutput,
      onEvent,
    }: {
      timeoutMs: number;
      structuredOutput: boolean;
      onEvent: AgentEventHandler;
    },
  ): Promise<NarrativeOutcome> {
    if (!this.enabled) {
      return { status: 'fallback', reason: 'disabled' };
    }

    if (facts.players.length === 0) {
      return { status: 'fallback', reason: 'nothing_recommended' };
    }

    if (timeoutMs < MIN_NARRATIVE_TIME_MS) {
      return { status: 'fallback', reason: 'no_time_left' };
    }

    let response: string;

    try {
      ({ response } = await this.agent.run(
        {
          systemPrompt: RECOMMENDATION_NARRATIVE_SYSTEM_PROMPT,
          userPrompt: recommendationNarrativeUserPrompt(facts),
          allowedTools: [],
          maxIterations: 1,
          maxToolCalls: 1,
          maxOutputTokensPerCall: MAX_NARRATIVE_OUTPUT_TOKENS,
          timeoutMs,
          llmCallTimeoutMs: timeoutMs,
          ...(structuredOutput && {
            outputSchema: RECOMMENDATION_NARRATIVE_SCHEMA,
          }),
        },
        onEvent,
      ));
    } catch (error: unknown) {
      this.logger.warn(
        `The explanation phase failed: ${error instanceof Error ? error.message : String(error)}`,
      );

      return { status: 'fallback', reason: 'unavailable' };
    }

    try {
      return {
        status: 'written',
        narrative: decodeNarrative(response, facts, poolNames),
      };
    } catch (error: unknown) {
      this.logger.warn(error instanceof Error ? error.message : String(error));

      return { status: 'fallback', reason: 'invalid' };
    }
  }
}
