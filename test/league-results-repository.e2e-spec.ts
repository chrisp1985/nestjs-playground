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

import type { FootballLeague } from '../src/football/football-data.types.js';
import { ClubCompetitiveContextService } from '../src/football/league-results/club-competitive-context.service.js';
import { LeagueResultsReadRepository } from '../src/football/league-results/league-results-read.repository.js';
import { LeagueResultsRepository } from '../src/football/league-results/league-results.repository.js';
import { LeagueResultsSnapshotError } from '../src/football/league-results/league-results.selection.js';
import type {
    LeagueResult,
    LeagueResultsSnapshot,
} from '../src/football/league-results/league-results.types.js';

/*
 * Runs against the docker Postgres (db/init/12-football-league-results.sql).
 * Every identifier carries a per-run prefix, and only rows with that prefix
 * are deleted afterwards, so existing data is never touched.
 */
describe('LeagueResultsRepository (integration)', () => {
    const prefix = `itest-${randomUUID().slice(0, 8)}-`;
    const id = (name: string) => `${prefix}${name}`;
    const SEASON = '2026/2027';

    let dataSource: DataSource;
    let repository: LeagueResultsRepository;
    let reader: LeagueResultsReadRepository;
    let context: ClubCompetitiveContextService;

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

        repository = new LeagueResultsRepository(dataSource);
        reader = new LeagueResultsReadRepository(dataSource);
        context = new ClubCompetitiveContextService(reader);
    });

    afterEach(async () => {
        // Results go with their snapshot (ON DELETE CASCADE).
        await dataSource.query(
            `DELETE FROM football_league_result_snapshots WHERE league_id LIKE $1`,
            [`${prefix}%`],
        );
    });

    afterAll(async () => {
        if (dataSource?.isInitialized) {
            await dataSource.destroy();
        }
    });

    // --- Fixtures ------------------------------------------------------------

    function result(
        matchName: string,
        home: string,
        homeScore: number,
        awayScore: number,
        away: string,
        kickoff = '2026-08-15T14:00:00.000Z',
    ): LeagueResult {
        return {
            matchId: id(matchName),
            kickoffAt: new Date(kickoff),
            homeClubId: id(home),
            homeClubName: `Club ${home}`,
            awayClubId: id(away),
            awayClubName: `Club ${away}`,
            homeScore,
            awayScore,
        };
    }

    const baseResults = (): LeagueResult[] => [
        result('m1', 'A', 2, 0, 'B', '2026-08-15T14:00:00.000Z'),
        result('m2', 'C', 1, 1, 'A', '2026-08-22T14:00:00.000Z'),
        result('m3', 'B', 3, 1, 'C', '2026-08-29T14:00:00.000Z'),
    ];

    function snapshot(
        results: LeagueResult[],
        fetchedAt = '2026-12-01T12:00:00.000Z',
        overrides: Partial<LeagueResultsSnapshot> = {},
    ): LeagueResultsSnapshot {
        return {
            league,
            season: SEASON,
            fetchedAt: new Date(fetchedAt),
            listing: {
                providerMatches: results.length + 1,
                duplicateMatches: 0,
                excludedNotFinished: 1,
                excludedMissingScore: 0,
                excludedInvalidKickoff: 0,
                excludedStatuses: { postponed: 1 },
            },
            results: [...results].sort((a, b) =>
                a.matchId < b.matchId ? -1 : 1,
            ),
            ...overrides,
        };
    }

    async function storedRows() {
        return dataSource.query(
            `SELECT match_id, home_score, away_score, first_stored_at, updated_at
            FROM football_league_results
            WHERE league_id = $1 AND season = $2
            ORDER BY match_id`,
            [league.leagueId, SEASON],
        );
    }

    // --- Tests ---------------------------------------------------------------

    it('stores a snapshot and reads it back', async () => {
        await expect(repository.saveSnapshot(snapshot(baseResults()))).resolves.toEqual({
            status: 'stored',
            inserted: 3,
            updated: 0,
            unchanged: 0,
            removed: 0,
        });

        const stored = await reader.findLeagueResults(league.leagueId, SEASON);

        expect(stored?.league).toEqual(league);
        expect(stored?.season).toBe(SEASON);
        expect(stored?.listing).toEqual({
            providerMatches: 4,
            duplicateMatches: 0,
            excludedNotFinished: 1,
            excludedMissingScore: 0,
            excludedInvalidKickoff: 0,
            excludedStatuses: { postponed: 1 },
        });
        expect(stored?.timestamps.fetchedAt).toEqual(
            new Date('2026-12-01T12:00:00.000Z'),
        );
        expect(stored?.timestamps.firstStoredAt).toBeInstanceOf(Date);
        expect(stored?.timestamps.storedAt).toBeInstanceOf(Date);
        expect(stored?.timestamps.resultsChangedAt).toBeInstanceOf(Date);
        // Ordered by kickoff.
        expect(stored?.results).toEqual(baseResults());
    });

    it('is idempotent: re-storing the same listing rewrites no result', async () => {
        await repository.saveSnapshot(snapshot(baseResults()));
        const before = await storedRows();
        const firstRead = await reader.findLeagueResults(league.leagueId, SEASON);

        await expect(
            repository.saveSnapshot(
                snapshot(baseResults(), '2026-12-02T12:00:00.000Z'),
            ),
        ).resolves.toEqual({
            status: 'stored',
            inserted: 0,
            updated: 0,
            unchanged: 3,
            removed: 0,
        });

        const secondRead = await reader.findLeagueResults(league.leagueId, SEASON);

        expect(await storedRows()).toEqual(before);
        expect(secondRead?.timestamps.fetchedAt).toEqual(
            new Date('2026-12-02T12:00:00.000Z'),
        );
        expect(secondRead?.timestamps.firstStoredAt).toEqual(
            firstRead?.timestamps.firstStoredAt,
        );
        expect(secondRead?.timestamps.resultsChangedAt).toEqual(
            firstRead?.timestamps.resultsChangedAt,
        );
        expect(secondRead?.timestamps.storedAt.getTime()).toBeGreaterThan(
            firstRead!.timestamps.storedAt.getTime(),
        );
    });

    it('adds, updates and removes results to match the latest listing', async () => {
        await repository.saveSnapshot(snapshot(baseResults()));
        const firstRead = await reader.findLeagueResults(league.leagueId, SEASON);

        const [m1, m2] = baseResults();
        const corrected = { ...m2, homeScore: 2 };
        const added = result('m4', 'A', 0, 1, 'D', '2026-09-05T14:00:00.000Z');

        await expect(
            repository.saveSnapshot(
                snapshot([m1, corrected, added], '2026-12-02T12:00:00.000Z'),
            ),
        ).resolves.toEqual({
            status: 'stored',
            inserted: 1,
            updated: 1,
            unchanged: 1,
            removed: 1,
        });

        const stored = await reader.findLeagueResults(league.leagueId, SEASON);

        expect(stored?.results).toEqual([m1, corrected, added]);
        expect(stored?.timestamps.resultsChangedAt.getTime()).toBeGreaterThan(
            firstRead!.timestamps.resultsChangedAt.getTime(),
        );
    });

    it('ignores a snapshot fetched before the stored one', async () => {
        await repository.saveSnapshot(
            snapshot(baseResults(), '2026-12-02T12:00:00.000Z'),
        );

        await expect(
            repository.saveSnapshot(
                snapshot(baseResults().slice(0, 1), '2026-12-01T12:00:00.000Z'),
            ),
        ).resolves.toEqual({
            status: 'stale',
            storedFetchedAt: new Date('2026-12-02T12:00:00.000Z'),
        });

        expect(await storedRows()).toHaveLength(3);
    });

    it('refuses to replace stored results with an empty listing', async () => {
        await repository.saveSnapshot(snapshot(baseResults()));

        await expect(
            repository.saveSnapshot(snapshot([], '2026-12-02T12:00:00.000Z')),
        ).rejects.toThrow(LeagueResultsSnapshotError);

        const stored = await reader.findLeagueResults(league.leagueId, SEASON);

        expect(stored?.results).toHaveLength(3);
        expect(stored?.timestamps.fetchedAt).toEqual(
            new Date('2026-12-01T12:00:00.000Z'),
        );
    });

    it('stores an empty first snapshot', async () => {
        await expect(repository.saveSnapshot(snapshot([]))).resolves.toEqual({
            status: 'stored',
            inserted: 0,
            updated: 0,
            unchanged: 0,
            removed: 0,
        });

        const stored = await reader.findLeagueResults(league.leagueId, SEASON);

        expect(stored?.results).toEqual([]);
    });

    it('keeps seasons apart', async () => {
        await repository.saveSnapshot(snapshot(baseResults()));
        await repository.saveSnapshot(
            snapshot(baseResults().slice(0, 1), undefined, {
                season: '2025/2026',
            }),
        );

        expect(
            (await reader.findLeagueResults(league.leagueId, SEASON))?.results,
        ).toHaveLength(3);
        expect(
            (await reader.findLeagueResults(league.leagueId, '2025/2026'))
                ?.results,
        ).toHaveLength(1);
    });

    it('never writes to the detailed match tables', async () => {
        await repository.saveSnapshot(snapshot(baseResults()));

        const [counts] = await dataSource.query(
            `SELECT
                (SELECT COUNT(*) FROM football_matches WHERE match_id LIKE $1)::int AS matches,
                (SELECT COUNT(*) FROM football_clubs WHERE club_id LIKE $1)::int AS clubs,
                (SELECT COUNT(*) FROM football_leagues WHERE league_id LIKE $1)::int AS leagues`,
            [`${prefix}%`],
        );

        expect(counts).toEqual({ matches: 0, clubs: 0, leagues: 0 });
    });

    it('returns null for a league season that was never stored', async () => {
        await expect(
            reader.findLeagueResults(id('unknown'), SEASON),
        ).resolves.toBeNull();
    });

    it('calculates club context from stored results', async () => {
        await repository.saveSnapshot(snapshot(baseResults()));

        const clubContext = await context.getClubContext({
            leagueId: league.leagueId,
            season: SEASON,
            clubId: id('A'),
        });

        expect(clubContext?.basis.official).toBe(false);
        expect(clubContext?.coverage).toMatchObject({
            resultsCounted: 3,
            clubsWithResults: 3,
            excludedNotFinished: 1,
        });
        expect(clubContext?.club).toMatchObject({
            clubName: 'Club A',
            played: 2,
            won: 1,
            drawn: 1,
            lost: 0,
            points: 4,
            pointsPerGame: 2,
            goalsFor: 3,
            goalsAgainst: 1,
            goalDifference: 2,
            position: 1,
        });
    });
});
