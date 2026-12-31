/*
 * Recruitment evidence that match data cannot give: what others have
 * published about a player's likely fee and date of birth, about clubs, and
 * about transfers.
 *
 * Provider-independent. Every record is dated and attributed, and names
 * players and clubs by the stable provider ids the ingested football data
 * uses, never by name. A missing record means "not known": never zero, never
 * "no".
 */

/** Who said it, where that can be checked, and when they said it. */
export interface EvidenceProvenance {
  /** Unique within a source of evidence. */
  recordId: string;
  /** The publisher, e.g. an organisation or publication. */
  source: string;
  /** Where the claim can be checked: a URL or a citation. */
  reference: string;
  /** UTC date the source made the claim, YYYY-MM-DD. */
  asOfDate: string;
}

/**
 * An estimated range for the fee a transfer of the player might need, in
 * whole pounds. Not an asking price and not a fee that was paid.
 *
 * `basis` is stated in every record because a market valuation is another
 * quantity: it must not be recorded here as if it were a fee estimate.
 */
export interface TransferFeeEstimate extends EvidenceProvenance {
  playerId: string;
  basis: 'estimated_transfer_fee';
  minGbp: number;
  maxGbp: number;
}

/** A documented rivalry between two clubs. It has no direction. */
export interface ClubRivalry extends EvidenceProvenance {
  clubIds: [string, string];
}

/**
 * How a set of reputation scores was made. Scores are comparable only within
 * one methodology and version. A higher score means a higher reputation.
 */
export interface ReputationMethodology {
  methodologyId: string;
  version: string;
  name: string;
  description: string;
  scaleMin: number;
  scaleMax: number;
  /**
   * Smallest difference that counts as material on this scale. Declared with
   * the methodology, because no one threshold fits every scale.
   */
  materialDifference: number;
}

export interface ClubReputationAssessment extends EvidenceProvenance {
  clubId: string;
  score: number;
  methodology: ReputationMethodology;
}

/**
 * - loan: to the borrowing club.
 * - loan_return: back to the club that lent the player, as the source states.
 *   Never worked out from an earlier loan.
 * - not_stated: the source does not say. Such a move may be a loan return.
 */
export const COMPLETED_TRANSFER_TYPES = [
  'permanent',
  'loan',
  'loan_return',
  'not_stated',
] as const;

export type CompletedTransferType = (typeof COMPLETED_TRANSFER_TYPES)[number];

/** A transfer the source reports as completed; not one inferred from matches. */
export interface CompletedTransfer extends EvidenceProvenance {
  playerId: string;
  /** Null when the source does not give it. */
  fromClubId: string | null;
  toClubId: string;
  /** UTC date, YYYY-MM-DD; not after asOfDate. */
  completedDate: string;
  type: CompletedTransferType;
}

/**
 * A transfer that is held but not given as evidence: its own destination could
 * not be identified, or that of the player's latest transfer, or it has no
 * usable date. Others may then not be the latest, nor say who owns the player.
 */
export interface WithheldTransfer {
  recordId: string;
  source: string;
  playerId: string;
  /** Null when not stated or not identified. */
  fromClubId: string | null;
  /** Null when not identified. */
  toClubId: string | null;
  /** Null without a usable date. */
  completedDate: string | null;
}

export const REPORTED_AVAILABILITIES = [
  'reported_available',
  'reported_unavailable',
] as const;

export type ReportedAvailability = (typeof REPORTED_AVAILABILITIES)[number];

/** What a source reported about whether the player may leave. */
export interface AvailabilityReport extends EvidenceProvenance {
  playerId: string;
  availability: ReportedAvailability;
  /** What the source reported, in brief. */
  summary: string;
}

/**
 * A player's date of birth as the source gives it. Never derived from an age,
 * from match data or from another player of the same name.
 */
export interface PlayerDateOfBirth extends EvidenceProvenance {
  playerId: string;
  /** YYYY-MM-DD. */
  dateOfBirth: string;
}

export interface RecruitmentEvidenceRecords {
  feeEstimates: TransferFeeEstimate[];
  rivalries: ClubRivalry[];
  reputationAssessments: ClubReputationAssessment[];
  completedTransfers: CompletedTransfer[];
  withheldTransfers: WithheldTransfer[];
  availabilityReports: AvailabilityReport[];
  datesOfBirth: PlayerDateOfBirth[];
}

export function noRecruitmentEvidence(): RecruitmentEvidenceRecords {
  return {
    feeEstimates: [],
    rivalries: [],
    reputationAssessments: [],
    completedTransfers: [],
    withheldTransfers: [],
    availabilityReports: [],
    datesOfBirth: [],
  };
}
