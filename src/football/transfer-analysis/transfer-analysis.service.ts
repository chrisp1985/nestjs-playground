import { Inject, Injectable } from '@nestjs/common';
import { AgentOrchestrationService } from '../../agent/agent-orchestration.service.js';
import { TRANSFER_ASSESSMENT_TOOLS } from '../../agent/agent-tool-sets.js';
import type { AgentEventHandler } from '../../agent/types/agent-event.type.js';
import type { AgentRunUsage } from '../../agent/types/agent-run.type.js';
import { TRANSFER_ANALYSIS_SYSTEM_PROMPT } from './prompts/transfer-analysis.prompt.js';
import { SuitabilityScoringService } from './scoring/suitability-scoring.service.js';
import { decodeTransferAnalysisDraft } from './transfer-analysis-draft.validation.js';
import { assembleTransferAnalysis } from './transfer-analysis.assembly.js';
import type {
  TransferAnalysisCriteria,
  TransferAnalysisRequest,
  TransferAnalysisResult,
} from './transfer-analysis.dto.js';
import {
  toolCallBudget,
  TRANSFER_ANALYSIS_EXECUTION_LIMITS,
  validateExecutionLimits,
  type TransferAnalysisExecutionLimits,
} from './transfer-analysis.limits.js';
import {
  parseTransferAnalysisResult,
  validateTransferAnalysisRequest,
} from './transfer-analysis.validation.js';

export interface TransferAnalysisRun {
  result: TransferAnalysisResult;
  usage: AgentRunUsage;
}

/**
 * The transfer analysis workflow. An agent gathers evidence and proposes
 * candidates; the application then verifies the proposal against what the
 * tools really returned, scores it and builds the report:
 *
 *   request -> agent run -> draft (structure checked) -> evidence verified
 *           -> candidates scored and ranked -> result (validated)
 *
 * Too little football evidence gives a result with the outcome
 * `insufficient_evidence`. Everything else that prevents a trustworthy report
 * throws (see TransferAnalysisFailedError); nothing is retried or repaired.
 *
 * The run's private tool evidence is used here and goes no further.
 */
@Injectable()
export class TransferAnalysisService {
  constructor(
    @Inject(AgentOrchestrationService)
    private readonly agent: Pick<AgentOrchestrationService, 'run'>,
    @Inject(SuitabilityScoringService)
    private readonly scoring: Pick<SuitabilityScoringService, 'score'>,
    @Inject(TRANSFER_ANALYSIS_EXECUTION_LIMITS)
    private readonly limits: TransferAnalysisExecutionLimits,
  ) {
    validateExecutionLimits(limits);
  }

  /** The request is validated at runtime, before anything is started. */
  async analyse(
    request: TransferAnalysisRequest,
    onEvent?: AgentEventHandler,
  ): Promise<TransferAnalysisRun> {
    const criteria = validateTransferAnalysisRequest(request);
    const run = await this.agent.run(
      {
        systemPrompt: TRANSFER_ANALYSIS_SYSTEM_PROMPT,
        userPrompt: userPrompt(criteria, toolCallBudget(this.limits)),
        allowedTools: TRANSFER_ASSESSMENT_TOOLS,
        ...this.limits,
      },
      onEvent,
    );
    const draft = decodeTransferAnalysisDraft(run.response, criteria);
    const result = assembleTransferAnalysis({
      criteria,
      draft,
      run,
      scoring: this.scoring,
    });

    return { result: parseTransferAnalysisResult(result), usage: run.usage };
  }
}

/** JSON, so that no request value can be read as part of the instructions. */
function userPrompt(
  criteria: TransferAnalysisCriteria,
  budget: number,
): string {
  return [
    'Criteria:',
    JSON.stringify(criteria, null, 1),
    '',
    `Tool call budget: ${budget}`,
  ].join('\n');
}
