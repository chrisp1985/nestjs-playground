import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FootballLeague } from '../football-data.types.js';
import {
    PitchApiClient,
    PitchApiHttpError,
} from '../providers/pitch-api.client.js';
import type { PitchApiMatch } from '../providers/pitch-api.types.js';
import { LeagueResultsIngestionService } from './league-results-ingestion.service.js';
import { LeagueResultsRepository } from './league-results.repository.js';
import { LeagueResultsSnapshotError } from './league-results.selection.js';
import type { LeagueResultsSnapshot } from './league-results.types.js';

const SEASON = '2026/2027';
const league: FootballLeague = {
    leagueId: 'L1',
    name: 'Synthetic League',
    country: null,
};

function match(id: string, overrides: Partial<PitchApiMatch> = {}): PitchApiMatch {
    return {
        id,
        date: '2026-08-15',
        time_utc: '2026-08-15T14:00:00Z',
        status: 'finished',
        home_team: { id: 'C1', name: 'Home', image_url: null },
        away_team: { id: 'C2', name: 'Away', image_url: null },
        score_home: 1,
        score_away: 0,
        ...overrides,
    };
}

describe('LeagueResultsIngestionService', () => {
    const client = {
        getPlayedMatches: vi.fn(),
        getMatchLineups: vi.fn(),
        getMatchPlayerStats: vi.fn(),
        getMatchAdvancedStats: vi.fn(),
        getMatchAdvancedPlayerStats: vi.fn(),
    };
    const repository = { saveSnapshot: vi.fn() };

    let service: LeagueResultsIngestionService;

    beforeEach(() => {
        vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
        vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
        vi.useFakeTimers({ now: new Date('2026-12-01T12:00:00Z'), toFake: ['Date'] });

        service = new LeagueResultsIngestionService(
            client as unknown as PitchApiClient,
            repository as unknown as LeagueResultsRepository,
        );
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.resetAllMocks();
    });

    it('stores one snapshot from a single played-matches request', async () => {
        client.getPlayedMatches.mockResolvedValue([
            match('M1'),
            match('M2', { status: 'postponed' }),
        ]);
        repository.saveSnapshot.mockResolvedValue({
            status: 'stored',
            inserted: 1,
            updated: 0,
            unchanged: 0,
            removed: 0,
        });

        const summary = await service.ingest({ league, season: SEASON });

        expect(client.getPlayedMatches).toHaveBeenCalledExactlyOnceWith(
            'L1',
            SEASON,
        );
        for (const detail of [
            client.getMatchLineups,
            client.getMatchPlayerStats,
            client.getMatchAdvancedStats,
            client.getMatchAdvancedPlayerStats,
        ]) {
            expect(detail).not.toHaveBeenCalled();
        }

        const snapshot: LeagueResultsSnapshot =
            repository.saveSnapshot.mock.calls[0][0];

        expect(snapshot.league).toBe(league);
        expect(snapshot.season).toBe(SEASON);
        expect(snapshot.fetchedAt).toEqual(new Date('2026-12-01T12:00:00Z'));
        expect(snapshot.results.map((result) => result.matchId)).toEqual(['M1']);

        expect(summary).toMatchObject({
            leagueId: 'L1',
            season: SEASON,
            fetchedAt: new Date('2026-12-01T12:00:00Z'),
            results: 1,
            listing: {
                providerMatches: 2,
                excludedNotFinished: 1,
                excludedStatuses: { postponed: 1 },
            },
            outcome: { status: 'stored', inserted: 1 },
        });
    });

    it('reports a stale snapshot without failing', async () => {
        const storedFetchedAt = new Date('2026-12-01T13:00:00Z');

        client.getPlayedMatches.mockResolvedValue([match('M1')]);
        repository.saveSnapshot.mockResolvedValue({
            status: 'stale',
            storedFetchedAt,
        });

        const summary = await service.ingest({ league, season: SEASON });

        expect(summary.outcome).toEqual({ status: 'stale', storedFetchedAt });
    });

    it('propagates provider failures without writing', async () => {
        client.getPlayedMatches.mockRejectedValue(
            new PitchApiHttpError('/leagues/L1/matches', 429),
        );

        await expect(service.ingest({ league, season: SEASON })).rejects.toThrow(
            PitchApiHttpError,
        );
        expect(repository.saveSnapshot).not.toHaveBeenCalled();
    });

    it('rejects an inconsistent listing without writing', async () => {
        client.getPlayedMatches.mockResolvedValue([
            match('M1'),
            match('M1', { score_home: 4 }),
        ]);

        await expect(service.ingest({ league, season: SEASON })).rejects.toThrow(
            LeagueResultsSnapshotError,
        );
        expect(repository.saveSnapshot).not.toHaveBeenCalled();
    });

    it.each([
        [{ league: { ...league, leagueId: ' ' }, season: SEASON }, /League id/],
        [{ league: { ...league, name: '' }, season: SEASON }, /League name/],
        [{ league, season: '  ' }, /Season/],
    ])('validates the request before any request', async (request, message) => {
        await expect(service.ingest(request)).rejects.toThrow(message);
        expect(client.getPlayedMatches).not.toHaveBeenCalled();
    });
});
