import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { FootballIngestionService } from './ingestion/football-ingestion.service.js';
import { FootballDataMapper } from './mapping/football-data.mapper.js';
import { FootballRepository } from './persistence/football.repository.js';
import { PitchApiClient } from './providers/pitch-api.client.js';
import { TransferCandidateRepository } from './recruitment/transfer-candidate.repository.js';
import { TransferCandidateService } from './recruitment/transfer-candidate.service.js';
import { PlayerAggregationRepository } from './statistics/player-aggregation.repository.js';
import { PlayerStatisticsService } from './statistics/player-statistics.service.js';
import { SquadAnalysisRepository } from './squad/squad-analysis.repository.js';
import { SquadAnalysisService } from './squad/squad-analysis.service.js';
import { TeamTacticalRepository } from './tactics/team-tactical.repository.js';
import { TeamTacticalService } from './tactics/team-tactical.service.js';

@Module({
    imports: [ConfigModule],
    providers: [
        PitchApiClient,
        FootballDataMapper,
        FootballRepository,
        FootballIngestionService,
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
        PitchApiClient,
        FootballDataMapper,
        FootballRepository,
        FootballIngestionService,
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
export class FootballModule {}
