import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  RecruitmentEvidenceSource,
  type RecruitmentEvidenceQuery,
} from './recruitment-evidence.source.js';
import {
  noRecruitmentEvidence,
  type RecruitmentEvidenceRecords,
} from './recruitment-evidence.types.js';

/** The recruitment evidence one analysis uses. */
export interface RecruitmentEvidence {
  /** failed: a technical failure, not a finding that nothing is recorded. */
  status: 'found' | 'failed';
  /** UTC date the evidence is judged on, YYYY-MM-DD. */
  assessedOn: string;
  records: RecruitmentEvidenceRecords;
}

/**
 * Reads the recruitment evidence one analysis needs, before its pure
 * assembly: at most one lookup, however many players and clubs. It also fixes
 * the date the evidence's age is measured from.
 */
@Injectable()
export class RecruitmentEvidenceService {
  private readonly logger = new Logger(RecruitmentEvidenceService.name);

  constructor(
    @Inject(RecruitmentEvidenceSource)
    private readonly source: RecruitmentEvidenceSource,
  ) {}

  /**
   * Never rejects: like the league standings, this only supplements a
   * finished analysis.
   */
  async gather({
    playerIds,
    clubIds,
  }: RecruitmentEvidenceQuery): Promise<RecruitmentEvidence> {
    const assessedOn = new Date().toISOString().slice(0, 10);

    if (playerIds.length === 0) {
      return { status: 'found', assessedOn, records: noRecruitmentEvidence() };
    }

    try {
      const records = await this.source.findEvidence({
        playerIds: [...new Set(playerIds)],
        clubIds: [...new Set(clubIds)],
      });

      return { status: 'found', assessedOn, records };
    } catch (error: unknown) {
      this.logger.error(
        'Could not read the recruitment evidence',
        error instanceof Error ? error.stack : String(error),
      );

      return { status: 'failed', assessedOn, records: noRecruitmentEvidence() };
    }
  }
}
