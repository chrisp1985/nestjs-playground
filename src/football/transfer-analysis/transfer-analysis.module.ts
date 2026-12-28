import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AgentModule } from '../../agent/agent.module.js';
import { FootballCompetitiveContextModule } from '../league-results/football-competitive-context.module.js';
import { CompetitiveContextAssessmentService } from './competitive-context/competitive-context-assessment.service.js';
import { LeagueStandingsEvidenceService } from './competitive-context/league-standings-evidence.service.js';
import { SuitabilityScoringService } from './scoring/suitability-scoring.service.js';
import {
  DEFAULT_TRANSFER_ANALYSIS_EXECUTION_LIMITS,
  TRANSFER_ANALYSIS_EXECUTION_LIMITS,
} from './transfer-analysis.limits.js';
import {
  TRANSFER_ANALYSIS_PROMPT_CACHING,
  TRANSFER_ANALYSIS_STRUCTURED_OUTPUT,
  TransferAnalysisService,
} from './transfer-analysis.service.js';

/**
 * The transfer analysis workflow. Separate from both football modules so that
 * dependencies run one way:
 *
 *   TransferAnalysisModule -> AgentModule -> FootballAnalyticsModule
 *                          -> FootballCompetitiveContextModule
 *
 * FootballModule (PitchAPI client and ingestion, which can write) is not
 * imported anywhere on those paths.
 */
@Module({
  imports: [AgentModule, FootballCompetitiveContextModule],
  providers: [
    TransferAnalysisService,
    SuitabilityScoringService,
    LeagueStandingsEvidenceService,
    CompetitiveContextAssessmentService,
    {
      provide: TRANSFER_ANALYSIS_EXECUTION_LIMITS,
      useValue: DEFAULT_TRANSFER_ANALYSIS_EXECUTION_LIMITS,
    },
    {
      provide: TRANSFER_ANALYSIS_STRUCTURED_OUTPUT,
      inject: [ConfigService],
      useFactory: (config: ConfigService): boolean =>
        enabledUnlessFalse(
          config.get<unknown>('TRANSFER_ANALYSIS_STRUCTURED_OUTPUT'),
        ),
    },
    {
      provide: TRANSFER_ANALYSIS_PROMPT_CACHING,
      inject: [ConfigService],
      useFactory: (config: ConfigService): boolean =>
        enabledUnlessFalse(
          config.get<unknown>('TRANSFER_ANALYSIS_PROMPT_CACHING'),
        ),
    },
  ],
  exports: [TransferAnalysisService],
})
export class TransferAnalysisModule {}

/** On unless explicitly false: Joi converts the variable, a raw read does not. */
export function enabledUnlessFalse(value: unknown): boolean {
  return value !== false && String(value).trim().toLowerCase() !== 'false';
}
