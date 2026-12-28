import { Inject, Injectable, Optional } from '@nestjs/common';
import { AgentOrchestrationService } from '../../agent/agent-orchestration.service.js';
import { TRANSFER_ASSESSMENT_TOOLS } from '../../agent/agent-tool-sets.js';
import type { AgentEventHandler } from '../../agent/types/agent-event.type.js';
import type {
  AgentPromptCaching,
  AgentRunUsage,
} from '../../agent/types/agent-run.type.js';
import {
  TRANSFER_ANALYSIS_SYSTEM_PROMPT,
  transferAnalysisUserPrompt,
} from './prompts/transfer-analysis.prompt.js';
import { CompetitiveContextAssessmentService } from './competitive-context/competitive-context-assessment.service.js';
import { competitiveContextLeagueIds } from './competitive-context/competitive-context.scope.js';
import { LeagueStandingsEvidenceService } from './competitive-context/league-standings-evidence.service.js';
import { TransferFeasibilityService } from './feasibility/transfer-feasibility.service.js';
import { recruitmentEvidenceQuery } from './recruitment-evidence/recruitment-evidence.scope.js';
import { RecruitmentEvidenceService } from './recruitment-evidence/recruitment-evidence.service.js';
import { SuitabilityScoringService } from './scoring/suitability-scoring.service.js';
import { TRANSFER_ANALYSIS_DRAFT_SCHEMA } from './transfer-analysis-draft.schema.js';
import { decodeTransferAnalysisDraft } from './transfer-analysis-draft.validation.js';
import { assembleTransferAnalysis } from './transfer-analysis.assembly.js';
import type {
  TransferAnalysisRequest,
  TransferAnalysisResult,
} from './transfer-analysis.dto.js';
import {
  toolCallBudget,
  TRANSFER_ANALYSIS_EXECUTION_LIMITS,
  validateExecutionLimits,
  type TransferAnalysisExecutionLimits,
} from './transfer-analysis.limits.js';
import {
  parseTransferAnalysisResult,
  validateTransferAnalysisRequest,
} from './transfer-analysis.validation.js';

/**
 * Injection token: whether the agent's final answer is constrained to
 * TRANSFER_ANALYSIS_DRAFT_SCHEMA with Anthropic structured outputs. On unless
 * set to false; a switch in case the provider rejects the schema.
 */
export const TRANSFER_ANALYSIS_STRUCTURED_OUTPUT = Symbol(
  'TRANSFER_ANALYSIS_STRUCTURED_OUTPUT',
);

/**
 * Injection token: whether the agent's LLM calls use Anthropic automatic
 * prompt caching (TRANSFER_ANALYSIS_PROMPT_CACHE). On unless set to false.
 */
export const TRANSFER_ANALYSIS_PROMPT_CACHING = Symbol(
  'TRANSFER_ANALYSIS_PROMPT_CACHING',
);

/**
 * Each call of the agent loop resends the conversation so far, so it can read
 * what the previous call wrote to the cache. Five minutes covers the gap
 * between calls of one run.
 */
export const TRANSFER_ANALYSIS_PROMPT_CACHE: AgentPromptCaching = {
  type: 'automatic',
  ttl: '5m',
};

export interface TransferAnalysisRun {
  result: TransferAnalysisResult;
  usage: AgentRunUsage;
}

/**
 * The transfer analysis workflow. An agent gathers evidence and proposes
 * candidates; the application then verifies the proposal against what the
 * tools really returned, scores it and builds the report:
 *
 *   request -> agent run -> draft (structure checked) -> evidence verified
 *           -> league standings and recruitment evidence read
 *           -> candidates scored and ranked -> result (validated)
 *
 * The standings give each recommendation its competitive context; with the
 * recruitment evidence and the requested policy, they give its feasibility.
 * None of these is shown to the agent or affects scores or ranking.
 *
 * The draft is requested as structured output (see
 * transfer-analysis-draft.schema.ts), which makes a malformed draft unlikely
 * but is no guarantee: it is validated and verified the same either way.
 *
 * Too little football evidence gives a result with the outcome
 * `insufficient_evidence`. Everything else that prevents a trustworthy report
 * throws (see TransferAnalysisFailedError); nothing is retried or repaired.
 *
 * The run's private tool evidence is used here and goes no further.
 */
@Injectable()
export class TransferAnalysisService {
  constructor(
    @Inject(AgentOrchestrationService)
    private readonly agent: Pick<AgentOrchestrationService, 'run'>,
    @Inject(SuitabilityScoringService)
    private readonly scoring: Pick<SuitabilityScoringService, 'score'>,
    @Inject(LeagueStandingsEvidenceService)
    private readonly standings: Pick<LeagueStandingsEvidenceService, 'gather'>,
    @Inject(CompetitiveContextAssessmentService)
    private readonly competitiveContext: Pick<
      CompetitiveContextAssessmentService,
      'assess'
    >,
    @Inject(RecruitmentEvidenceService)
    private readonly recruitmentEvidence: Pick<
      RecruitmentEvidenceService,
      'gather'
    >,
    @Inject(TransferFeasibilityService)
    private readonly feasibility: Pick<TransferFeasibilityService, 'assess'>,
    @Inject(TRANSFER_ANALYSIS_EXECUTION_LIMITS)
    private readonly limits: TransferAnalysisExecutionLimits,
    @Optional()
    @Inject(TRANSFER_ANALYSIS_STRUCTURED_OUTPUT)
    private readonly structuredOutput: boolean = true,
    @Optional()
    @Inject(TRANSFER_ANALYSIS_PROMPT_CACHING)
    private readonly promptCaching: boolean = true,
  ) {
    validateExecutionLimits(limits);
  }

  /** The request is validated at runtime, before anything is started. */
  async analyse(
    request: TransferAnalysisRequest,
    onEvent?: AgentEventHandler,
  ): Promise<TransferAnalysisRun> {
    const criteria = validateTransferAnalysisRequest(request);
    const run = await this.agent.run(
      {
        systemPrompt: TRANSFER_ANALYSIS_SYSTEM_PROMPT,
        userPrompt: transferAnalysisUserPrompt(
          criteria,
          toolCallBudget(this.limits),
        ),
        allowedTools: TRANSFER_ASSESSMENT_TOOLS,
        ...this.limits,
        ...(this.structuredOutput !== false && {
          outputSchema: TRANSFER_ANALYSIS_DRAFT_SCHEMA,
        }),
        ...(this.promptCaching !== false && {
          promptCaching: TRANSFER_ANALYSIS_PROMPT_CACHE,
        }),
      },
      onEvent,
    );
    const draft = decodeTransferAnalysisDraft(run.response, criteria);
    // Read here so that the assembly stays free of I/O.
    const [standings, recruitmentEvidence] = await Promise.all([
      this.standings.gather(
        criteria.season,
        competitiveContextLeagueIds(criteria, draft, run),
      ),
      this.recruitmentEvidence.gather(
        recruitmentEvidenceQuery(criteria, draft, run),
      ),
    ]);
    const result = assembleTransferAnalysis({
      criteria,
      draft,
      run,
      scoring: this.scoring,
      standings,
      competitiveContext: this.competitiveContext,
      recruitmentEvidence,
      feasibility: this.feasibility,
    });

    return { result: parseTransferAnalysisResult(result), usage: run.usage };
  }
}
