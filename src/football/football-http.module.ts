import { Module } from '@nestjs/common';
import { AgentExecutionModule } from '../agent/runs/agent-execution.module.js';
import { FootballClubController } from './clubs/football-club.controller.js';
import { FootballAnalyticsModule } from './football-analytics.module.js';
import { TransferAnalysisSubmissionController } from './transfer-analysis/transfer-analysis-submission.controller.js';

/**
 * The football HTTP API: read-only analytics over locally ingested data, and
 * submission of transfer analyses to the shared agent execution queue.
 *
 * FootballModule (PitchAPI client and ingestion) is not imported: no request
 * served here reaches PitchAPI.
 */
@Module({
  imports: [FootballAnalyticsModule, AgentExecutionModule],
  controllers: [FootballClubController, TransferAnalysisSubmissionController],
})
export class FootballHttpModule {}
