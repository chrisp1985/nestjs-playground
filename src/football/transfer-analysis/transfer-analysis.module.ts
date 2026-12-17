import { Module } from '@nestjs/common';
import { AgentModule } from '../../agent/agent.module.js';
import { SuitabilityScoringService } from './scoring/suitability-scoring.service.js';
import {
  DEFAULT_TRANSFER_ANALYSIS_EXECUTION_LIMITS,
  TRANSFER_ANALYSIS_EXECUTION_LIMITS,
} from './transfer-analysis.limits.js';
import { TransferAnalysisService } from './transfer-analysis.service.js';

/**
 * The transfer analysis workflow. Separate from both football modules so that
 * dependencies run one way:
 *
 *   TransferAnalysisModule -> AgentModule -> FootballAnalyticsModule
 *
 * FootballModule (PitchAPI client and ingestion, which can write) is not
 * imported anywhere on that path.
 */
@Module({
  imports: [AgentModule],
  providers: [
    TransferAnalysisService,
    SuitabilityScoringService,
    {
      provide: TRANSFER_ANALYSIS_EXECUTION_LIMITS,
      useValue: DEFAULT_TRANSFER_ANALYSIS_EXECUTION_LIMITS,
    },
  ],
  exports: [TransferAnalysisService],
})
export class TransferAnalysisModule {}
