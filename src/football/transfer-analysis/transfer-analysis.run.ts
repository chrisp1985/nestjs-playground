import type { TransferAnalysisCriteria } from './transfer-analysis.dto.js';
import {
  InvalidTransferAnalysisRequestError,
  validateTransferAnalysisRequest,
} from './transfer-analysis.validation.js';

/*
 * A transfer analysis as a durable agent run (see AgentExecutionWorkerService):
 *
 *   runType    TRANSFER_ANALYSIS_RUN_TYPE
 *   subjectId  the recruiting club's id
 *   request    the normalised TransferAnalysisCriteria
 *   result     the TransferAnalysisRun ({ result, usage })
 */

export const TRANSFER_ANALYSIS_RUN_TYPE = 'football_transfer_analysis';

/**
 * Validates criteria read back from a run before anything is executed. The
 * stored request is re-validated rather than trusted: the database may hold a
 * row written by an older version, or by hand. It must also belong to the
 * run's subject, so the club a run is listed under is the one analysed.
 *
 * Throws InvalidTransferAnalysisRequestError; a stored request cannot change,
 * so the failure is permanent.
 */
export function persistedTransferAnalysisCriteria(run: {
  subjectId: string;
  request: unknown;
}): TransferAnalysisCriteria {
  if (run.request === null || run.request === undefined) {
    throw new InvalidTransferAnalysisRequestError([
      'the run has no stored request',
    ]);
  }

  const criteria = validateTransferAnalysisRequest(run.request);

  if (criteria.clubId !== run.subjectId) {
    throw new InvalidTransferAnalysisRequestError([
      'request.clubId does not match the run subject',
    ]);
  }

  return criteria;
}
