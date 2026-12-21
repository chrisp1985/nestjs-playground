import { describe, expect, it, vi } from 'vitest';
import {
    CALCULATED_STANDINGS_BASIS,
    ClubCompetitiveContextService,
    InvalidCompetitiveContextQueryError,
} from './club-competitive-context.service.js';
import type { LeagueResultsReadRepository } from './league-results-read.repository.js';
import type {
    LeagueResult,
    StoredLeagueResults,
} from './league-results.types.js';

function result(
    matchId: string,
    home: string,
    homeScore: number,
    awayScore: number,
    away: string,
    kickoff: string,
): LeagueResult {
    return {
        matchId,
        kickoffAt: new Date(kickoff),
        homeClubId: home,
        homeClubName: `Club ${home}`,
        awayClubId: away,
        awayClubName: `Club ${away}`,
        homeScore,
        awayScore,
    };
}

const timestamps = {
    fetchedAt: new Date('2026-12-01T12:00:00Z'),
    firstStoredAt: new Date('2026-09-01T08:00:00Z'),
    storedAt: new Date('2026-12-01T12:00:01Z'),
    resultsChangedAt: new Date('2026-11-30T09:00:00Z'),
};

const listing = {
    providerMatches: 5,
    duplicateMatches: 0,
    excludedNotFinished: 1,
    excludedMissingScore: 0,
    excludedInvalidKickoff: 0,
    excludedStatuses: { postponed: 1 },
};

const stored: StoredLeagueResults = {
    league: { leagueId: 'L1', name: 'Synthetic League', country: 'Testland' },
    season: '2026/2027',
    timestamps,
    listing,
    results: [
        result('M1', 'A', 2, 0, 'B', '2026-08-15T14:00:00Z'),
        result('M2', 'C', 1, 1, 'A', '2026-08-22T14:00:00Z'),
        result('M3', 'B', 3, 1, 'C', '2026-08-29T14:00:00Z'),
        result('M4', 'A', 1, 0, 'D', '2026-09-05T14:00:00Z'),
    ],
};

function serviceReturning(value: StoredLeagueResults | null) {
    const repository = { findLeagueResults: vi.fn().mockResolvedValue(value) };

    return {
        repository,
        service: new ClubCompetitiveContextService(
            repository as unknown as LeagueResultsReadRepository,
        ),
    };
}

describe('ClubCompetitiveContextService', () => {
    describe('getCalculatedStandings', () => {
        it('labels the standings as calculated, never official', async () => {
            const { service } = serviceReturning(stored);
            const standings = await service.getCalculatedStandings({
                leagueId: 'L1',
                season: '2026/2027',
            });

            expect(standings?.basis).toBe(CALCULATED_STANDINGS_BASIS);
            expect(standings?.basis).toMatchObject({
                kind: 'calculated_from_results',
                official: false,
                points: { win: 3, draw: 1, loss: 0 },
                ordering: ['points', 'goal_difference', 'goals_for'],
            });
            expect(standings?.basis.limitations.join(' ')).toMatch(
                /deductions/,
            );
            expect(standings?.basis.limitations.join(' ')).toMatch(
                /tie-breakers/,
            );
        });

        it('exposes snapshot timestamps and coverage', async () => {
            const { service } = serviceReturning(stored);
            const standings = await service.getCalculatedStandings({
                leagueId: 'L1',
                season: '2026/2027',
            });

            expect(standings?.snapshot).toEqual(timestamps);
            expect(standings?.coverage).toEqual({
                ...listing,
                resultsCounted: 4,
                clubsWithResults: 4,
                earliestKickoffAt: new Date('2026-08-15T14:00:00Z'),
                latestKickoffAt: new Date('2026-09-05T14:00:00Z'),
                fewestClubMatches: 1,
                mostClubMatches: 3,
            });
            expect(standings?.standings.map((row) => row.clubId)).toEqual([
                'A',
                'B',
                'C',
                'D',
            ]);
        });

        it('reports empty coverage for a stored season without results', async () => {
            const { service } = serviceReturning({ ...stored, results: [] });
            const standings = await service.getCalculatedStandings({
                leagueId: 'L1',
                season: '2026/2027',
            });

            expect(standings?.standings).toEqual([]);
            expect(standings?.coverage).toMatchObject({
                resultsCounted: 0,
                clubsWithResults: 0,
                earliestKickoffAt: null,
                latestKickoffAt: null,
                fewestClubMatches: null,
                mostClubMatches: null,
            });
        });

        it('returns null when the league season was never stored', async () => {
            const { service, repository } = serviceReturning(null);

            await expect(
                service.getCalculatedStandings({
                    leagueId: ' L1 ',
                    season: '2026/2027',
                }),
            ).resolves.toBeNull();
            expect(repository.findLeagueResults).toHaveBeenCalledWith(
                'L1',
                '2026/2027',
            );
        });
    });

    describe('getClubContext', () => {
        it("returns the club's record and position", async () => {
            const { service } = serviceReturning(stored);
            const context = await service.getClubContext({
                leagueId: 'L1',
                season: '2026/2027',
                clubId: 'C',
            });

            expect(context).toMatchObject({
                league: stored.league,
                season: '2026/2027',
                clubId: 'C',
                basis: { official: false },
                snapshot: timestamps,
            });
            expect(context?.club).toEqual({
                clubId: 'C',
                clubName: 'Club C',
                played: 2,
                won: 0,
                drawn: 1,
                lost: 1,
                points: 1,
                pointsPerGame: 0.5,
                goalsFor: 2,
                goalsAgainst: 4,
                goalDifference: -2,
                position: 3,
                sharesPosition: false,
                clubsInStandings: 4,
                pointsBehindLeader: 6,
                matchesBehindMostPlayed: 1,
            });
        });

        it('returns a null club, with coverage, when the club has no result', async () => {
            const { service } = serviceReturning(stored);
            const context = await service.getClubContext({
                leagueId: 'L1',
                season: '2026/2027',
                clubId: 'unknown',
            });

            expect(context?.club).toBeNull();
            expect(context?.coverage.resultsCounted).toBe(4);
        });

        it('rejects a blank club id before reading', async () => {
            const { service, repository } = serviceReturning(stored);

            await expect(
                service.getClubContext({
                    leagueId: 'L1',
                    season: '2026/2027',
                    clubId: '  ',
                }),
            ).rejects.toThrow(InvalidCompetitiveContextQueryError);
            expect(repository.findLeagueResults).not.toHaveBeenCalled();
        });
    });
});
