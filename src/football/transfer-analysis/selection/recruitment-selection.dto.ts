import type { ObservedPosition } from '../../squad/position-mapping.js';

/*
 * How the final list was selected: contracts stored in a result. Everything
 * here is absent from results stored before the application, rather than the
 * LLM, selected the candidates.
 */

// --- Ranking -----------------------------------------------------------------

/**
 * Priority tiers, best first. See recruitment-ranking.policy.ts for the rules.
 *
 * - no_identified_barrier: the evidence held shows no adverse signal, and with
 *   a requested maximum fee the whole estimate is within it. NOT a finding
 *   that the transfer is feasible: most evidence may simply be missing.
 * - needs_review: evidence bearing on the request is missing or inconclusive.
 * - documented_adverse_signals: at least one adverse signal is documented.
 */
export const RANKING_TIERS = [
  'no_identified_barrier',
  'needs_review',
  'documented_adverse_signals',
] as const;

export type RankingTier = (typeof RANKING_TIERS)[number];

export const REVIEW_REASON_CODES = [
  'fee_unknown',
  'fee_estimate_overlaps_cap',
  'possible_excluded_selling_club',
  'conflicting_transfer_records',
  'conflicting_availability_reports',
  'conflicting_reputation_scores',
] as const;

export const ADVERSE_REASON_CODES = [
  'fee_estimate_above_cap',
  'reported_unavailable',
  'recent_transfer',
  'documented_rivalry',
  'material_sporting_step_down',
  'materially_lower_reputation',
] as const;

export const RANKING_REASON_CODES = [
  'no_adverse_signal_identified',
  'fee_estimate_within_cap',
  ...REVIEW_REASON_CODES,
  ...ADVERSE_REASON_CODES,
] as const;

export type RankingReasonCode = (typeof RANKING_REASON_CODES)[number];

export interface RankingReason {
  code: RankingReasonCode;
  statement: string;
}

/** Why a recommendation is in its place. The suitability score is unchanged. */
export interface RecommendationRanking {
  policyId: string;
  policyVersion: string;
  tier: RankingTier;
  /** At least one. */
  reasons: RankingReason[];
}

// --- Selection summary -------------------------------------------------------

/**
 * What a requested maximum fee does.
 *
 * - advisory: an estimate above it lowers the player's priority.
 * - strict: a current estimate wholly above it, without conflicting
 *   estimates, excludes the player. Missing and overlapping estimates never
 *   exclude anybody.
 */
export const BUDGET_ENFORCEMENTS = ['advisory', 'strict'] as const;

export type BudgetEnforcement = (typeof BUDGET_ENFORCEMENTS)[number];

/** One identified recruitment role, and how far its pool reaches. */
export interface RecruitmentRoleCoverage {
  position: ObservedPosition;
  /** unsupported: the position has no scoring profile, so it is not searched. */
  status: 'searched' | 'unsupported';
  /** Why it is unsupported; null when searched. */
  reason: string | null;
  /** Metric each search was ordered by; empty when unsupported. */
  searchedBy: string[];
  /** Players meeting the search criteria, before the pool limit. */
  eligiblePlayers: number;
  /** Of those, players taken into the pool for this role. */
  pooledPlayers: number;
  /** More players were eligible than were taken into the pool. */
  truncated: boolean;
  /** Pooled players of any role with a start here, scored for this role. */
  scoredPlayers: number;
}

/**
 * Where the pooled players went. Each is counted once, whatever the number of
 * roles:
 *
 *   distinctPlayers = observedInOwnSquad + unscorable + scored
 *   scored          = excludedAlreadyAtClub + excludedOnLoanFromClub
 *                     + excludedSellingClub
 *                     + excludedAboveFeeCap + ranked
 *   ranked          = the sum of the tiers
 */
export interface RecruitmentPoolCounts {
  distinctPlayers: number;
  /** Observed for the recruiting club this season. */
  observedInOwnSquad: number;
  /** Without the evidence a suitability score needs, in any role. */
  unscorable: number;
  scored: number;
  /**
   * Documented as transferred to the recruiting club, without a later observed
   * appearance elsewhere in the requested season. Absent before ranking policy 1.2.0.
   */
  excludedAlreadyAtClub?: number;
  /**
   * Documented as signed by the recruiting club and lent out this season. No
   * end date is held for a loan, so that it is still running is inferred.
   * Absent before ranking policy 1.2.0.
   */
  excludedOnLoanFromClub?: number;
  excludedSellingClub: number;
  /** Strict enforcement only. */
  excludedAboveFeeCap: number;
  ranked: number;
  tiers: Record<RankingTier, number>;
}

/**
 * Who wrote the explanations and the executive summary: a separate LLM phase
 * whose text was checked against the final list, or the application.
 */
export interface NarrativeProvenance {
  source: 'llm' | 'application';
  /** Why the application wrote it; null for the LLM. */
  fallbackReason: NarrativeFallbackReason | null;
}

export const NARRATIVE_FALLBACK_REASONS = [
  'disabled',
  'nothing_recommended',
  'no_time_left',
  'unavailable',
  'invalid',
] as const;

export type NarrativeFallbackReason =
  (typeof NARRATIVE_FALLBACK_REASONS)[number];

export interface RecruitmentSelectionSummary {
  rankingPolicy: { id: string; version: string; description: string };
  /** Null without a requested maximum fee. */
  budgetEnforcement: BudgetEnforcement | null;
  /** Most players taken into the pool for any one role. */
  poolLimitPerRole: number;
  /** Observed minutes below which a player is not pooled. */
  minMinutes: number;
  /** One per squad need, in the same order. */
  roles: RecruitmentRoleCoverage[];
  pool: RecruitmentPoolCounts;
  /** What the ranking covers; never every player when a pool is truncated. */
  scope: string;
  narrative: NarrativeProvenance;
}

// --- Shortfall ---------------------------------------------------------------

/**
 * - no_club_evidence: the recruiting club has no ingested match in scope.
 * - no_identified_need: the club analysis identified no need.
 * - unsupported_position: needs in positions that cannot be scored.
 * - few_candidates_found: the searches found fewer players than requested.
 * - insufficient_football_evidence: pooled players could not be scored.
 * - already_at_club: scored players had already joined the recruiting club.
 * - on_loan_from_club: scored players were signed by the recruiting club
 *   and lent out this season.
 * - policy_exclusion: scored players were excluded by the requested policy.
 * - pool_truncated: eligible players beyond the pool limit were not assessed.
 */
export const SHORTFALL_CAUSE_CODES = [
  'no_club_evidence',
  'no_identified_need',
  'unsupported_position',
  'few_candidates_found',
  'insufficient_football_evidence',
  'already_at_club',
  'on_loan_from_club',
  'policy_exclusion',
  'pool_truncated',
] as const;

export type ShortfallCauseCode = (typeof SHORTFALL_CAUSE_CODES)[number];

export interface ShortfallCause {
  code: ShortfallCauseCode;
  statement: string;
}
