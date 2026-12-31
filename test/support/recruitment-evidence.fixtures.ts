import type { RecruitmentEvidence } from '../../src/football/transfer-analysis/recruitment-evidence/recruitment-evidence.service.js';
import type {
  AgePreference,
  ClubRecruitmentProfile,
} from '../../src/football/transfer-analysis/recruitment-preference/club-recruitment-profile.js';
import {
  noRecruitmentEvidence,
  type AvailabilityReport,
  type ClubReputationAssessment,
  type ClubRivalry,
  type CompletedTransfer,
  type PlayerDateOfBirth,
  type RecruitmentEvidenceRecords,
  type TransferFeeEstimate,
  WithheldTransfer,
} from '../../src/football/transfer-analysis/recruitment-evidence/recruitment-evidence.types.js';

/*
 * Synthetic recruitment evidence for tests: no record describes a real
 * player, club, source or transfer.
 */

export const ASSESSED_ON = '2026-12-01';

const origin = {
  source: 'Synthetic Source',
  reference: 'https://example.invalid/evidence',
  asOfDate: '2026-11-01',
};

export function feeEstimate(
  overrides: Partial<TransferFeeEstimate> = {},
): TransferFeeEstimate {
  return {
    recordId: 'fee-1',
    ...origin,
    playerId: 'p_1',
    basis: 'estimated_transfer_fee',
    minGbp: 10_000_000,
    maxGbp: 15_000_000,
    ...overrides,
  };
}

export function rivalry(overrides: Partial<ClubRivalry> = {}): ClubRivalry {
  return {
    recordId: 'rivalry-1',
    ...origin,
    clubIds: ['c_seller', 'c_target'],
    ...overrides,
  };
}

export const METHODOLOGY = {
  methodologyId: 'synthetic-index',
  version: '1',
  name: 'Synthetic Index',
  description: 'Made up for tests.',
  scaleMin: 0,
  scaleMax: 100,
  materialDifference: 10,
};

export function reputation(
  overrides: Partial<ClubReputationAssessment> = {},
): ClubReputationAssessment {
  return {
    recordId: 'reputation-1',
    ...origin,
    clubId: 'c_seller',
    score: 70,
    methodology: METHODOLOGY,
    ...overrides,
  };
}

export function completedTransfer(
  overrides: Partial<CompletedTransfer> = {},
): CompletedTransfer {
  return {
    recordId: 'transfer-1',
    ...origin,
    playerId: 'p_1',
    fromClubId: 'c_previous',
    toClubId: 'c_seller',
    completedDate: '2026-07-10',
    type: 'permanent',
    ...overrides,
  };
}

export function availabilityReport(
  overrides: Partial<AvailabilityReport> = {},
): AvailabilityReport {
  return {
    recordId: 'availability-1',
    ...origin,
    playerId: 'p_1',
    availability: 'reported_available',
    summary: 'Made up for tests.',
    ...overrides,
  };
}

export function dateOfBirth(
  overrides: Partial<PlayerDateOfBirth> = {},
): PlayerDateOfBirth {
  return {
    recordId: 'dob-1',
    ...origin,
    playerId: 'p_1',
    dateOfBirth: '2003-05-01',
    ...overrides,
  };
}

/** At full strength for ages 20 to 24. */
export function recruitmentProfile(
  overrides: Partial<Omit<ClubRecruitmentProfile, 'agePreference'>> = {},
  agePreference: Partial<AgePreference> = {},
): ClubRecruitmentProfile {
  return {
    profileId: 'synthetic-profile',
    version: '1',
    clubId: 'c_target',
    name: 'Synthetic Profile',
    enabled: true,
    agePreference: {
      preferredMinAge: 20,
      preferredMaxAge: 24,
      strength: 1,
      rationale: 'resale_proxy',
      ...agePreference,
    },
    ...overrides,
  };
}

export function gathered(
  records: Partial<RecruitmentEvidenceRecords> = {},
): RecruitmentEvidence {
  return {
    status: 'found',
    assessedOn: ASSESSED_ON,
    records: { ...noRecruitmentEvidence(), ...records },
  };
}

/** To an unidentified club, unless overridden. */
export function withheldTransfer(
  overrides: Partial<WithheldTransfer> = {},
): WithheldTransfer {
  return {
    recordId: 'withheld',
    source: 'API-Football',
    playerId: 'p_1',
    fromClubId: null,
    toClubId: null,
    completedDate: '2026-07-10',
    ...overrides,
  };
}
