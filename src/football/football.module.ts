import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PitchApiClient } from './providers/pitch-api.client.js';

@Module({
    imports: [ConfigModule],
    providers: [PitchApiClient],
    exports: [PitchApiClient],
})
export class FootballModule {}