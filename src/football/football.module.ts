import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { FootballDataMapper } from './mapping/football-data.mapper.js';
import { PitchApiClient } from './providers/pitch-api.client.js';

@Module({
    imports: [ConfigModule],
    providers: [PitchApiClient, FootballDataMapper],
    exports: [PitchApiClient, FootballDataMapper],
})
export class FootballModule {}
