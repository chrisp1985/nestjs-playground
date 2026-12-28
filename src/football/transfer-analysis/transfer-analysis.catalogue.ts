import type { ObservedClubService } from '../clubs/observed-club.service.js';
import type { TransferAnalysisCriteria } from './transfer-analysis.dto.js';
import { InvalidTransferAnalysisRequestError } from './transfer-analysis.validation.js';

/**
 * Rejects excluded selling clubs that are not in the local club catalogue: a
 * mistyped id would otherwise exclude nobody without a word. Throws
 * InvalidTransferAnalysisRequestError; a failed lookup is rethrown as it is.
 */
export async function requireKnownExcludedClubs(
  { recruitmentPolicy }: TransferAnalysisCriteria,
  clubs: Pick<ObservedClubService, 'unknownIds'>,
): Promise<void> {
  const unknown = await clubs.unknownIds(
    recruitmentPolicy?.excludedSellingClubIds ?? [],
  );

  if (unknown.length > 0) {
    throw new InvalidTransferAnalysisRequestError([
      `request.recruitmentPolicy.excludedSellingClubIds has clubs that are not in the local club data: ${unknown.join(', ')}`,
    ]);
  }
}
