import { InvalidTransferAnalysisDraftError } from './transfer-analysis-draft.validation.js';
import type { TransferAnalysisCriteria } from './transfer-analysis.dto.js';
import { TransferAnalysisFailedError } from './transfer-analysis.errors.js';
import {
  InvalidTransferAnalysisRequestError,
  InvalidTransferAnalysisResultError,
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

/** Whether another attempt at the same stored request must fail too. */
export function isPermanentTransferAnalysisFailure(error: unknown): boolean {
  return error instanceof InvalidTransferAnalysisRequestError;
}

const MAX_REPORTED_ISSUES = 3;
const MAX_ISSUE_LENGTH = 200;

/**
 * A user-facing description of why an attempt failed outside the agent run
 * itself, for the run's persisted error message and events; null for any
 * other failure, whose details are not exposed.
 *
 * Validation and verification issues are written by the application (they
 * may quote a value the LLM returned), so a few of them are shown, shortened,
 * to make a failed attempt understandable. A defect in the assembly is not
 * the LLM's output, so its issues are not.
 */
export function describeTransferAnalysisFailure(error: unknown): string | null {
  if (error instanceof InvalidTransferAnalysisRequestError) {
    return `Invalid transfer analysis request: ${summariseIssues(error.issues)}`;
  }

  if (error instanceof InvalidTransferAnalysisDraftError) {
    return `The club analysis finished, but its draft failed validation: ${summariseIssues(error.issues)}`;
  }

  if (
    error instanceof TransferAnalysisFailedError &&
    error.code === 'deadline_exceeded'
  ) {
    return 'The club analysis finished, but the analysis ran out of time before the candidates were ranked.';
  }

  if (error instanceof TransferAnalysisFailedError) {
    return `The club analysis finished, but its evidence could not be verified (${error.code}): ${summariseIssues(error.issues)}`;
  }

  if (error instanceof InvalidTransferAnalysisResultError) {
    return 'The candidates were ranked, but the assembled report failed validation.';
  }

  return null;
}

function summariseIssues(issues: readonly string[]): string {
  const shown = issues
    .slice(0, MAX_REPORTED_ISSUES)
    .map((issue) =>
      issue.length > MAX_ISSUE_LENGTH
        ? `${issue.slice(0, MAX_ISSUE_LENGTH - 1)}…`
        : issue,
    );
  const more = issues.length - shown.length;

  return `${shown.join('; ')}${more > 0 ? ` (and ${more} more)` : ''}.`;
}
