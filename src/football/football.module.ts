import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { FootballIngestionService } from './ingestion/football-ingestion.service.js';
import { FootballDataMapper } from './mapping/football-data.mapper.js';
import { FootballRepository } from './persistence/football.repository.js';
import { PitchApiClient } from './providers/pitch-api.client.js';
import { PlayerAggregationRepository } from './statistics/player-aggregation.repository.js';
import { PlayerStatisticsService } from './statistics/player-statistics.service.js';
import { SquadAnalysisRepository } from './squad/squad-analysis.repository.js';
import { SquadAnalysisService } from './squad/squad-analysis.service.js';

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
    ],
})
export class FootballModule {}
