import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  AgentOrchestrationService,
  untilAborted,
} from '../../agent/agent-orchestration.service.js';
import { CLUB_ANALYSIS_TOOLS } from '../../agent/agent-tool-sets.js';
import type { AgentEventHandler } from '../../agent/types/agent-event.type.js';
import type {
  AgentPromptCaching,
  AgentRunUsage,
} from '../../agent/types/agent-run.type.js';
import { ObservedClubService } from '../clubs/observed-club.service.js';
import {
  TRANSFER_ANALYSIS_SYSTEM_PROMPT,
  transferAnalysisUserPrompt,
} from './prompts/transfer-analysis.prompt.js';
import { CompetitiveContextAssessmentService } from './competitive-context/competitive-context-assessment.service.js';
import { competitiveContextLeagueIds } from './competitive-context/competitive-context.scope.js';
import { LeagueStandingsEvidenceService } from './competitive-context/league-standings-evidence.service.js';
import { TransferFeasibilityService } from './feasibility/transfer-feasibility.service.js';
import { reportFacts } from './narrative/recommendation-facts.js';
import { RecommendationNarrativeService } from './narrative/recommendation-narrative.service.js';
import { ClubRecruitmentProfileSource } from './recruitment-preference/club-recruitment-profile.source.js';
import { recruitmentEvidenceQuery } from './recruitment-evidence/recruitment-evidence.scope.js';
import { RecruitmentEvidenceService } from './recruitment-evidence/recruitment-evidence.service.js';
import { SuitabilityScoringService } from './scoring/suitability-scoring.service.js';
import { RecruitmentPoolService } from './selection/recruitment-pool.service.js';
import {
  assessPlayers,
  budgetEnforcement,
  evaluatePool,
  rankPlayers,
} from './selection/recruitment-selection.js';
import { TRANSFER_ANALYSIS_DRAFT_SCHEMA } from './transfer-analysis-draft.schema.js';
import type { TransferAnalysisDraft } from './transfer-analysis-draft.dto.js';
import { decodeTransferAnalysisDraft } from './transfer-analysis-draft.validation.js';
import {
  assembleReport,
  explainReport,
  narrativeSubject,
  verifyAnalysis,
  type UnexplainedReport,
  type VerifiedAnalysis,
} from './transfer-analysis.assembly.js';
import { requireKnownExcludedClubs } from './transfer-analysis.catalogue.js';
import type {
  TransferAnalysisCriteria,
  TransferAnalysisRequest,
  TransferAnalysisResult,
} from './transfer-analysis.dto.js';
import { TransferAnalysisFailedError } from './transfer-analysis.errors.js';
import {
  collectClubEvidence,
  unexpectedFailures,
  type ClubEvidence,
} from './transfer-analysis.evidence.js';
import {
  clubAnalysisTimeoutMs,
  toolCallBudget,
  TRANSFER_ANALYSIS_EXECUTION_LIMITS,
  validateExecutionLimits,
  type TransferAnalysisExecutionLimits,
} from './transfer-analysis.limits.js';
import { TransferAnalysisProgress } from './transfer-analysis.progress.js';
import { describeTransferAnalysisFailure } from './transfer-analysis.run.js';
import {
  InvalidTransferAnalysisResultError,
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

/** Kept for storing the last events once the explanation run has ended. */
const FINISHING_TIME_MS = 3_000;

interface ClubAnalysis {
  draft: TransferAnalysisDraft;
  club: ClubEvidence;
  verified: VerifiedAnalysis;
}

/**
 * The transfer analysis workflow, in three phases within one deadline:
 *
 *   1. club_analysis        An agent analyses how the club plays and what it
 *                           needs. Every reference it cites is verified; a
 *                           verified need becomes a recruitment role.
 *   2. candidate_selection  The application alone retrieves a bounded pool for
 *                           each role, scores every player, gathers standings
 *                           and recruitment evidence for all of them, leaves
 *                           out the club's own players, applies the policy and the club's configured recruitment
 *                           profile, and ranks (see selection/).
 *   3. explanation          The final list is put into words, by an LLM that
 *                           sees nothing else and can change nothing, or else
 *                           by the application (see narrative/).
 *
 * The LLM therefore never decides who is considered, scored, excluded or
 * recommended, and is never shown the pool.
 *
 * Without a recommendation the result has the outcome
 * `insufficient_evidence`, and its shortfall says why. Whatever else prevents
 * a trustworthy report throws (see TransferAnalysisFailedError); nothing is
 * retried or repaired. Failing to explain a finished list is no such failure.
 */
@Injectable()
export class TransferAnalysisService {
  constructor(
    @Inject(AgentOrchestrationService)
    private readonly agent: Pick<AgentOrchestrationService, 'run'>,
    @Inject(ObservedClubService)
    private readonly clubs: Pick<ObservedClubService, 'unknownIds'>,
    @Inject(RecruitmentPoolService)
    private readonly pools: Pick<RecruitmentPoolService, 'gather'>,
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
    @Inject(ClubRecruitmentProfileSource)
    private readonly profiles: Pick<
      ClubRecruitmentProfileSource,
      'findProfile'
    >,
    @Inject(RecommendationNarrativeService)
    private readonly narrative: Pick<RecommendationNarrativeService, 'write'>,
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

  /**
   * The request is validated at runtime, including its excluded clubs against
   * the local catalogue, before anything is started.
   */
  async analyse(
    request: TransferAnalysisRequest,
    onEvent?: AgentEventHandler,
  ): Promise<TransferAnalysisRun> {
    const progress = new TransferAnalysisProgress(onEvent);
    const signal = AbortSignal.timeout(this.limits.timeoutMs);
    const criteria = validateTransferAnalysisRequest(request);

    await requireKnownExcludedClubs(criteria, this.clubs);

    try {
      const analysis = await this.analyseClub(criteria, progress);
      const { report, poolNames } = await this.select(
        criteria,
        analysis,
        progress,
        signal,
      );
      const result = await this.explain(report, poolNames, progress);

      return { result, usage: await progress.complete() };
    } catch (error: unknown) {
      await progress.fail(
        describeTransferAnalysisFailure(error) ?? 'Transfer analysis failed',
      );

      throw error;
    }
  }

  // --- Phase 1 ---------------------------------------------------------------

  private async analyseClub(
    criteria: TransferAnalysisCriteria,
    progress: TransferAnalysisProgress,
  ): Promise<ClubAnalysis> {
    const {
      maxIterations,
      maxToolCalls,
      maxOutputTokensPerCall,
      llmCallTimeoutMs,
    } = this.limits;
    const timeoutMs = clubAnalysisTimeoutMs(this.limits) - progress.elapsedMs();

    const run = await this.agent.run(
      {
        systemPrompt: TRANSFER_ANALYSIS_SYSTEM_PROMPT,
        userPrompt: transferAnalysisUserPrompt(
          criteria,
          toolCallBudget(this.limits),
        ),
        allowedTools: CLUB_ANALYSIS_TOOLS,
        maxIterations,
        maxToolCalls,
        maxOutputTokensPerCall,
        timeoutMs: Math.max(1, timeoutMs),
        llmCallTimeoutMs,
        ...(this.structuredOutput !== false && {
          outputSchema: TRANSFER_ANALYSIS_DRAFT_SCHEMA,
        }),
        ...(this.promptCaching !== false && {
          promptCaching: TRANSFER_ANALYSIS_PROMPT_CACHE,
        }),
      },
      progress.clubAnalysis,
    );
    const draft = decodeTransferAnalysisDraft(run.response, criteria);
    const club = collectClubEvidence(criteria, run);
    const verified = verifyAnalysis(draft, club);
    const failures = unexpectedFailures(run);

    // Finding no need is a football finding only if the tools worked.
    if (
      club.status === 'available' &&
      verified.squadNeeds.length === 0 &&
      failures.length > 0
    ) {
      throw new TransferAnalysisFailedError(
        'tool_failure',
        failures.map((item) => `${item.toolName} failed`),
      );
    }

    await progress.completePhase(
      'club_analysis',
      `Verified ${verified.squadNeeds.length} squad needs.`,
    );

    return { draft, club, verified };
  }

  // --- Phase 2 ---------------------------------------------------------------

  private async select(
    criteria: TransferAnalysisCriteria,
    { draft, club, verified }: ClubAnalysis,
    progress: TransferAnalysisProgress,
    signal: AbortSignal,
  ): Promise<{
    report: UnexplainedReport;
    poolNames: ReadonlyMap<string, string>;
  }> {
    await progress.startPhase('candidate_selection');

    // Unverified without club evidence, and then there are none.
    const needs = club.status === 'available' ? draft.squadNeeds : [];
    const beforeDeadline = async <T>(work: () => Promise<T>): Promise<T> => {
      try {
        return await untilAborted(work(), signal);
      } catch (error: unknown) {
        throw signal.aborted
          ? new TransferAnalysisFailedError('deadline_exceeded', [
              `the workflow exceeded ${this.limits.timeoutMs} ms`,
            ])
          : error;
      }
    };
    const pool = await beforeDeadline(() =>
      this.pools.gather(
        criteria,
        needs.map((need) => need.position),
        signal,
      ),
    );
    const evaluation =
      club.status === 'available'
        ? evaluatePool(pool, needs, club, this.scoring)
        : {
            scored: [],
            observedInOwnSquad: 0,
            unscorable: 0,
            scoredByRole: new Map(),
          };
    const candidates = evaluation.scored.map((item) => item.candidate);
    // One lookup each for everybody who may be ranked, before any ranking.
    const [standings, evidence, profile] = await beforeDeadline(() =>
      Promise.all([
        this.standings.gather(
          criteria.season,
          club.status === 'available'
            ? competitiveContextLeagueIds(criteria, club, candidates)
            : [],
        ),
        this.recruitmentEvidence.gather(
          recruitmentEvidenceQuery(criteria, candidates),
        ),
        // Rejects when it fails, unlike the others: see the source.
        this.profiles.findProfile(criteria.clubId),
      ]),
    );
    const assessed =
      club.status === 'available'
        ? assessPlayers(evaluation.scored, {
            criteria,
            club,
            standings,
            evidence,
            profile,
            competitiveContext: this.competitiveContext,
            feasibility: this.feasibility,
          })
        : [];
    const selection = rankPlayers(
      assessed,
      criteria.clubId,
      budgetEnforcement(criteria),
    );
    const report = assembleReport({
      criteria,
      reportedGaps: draft.missingEvidence,
      club,
      analysis: verified,
      pool,
      evaluation,
      selection,
    });

    await progress.completePhase(
      'candidate_selection',
      `Considered ${pool.candidates.length} players, scored ${evaluation.scored.length}, ranked ${selection.ranked.length} and recommended ${report.recommendations.length}.`,
    );

    return {
      report,
      poolNames: new Map(
        pool.candidates.map((item) => [item.playerId, item.name]),
      ),
    };
  }

  // --- Phase 3 ---------------------------------------------------------------

  private async explain(
    report: UnexplainedReport,
    poolNames: ReadonlyMap<string, string>,
    progress: TransferAnalysisProgress,
  ): Promise<TransferAnalysisResult> {
    await progress.startPhase('explanation');

    const outcome = await this.narrative.write(
      reportFacts(narrativeSubject(report)),
      poolNames,
      {
        timeoutMs:
          this.limits.timeoutMs - progress.elapsedMs() - FINISHING_TIME_MS,
        structuredOutput: this.structuredOutput !== false,
        onEvent: progress.explanation,
      },
    );

    // Failing to explain is tolerated; losing the run's lease is not.
    progress.throwIfUndelivered();

    let result: TransferAnalysisResult | null = null;

    if (outcome.status === 'written') {
      try {
        result = parseTransferAnalysisResult(
          explainReport(report, {
            source: 'llm',
            narrative: outcome.narrative,
          }),
        );
      } catch (error: unknown) {
        if (!(error instanceof InvalidTransferAnalysisResultError)) {
          throw error;
        }
        // If the report is at fault, the attempt below fails as well.
      }
    }

    result ??= parseTransferAnalysisResult(
      explainReport(report, {
        source: 'application',
        fallbackReason:
          outcome.status === 'fallback' ? outcome.reason : 'invalid',
      }),
    );

    await progress.completePhase(
      'explanation',
      result.recruitment?.narrative.source === 'llm'
        ? 'Explanations were written by the LLM and checked against the final list.'
        : 'Explanations were written by the application.',
    );

    return result;
  }
}
