/**
 * Why an analysis failed after its agent run finished. None of these is a football
 * finding: too little football evidence is a result with the outcome
 * `insufficient_evidence`, not an error.
 *
 * - unverifiable_output: the draft is well-formed, but claims something the
 *   run's evidence does not support, or skipped required evidence.
 * - tool_failure: a tool failed unexpectedly, so missing evidence cannot be
 *   told apart from evidence that does not exist.
 * - inconsistent_evidence: the ingested data changed during the run.
 * - deadline_exceeded: the workflow ran out of time after the club analysis.
 *
 * The other failures have their own errors: an invalid request
 * (InvalidTransferAnalysisRequestError), a malformed draft
 * (InvalidTransferAnalysisDraftError), an agent run failure (as thrown by
 * AgentOrchestrationService), and a defect in the assembly
 * (InvalidTransferAnalysisResultError).
 */
export type TransferAnalysisFailureCode =
  | 'unverifiable_output'
  | 'tool_failure'
  | 'inconsistent_evidence'
  | 'deadline_exceeded';

export class TransferAnalysisFailedError extends Error {
  constructor(
    readonly code: TransferAnalysisFailureCode,
    readonly issues: readonly string[],
  ) {
    super(`Transfer analysis failed (${code}): ${issues.join('; ')}`);
    this.name = 'TransferAnalysisFailedError';
  }
}
