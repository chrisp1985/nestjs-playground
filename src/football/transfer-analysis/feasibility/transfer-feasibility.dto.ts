import type {
  AvailabilityReport,
  ClubReputationAssessment,
  ClubRivalry,
  CompletedTransfer,
  TransferFeeEstimate,
  WithheldTransfer,
} from '../recruitment-evidence/recruitment-evidence.types.js';
import type { TransferFeasibilityThresholds } from './transfer-feasibility.thresholds.js';

/*
 * What is known about the feasibility of one recommended transfer: the
 * requested recruitment policy checked against the evidence, and separate
 * signals that each explain themselves.
 *
 * Calculated by the application from sourced records, for every player who
 * could be recommended; the LLM contributes nothing. What selection makes of
 * it is decided by selection/recruitment-ranking.policy.ts.
 *
 * There is deliberately no overall probability, score or verdict: the
 * signals are of different kinds, and nothing here calibrates a weighting.
 */

// --- Evidence ----------------------------------------------------------------

/**
 * How a record was used.
 *
 * - used: current, and part of the finding.
 * - stale: older than the threshold for its kind.
 * - superseded: a more recent record replaces it.
 * - future_dated: dated after the assessment, so not relied on.
 * - not_comparable: a reputation score without a current counterpart for the
 *   other club in the same methodology and version.
 */
export const EVIDENCE_USES = [
  'used',
  'stale',
  'superseded',
  'future_dated',
  'not_comparable',
] as const;

export type EvidenceUse = (typeof EVIDENCE_USES)[number];

/** A sourced record with its provenance, and how it was used. */
export type Cited<T> = T & { use: EvidenceUse };

/**
 * Why a finding is unknown.
 *
 * - no_evidence: no record is held. Not evidence of absence.
 * - no_current_evidence: every record held is stale or dated in the future.
 * - different_methodologies: both clubs have current reputation scores, but
 *   none that may be compared.
 * - ambiguous_club: the player's most recent observed club is ambiguous.
 * - no_fee_cap_requested: the request sets no maximum fee to compare with.
 * - later_transfer_unidentified: a transfer as late as any documented one is
 *   held, but not the club it goes to, so the documented ones do not say
 *   where the player is. They are still quoted.
 * - lookup_failed: the evidence could not be read; a technical failure.
 */
export const FEASIBILITY_GAPS = [
  'no_evidence',
  'no_current_evidence',
  'different_methodologies',
  'ambiguous_club',
  'no_fee_cap_requested',
  'later_transfer_unidentified',
  'lookup_failed',
] as const;

export type FeasibilityGap = (typeof FEASIBILITY_GAPS)[number];

// --- Fee ---------------------------------------------------------------------

/**
 * The estimated fee range against the requested maximum per player.
 *
 * - within_estimate: the whole range is at or below the maximum.
 * - above_estimate: the whole range is above it.
 * - overlaps_budget: the maximum lies inside the range.
 * - unknown: there is nothing to compare; `reason` says why.
 *
 * It compares two figures and nothing more. It does not establish that the
 * selling club would accept such a fee, or that the club could afford it.
 */
export const FEE_COMPARISON_STATUSES = [
  'within_estimate',
  'above_estimate',
  'overlaps_budget',
  'unknown',
] as const;

export type FeeComparisonStatus = (typeof FEE_COMPARISON_STATUSES)[number];

export interface FeeAssessment {
  status: FeeComparisonStatus;
  /** Set exactly when unknown. */
  reason: FeasibilityGap | null;
  /** Requested maximum fee for any one player; null without one. */
  maxFeePerPlayerGbp: number | null;
  /**
   * From the lowest to the highest figure of the estimates used, so that
   * disagreement widens the range. Null without a current estimate: never 0.
   */
  estimatedRangeGbp: { minGbp: number; maxGbp: number } | null;
  /** Whether at least two of the estimates used have no figure in common. */
  conflictingEstimates: boolean;
  statement: string;
  evidence: Cited<TransferFeeEstimate>[];
}

// --- Signals -----------------------------------------------------------------

/** One explained signal. None proves a transfer possible or impossible. */
export interface FeasibilitySignal<Status extends string, Evidence> {
  status: Status;
  /**
   * Set exactly when unknown, and for conflicting transfers where it is
   * later_transfer_unidentified.
   */
  reason: FeasibilityGap | null;
  statement: string;
  evidence: Cited<Evidence>[];
}

export const RIVALRY_STATUSES = ['documented', 'unknown'] as const;

/**
 * - recent_transfer: a club signed the player inside the recent-transfer
 *   window, and the latest documented transfer leaves them there.
 * - loan_return: the latest documented transfer, inside the window, is a
 *   return from loan, and no signing by that club inside it is documented. It
 *   says where the player is, and is no adverse signal.
 * - older_transfer: the latest documented transfer is outside the window. That
 *   does not show that there was none since.
 * - conflicting: the records of the latest date, inside the window, leave the
 *   destination open, or disagree on whether it was a return from loan. Also
 *   when a later transfer goes to an unidentified club.
 *
 * See transfer-sequence.ts for several transfers on one date.
 */
export const RECENT_TRANSFER_STATUSES = [
  'recent_transfer',
  'loan_return',
  'older_transfer',
  'conflicting',
  'unknown',
] as const;

export const AVAILABILITY_STATUSES = [
  'reported_available',
  'reported_unavailable',
  'conflicting',
  'unknown',
] as const;

/** The recruiting club relative to the player's most recent observed club. */
export const REPUTATION_STATUSES = [
  'target_materially_lower',
  'target_materially_higher',
  'no_material_difference',
  'conflicting',
  'unknown',
] as const;

export type RivalryStatus = (typeof RIVALRY_STATUSES)[number];
export type RecentTransferStatus = (typeof RECENT_TRANSFER_STATUSES)[number];
export type AvailabilityStatus = (typeof AVAILABILITY_STATUSES)[number];
export type ReputationStatus = (typeof REPUTATION_STATUSES)[number];

/**
 * The recommendation's competitive context, with a materiality threshold.
 *
 * - material_step_down: the context reports a possible sporting barrier, and
 *   the points per game gap reaches the threshold.
 * - minor_step_down: it reports one, but the gap is below the threshold.
 * - not_indicated, not_assessed: as in the context.
 */
export const SPORTING_SIGNAL_STATUSES = [
  'material_step_down',
  'minor_step_down',
  'not_indicated',
  'not_assessed',
] as const;

export type SportingSignalStatus = (typeof SPORTING_SIGNAL_STATUSES)[number];

/** Its evidence is the recommendation's `competitiveContext`. */
export interface SportingSignal {
  status: SportingSignalStatus;
  statement: string;
}

export interface FeasibilitySignals {
  rivalry: FeasibilitySignal<RivalryStatus, ClubRivalry>;
  recentTransfer: FeasibilitySignal<RecentTransferStatus, CompletedTransfer> & {
    /**
     * Transfers of the player that are held but not relied on: the ten most
     * recent, undated ones last. They can only put in doubt where the player is, or who owns them.
     * Absent before ranking policy 1.2.0.
     */
    withheldTransfers?: WithheldTransfer[];
  };
  availability: FeasibilitySignal<AvailabilityStatus, AvailabilityReport>;
  reputation: FeasibilitySignal<ReputationStatus, ClubReputationAssessment>;
  sporting: SportingSignal;
}

// --- Policy ------------------------------------------------------------------

/**
 * - excluded_selling_club: every club the player was last observed at is on
 *   the requested exclusion list. The only hard restriction.
 * - possible_excluded_selling_club: an excluded club is one of several last
 *   observed clubs, or the destination of a later documented transfer.
 * - fee_estimate_above_cap, fee_estimate_overlaps_cap: see FeeAssessment.
 * - fee_cap_not_checked: a maximum was requested, but the fee is unknown.
 */
export const POLICY_FLAG_CODES = [
  'excluded_selling_club',
  'possible_excluded_selling_club',
  'fee_estimate_above_cap',
  'fee_estimate_overlaps_cap',
  'fee_cap_not_checked',
] as const;

export type PolicyFlagCode = (typeof POLICY_FLAG_CODES)[number];

/**
 * hard: the request rules the transfer out. indicative: uncertain evidence
 * bears on the policy, and somebody has to judge it.
 */
export const POLICY_FLAG_STRENGTHS = ['hard', 'indicative'] as const;

export type PolicyFlagStrength = (typeof POLICY_FLAG_STRENGTHS)[number];

export interface PolicyFlag {
  code: PolicyFlagCode;
  strength: PolicyFlagStrength;
  /** The excluded clubs concerned; empty for the fee flags. */
  clubIds: string[];
  statement: string;
}

/**
 * - no_policy: the request has none.
 * - would_be_excluded: a hard restriction applies.
 * - needs_review: only indicative flags apply.
 * - no_restriction_found: neither. Not a finding that the transfer is
 *   feasible.
 */
export const POLICY_STATUSES = [
  'no_policy',
  'would_be_excluded',
  'needs_review',
  'no_restriction_found',
] as const;

export type PolicyStatus = (typeof POLICY_STATUSES)[number];

export interface PolicyAssessment {
  status: PolicyStatus;
  /**
   * Whether the policy influenced which players are recommended, and in what
   * order. False without a policy, and in results stored before it did.
   */
  appliedToSelection: boolean;
  flags: PolicyFlag[];
}

export interface TransferFeasibilityAssessment {
  basis: 'application_rules';
  /** UTC date the age of the evidence is measured from, YYYY-MM-DD. */
  assessedOn: string;
  /** The heuristic thresholds that were applied. */
  thresholds: TransferFeasibilityThresholds;
  policy: PolicyAssessment;
  fee: FeeAssessment;
  signals: FeasibilitySignals;
  /** At least one. */
  limitations: string[];
}
