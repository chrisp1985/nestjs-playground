import type { TransferCandidate } from '../../recruitment/transfer-candidate.dto.js';
import type { TransferAnalysisCriteria } from '../transfer-analysis.dto.js';
import type { RecruitmentEvidenceQuery } from './recruitment-evidence.source.js';

/**
 * The players and clubs one analysis needs evidence about: every candidate
 * that may be ranked, so that it is read in one lookup. Pure.
 */
export function recruitmentEvidenceQuery(
  criteria: Pick<TransferAnalysisCriteria, 'clubId'>,
  candidates: readonly Pick<
    TransferCandidate,
    'playerId' | 'mostRecentObservedClub'
  >[],
): RecruitmentEvidenceQuery {
  const clubIds = candidates.flatMap(({ mostRecentObservedClub }) =>
    mostRecentObservedClub.clubs.map(({ clubId }) => clubId),
  );

  return {
    playerIds: [...new Set(candidates.map(({ playerId }) => playerId))],
    clubIds: [...new Set([criteria.clubId, ...clubIds])],
  };
}
