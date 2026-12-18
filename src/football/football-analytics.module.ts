import { Module } from '@nestjs/common';
import { ObservedClubRepository } from './clubs/observed-club.repository.js';
import { ObservedClubService } from './clubs/observed-club.service.js';
import { TransferCandidateRepository } from './recruitment/transfer-candidate.repository.js';
import { TransferCandidateService } from './recruitment/transfer-candidate.service.js';
import { PlayerAggregationRepository } from './statistics/player-aggregation.repository.js';
import { PlayerStatisticsService } from './statistics/player-statistics.service.js';
import { SquadAnalysisRepository } from './squad/squad-analysis.repository.js';
import { SquadAnalysisService } from './squad/squad-analysis.service.js';
import { TeamTacticalRepository } from './tactics/team-tactical.repository.js';
import { TeamTacticalService } from './tactics/team-tactical.service.js';

/**
 * The read-only football intelligence services over locally ingested data.
 *
 * Separate from FootballModule so that consumers such as the agent tools get
 * the analytics without the PitchAPI client and ingestion, which need
 * PitchAPI configuration and can write. Depends only on the application's
 * TypeORM DataSource.
 */
@Module({
    providers: [
        ObservedClubRepository,
        ObservedClubService,
        PlayerAggregationRepository,
        PlayerStatisticsService,
        SquadAnalysisRepository,
        SquadAnalysisService,
        TeamTacticalRepository,
        TeamTacticalService,
        TransferCandidateRepository,
        TransferCandidateService,
    ],
    exports: [
        ObservedClubRepository,
        ObservedClubService,
        PlayerAggregationRepository,
        PlayerStatisticsService,
        SquadAnalysisRepository,
        SquadAnalysisService,
        TeamTacticalRepository,
        TeamTacticalService,
        TransferCandidateRepository,
        TransferCandidateService,
    ],
})
export class FootballAnalyticsModule {}
