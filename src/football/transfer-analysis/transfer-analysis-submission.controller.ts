import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
} from '@nestjs/common';
import { AgentExecutionSubmissionService } from '../../agent/runs/agent-execution-submission.service.js';
import { ObservedClubService } from '../clubs/observed-club.service.js';
import { requireKnownExcludedClubs } from './transfer-analysis.catalogue.js';
import type { TransferAnalysisCriteria } from './transfer-analysis.dto.js';
import { TRANSFER_ANALYSIS_RUN_TYPE } from './transfer-analysis.run.js';
import {
  InvalidTransferAnalysisRequestError,
  validateTransferAnalysisRequest,
} from './transfer-analysis.validation.js';

/**
 * Queues a transfer analysis as a durable agent run. Progress and the result
 * are read through /agent-runs/:runId (and its events and stream).
 */
@Controller('football')
export class TransferAnalysisSubmissionController {
  constructor(
    private readonly submission: AgentExecutionSubmissionService,
    private readonly clubs: ObservedClubService,
  ) {}

  /**
   * The body is validated by validateTransferAnalysisRequest, not by the
   * global ValidationPipe: typed `unknown`, it reaches the handler unchanged.
   * Nothing is stored or queued for an invalid request.
   */
  @Post('transfer-analyses')
  @HttpCode(HttpStatus.ACCEPTED)
  async submit(@Body() body: unknown) {
    const criteria = await this.validRequest(body);

    return this.submission.submit(
      TRANSFER_ANALYSIS_RUN_TYPE,
      criteria.clubId,
      criteria,
    );
  }

  private async validRequest(body: unknown): Promise<TransferAnalysisCriteria> {
    try {
      const criteria = validateTransferAnalysisRequest(body);

      await requireKnownExcludedClubs(criteria, this.clubs);

      return criteria;
    } catch (error: unknown) {
      if (error instanceof InvalidTransferAnalysisRequestError) {
        throw new BadRequestException({ message: [...error.issues] });
      }

      throw error;
    }
  }
}
