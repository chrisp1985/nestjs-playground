import type { TransferFeasibilityAssessment } from '../feasibility/transfer-feasibility.dto.js';
import {
  CONFIDENCE_LEVELS,
  type ConfidenceLevel,
} from '../transfer-analysis.dto.js';
import {
  ADVERSE_REASON_CODES,
  RANKING_TIERS,
  REVIEW_REASON_CODES,
  type BudgetEnforcement,
  type RankingReasonCode,
  type RankingTier,
} from './recruitment-selection.dto.js';

/*
 * The recruitment ranking policy. Pure, and shared by the selection that
 * applies it and the runtime validation that checks a result against it.
 *
 * HEURISTIC, NOT CALIBRATED. It orders players for a recruiter's attention;
 * it is not a probability that a transfer succeeds.
 *
 *   0. Restrictions. A player last observed only at excluded clubs is left
 *      out. With strict enforcement, so is one whose current, non-conflicting
 *      fee estimates lie wholly above the requested maximum.
 *   1. Tier (RANKING_TIERS). One documented adverse signal is enough for the
 *      last tier, whatever else is known: signals are not weighed against
 *      each other, nor against the score.
 *   2. Within a tier: ranking score, suitability score, evidence confidence,
 *      observed minutes, then player id by code unit, so that the order is
 *      total and repeatable. The ranking score is the suitability score plus
 *      the bounded adjustment of the club's configured recruitment profile
 *      (recruitment-preference/recruitment-preference.rules.ts); without an
 *      enabled profile or a known age the two are the same.
 *
 * Missing evidence is never an adverse signal. It matters only where the
 * request asks a question that it leaves open: an unknown fee needs review
 * when a maximum was requested, and is ignored otherwise. Unknown rivalry,
 * reputation, availability or transfer history never changes a tier.
 *
 * A preference can therefore neither lift a restriction nor move anybody to
 * another tier, whatever its strength, and an age excludes nobody.
 *
 * The tier never changes the suitability score, so a player may be ranked
 * below one with a lower score; `ranking.reasons` says why.
 *
 * Change the version with any change to these rules, so that a stored result
 * can be traced to the rules that ordered it. Add the version it replaces to
 * PREVIOUS_VERSIONS as long as its results can still be checked.
 *
 *   1.0.0  Tiers, without recruitment preferences.
 *   1.1.0  Adds the preference adjustment within a tier.
 */
export const RECRUITMENT_RANKING_POLICY = {
  id: 'recruitment_priority_tiers',
  version: '1.1.0',
  description:
    'Players are ordered by tier: no identified barrier, then needs review, then documented adverse signals. Within a tier the order is suitability score, plus a bounded adjustment where a recruitment profile is configured for the club, then evidence confidence, observed minutes and player id. The tiers and the adjustment are uncalibrated heuristics and leave the suitability score unchanged.',
} as const;

const PREVIOUS_VERSIONS: readonly string[] = ['1.0.0'];

/**
 * What a policy version applied beyond the tiers, which are the same in all
 * of them. Null for a version these rules cannot check.
 */
export function rankingPolicyFeatures(
  policyId: string,
  policyVersion: string,
): { preference: boolean } | null {
  if (policyId !== RECRUITMENT_RANKING_POLICY.id) {
    return null;
  }

  if (policyVersion === RECRUITMENT_RANKING_POLICY.version) {
    return { preference: true };
  }

  return PREVIOUS_VERSIONS.includes(policyVersion)
    ? { preference: false }
    : null;
}

export type Restriction = 'excluded_selling_club' | 'above_fee_cap';

/** Why the requested policy leaves the player out; null when it does not. */
export function restrictionOf(
  { policy, fee }: Pick<TransferFeasibilityAssessment, 'policy' | 'fee'>,
  enforcement: BudgetEnforcement | null,
): Restriction | null {
  if (policy.flags.some((flag) => flag.code === 'excluded_selling_club')) {
    return 'excluded_selling_club';
  }

  return enforcement === 'strict' &&
    fee.status === 'above_estimate' &&
    !fee.conflictingEstimates
    ? 'above_fee_cap'
    : null;
}

export interface RankingAssessment {
  tier: RankingTier;
  /** Adverse, then review, then neutral; at least one. */
  reasons: RankingReasonCode[];
}

export function assessRanking({
  policy,
  fee,
  signals,
}: Pick<
  TransferFeasibilityAssessment,
  'policy' | 'fee' | 'signals'
>): RankingAssessment {
  const { rivalry, recentTransfer, availability, reputation, sporting } =
    signals;
  const capped = fee.maxFeePerPlayerGbp !== null;
  const holds: Record<RankingReasonCode, boolean> = {
    fee_estimate_above_cap: fee.status === 'above_estimate',
    reported_unavailable: availability.status === 'reported_unavailable',
    recent_transfer: recentTransfer.status === 'recent_transfer',
    documented_rivalry: rivalry.status === 'documented',
    material_sporting_step_down: sporting.status === 'material_step_down',
    materially_lower_reputation:
      reputation.status === 'target_materially_lower',
    fee_unknown: capped && fee.status === 'unknown',
    fee_estimate_overlaps_cap: fee.status === 'overlaps_budget',
    possible_excluded_selling_club: policy.flags.some(
      (flag) => flag.code === 'possible_excluded_selling_club',
    ),
    conflicting_transfer_records: recentTransfer.status === 'conflicting',
    conflicting_availability_reports: availability.status === 'conflicting',
    conflicting_reputation_scores: reputation.status === 'conflicting',
    fee_estimate_within_cap: fee.status === 'within_estimate',
    no_adverse_signal_identified: false,
  };
  const adverse = ADVERSE_REASON_CODES.filter((code) => holds[code]);
  const review = REVIEW_REASON_CODES.filter((code) => holds[code]);

  return {
    tier:
      adverse.length > 0
        ? 'documented_adverse_signals'
        : review.length > 0
          ? 'needs_review'
          : 'no_identified_barrier',
    reasons: [
      ...adverse,
      ...review,
      ...(adverse.length === 0
        ? (['no_adverse_signal_identified'] as const)
        : []),
      ...(holds.fee_estimate_within_cap
        ? (['fee_estimate_within_cap'] as const)
        : []),
    ],
  };
}

export interface RankingKey {
  tier: RankingTier;
  /** The suitability score with any preference adjustment. */
  rankingScore: number;
  /** The suitability score itself. */
  score: number;
  confidence: ConfidenceLevel;
  minutes: number;
  playerId: string;
}

/** A total order: 0 only for the same player. */
export function compareRankingKeys(a: RankingKey, b: RankingKey): number {
  return (
    RANKING_TIERS.indexOf(a.tier) - RANKING_TIERS.indexOf(b.tier) ||
    b.rankingScore - a.rankingScore ||
    b.score - a.score ||
    // CONFIDENCE_LEVELS is listed from high to low.
    CONFIDENCE_LEVELS.indexOf(a.confidence) -
      CONFIDENCE_LEVELS.indexOf(b.confidence) ||
    b.minutes - a.minutes ||
    (a.playerId < b.playerId ? -1 : a.playerId > b.playerId ? 1 : 0)
  );
}
