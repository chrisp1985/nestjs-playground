import type { RecruitmentEvidenceRecords } from './recruitment-evidence.types.js';

export interface RecruitmentEvidenceQuery {
  playerIds: readonly string[];
  /** The recruiting club and every club a player may be recruited from. */
  clubIds: readonly string[];
}

/**
 * Where recruitment evidence comes from. Also the injection token: bind
 * another implementation in TransferAnalysisModule to use a provider.
 *
 * One call covers a whole analysis, so an implementation can read in bulk.
 * It returns the records about those players and clubs (a rivalry when both
 * its clubs are listed), and nothing for what it does not know. Records must
 * satisfy the rules of parseRecruitmentEvidenceFile.
 */
export abstract class RecruitmentEvidenceSource {
  abstract findEvidence(
    query: RecruitmentEvidenceQuery,
  ): Promise<RecruitmentEvidenceRecords>;
}
