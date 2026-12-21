import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { FootballAnalyticsModule } from './football-analytics.module.js';
import { FootballIngestionService } from './ingestion/football-ingestion.service.js';
import { FootballCompetitiveContextModule } from './league-results/football-competitive-context.module.js';
import { LeagueResultsIngestionService } from './league-results/league-results-ingestion.service.js';
import { LeagueResultsRepository } from './league-results/league-results.repository.js';
import { FootballDataMapper } from './mapping/football-data.mapper.js';
import { FootballRepository } from './persistence/football.repository.js';
import { PitchApiClient } from './providers/pitch-api.client.js';

@Module({
    imports: [
        ConfigModule,
        FootballAnalyticsModule,
        FootballCompetitiveContextModule,
    ],
    providers: [
        PitchApiClient,
        FootballDataMapper,
        FootballRepository,
        FootballIngestionService,
        LeagueResultsRepository,
        LeagueResultsIngestionService,
    ],
    exports: [
        PitchApiClient,
        FootballDataMapper,
        FootballRepository,
        FootballIngestionService,
        LeagueResultsRepository,
        LeagueResultsIngestionService,
        FootballAnalyticsModule,
        FootballCompetitiveContextModule,
    ],
})
export class FootballModule {}
