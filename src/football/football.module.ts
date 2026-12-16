import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { FootballIngestionService } from './ingestion/football-ingestion.service.js';
import { FootballDataMapper } from './mapping/football-data.mapper.js';
import { FootballRepository } from './persistence/football.repository.js';
import { PitchApiClient } from './providers/pitch-api.client.js';
import { PlayerAggregationRepository } from './statistics/player-aggregation.repository.js';
import { PlayerStatisticsService } from './statistics/player-statistics.service.js';

@Module({
    imports: [ConfigModule],
    providers: [
        PitchApiClient,
        FootballDataMapper,
        FootballRepository,
        FootballIngestionService,
        PlayerAggregationRepository,
        PlayerStatisticsService,
    ],
    exports: [
        PitchApiClient,
        FootballDataMapper,
        FootballRepository,
        FootballIngestionService,
        PlayerAggregationRepository,
        PlayerStatisticsService,
    ],
})
export class FootballModule {}
