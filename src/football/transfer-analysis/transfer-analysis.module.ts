import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AgentModule } from '../../agent/agent.module.js';
import { FootballAnalyticsModule } from '../football-analytics.module.js';
import { FootballCompetitiveContextModule } from '../league-results/football-competitive-context.module.js';
import { CompetitiveContextAssessmentService } from './competitive-context/competitive-context-assessment.service.js';
import { LeagueStandingsEvidenceService } from './competitive-context/league-standings-evidence.service.js';
import { TransferFeasibilityService } from './feasibility/transfer-feasibility.service.js';
import {
  DEFAULT_TRANSFER_FEASIBILITY_THRESHOLDS,
  TRANSFER_FEASIBILITY_THRESHOLDS,
} from './feasibility/transfer-feasibility.thresholds.js';
import {
  RecommendationNarrativeService,
  TRANSFER_ANALYSIS_NARRATIVE,
} from './narrative/recommendation-narrative.service.js';
import {
  ClubRecruitmentProfileSource,
  ConfiguredClubRecruitmentProfileSource,
} from './recruitment-preference/club-recruitment-profile.source.js';
import { ApiFootballRecruitmentEvidenceSource } from './recruitment-evidence/api-football-recruitment-evidence.source.js';
import { CombinedRecruitmentEvidenceSource } from './recruitment-evidence/combined-recruitment-evidence.source.js';
import { ConfiguredRecruitmentEvidenceSource } from './recruitment-evidence/configured-recruitment-evidence.source.js';
import { RecruitmentEvidenceService } from './recruitment-evidence/recruitment-evidence.service.js';
import { RecruitmentEvidenceSource } from './recruitment-evidence/recruitment-evidence.source.js';
import { SuitabilityScoringService } from './scoring/suitability-scoring.service.js';
import {
  DEFAULT_RECRUITMENT_POOL_LIMIT,
  RECRUITMENT_POOL_LIMIT,
  RecruitmentPoolService,
} from './selection/recruitment-pool.service.js';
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
 *                          -> FootballAnalyticsModule
 *                          -> FootballCompetitiveContextModule
 *
 * FootballModule (PitchAPI client and ingestion, which can write) is not
 * imported anywhere on those paths, and neither is ApiFootballModule: an
 * analysis only reads what was ingested from API-Football before.
 */
@Module({
  imports: [
    AgentModule,
    FootballAnalyticsModule,
    FootballCompetitiveContextModule,
  ],
  providers: [
    TransferAnalysisService,
    SuitabilityScoringService,
    LeagueStandingsEvidenceService,
    CompetitiveContextAssessmentService,
    RecruitmentEvidenceService,
    ApiFootballRecruitmentEvidenceSource,
    TransferFeasibilityService,
    RecruitmentPoolService,
    RecommendationNarrativeService,
    {
      provide: RECRUITMENT_POOL_LIMIT,
      inject: [ConfigService],
      useFactory: (config: ConfigService): number =>
        Number(
          config.get<unknown>('TRANSFER_ANALYSIS_POOL_LIMIT') ??
            DEFAULT_RECRUITMENT_POOL_LIMIT,
        ),
    },
    {
      provide: TRANSFER_ANALYSIS_NARRATIVE,
      inject: [ConfigService],
      useFactory: (config: ConfigService): boolean =>
        enabledUnlessFalse(config.get<unknown>('TRANSFER_ANALYSIS_NARRATIVE')),
    },
    {
      provide: RecruitmentEvidenceSource,
      inject: [ConfigService, ApiFootballRecruitmentEvidenceSource],
      useFactory: (
        config: ConfigService,
        apiFootball: ApiFootballRecruitmentEvidenceSource,
      ): RecruitmentEvidenceSource =>
        new CombinedRecruitmentEvidenceSource([
          ConfiguredRecruitmentEvidenceSource.fromFile(
            config.get<string>('RECRUITMENT_EVIDENCE_FILE'),
          ),
          apiFootball,
        ]),
    },
    {
      provide: ClubRecruitmentProfileSource,
      inject: [ConfigService],
      useFactory: (config: ConfigService): ClubRecruitmentProfileSource =>
        ConfiguredClubRecruitmentProfileSource.fromFile(
          config.get<string>('RECRUITMENT_PROFILES_FILE'),
        ),
    },
    {
      provide: TRANSFER_FEASIBILITY_THRESHOLDS,
      useValue: DEFAULT_TRANSFER_FEASIBILITY_THRESHOLDS,
    },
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
