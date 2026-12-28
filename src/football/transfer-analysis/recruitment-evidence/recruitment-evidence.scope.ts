import type { TransferAnalysisDraft } from '../transfer-analysis-draft.dto.js';
import type { TransferAnalysisCriteria } from '../transfer-analysis.dto.js';
import {
  proposedCandidates,
  type AgentRunEvidence,
} from '../transfer-analysis.evidence.js';
import type { RecruitmentEvidenceQuery } from './recruitment-evidence.source.js';

/**
 * The players and clubs one analysis may need evidence about, so that it can
 * be read in one lookup before the assembly. Pure.
 */
export function recruitmentEvidenceQuery(
  criteria: TransferAnalysisCriteria,
  draft: TransferAnalysisDraft,
  run: AgentRunEvidence,
): RecruitmentEvidenceQuery {
  const candidates = proposedCandidates(criteria, draft, run);
  const clubIds = candidates.flatMap(({ mostRecentObservedClub }) =>
    mostRecentObservedClub.clubs.map(({ clubId }) => clubId),
  );

  return {
    playerIds: [...new Set(candidates.map(({ playerId }) => playerId))],
    clubIds: [...new Set([criteria.clubId, ...clubIds])],
  };
}
