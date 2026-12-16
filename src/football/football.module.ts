import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { FootballAnalyticsModule } from './football-analytics.module.js';
import { FootballIngestionService } from './ingestion/football-ingestion.service.js';
import { FootballDataMapper } from './mapping/football-data.mapper.js';
import { FootballRepository } from './persistence/football.repository.js';
import { PitchApiClient } from './providers/pitch-api.client.js';

@Module({
    imports: [ConfigModule, FootballAnalyticsModule],
    providers: [
        PitchApiClient,
        FootballDataMapper,
        FootballRepository,
        FootballIngestionService,
    ],
    exports: [
        PitchApiClient,
        FootballDataMapper,
        FootballRepository,
        FootballIngestionService,
        FootballAnalyticsModule,
    ],
})
export class FootballModule {}
