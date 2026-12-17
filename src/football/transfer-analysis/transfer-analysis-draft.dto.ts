import type {
  AnalysisEvidence,
  FormationEvidence,
  PlayerMetricEvidence,
  PositionUsageEvidence,
  RecruitmentRole,
  SquadNeed,
  TacticalAssessment,
  TacticalObservation,
  TeamMetricEvidence,
  TransferRecommendation,
} from './transfer-analysis.dto.js';

/*
 * The intermediate contract between the LLM and the application: what
 * TRANSFER_ANALYSIS_SYSTEM_PROMPT asks the LLM to return. It is NOT a
 * TransferAnalysisResult. The LLM supplies judgement, prose and references;
 * the application verifies the references and assembles the result.
 *
 * Who produces each field of TransferAnalysisResult:
 *
 *   outcome                        application: from the final recommendations
 *   criteria                       application: the validated request
 *   executiveSummary               LLM
 *   tacticalAssessment
 *     status, summary              LLM
 *     characteristics, limitations LLM statements; evidence resolved (below)
 *     formations, matchesWithoutFormation
 *                                  application: tactical profile
 *   squadNeeds                     LLM; evidence resolved (below)
 *   recommendations[]
 *     player.playerId              LLM, checked against the search results
 *     role, explanation, strengths, risks, uncertainties
 *                                  LLM
 *     player.name, mostRecentObservedClub, league, observedPositions
 *                                  application: candidate data
 *     suitability, evidenceConfidence
 *                                  application: SuitabilityScoringService
 *     rank                         application: suitability score order
 *     statistics                   application: the scorer's statistics, plus
 *                                  the LLM's relevantMetrics, with values,
 *                                  units and coverage from candidate data
 *   shortfall.requested, provided  application
 *   shortfall.reason               LLM shortfallReason and/or the scorer's
 *                                  reasons for candidates it could not score
 *   missingEvidence                LLM; application may add to it
 *   dataCoverage                   application: tool and service coverage
 *   limitations                    application: standing codes, and the others
 *                                  from coverage and tool limitations
 *
 * Evidence is cited by reference, without values: the application looks up
 * the value and coverage in the data the tools returned, so a figure in an
 * `evidence` or `statistics` field can never be one the LLM made up. A
 * reference that does not resolve must be rejected, not repaired.
 *
 * `candidates` are proposals for evaluation, not recommendations. Reserves
 * are allowed (see draftCandidateLimit) so that one the scorer rejects can be
 * replaced; the application keeps at most criteria.recommendationCount of
 * them, by score.
 *
 * The draft is untrusted input. transfer-analysis-draft.validation.ts checks
 * its structure only; transfer-analysis.evidence.ts verifies that its
 * references resolve to evidence the run retrieved, and
 * transfer-analysis.assembly.ts builds the result.
 */

export const DRAFT_CANDIDATE_LIMITS = {
  perRequestedRecommendation: 2,
  maxCandidates: 20,
  /**
   * Well below the final result's maxStatistics, which these metrics share
   * with the scorer's own.
   */
  maxRelevantMetrics: 15,
} as const;

/** The most candidates a draft may propose, reserves included. */
export function draftCandidateLimit(recommendationCount: number): number {
  return Math.min(
    recommendationCount * DRAFT_CANDIDATE_LIMITS.perRequestedRecommendation,
    DRAFT_CANDIDATE_LIMITS.maxCandidates,
  );
}

type ReferenceTo<
  Evidence extends AnalysisEvidence,
  Key extends keyof Evidence,
> = Pick<Evidence, 'kind' | Key>;

/** Names an AnalysisEvidence item; the application adds its values. */
export type EvidenceReference =
  | ReferenceTo<TeamMetricEvidence, 'metric' | 'measure'>
  | ReferenceTo<FormationEvidence, 'formation'>
  | ReferenceTo<PositionUsageEvidence, 'position'>
  | (ReferenceTo<PlayerMetricEvidence, 'playerId'> & {
      /** Candidate metric id, e.g. `progressivePasses.per90`. */
      metric: string;
    });

export interface DraftObservation extends Pick<
  TacticalObservation,
  'statement'
> {
  /** At least one. */
  evidence: EvidenceReference[];
}

export interface DraftTacticalAssessment extends Pick<
  TacticalAssessment,
  'status' | 'summary'
> {
  /** At least one when assessed. */
  characteristics: DraftObservation[];
  limitations: DraftObservation[];
}

export interface DraftSquadNeed extends Pick<
  SquadNeed,
  'position' | 'priority' | 'rationale'
> {
  /** At least one. */
  evidence: EvidenceReference[];
}

/** A proposed candidate: unscored and unranked. */
export interface DraftCandidate extends Pick<
  TransferRecommendation,
  'explanation' | 'strengths' | 'risks' | 'uncertainties'
> {
  /** A playerId returned by a candidate search in this run. */
  playerId: string;
  /** `position` is the position of one of the draft's squad needs. */
  role: RecruitmentRole;
  /** Candidate metric ids the explanation relies on; 1 to 15, unique. */
  relevantMetrics: string[];
}

export interface TransferAnalysisDraft {
  /**
   * Written before scoring, so it must not name, count or order candidates:
   * the application may still drop or reorder them.
   */
  executiveSummary: string;
  tacticalAssessment: DraftTacticalAssessment;
  /** At most one per position. */
  squadNeeds: DraftSquadNeed[];
  /**
   * At most draftCandidateLimit(criteria.recommendationCount), each player
   * once. Empty when the evidence justifies none. The order carries no
   * meaning, so reserves are not marked.
   */
  candidates: DraftCandidate[];
  /** Set exactly when there are fewer than recommendationCount candidates. */
  shortfallReason: string | null;
  /** At least one when there are no candidates. */
  missingEvidence: string[];
}
