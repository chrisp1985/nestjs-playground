import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import type {
    FootballLeague,
    FootballMatchDataset,
} from '../football-data.types.js';
import {
    FootballDatasetMismatchError,
    FootballRepository,
} from './football.repository.js';

// Database behaviour is covered by test/football-repository.e2e-spec.ts;
// these tests cover the checks made before any database work.
describe('FootballRepository', () => {
    const query = vi.fn();
    const transaction = vi.fn(
        async (callback: (manager: { query: typeof query }) => unknown) =>
            callback({ query }),
    );
    const dataSource = { transaction } as unknown as DataSource;

    const league: FootballLeague = {
        leagueId: 'L1',
        name: 'Synthetic League',
        country: null,
    };

    function dataset(): FootballMatchDataset {
        return {
            match: {
                matchId: 'M1',
                leagueId: 'L1',
                season: '2026/2027',
                kickoffAt: new Date('2026-08-21T19:00:00Z'),
                status: 'finished',
                homeClubId: 'C1',
                awayClubId: 'C2',
                homeScore: 0,
                awayScore: 0,
            },
            clubs: [
                { clubId: 'C2', name: 'Away', imageUrl: null },
                { clubId: 'C1', name: 'Home', imageUrl: null },
            ],
            players: [],
            teamStats: [],
            lineups: [],
            playerStats: [],
        };
    }

    let repository: FootballRepository;

    beforeEach(() => {
        vi.clearAllMocks();
        query.mockResolvedValue([]);
        repository = new FootballRepository(dataSource);
    });

    it('rejects league metadata for a different league before opening a transaction', async () => {
        const error = await repository
            .saveMatch({ ...league, leagueId: 'L2' }, dataset())
            .catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(FootballDatasetMismatchError);
        expect(error).toMatchObject({ matchId: 'M1' });
        expect((error as Error).message).toContain('"L2"');
        expect(transaction).not.toHaveBeenCalled();
    });

    it('rejects snapshot rows that belong to another match', async () => {
        const data = dataset();
        data.teamStats.push({
            matchId: 'M2',
            clubId: 'C1',
            formation: null,
            coachName: null,
            lineupConfirmed: null,
            advancedStats: null,
        });

        await expect(repository.saveMatch(league, data)).rejects.toThrow(
            FootballDatasetMismatchError,
        );
        expect(transaction).not.toHaveBeenCalled();
    });

    it('takes the match lock first and writes everything in one transaction', async () => {
        await repository.saveMatch(league, dataset());

        expect(transaction).toHaveBeenCalledTimes(1);
        expect(query.mock.calls[0]).toEqual([
            expect.stringContaining('pg_advisory_xact_lock'),
            ['football_match:M1'],
        ]);
    });

    it('sends shared records in identifier order', async () => {
        await repository.saveMatch(league, dataset());

        const clubInsert = query.mock.calls.find(([sql]) =>
            String(sql).includes('INSERT INTO football_clubs'),
        );

        expect(JSON.parse(clubInsert![1][0])).toEqual([
            { club_id: 'C1', name: 'Home', image_url: null },
            { club_id: 'C2', name: 'Away', image_url: null },
        ]);
    });

    it('propagates database failures', async () => {
        query.mockResolvedValueOnce([]);
        query.mockRejectedValueOnce(new Error('Database unavailable'));

        await expect(repository.saveMatch(league, dataset())).rejects.toThrow(
            'Database unavailable',
        );
    });
});
