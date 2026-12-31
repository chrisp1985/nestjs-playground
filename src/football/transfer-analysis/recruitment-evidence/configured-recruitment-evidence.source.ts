import { readFileSync } from 'node:fs';
import {
  InvalidRecruitmentEvidenceError,
  parseRecruitmentEvidenceFile,
} from './recruitment-evidence.file.js';
import {
  RecruitmentEvidenceSource,
  type RecruitmentEvidenceQuery,
} from './recruitment-evidence.source.js';
import {
  noRecruitmentEvidence,
  type RecruitmentEvidenceRecords,
} from './recruitment-evidence.types.js';

/**
 * Serves records somebody entered with their source, held in memory. Without
 * any, which is the default, every lookup finds nothing.
 */
export class ConfiguredRecruitmentEvidenceSource extends RecruitmentEvidenceSource {
  constructor(
    private readonly records: RecruitmentEvidenceRecords = noRecruitmentEvidence(),
  ) {
    super();
  }

  /**
   * Loads the file named by RECRUITMENT_EVIDENCE_FILE, or nothing when it is
   * not set. A file that is set but unreadable or invalid throws, so the
   * application does not start and present its evidence as missing.
   */
  static fromFile(path: string | undefined) {
    if (!path?.trim()) {
      return new ConfiguredRecruitmentEvidenceSource();
    }

    let decoded: unknown;

    try {
      decoded = JSON.parse(readFileSync(path.trim(), 'utf8'));
    } catch (error: unknown) {
      throw new InvalidRecruitmentEvidenceError([
        `RECRUITMENT_EVIDENCE_FILE could not be read as JSON: ${error instanceof Error ? error.message : String(error)}`,
      ]);
    }

    return new ConfiguredRecruitmentEvidenceSource(
      parseRecruitmentEvidenceFile(decoded),
    );
  }

  async findEvidence(
    query: RecruitmentEvidenceQuery,
  ): Promise<RecruitmentEvidenceRecords> {
    const players = new Set(query.playerIds);
    const clubs = new Set(query.clubIds);
    const ofPlayer = ({ playerId }: { playerId: string }) =>
      players.has(playerId);

    return {
      feeEstimates: this.records.feeEstimates.filter(ofPlayer),
      rivalries: this.records.rivalries.filter(({ clubIds }) =>
        clubIds.every((clubId) => clubs.has(clubId)),
      ),
      reputationAssessments: this.records.reputationAssessments.filter(
        ({ clubId }) => clubs.has(clubId),
      ),
      completedTransfers: this.records.completedTransfers.filter(ofPlayer),
      withheldTransfers: this.records.withheldTransfers.filter(ofPlayer),
      availabilityReports: this.records.availabilityReports.filter(ofPlayer),
      datesOfBirth: this.records.datesOfBirth.filter(ofPlayer),
    };
  }
}
