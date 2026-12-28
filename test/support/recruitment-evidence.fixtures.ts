import type { RecruitmentEvidence } from '../../src/football/transfer-analysis/recruitment-evidence/recruitment-evidence.service.js';
import {
  noRecruitmentEvidence,
  type AvailabilityReport,
  type ClubReputationAssessment,
  type ClubRivalry,
  type CompletedTransfer,
  type RecruitmentEvidenceRecords,
  type TransferFeeEstimate,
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

export function gathered(
  records: Partial<RecruitmentEvidenceRecords> = {},
): RecruitmentEvidence {
  return {
    status: 'found',
    assessedOn: ASSESSED_ON,
    records: { ...noRecruitmentEvidence(), ...records },
  };
}
