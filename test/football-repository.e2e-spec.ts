import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import {
    afterAll,
    afterEach,
    beforeAll,
    describe,
    expect,
    it,
} from 'vitest';
import { DataSource } from 'typeorm';

import type {
    FootballLeague,
    FootballMatchDataset,
    FootballPlayerStats,
} from '../src/football/football-data.types.js';
import {
    FootballDatasetMismatchError,
    FootballRepository,
} from '../src/football/persistence/football.repository.js';

/*
 * Runs against the docker Postgres (db/init/10-football-recruitment.sql).
 * Every identifier carries a per-run prefix, and only rows with that prefix
 * are deleted afterwards, so existing data is never touched.
 */
describe('FootballRepository (integration)', () => {
    const prefix = `itest-${randomUUID().slice(0, 8)}-`;
    const id = (name: string) => `${prefix}${name}`;

    let dataSource: DataSource;
    let repository: FootballRepository;

    const league: FootballLeague = {
        leagueId: id('league'),
        name: 'Synthetic League',
        country: 'Testland',
    };

    beforeAll(async () => {
        dataSource = new DataSource({
            type: 'postgres',
            host: process.env.DB_HOST,
            port: Number(process.env.DB_PORT),
            database: process.env.DB_NAME,
            username: process.env.DB_USER,
            password: process.env.DB_PASSWORD,
            synchronize: false,
        });

        await dataSource.initialize();

        repository = new FootballRepository(dataSource);
    });

    afterEach(async () => {
        const like = `${prefix}%`;

        await dataSource.transaction(async (manager) => {
            for (const table of [
                'football_player_stats',
                'football_lineups',
                'football_team_stats',
                'football_matches',
            ]) {
                await manager.query(
                    `DELETE FROM ${table} WHERE match_id LIKE $1`,
                    [like],
                );
            }

            await manager.query(
                `DELETE FROM football_players WHERE player_id LIKE $1`,
                [like],
            );
            await manager.query(
                `DELETE FROM football_clubs WHERE club_id LIKE $1`,
                [like],
            );
            await manager.query(
                `DELETE FROM football_leagues WHERE league_id LIKE $1`,
                [like],
            );
        });
    });

    afterAll(async () => {
        if (dataSource?.isInitialized) {
            await dataSource.destroy();
        }
    });

    // --- Fixtures ------------------------------------------------------------

    /**
     * A finished match between two clubs. Home has a starter, a substitute
     * and a goalkeeper; away has one starter. The values deliberately mix
     * nulls, zeros, fractions and nested JSON.
     */
    function buildDataset(matchName = 'match-1'): FootballMatchDataset {
        const matchId = id(matchName);
        const home = id('club-home');
        const away = id('club-away');

        const stats = (
            playerName: string,
            clubId: string,
            overrides: Partial<FootballPlayerStats> = {},
        ): FootballPlayerStats => ({
            matchId,
            playerId: id(playerName),
            clubId,
            minutesPlayed: 90,
            advancedMinutesPlayed: 90,
            goals: 0,
            assists: 0,
            rating: 6.8,
            expectedGoals: 0,
            expectedAssists: 0.07,
            standardStats: [
                {
                    key: 'top_stats',
                    title: 'Top stats',
                    stats: [
                        {
                            key: 'minutes_played',
                            label: 'Minutes played',
                            type: 'integer',
                            value: 90,
                        },
                        {
                            key: 'accurate_passes',
                            label: 'Accurate passes',
                            type: 'fraction',
                            value: 49,
                            total: 55,
                        },
                        {
                            key: null,
                            label: 'Unlabelled',
                            type: 'integer',
                            value: null,
                        },
                    ],
                },
            ],
            advancedStats: {
                shirt_number: '9',
                minutes_played: 90,
                actions: 0,
                passing: { completed: 0, attempted: 3, accuracy: null },
                goalkeeping: null,
            },
            ...overrides,
        });

        return {
            match: {
                matchId,
                leagueId: league.leagueId,
                season: '2026/2027',
                kickoffAt: new Date('2026-08-21T19:00:00.000Z'),
                status: 'finished',
                homeClubId: home,
                awayClubId: away,
                homeScore: 0,
                awayScore: 1,
            },
            clubs: [
                {
                    clubId: home,
                    name: 'Home Town',
                    imageUrl: 'https://img.test/home.png',
                },
                { clubId: away, name: 'Away City', imageUrl: null },
            ],
            players: [
                {
                    playerId: id('striker'),
                    name: 'Synthetic Striker',
                    imageUrl: 'https://img.test/striker.png',
                },
                { playerId: id('sub'), name: 'Synthetic Sub', imageUrl: null },
                { playerId: id('keeper'), name: 'Synthetic Keeper', imageUrl: null },
                { playerId: id('winger'), name: 'Synthetic Winger', imageUrl: null },
            ],
            teamStats: [
                {
                    matchId,
                    clubId: home,
                    formation: '4-3-3',
                    coachName: 'Coach Home',
                    lineupConfirmed: true,
                    advancedStats: {
                        actions: 512,
                        possession_value: { total: 0, per_action: -0.0012 },
                        tempo: { passes_per_minute: null },
                    },
                },
                {
                    matchId,
                    clubId: away,
                    formation: null,
                    coachName: null,
                    lineupConfirmed: null,
                    advancedStats: null,
                },
            ],
            lineups: [
                {
                    matchId,
                    playerId: id('striker'),
                    clubId: home,
                    isStarter: true,
                    positionId: 9,
                    shirtNumber: '9',
                    isCaptain: true,
                    pitchX: 0,
                    pitchY: 0.5,
                },
                {
                    matchId,
                    playerId: id('keeper'),
                    clubId: home,
                    isStarter: true,
                    positionId: 0,
                    shirtNumber: '1',
                    isCaptain: false,
                    pitchX: 0.05,
                    pitchY: 0.5,
                },
                {
                    matchId,
                    playerId: id('sub'),
                    clubId: home,
                    isStarter: false,
                    positionId: null,
                    shirtNumber: null,
                    isCaptain: null,
                    pitchX: null,
                    pitchY: null,
                },
                {
                    matchId,
                    playerId: id('winger'),
                    clubId: away,
                    isStarter: true,
                    positionId: 11,
                    shirtNumber: '11',
                    isCaptain: null,
                    pitchX: 0.8,
                    pitchY: 0.1,
                },
            ],
            playerStats: [
                stats('striker', home),
                stats('keeper', home, {
                    rating: null,
                    expectedGoals: null,
                    expectedAssists: null,
                    standardStats: [],
                    advancedStats: {
                        shirt_number: '1',
                        minutes_played: 90,
                        actions: 40,
                        goalkeeping: { saves: 0, goals_prevented: -0.4 },
                    },
                }),
                stats('sub', home, {
                    minutesPlayed: 0,
                    advancedMinutesPlayed: null,
                    goals: null,
                    assists: null,
                    rating: null,
                    expectedGoals: null,
                    expectedAssists: null,
                    standardStats: null,
                    advancedStats: null,
                }),
                stats('winger', away, { goals: 1, rating: 7.45 }),
            ],
        };
    }

    // --- Reading back --------------------------------------------------------

    async function count(table: string, column: string): Promise<number> {
        const [row] = await dataSource.query(
            `SELECT COUNT(*)::int AS n FROM ${table} WHERE ${column} LIKE $1`,
            [`${prefix}%`],
        );

        return row.n;
    }

    async function countAll() {
        return {
            leagues: await count('football_leagues', 'league_id'),
            clubs: await count('football_clubs', 'club_id'),
            players: await count('football_players', 'player_id'),
            matches: await count('football_matches', 'match_id'),
            teamStats: await count('football_team_stats', 'match_id'),
            lineups: await count('football_lineups', 'match_id'),
            playerStats: await count('football_player_stats', 'match_id'),
        };
    }

    /** Everything stored for one match, in the dataset's camelCase shape. */
    async function readMatch(matchId: string) {
        const [match] = await dataSource.query(
            `SELECT
                match_id AS "matchId",
                league_id AS "leagueId",
                season,
                kickoff_at AS "kickoffAt",
                status,
                home_club_id AS "homeClubId",
                away_club_id AS "awayClubId",
                home_score AS "homeScore",
                away_score AS "awayScore"
            FROM football_matches WHERE match_id = $1`,
            [matchId],
        );

        const teamStats = await dataSource.query(
            `SELECT
                match_id AS "matchId",
                club_id AS "clubId",
                formation,
                coach_name AS "coachName",
                lineup_confirmed AS "lineupConfirmed",
                advanced_stats AS "advancedStats"
            FROM football_team_stats WHERE match_id = $1
            ORDER BY club_id`,
            [matchId],
        );

        const lineups = await dataSource.query(
            `SELECT
                match_id AS "matchId",
                player_id AS "playerId",
                club_id AS "clubId",
                is_starter AS "isStarter",
                position_id AS "positionId",
                shirt_number AS "shirtNumber",
                is_captain AS "isCaptain",
                pitch_x AS "pitchX",
                pitch_y AS "pitchY"
            FROM football_lineups WHERE match_id = $1
            ORDER BY player_id`,
            [matchId],
        );

        const playerStats = await dataSource.query(
            `SELECT
                match_id AS "matchId",
                player_id AS "playerId",
                club_id AS "clubId",
                minutes_played AS "minutesPlayed",
                advanced_minutes_played AS "advancedMinutesPlayed",
                goals,
                assists,
                rating,
                expected_goals AS "expectedGoals",
                expected_assists AS "expectedAssists",
                standard_stats AS "standardStats",
                advanced_stats AS "advancedStats"
            FROM football_player_stats WHERE match_id = $1
            ORDER BY player_id`,
            [matchId],
        );

        return { match, teamStats, lineups, playerStats };
    }

    async function readShared() {
        const leagues = await dataSource.query(
            `SELECT league_id AS "leagueId", name, country
            FROM football_leagues WHERE league_id LIKE $1 ORDER BY league_id`,
            [`${prefix}%`],
        );
        const clubs = await dataSource.query(
            `SELECT club_id AS "clubId", name, image_url AS "imageUrl"
            FROM football_clubs WHERE club_id LIKE $1 ORDER BY club_id`,
            [`${prefix}%`],
        );
        const players = await dataSource.query(
            `SELECT player_id AS "playerId", name, image_url AS "imageUrl"
            FROM football_players WHERE player_id LIKE $1 ORDER BY player_id`,
            [`${prefix}%`],
        );

        return { leagues, clubs, players };
    }

    /** The dataset as it should read back: sorted like readMatch. */
    function expected(dataset: FootballMatchDataset) {
        const byKey = <T>(key: (row: T) => string) => (a: T, b: T) =>
            key(a).localeCompare(key(b));

        return {
            match: dataset.match,
            teamStats: [...dataset.teamStats].sort(byKey((r) => r.clubId)),
            lineups: [...dataset.lineups].sort(byKey((r) => r.playerId)),
            playerStats: [...dataset.playerStats].sort(
                byKey((r) => r.playerId),
            ),
        };
    }

    function playerStatsFor(
        dataset: FootballMatchDataset,
        playerName: string,
    ): FootballPlayerStats {
        return dataset.playerStats.find(
            (row) => row.playerId === id(playerName),
        )!;
    }

    // --- Tests ---------------------------------------------------------------

    it('persists a complete match dataset across all seven tables', async () => {
        const dataset = buildDataset();

        await repository.saveMatch(league, dataset);

        expect(await countAll()).toEqual({
            leagues: 1,
            clubs: 2,
            players: 4,
            matches: 1,
            teamStats: 2,
            lineups: 4,
            playerStats: 4,
        });

        expect(await readMatch(dataset.match.matchId)).toEqual(
            expected(dataset),
        );

        const shared = await readShared();
        expect(shared.leagues).toEqual([league]);
        expect(shared.clubs).toEqual(
            expect.arrayContaining(dataset.clubs),
        );
        expect(shared.players).toEqual(
            expect.arrayContaining(dataset.players),
        );

        const [{ ingested_at }] = await dataSource.query(
            `SELECT ingested_at FROM football_matches WHERE match_id = $1`,
            [dataset.match.matchId],
        );
        expect(ingested_at).toBeInstanceOf(Date);
    });

    it('preserves nulls, zeros, timestamps and JSONB statistics exactly', async () => {
        const dataset = buildDataset();

        await repository.saveMatch(league, dataset);

        const stored = await readMatch(dataset.match.matchId);
        const storedStats = (name: string) =>
            stored.playerStats.find(
                (row: FootballPlayerStats) => row.playerId === id(name),
            );

        expect(stored.match.kickoffAt.toISOString()).toBe(
            '2026-08-21T19:00:00.000Z',
        );
        expect(stored.match.homeScore).toBe(0);

        // Null JSONB is SQL NULL, distinct from an empty array.
        expect(storedStats('sub').standardStats).toBeNull();
        expect(storedStats('sub').advancedStats).toBeNull();
        expect(storedStats('keeper').standardStats).toEqual([]);

        // Zero is never turned into null and null never into zero.
        expect(storedStats('sub').minutesPlayed).toBe(0);
        expect(storedStats('sub').goals).toBeNull();
        expect(storedStats('striker').expectedGoals).toBe(0);
        expect(storedStats('striker').expectedAssists).toBe(0.07);
        expect(storedStats('winger').rating).toBe(7.45);

        const [nulls] = await dataSource.query(
            `SELECT
                (SELECT advanced_stats IS NULL FROM football_team_stats
                    WHERE match_id = $1 AND club_id = $2) AS team_json_null,
                (SELECT standard_stats IS NULL FROM football_player_stats
                    WHERE match_id = $1 AND player_id = $3) AS player_json_null,
                (SELECT jsonb_typeof(standard_stats) FROM football_player_stats
                    WHERE match_id = $1 AND player_id = $4) AS keeper_json_type,
                (SELECT pitch_x FROM football_lineups
                    WHERE match_id = $1 AND player_id = $5) AS striker_pitch_x`,
            [
                dataset.match.matchId,
                id('club-away'),
                id('sub'),
                id('keeper'),
                id('striker'),
            ],
        );

        expect(nulls).toEqual({
            team_json_null: true,
            player_json_null: true,
            keeper_json_type: 'array',
            striker_pitch_x: 0,
        });

        // Nested JSON keeps its nulls, zeros, negatives and fraction totals.
        expect(storedStats('striker').standardStats[0].stats).toEqual([
            {
                key: 'minutes_played',
                label: 'Minutes played',
                type: 'integer',
                value: 90,
            },
            {
                key: 'accurate_passes',
                label: 'Accurate passes',
                type: 'fraction',
                value: 49,
                total: 55,
            },
            { key: null, label: 'Unlabelled', type: 'integer', value: null },
        ]);
        expect(storedStats('keeper').advancedStats.goalkeeping).toEqual({
            saves: 0,
            goals_prevented: -0.4,
        });
    });

    it('re-imports the same dataset without creating duplicates', async () => {
        const dataset = buildDataset();

        await repository.saveMatch(league, dataset);
        const firstCounts = await countAll();
        const firstShared = await readShared();

        await repository.saveMatch(league, dataset);
        await repository.saveMatch(league, buildDataset());

        expect(await countAll()).toEqual(firstCounts);
        expect(await readShared()).toEqual(firstShared);
        expect(await readMatch(dataset.match.matchId)).toEqual(
            expected(dataset),
        );
    });

    it('applies corrected provider statistics on re-import', async () => {
        await repository.saveMatch(league, buildDataset());

        const corrected = buildDataset();
        corrected.match.homeScore = 1;
        corrected.teamStats[0].advancedStats = {
            actions: 530,
            possession_value: { total: 0.4 },
        };
        corrected.teamStats[1].formation = '3-5-2';
        corrected.lineups[0].pitchX = 0.12;
        Object.assign(playerStatsFor(corrected, 'striker'), {
            goals: 1,
            rating: 8.1,
            expectedGoals: 0.76,
        });
        // A previously reported value can be withdrawn by the provider.
        playerStatsFor(corrected, 'winger').rating = null;
        corrected.clubs[1].name = 'Away City FC';

        await repository.saveMatch(league, corrected);

        expect(await readMatch(corrected.match.matchId)).toEqual(
            expected(corrected),
        );
        expect((await readShared()).clubs).toContainEqual(corrected.clubs[1]);
    });

    it('updates ingested_at on every import', async () => {
        const dataset = buildDataset();
        const ingestedAt = async (): Promise<Date> =>
            (
                await dataSource.query(
                    `SELECT ingested_at FROM football_matches WHERE match_id = $1`,
                    [dataset.match.matchId],
                )
            )[0].ingested_at;

        await repository.saveMatch(league, dataset);
        const first = await ingestedAt();

        await repository.saveMatch(league, dataset);

        expect((await ingestedAt()).getTime()).toBeGreaterThan(
            first.getTime(),
        );
    });

    it('removes lineup and statistics rows that a re-import no longer contains', async () => {
        await repository.saveMatch(league, buildDataset());

        const reduced = buildDataset();
        reduced.lineups = reduced.lineups.filter(
            (row) => row.playerId !== id('sub'),
        );
        reduced.playerStats = reduced.playerStats.filter(
            (row) =>
                row.playerId !== id('sub') && row.playerId !== id('keeper'),
        );

        await repository.saveMatch(league, reduced);

        const stored = await readMatch(reduced.match.matchId);

        expect(stored).toEqual(expected(reduced));
        expect(stored.lineups).toHaveLength(3);
        expect(stored.playerStats).toHaveLength(2);

        // The player records themselves are shared and stay in place.
        expect(await count('football_players', 'player_id')).toBe(4);
    });

    it('keeps shared clubs and players intact across matches', async () => {
        const first = buildDataset('match-1');
        const second = buildDataset('match-2');
        second.match.kickoffAt = new Date('2026-08-28T14:00:00.000Z');
        // The second match reports no images: it must not erase them.
        second.clubs.forEach((club) => (club.imageUrl = null));
        second.players.forEach((player) => (player.imageUrl = null));

        await repository.saveMatch(league, first);
        await repository.saveMatch(league, second);

        expect(await countAll()).toEqual({
            leagues: 1,
            clubs: 2,
            players: 4,
            matches: 2,
            teamStats: 4,
            lineups: 8,
            playerStats: 8,
        });

        const shared = await readShared();
        expect(shared.clubs).toContainEqual({
            clubId: id('club-home'),
            name: 'Home Town',
            imageUrl: 'https://img.test/home.png',
        });
        expect(shared.players).toContainEqual({
            playerId: id('striker'),
            name: 'Synthetic Striker',
            imageUrl: 'https://img.test/striker.png',
        });

        // Replacing one match's snapshot leaves the other match untouched.
        const reduced = buildDataset('match-1');
        reduced.lineups = reduced.lineups.filter(
            (row) => row.playerId !== id('striker'),
        );
        reduced.playerStats = reduced.playerStats.filter(
            (row) => row.playerId !== id('striker'),
        );

        await repository.saveMatch(league, reduced);

        expect(await readMatch(second.match.matchId)).toEqual(
            expected(second),
        );
        expect(await readMatch(reduced.match.matchId)).toEqual(
            expected(reduced),
        );
        expect(await count('football_players', 'player_id')).toBe(4);
    });

    it('rolls back every write when a later statement fails', async () => {
        const original = buildDataset();
        await repository.saveMatch(league, original);
        const sharedBefore = await readShared();

        // Shared records, the match and the deletes all run before the
        // player statistics insert, which violates the minutes CHECK.
        const failing = buildDataset();
        failing.clubs[0].name = 'Renamed Club';
        failing.players[0].name = 'Renamed Player';
        failing.match.homeScore = 5;
        failing.lineups = failing.lineups.slice(0, 1);
        playerStatsFor(failing, 'keeper').minutesPlayed = -1;

        await expect(
            repository.saveMatch(
                { ...league, name: 'Renamed League' },
                failing,
            ),
        ).rejects.toThrow(/check constraint/i);

        expect(await readShared()).toEqual(sharedBefore);
        expect(await readMatch(original.match.matchId)).toEqual(
            expected(original),
        );
    });

    it('leaves no trace of a first import that fails', async () => {
        const failing = buildDataset();
        playerStatsFor(failing, 'winger').advancedMinutesPlayed = -5;

        await expect(repository.saveMatch(league, failing)).rejects.toThrow(
            /check constraint/i,
        );

        expect(await countAll()).toEqual({
            leagues: 0,
            clubs: 0,
            players: 0,
            matches: 0,
            teamStats: 0,
            lineups: 0,
            playerStats: 0,
        });
    });

    it('serialises concurrent imports of the same match', async () => {
        // Each variant has a different set of lineup and statistics rows, so
        // any interleaving would leave a mixture or a duplicate-key failure.
        const variants = Array.from({ length: 6 }, (_, index) => {
            const dataset = buildDataset();
            const keep = (playerId: string) =>
                index % 2 === 0 || playerId !== id('sub');

            dataset.match.homeScore = index;
            dataset.lineups = dataset.lineups.filter((row) =>
                keep(row.playerId),
            );
            dataset.playerStats = dataset.playerStats
                .filter((row) => keep(row.playerId))
                .map((row) => ({ ...row, goals: index }));

            return dataset;
        });

        const results = await Promise.allSettled(
            variants.map((dataset) => repository.saveMatch(league, dataset)),
        );

        expect(results.map((result) => result.status)).toEqual(
            variants.map(() => 'fulfilled'),
        );

        const stored = await readMatch(variants[0].match.matchId);
        const winner = variants[stored.match.homeScore];

        expect(stored).toEqual(expected(winner));
        expect(await countAll()).toMatchObject({
            matches: 1,
            teamStats: 2,
            lineups: winner.lineups.length,
            playerStats: winner.playerStats.length,
        });
    });

    // The test above checks the outcome, but imports of one league also queue
    // on the league row's upsert lock. This test pins the per-match advisory
    // lock itself, which is the guarantee the repository relies on.
    it('holds the match lock until the importing transaction ends', async () => {
        const dataset = buildDataset();
        const runner = dataSource.createQueryRunner();
        await runner.connect();

        try {
            await runner.startTransaction();
            await runner.query(
                `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
                [`football_match:${dataset.match.matchId}`],
            );

            let finished = false;
            const pending = repository
                .saveMatch(league, dataset)
                .then(() => (finished = true));

            await new Promise((resolve) => setTimeout(resolve, 300));
            expect(finished).toBe(false);
            expect(await count('football_matches', 'match_id')).toBe(0);

            await runner.commitTransaction();
            await pending;

            expect(finished).toBe(true);
        } finally {
            await runner.release();
        }
    });

    it('finds ingested match ids for the requested league and season only', async () => {
        const first = buildDataset('match-1');
        const second = buildDataset('match-2');
        const otherSeason = buildDataset('match-3');
        otherSeason.match.season = '2025/2026';

        for (const dataset of [first, second, otherSeason]) {
            await repository.saveMatch(league, dataset);
        }

        expect(
            await repository.findIngestedMatchIds(league.leagueId, '2026/2027'),
        ).toEqual(new Set([first.match.matchId, second.match.matchId]));

        expect(
            await repository.findIngestedMatchIds(id('other-league'), '2026/2027'),
        ).toEqual(new Set());
    });

    it('rejects league metadata that does not match the dataset', async () => {
        const dataset = buildDataset();
        const otherLeague = { ...league, leagueId: id('other-league') };

        await expect(
            repository.saveMatch(otherLeague, dataset),
        ).rejects.toBeInstanceOf(FootballDatasetMismatchError);

        expect(await countAll()).toEqual({
            leagues: 0,
            clubs: 0,
            players: 0,
            matches: 0,
            teamStats: 0,
            lineups: 0,
            playerStats: 0,
        });
    });
});
