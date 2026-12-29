import type { RecommendationCompetitiveContext } from './competitive-context/competitive-context.dto.js';
import type { TransferFeasibilityAssessment } from './feasibility/transfer-feasibility.dto.js';
import type { RecruitmentPreferenceAssessment } from './recruitment-preference/recruitment-preference.dto.js';
import type {
  BudgetEnforcement,
  RecommendationRanking,
  RecruitmentSelectionSummary,
  ShortfallCause,
} from './selection/recruitment-selection.dto.js';
import type { ObservedClub } from '../recruitment/transfer-candidate.dto.js';
import type {
  ObservedPosition,
  ObservedPositionOrUnknown,
} from '../squad/position-mapping.js';
import type { MetricCoverage } from '../statistics/player-metrics.js';
import type { FormationFrequency } from '../tactics/team-tactical.dto.js';
import type { TeamMetricCoverage } from '../tactics/team-tactical-metrics.js';

/*
 * Contracts of the football transfer analysis workflow: what a caller asks
 * for, and the structured result the workflow returns.
 *
 * The result is assembled from the read-only football services (player
 * statistics, squad analysis, team tactical profile, transfer candidate
 * search) and, for each recommendation's competitive context, from stored
 * league results. All of that is OBSERVED evidence from locally ingested
 * matches, which says nothing about contracts, wages, valuations or
 * availability; none may be invented.
 *
 * The exception is each recommendation's `feasibility`. It quotes
 * separately recorded evidence, such as fee estimates, always with its source
 * and date, and reports whatever is not recorded as unknown. The age in its
 * `recruitmentPreference` comes from the same recorded evidence.
 *
 * As everywhere in the football domain, `null` means "not reported" and is
 * never used for zero; zero is never used for "not reported".
 *
 * Validated at runtime by transfer-analysis.validation.ts.
 */

// --- Request -----------------------------------------------------------------

/**
 * What the caller wants to allow: a scenario for this analysis, not a club's
 * verified budget or known stance. It is checked against the evidence for
 * every player who could be recommended, before any is selected (see
 * selection/recruitment-ranking.policy.ts).
 */
export interface RecruitmentPolicyRequest {
  /**
   * Maximum fee for any one player, in whole pounds; omitted or null for no
   * maximum. 0 allows only transfers without a fee. This is not a total
   * transfer budget: recommendations are never added up against it.
   */
  maxFeePerPlayerGbp?: number | null;
  /**
   * Clubs not to buy from; omitted, null or empty for none. Each must be in
   * the local club data.
   */
  excludedSellingClubIds?: string[] | null;
  /**
   * What the maximum fee does; omitted or null for `advisory`. `strict` needs
   * a maximum fee.
   */
  budgetEnforcement?: BudgetEnforcement | null;
}

/** A validated policy, which restricts something. */
export interface RecruitmentPolicy {
  /** Null for no maximum. */
  maxFeePerPlayerGbp: number | null;
  /** Trimmed and deduplicated; empty for none. */
  excludedSellingClubIds: string[];
  /**
   * Set only when strict, so that an advisory policy is the same as one
   * stored before enforcement could be chosen.
   */
  budgetEnforcement?: 'strict';
}

/**
 * The analysis request as a caller supplies it. Validated by
 * validateTransferAnalysisRequest; unknown fields are rejected.
 */
export interface TransferAnalysisRequest {
  /** The club recruiting. */
  clubId: string;
  /** Season label exactly as ingested, e.g. "2026/2027". */
  season: string;
  /**
   * League scope of the target club's tactical and squad analysis; omitted
   * or null for every league the club played in during the season.
   */
  leagueId?: string | null;
  /**
   * Leagues searched for candidates; omitted or null for every ingested
   * league in the season.
   */
  recruitmentLeagueIds?: string[] | null;
  /** Wanted recommendations, 1 to 10. Fewer may be returned. */
  recommendationCount: number;
  /** Positions to recruit for; omitted or null for every position. */
  positions?: ObservedPosition[] | null;
  /** Omitted or null for no policy. */
  recruitmentPolicy?: RecruitmentPolicyRequest | null;
}

/**
 * A validated request, normalised: ids deduplicated, and every field present
 * except recruitmentPolicy. That one is left out unless it restricts
 * something, so criteria without a policy are the same as those stored before
 * policies existed.
 */
export interface TransferAnalysisCriteria {
  clubId: string;
  season: string;
  leagueId: string | null;
  recruitmentLeagueIds: string[] | null;
  recommendationCount: number;
  /** Pitch order; null for every position. */
  positions: ObservedPosition[] | null;
  recruitmentPolicy?: RecruitmentPolicy;
}

// --- Evidence ----------------------------------------------------------------

/**
 * One aggregated team metric from the team tactical profile.
 *
 * `metric` is `category.metric` of the team metric catalogue
 * (TEAM_TACTICAL_METRICS), e.g. `passing.passAccuracy`. `measure` says which
 * of the aggregated values `value` is: `total` or `per_match` for summed
 * metrics, `value` for every other aggregation method.
 */
export interface TeamMetricEvidence {
  kind: 'team_metric';
  metric: string;
  measure: TeamMetricMeasure;
  /** Null when not reported. */
  value: number | null;
  coverage: TeamMetricCoverage;
}

export const TEAM_METRIC_MEASURES = ['total', 'per_match', 'value'] as const;

export type TeamMetricMeasure = (typeof TEAM_METRIC_MEASURES)[number];

/** How often the target club started in a formation. */
export interface FormationEvidence {
  kind: 'formation';
  formation: string;
  matches: number;
  /** Matches in scope with a reported formation. */
  matchesWithFormation: number;
}

/** Observed starting usage of one position by the target club. */
export interface PositionUsageEvidence {
  kind: 'position_usage';
  position: ObservedPositionOrUnknown;
  /** Starting slots observed in this position. */
  totalStarts: number;
  distinctPlayers: number;
  /** Matches in which at least one player started in this position. */
  matchesWithStarter: number;
  /** The club's ingested matches in scope. */
  clubMatches: number;
}

/** One aggregated player metric, e.g. a squad player's output. */
export interface PlayerMetricEvidence {
  kind: 'player_metric';
  playerId: string;
  statistic: PerformanceStatistic;
}

/**
 * Supporting evidence for a tactical observation or squad need. Each kind
 * mirrors a value a football tool returns; there is no free-text kind.
 */
export type AnalysisEvidence =
  | TeamMetricEvidence
  | FormationEvidence
  | PositionUsageEvidence
  | PlayerMetricEvidence;

export type AnalysisEvidenceKind = AnalysisEvidence['kind'];

// --- Player performance statistics ------------------------------------------

/**
 * Units of the candidate metric catalogue (CANDIDATE_METRICS). A statistic's
 * unit is determined by its metric id (see performanceMetricUnitOf), never
 * chosen freely.
 */
export const PERFORMANCE_METRIC_UNITS = [
  'matches',
  'minutes',
  'total',
  'per_90_minutes',
  'provider_rating',
  'percentage',
] as const;

export type PerformanceMetricUnit = (typeof PERFORMANCE_METRIC_UNITS)[number];

/**
 * One aggregated player metric.
 *
 * `metric` is a candidate metric id, e.g. `progressivePasses.per90`, so the
 * same ids are used to search for, filter on and report a metric.
 * `coverage` is the shared player metric coverage; it is null only for
 * appearance metrics (appearances, starts, minutesPlayed), which have none.
 */
export interface PerformanceStatistic {
  metric: string;
  unit: PerformanceMetricUnit;
  /** Null when no appearance in scope reported the metric; never zero. */
  value: number | null;
  coverage: MetricCoverage | null;
}

// --- Tactical assessment -----------------------------------------------------

export const ASSESSMENT_STATUSES = [
  'assessed',
  'insufficient_evidence',
] as const;

export type AssessmentStatus = (typeof ASSESSMENT_STATUSES)[number];

/** A statement about the team, and the observed evidence for it. */
export interface TacticalObservation {
  statement: string;
  /** At least one item: an observation without evidence is not allowed. */
  evidence: AnalysisEvidence[];
}

export interface TacticalAssessment {
  status: AssessmentStatus;
  summary: string;
  /** Observed starting formations, most frequent first; may be empty. */
  formations: FormationFrequency[];
  /** Matches in scope without a reported formation. */
  matchesWithoutFormation: number;
  /** Observed playing characteristics; at least one when assessed. */
  characteristics: TacticalObservation[];
  /** Observed tactical limitations, i.e. weaknesses in the data. */
  limitations: TacticalObservation[];
}

// --- Squad needs -------------------------------------------------------------

export const PRIORITIES = ['high', 'medium', 'low'] as const;

export type Priority = (typeof PRIORITIES)[number];

export interface SquadNeed {
  position: ObservedPosition;
  priority: Priority;
  rationale: string;
  /** At least one item. */
  evidence: AnalysisEvidence[];
}

// --- Recommendations ---------------------------------------------------------

export interface RecommendedPlayer {
  playerId: string;
  name: string;
}

export type ObservedClubReference = Pick<ObservedClub, 'clubId' | 'name'>;

/**
 * The club at the player's latest ingested appearance, as in
 * MostRecentObservedClub. Observed evidence only: not current registration.
 */
export interface RecommendationObservedClub {
  status: 'observed' | 'ambiguous';
  /** Null when ambiguous. */
  club: ObservedClubReference | null;
  /** Every club at the latest kick-off: one when observed, more when ambiguous. */
  clubs: ObservedClubReference[];
  /** UTC kick-off date, YYYY-MM-DD. */
  lastAppearanceDate: string;
}

export interface ObservedLeagueReference {
  leagueId: string;
  name: string;
}

/** Observed starting formation slots, not natural or registered positions. */
export interface RecommendationObservedPositions {
  lineupStarts: number;
  /** Most frequent observed starting slot; null without one. */
  primary: ObservedPosition | null;
  secondary: ObservedPosition[];
}

/** What the player would be recruited to do. */
export interface RecruitmentRole {
  /** Must be the position of an identified squad need. */
  position: ObservedPosition;
  description: string;
}

/**
 * - scored: the component had the evidence its profile requires.
 * - unavailable: it did not (metric not reported, or below the profile's
 *   evidence requirement). Unavailable is not poor: it has no score, and
 *   earns no credit in the overall score.
 */
export const SUITABILITY_COMPONENT_STATUSES = [
  'scored',
  'unavailable',
] as const;

export type SuitabilityComponentStatus =
  (typeof SUITABILITY_COMPONENT_STATUSES)[number];

/**
 * One weighted component of a suitability score. Components, weights and
 * scores come from the deterministic scoring profiles (scoring/), never from
 * the LLM; criteria and weights must match the named profile exactly.
 */
export interface SuitabilityComponent {
  /** The profile's criterion: a candidate metric id, or `positional_fit`. */
  criterion: string;
  status: SuitabilityComponentStatus;
  /** 0 to 100 when scored; null when unavailable. */
  score: number | null;
  /** The profile weight: greater than 0, at most 1; weights sum to 1. */
  weight: number;
  /** Candidate metric ids the component is based on; each is in `statistics`. */
  metrics: string[];
}

/**
 * How closely the player's observed output matches the role's scoring
 * profile, 0 to 100: the sum of weight * score over scored components.
 * Unavailable components contribute nothing; their weight is never
 * redistributed. Not a probability of transfer success, and says nothing
 * about how much evidence there is (see EvidenceConfidence).
 */
export interface SuitabilityAssessment {
  profileId: string;
  profileVersion: string;
  score: number;
  breakdown: SuitabilityComponent[];
}

export const CONFIDENCE_LEVELS = ['high', 'medium', 'low'] as const;

export type ConfidenceLevel = (typeof CONFIDENCE_LEVELS)[number];

/** How much observed evidence the assessment rests on, separate from fit. */
export interface EvidenceConfidence {
  level: ConfidenceLevel;
  /** At least one reason. */
  rationale: string[];
}

export interface TransferRecommendation {
  /** 1-based; recommendations are in rank order. */
  rank: number;
  player: RecommendedPlayer;
  mostRecentObservedClub: RecommendationObservedClub;
  /** League of the player's latest appearance within the recruitment scope. */
  league: ObservedLeagueReference;
  observedPositions: RecommendationObservedPositions;
  role: RecruitmentRole;
  suitability: SuitabilityAssessment;
  evidenceConfidence: EvidenceConfidence;
  /** Relevant performance statistics; at least one, unique metric ids. */
  statistics: PerformanceStatistic[];
  /** Why the player suits the target club. */
  explanation: string;
  /** At least one. */
  strengths: string[];
  risks: string[];
  uncertainties: string[];
  /**
   * The clubs' calculated league standings. No part of `suitability`; a
   * material step down lowers the ranking tier. Absent from results stored
   * before it was introduced.
   */
  competitiveContext?: RecommendationCompetitiveContext;
  /**
   * The requested recruitment policy and the recorded evidence about this
   * transfer, assessed by the application. No part of `suitability`. Absent
   * from results stored before it was introduced.
   */
  feasibility?: TransferFeasibilityAssessment;
  /**
   * The tier the player was ranked in, and why. Absent from results stored
   * before tiers existed, which are in score order whatever the policy.
   */
  ranking?: RecommendationRanking;
  /**
   * The recruiting club's configured profile, the player's age as far as
   * evidence gives it, and the bounded adjustment that orders the player
   * within the tier. No part of `suitability` or `feasibility`. Absent from
   * results of ranking policy 1.0.0 and older.
   */
  recruitmentPreference?: RecruitmentPreferenceAssessment;
}

// --- Result ------------------------------------------------------------------

/**
 * - recommendations: at least one candidate is justified by the evidence.
 * - insufficient_evidence: no recommendation is made. Usually the evidence
 *   justifies none; `shortfall.causes` says so when the requested policy
 *   excluded every scored player instead.
 */
export const TRANSFER_ANALYSIS_OUTCOMES = [
  'recommendations',
  'insufficient_evidence',
] as const;

export type TransferAnalysisOutcome =
  (typeof TRANSFER_ANALYSIS_OUTCOMES)[number];

/** Why fewer recommendations were returned than requested. */
export interface RecommendationShortfall {
  requested: number;
  provided: number;
  reason: string;
  /**
   * What the reason consists of, so that players excluded by policy can be
   * told from players without enough evidence. Absent from older results.
   */
  causes?: ShortfallCause[];
}

export interface TransferAnalysisCoverage {
  /** Ingested matches of the target club in scope. */
  targetClubMatches: number;
  targetClubMatchesWithAdvancedStatistics: number;
  targetClubMatchesWithLineups: number;
  /** Ingested matches in the season and recruitment leagues. */
  recruitmentMatches: number;
  /** Distinct players retrieved by candidate searches and considered. */
  candidatesConsidered: number;
  /** UTC kick-off dates, YYYY-MM-DD; null without matches. */
  earliestKickoffDate: string | null;
  latestKickoffDate: string | null;
}

export const TRANSFER_ANALYSIS_LIMITATION_CODES = [
  'observed_performance_only',
  'no_contract_wage_valuation_or_availability_data',
  'ingested_matches_not_full_season',
  'provisional_position_mapping',
  'partial_metric_coverage',
  'small_sample',
  'ambiguous_club_evidence',
  'target_club_data_incomplete',
  'recruitment_data_incomplete',
  'heuristic_suitability_scores',
  'feasibility_assessed_separately',
  'candidate_pool_truncated',
  'configured_recruitment_preference',
] as const;

export type TransferAnalysisLimitationCode =
  (typeof TRANSFER_ANALYSIS_LIMITATION_CODES)[number];

/** Limitations every result must state, whatever the data. */
export const STANDING_TRANSFER_ANALYSIS_LIMITATIONS = [
  'observed_performance_only',
  'no_contract_wage_valuation_or_availability_data',
] as const satisfies readonly TransferAnalysisLimitationCode[];

export interface TransferAnalysisLimitation {
  code: TransferAnalysisLimitationCode;
  message: string;
}

export interface TransferAnalysisResult {
  outcome: TransferAnalysisOutcome;
  /** The request the result answers. */
  criteria: TransferAnalysisCriteria;
  /**
   * About the final list; `recruitment.narrative` says who wrote it. In older
   * results it was written by the LLM before any candidate was scored.
   */
  executiveSummary: string;
  tacticalAssessment: TacticalAssessment;
  /** At least one when there are recommendations. */
  squadNeeds: SquadNeed[];
  /** Empty when insufficient_evidence; otherwise 1 to criteria.recommendationCount. */
  recommendations: TransferRecommendation[];
  /** Required exactly when fewer recommendations than requested are returned. */
  shortfall: RecommendationShortfall | null;
  /**
   * Evidence that was needed but not available. Required without
   * recommendations, unless policy excluded the players.
   */
  missingEvidence: string[];
  dataCoverage: TransferAnalysisCoverage;
  /** Includes every STANDING_TRANSFER_ANALYSIS_LIMITATIONS code. */
  limitations: TransferAnalysisLimitation[];
  /**
   * How the list was selected, from how many players. Absent from results
   * stored when the LLM still proposed the candidates.
   */
  recruitment?: RecruitmentSelectionSummary;
}
