import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { FootballModule } from '../src/football/football.module.js';
import { PitchApiClient } from '../src/football/providers/pitch-api.client.js';

@Module({
    imports: [
        ConfigModule.forRoot({
            isGlobal: true,
        }),
        FootballModule,
    ],
})
class SmokeTestModule {}

async function main(): Promise<void> {
    const app = await NestFactory.createApplicationContext(
        SmokeTestModule,
    );

    try {
        const client = app.get(PitchApiClient);

        const matches = await client.getPlayedMatches(
            'l_4WFCIZ',
            '2026/2027',
        );

        console.log(`Matches retrieved: ${matches.length}`);

        const match = matches[0];

        if (!match) {
            throw new Error('No matches found');
        }

        console.log(
            `Inspecting ${match.home_team.name} vs ${match.away_team.name}`,
        );

        const lineups = await client.getMatchLineups(match.id);

        const playerStats = await client.getMatchPlayerStats(
            match.id,
        );

        if (Array.isArray(playerStats)) {
            const populatedPlayer = playerStats.find(
                (entry) =>
                    Array.isArray(entry.stats) &&
                    entry.stats.length > 0,
            );

            console.log('\n--- Populated standard player stats ---');

            console.dir(populatedPlayer, {
                depth: null,
                maxArrayLength: null,
            });
        }        

        const advancedStats = await client.getMatchAdvancedStats(
            match.id,
        );

        const advancedPlayerStats =
            await client.getMatchAdvancedPlayerStats(match.id);

        const responses = {
            lineups,
            playerStats,
            advancedStats,
            advancedPlayerStats,
        };

        for (const [name, data] of Object.entries(responses)) {
            console.log(`\n--- ${name} ---`);

            if (Array.isArray(data)) {
                console.log(`Records: ${data.length}`);
                console.dir(data[0], {
                    depth: null,
                    maxArrayLength: 2,
                });
            } else {
                console.dir(data, {
                    depth: null,
                    maxArrayLength: 2,
                });
            }
        }

        console.log(`Matches retrieved: ${matches.length}`);

        console.log(
            'Example match:',
            JSON.stringify(matches[0], null, 2),
        );
    } finally {
        await app.close();
    }
}

main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
});