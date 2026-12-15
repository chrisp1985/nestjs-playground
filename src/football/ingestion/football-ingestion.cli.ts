import { readFile } from 'node:fs/promises';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { databaseConfig } from '../../config/database.config.js';
import { footballIngestionEnvValidationSchema } from '../../config/env.validation.js';
import { buildTypeOrmOptions } from '../../config/typeorm.config.js';
import type { FootballLeague } from '../football-data.types.js';
import { FootballModule } from '../football.module.js';
import {
    FOOTBALL_INGESTION_USAGE,
    FootballIngestionArgsError,
    findLeagueInCatalogue,
    parseFootballIngestionArgs,
    type FootballIngestionArgs,
} from './football-ingestion.args.js';
import { FootballIngestionService } from './football-ingestion.service.js';

/*
 * Standalone football ingestion runner. Boots only configuration, the
 * database connection (the application's own options, never synchronising
 * the schema) and the football module: no HTTP server and no queue consumers.
 *
 *   node dist/football/ingestion/football-ingestion.cli.js --help
 *
 * Exit code 0 when every selected match was stored, 1 otherwise.
 */

@Module({
    imports: [
        ConfigModule.forRoot({
            isGlobal: true,
            cache: true,
            load: [databaseConfig],
            validationSchema: footballIngestionEnvValidationSchema,
        }),
        TypeOrmModule.forRootAsync({
            inject: [databaseConfig.KEY],
            useFactory: buildTypeOrmOptions,
        }),
        FootballModule,
    ],
})
class FootballIngestionCliModule {}

async function resolveLeague(
    args: FootballIngestionArgs,
): Promise<FootballLeague> {
    if (args.explicitLeague) {
        return args.explicitLeague;
    }

    const path = args.leagueCataloguePath!;
    let catalogue: unknown;

    try {
        catalogue = JSON.parse(await readFile(path, 'utf8'));
    } catch (error) {
        throw new FootballIngestionArgsError(
            `Cannot read league catalogue ${path}: ${
                error instanceof Error ? error.message : String(error)
            }`,
        );
    }

    return findLeagueInCatalogue(catalogue, args.leagueId);
}

async function main(): Promise<void> {
    const parsed = parseFootballIngestionArgs(process.argv.slice(2));

    if (parsed.help) {
        console.log(FOOTBALL_INGESTION_USAGE);
        return;
    }

    // Arguments and league metadata are checked before anything connects.
    const league = await resolveLeague(parsed);

    const app = await NestFactory.createApplicationContext(
        FootballIngestionCliModule,
        { abortOnError: false },
    );

    try {
        const summary = await app.get(FootballIngestionService).ingest({
            league,
            season: parsed.season,
            limit: parsed.limit,
            refresh: parsed.refresh,
        });

        console.log(JSON.stringify(summary, null, 2));

        if (summary.failed > 0 || summary.stoppedEarly !== null) {
            process.exitCode = 1;
        }
    } finally {
        await app.close();
    }
}

main().catch((error: unknown) => {
    if (error instanceof FootballIngestionArgsError) {
        console.error(`${error.message}\n\n${FOOTBALL_INGESTION_USAGE}`);
    } else {
        console.error(
            error instanceof Error ? `${error.name}: ${error.message}` : error,
        );
    }

    process.exitCode = 1;
});
