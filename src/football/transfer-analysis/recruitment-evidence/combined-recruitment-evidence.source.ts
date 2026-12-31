import { Logger } from '@nestjs/common';
import {
  RecruitmentEvidenceSource,
  type RecruitmentEvidenceQuery,
} from './recruitment-evidence.source.js';
import {
  noRecruitmentEvidence,
  type RecruitmentEvidenceRecords,
} from './recruitment-evidence.types.js';

/**
 * Several sources side by side. No source outranks another and no record is
 * dropped for disagreeing: conflicts are left to the rules that judge the
 * evidence. Different dates of birth make the age unknown, and different
 * destinations of the latest transfer are reported as conflicting, with every
 * record quoted either way.
 *
 * Fails when any source fails, as the others could then pass for all there
 * is and hide a conflict.
 */
export class CombinedRecruitmentEvidenceSource extends RecruitmentEvidenceSource {
  private readonly logger = new Logger(CombinedRecruitmentEvidenceSource.name);

  constructor(private readonly sources: readonly RecruitmentEvidenceSource[]) {
    super();
  }

  async findEvidence(
    query: RecruitmentEvidenceQuery,
  ): Promise<RecruitmentEvidenceRecords> {
    const found = await Promise.all(
      this.sources.map((source) => source.findEvidence(query)),
    );
    const combined = noRecruitmentEvidence();

    for (const records of found) {
      combined.feeEstimates.push(...records.feeEstimates);
      combined.rivalries.push(...records.rivalries);
      combined.reputationAssessments.push(...records.reputationAssessments);
      combined.completedTransfers.push(...records.completedTransfers);
      combined.withheldTransfers.push(...records.withheldTransfers);
      combined.availabilityReports.push(...records.availabilityReports);
      combined.datesOfBirth.push(...records.datesOfBirth);
    }

    assertUniqueRecordIds(combined);
    this.reportConflicts(combined);

    return combined;
  }

  private reportConflicts({ datesOfBirth }: RecruitmentEvidenceRecords): void {
    const players = new Set(datesOfBirth.map(({ playerId }) => playerId));

    for (const playerId of players) {
      const records = datesOfBirth.filter((item) => item.playerId === playerId);

      if (new Set(records.map(({ dateOfBirth }) => dateOfBirth)).size > 1) {
        this.logger.warn(
          `Different dates of birth are held for player ${playerId}: records ${records.map(({ recordId }) => recordId).join(', ')}`,
        );
      }
    }
  }
}

/** A report cites records by id, so an id must mean one record. */
function assertUniqueRecordIds(records: RecruitmentEvidenceRecords): void {
  const seen = new Set<string>();

  for (const { recordId } of Object.values(records).flat()) {
    if (seen.has(recordId)) {
      throw new Error(
        `Recruitment evidence record id "${recordId}" is used by more than one source`,
      );
    }

    seen.add(recordId);
  }
}
