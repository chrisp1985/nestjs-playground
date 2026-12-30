import { Logger } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
    FootballLeague,
    FootballMatchDataset,
} from '../football-data.types.js';
import {
    FootballDataMapper,
    FootballDataMappingError,
    type FootballDataQualityIssue,
    type FootballMatchMapping,
    type PitchApiMatchDetails,
} from '../mapping/football-data.mapper.js';
import { FootballRepository } from '../persistence/football.repository.js';
import {
    PitchApiClient,
    PitchApiHttpError,
} from '../providers/pitch-api.client.js';
import type { PitchApiMatch } from '../providers/pitch-api.types.js';
import {
    FootballIngestionService,
    selectEligible,
} from './football-ingestion.service.js';

const SEASON = '2026/2027';

const league: FootballLeague = {
    leagueId: 'L1',
    name: 'Synthetic League',
    country: null,
};

function match(
    id: string,
    timeUtc: string,
    overrides: Partial<PitchApiMatch> = {},
): PitchApiMatch {
    return {
        id,
        date: timeUtc.slice(0, 10),
        time_utc: timeUtc,
        status: 'finished',
        home_team: { id: 'C1', name: 'Home', image_url: null },
        away_team: { id: 'C2', name: 'Away', image_url: null },
        score_home: 1,
        score_away: 0,
        ...overrides,
    };
}

function dataset(matchId: string): FootballMatchDataset {
    return {
        match: {
            matchId,
            leagueId: league.leagueId,
            season: SEASON,
            kickoffAt: new Date('2026-08-21T19:00:00Z'),
            status: 'finished',
            homeClubId: 'C1',
            awayClubId: 'C2',
            homeScore: 1,
            awayScore: 0,
        },
        clubs: [],
        players: [],
        teamStats: [],
        lineups: [],
        playerStats: [],
    };
}

function mapping(
    matchId: string,
    dataQualityIssues: FootballDataQualityIssue[] = [],
): FootballMatchMapping {
    return { dataset: dataset(matchId), dataQualityIssues };
}

/** Three finished matches, deliberately out of date order. */
const M_OLD = match('M-old', '2026-08-15T14:00:00Z');
const M_NEW = match('M-new', '2026-08-29T14:00:00Z');
const M_MID = match('M-mid', '2026-08-22T14:00:00Z');

describe('FootballIngestionService', () => {
    const client = {
        getPlayedMatches: vi.fn(),
        getMatchLineups: vi.fn(),
        getMatchPlayerStats: vi.fn(),
        getMatchAdvancedStats: vi.fn(),
        getMatchAdvancedPlayerStats: vi.fn(),
    };
    const mapper = { mapPitchApiMatch: vi.fn() };
    const repository = {
        findIngestedMatchIds: vi.fn(),
        saveMatch: vi.fn(),
    };

    let service: FootballIngestionService;

    const ingest = (
        overrides: Partial<Parameters<FootballIngestionService['ingest']>[0]> = {},
    ) =>
        service.ingest({ league, season: SEASON, limit: 10, ...overrides });

    const savedMatchIds = () =>
        repository.saveMatch.mock.calls.map(
            (call) => (call[1] as FootballMatchDataset).match.matchId,
        );

    const detailCallCount = () =>
        client.getMatchLineups.mock.calls.length +
        client.getMatchPlayerStats.mock.calls.length +
        client.getMatchAdvancedStats.mock.calls.length +
        client.getMatchAdvancedPlayerStats.mock.calls.length;

    beforeEach(() => {
        vi.resetAllMocks();
        vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
        vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
        vi.spyOn(Logger.prototype, 'error').mockImplementation(
            () => undefined,
        );

        client.getPlayedMatches.mockResolvedValue([M_OLD, M_NEW, M_MID]);
        client.getMatchLineups.mockImplementation(async (id: string) => ({
            source: 'lineups',
            id,
        }));
        client.getMatchPlayerStats.mockImplementation(async (id: string) => [
            { source: 'players', id },
        ]);
        client.getMatchAdvancedStats.mockImplementation(
            async (id: string) => ({ source: 'advanced', id }),
        );
        client.getMatchAdvancedPlayerStats.mockImplementation(
            async (id: string) => ({ source: 'advancedPlayers', id }),
        );
        mapper.mapPitchApiMatch.mockImplementation(
            (details: PitchApiMatchDetails) => mapping(details.match.id),
        );
        repository.findIngestedMatchIds.mockResolvedValue(new Set());
        repository.saveMatch.mockResolvedValue(undefined);

        service = new FootballIngestionService(
            client as unknown as PitchApiClient,
            mapper as unknown as FootballDataMapper,
            repository as unknown as FootballRepository,
        );
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('fetches, maps and stores every selected match', async () => {
        const summary = await ingest();

        expect(client.getPlayedMatches).toHaveBeenCalledWith('L1', SEASON);
        expect(client.getMatchLineups).toHaveBeenCalledTimes(3);
        expect(client.getMatchPlayerStats).toHaveBeenCalledTimes(3);
        expect(client.getMatchAdvancedStats).toHaveBeenCalledTimes(3);
        expect(client.getMatchAdvancedPlayerStats).toHaveBeenCalledTimes(3);

        expect(mapper.mapPitchApiMatch).toHaveBeenCalledWith({
            leagueId: 'L1',
            season: SEASON,
            match: M_NEW,
            lineups: { source: 'lineups', id: 'M-new' },
            playerStats: [{ source: 'players', id: 'M-new' }],
            advancedStats: { source: 'advanced', id: 'M-new' },
            advancedPlayerStats: { source: 'advancedPlayers', id: 'M-new' },
        });
        expect(repository.saveMatch).toHaveBeenCalledWith(
            league,
            dataset('M-new'),
        );

        expect(summary).toEqual({
            leagueId: 'L1',
            season: SEASON,
            refresh: false,
            limit: 10,
            discovered: 3,
            ineligible: 0,
            skipped: 0,
            attempted: 3,
            successful: 3,
            failed: 0,
            failedMatchIds: [],
            failures: [],
            dataQualityIssues: [],
            stoppedEarly: null,
            durationMs: expect.any(Number),
        });
    });

    it('processes matches one at a time, finishing each before the next starts', async () => {
        const events: string[] = [];

        client.getMatchLineups.mockImplementation(async (id: string) => {
            events.push(`fetch ${id}`);
            return {};
        });
        repository.saveMatch.mockImplementation(
            async (_league: FootballLeague, saved: FootballMatchDataset) => {
                events.push(`save ${saved.match.matchId}`);
            },
        );

        await ingest();

        expect(events).toEqual([
            'fetch M-new',
            'save M-new',
            'fetch M-mid',
            'save M-mid',
            'fetch M-old',
            'save M-old',
        ]);
    });

    it('selects matches most recent first, whatever the provider order', async () => {
        client.getPlayedMatches.mockResolvedValue([M_MID, M_OLD, M_NEW]);

        await ingest();

        expect(savedMatchIds()).toEqual(['M-new', 'M-mid', 'M-old']);
    });

    it('orders matches with the same kickoff by match id', () => {
        const kickoff = '2026-08-22T14:00:00Z';
        const b = match('B', kickoff);
        const a = match('A', kickoff);
        const c = match('C', '2026-08-22T16:00:00+02:00');

        expect(selectEligible([b, c, a]).map((m) => m.id)).toEqual([
            'A',
            'B',
            'C',
        ]);
    });

    it('excludes unfinished matches and matches without a valid kickoff', async () => {
        client.getPlayedMatches.mockResolvedValue([
            M_NEW,
            match('M-postponed', '2026-09-01T14:00:00Z', {
                status: 'postponed',
            }),
            match('M-bad-time', 'not a time'),
        ]);

        const summary = await ingest();

        expect(savedMatchIds()).toEqual(['M-new']);
        expect(summary).toMatchObject({ discovered: 3, ineligible: 2 });
    });

    it('processes a match the provider lists twice only once', async () => {
        client.getPlayedMatches.mockResolvedValue([M_NEW, M_NEW, M_OLD]);

        const summary = await ingest();

        expect(savedMatchIds()).toEqual(['M-new', 'M-old']);
        expect(summary.discovered).toBe(2);
    });

    it('skips matches that are already ingested', async () => {
        repository.findIngestedMatchIds.mockResolvedValue(new Set(['M-new']));

        const summary = await ingest();

        expect(repository.findIngestedMatchIds).toHaveBeenCalledWith(
            'L1',
            SEASON,
        );
        expect(client.getMatchLineups).not.toHaveBeenCalledWith('M-new');
        expect(savedMatchIds()).toEqual(['M-mid', 'M-old']);
        expect(summary).toMatchObject({
            discovered: 3,
            skipped: 1,
            attempted: 2,
            successful: 2,
        });
    });

    it('applies the limit after skipping ingested matches', async () => {
        repository.findIngestedMatchIds.mockResolvedValue(new Set(['M-new']));

        const summary = await ingest({ limit: 1 });

        expect(savedMatchIds()).toEqual(['M-mid']);
        expect(summary).toMatchObject({
            skipped: 1,
            attempted: 1,
            successful: 1,
        });
    });

    it('ingests only the most recent matches up to the limit', async () => {
        const summary = await ingest({ limit: 2 });

        expect(savedMatchIds()).toEqual(['M-new', 'M-mid']);
        expect(detailCallCount()).toBe(8);
        expect(summary).toMatchObject({ discovered: 3, attempted: 2 });
    });

    it('re-ingests already stored matches when refresh is requested', async () => {
        repository.findIngestedMatchIds.mockResolvedValue(
            new Set(['M-new', 'M-mid', 'M-old']),
        );

        const summary = await ingest({ refresh: true, limit: 2 });

        expect(repository.findIngestedMatchIds).not.toHaveBeenCalled();
        expect(savedMatchIds()).toEqual(['M-new', 'M-mid']);
        expect(summary).toMatchObject({
            refresh: true,
            skipped: 0,
            attempted: 2,
            successful: 2,
        });
    });

    it('returns an empty summary when the provider has no matches', async () => {
        client.getPlayedMatches.mockResolvedValue([]);

        const summary = await ingest();

        expect(detailCallCount()).toBe(0);
        expect(repository.saveMatch).not.toHaveBeenCalled();
        expect(summary).toMatchObject({
            discovered: 0,
            skipped: 0,
            attempted: 0,
            successful: 0,
            failed: 0,
            stoppedEarly: null,
        });
    });

    it('does nothing when every match is already ingested', async () => {
        repository.findIngestedMatchIds.mockResolvedValue(
            new Set(['M-new', 'M-mid', 'M-old']),
        );

        const summary = await ingest();

        expect(detailCallCount()).toBe(0);
        expect(summary).toMatchObject({ skipped: 3, attempted: 0 });
    });

    it('records a failing match and continues with the next', async () => {
        client.getMatchPlayerStats.mockImplementation(async (id: string) => {
            if (id === 'M-mid') {
                throw new PitchApiHttpError(`/matches/${id}/players`, 500);
            }
            return [];
        });

        const summary = await ingest();

        // The failing match stops at its first failing request.
        expect(client.getMatchAdvancedStats).not.toHaveBeenCalledWith('M-mid');
        expect(savedMatchIds()).toEqual(['M-new', 'M-old']);
        expect(summary).toMatchObject({
            attempted: 3,
            successful: 2,
            failed: 1,
            failedMatchIds: ['M-mid'],
            failures: [
                {
                    matchId: 'M-mid',
                    stage: 'fetch',
                    reason: 'PitchApiHttpError: PitchAPI request failed: HTTP 500',
                },
            ],
            stoppedEarly: null,
        });
    });

    it('records mapping failures against the map stage', async () => {
        mapper.mapPitchApiMatch.mockImplementation(
            (details: PitchApiMatchDetails) => {
                if (details.match.id === 'M-new') {
                    throw new FootballDataMappingError('M-new', 'bad data');
                }
                return mapping(details.match.id);
            },
        );

        const summary = await ingest();

        expect(savedMatchIds()).toEqual(['M-mid', 'M-old']);
        expect(summary.failures).toEqual([
            {
                matchId: 'M-new',
                stage: 'map',
                reason: 'FootballDataMappingError: Football data mapping failed for match M-new: bad data',
            },
        ]);
    });

    it('stores a match with data-quality issues and reports them', async () => {
        const issue: FootballDataQualityIssue = {
            type: 'unresolved_substitute_name',
            matchId: 'M-new',
            clubId: 'C1',
            playerId: 'P9',
        };
        mapper.mapPitchApiMatch.mockImplementation(
            (details: PitchApiMatchDetails) =>
                mapping(
                    details.match.id,
                    details.match.id === 'M-new' ? [issue] : [],
                ),
        );

        const summary = await ingest();

        expect(repository.saveMatch).toHaveBeenCalledWith(
            league,
            dataset('M-new'),
        );
        expect(summary).toMatchObject({
            successful: 3,
            failed: 0,
            dataQualityIssues: [issue],
        });
        expect(Logger.prototype.warn).toHaveBeenCalledTimes(1);
        expect(Logger.prototype.warn).toHaveBeenCalledWith(
            expect.stringMatching(/M-new: omitted substitute P9 \(club C1\)/),
        );
    });

    it('stops the run on a rate-limit response', async () => {
        client.getMatchLineups.mockImplementation(async (id: string) => {
            if (id === 'M-mid') {
                throw new PitchApiHttpError(`/matches/${id}/lineups`, 429, 60);
            }
            return {};
        });

        const summary = await ingest();

        expect(client.getMatchLineups).not.toHaveBeenCalledWith('M-old');
        expect(savedMatchIds()).toEqual(['M-new']);
        expect(summary).toMatchObject({
            attempted: 2,
            successful: 1,
            failed: 1,
            failedMatchIds: ['M-mid'],
            stoppedEarly: 'PitchAPI rate limit reached (HTTP 429, retry after 60 s)',
        });
    });

    it.each([401, 403])(
        'stops the run on an authentication failure (HTTP %i)',
        async (status) => {
            client.getMatchLineups.mockRejectedValue(
                new PitchApiHttpError('/matches/M-new/lineups', status),
            );

            const summary = await ingest();

            expect(client.getMatchLineups).toHaveBeenCalledTimes(1);
            expect(summary).toMatchObject({
                attempted: 1,
                failed: 1,
                stoppedEarly: `PitchAPI rejected the credentials (HTTP ${status})`,
            });
        },
    );

    it('stops after too many consecutive failures', async () => {
        client.getPlayedMatches.mockResolvedValue([
            match('M1', '2026-08-01T14:00:00Z'),
            match('M2', '2026-08-02T14:00:00Z'),
            match('M3', '2026-08-03T14:00:00Z'),
            match('M4', '2026-08-04T14:00:00Z'),
        ]);
        client.getMatchLineups.mockRejectedValue(
            new Error('The operation was aborted due to timeout'),
        );

        const summary = await ingest({ maxConsecutiveFailures: 2 });

        expect(client.getMatchLineups).toHaveBeenCalledTimes(2);
        expect(summary).toMatchObject({
            attempted: 2,
            failed: 2,
            failedMatchIds: ['M4', 'M3'],
            stoppedEarly: '2 consecutive match failures',
        });
    });

    it('records a rejected database write and continues', async () => {
        repository.saveMatch.mockImplementation(
            async (_league: FootballLeague, saved: FootballMatchDataset) => {
                if (saved.match.matchId === 'M-new') {
                    throw new QueryFailedError(
                        'INSERT ...',
                        ['{"large":"payload"}'],
                        new Error('violates foreign key constraint'),
                    );
                }
            },
        );

        const summary = await ingest();

        expect(savedMatchIds()).toEqual(['M-new', 'M-mid', 'M-old']);
        expect(summary).toMatchObject({
            successful: 2,
            failed: 1,
            failedMatchIds: ['M-new'],
            stoppedEarly: null,
        });
        expect(summary.failures[0]).toMatchObject({
            stage: 'persist',
            reason: 'QueryFailedError: violates foreign key constraint',
        });
    });

    it('stops the run when the database is unavailable', async () => {
        repository.saveMatch.mockRejectedValue(
            new Error('connect ECONNREFUSED 127.0.0.1:5432'),
        );

        const summary = await ingest();

        expect(client.getMatchLineups).toHaveBeenCalledTimes(1);
        expect(summary).toMatchObject({
            attempted: 1,
            failed: 1,
            stoppedEarly:
                'database failure: Error: connect ECONNREFUSED 127.0.0.1:5432',
        });
    });

    it('fails without fetching details when ingested matches cannot be read', async () => {
        repository.findIngestedMatchIds.mockRejectedValue(
            new Error('connect ECONNREFUSED'),
        );

        await expect(ingest()).rejects.toThrow('connect ECONNREFUSED');
        expect(detailCallCount()).toBe(0);
    });

    it('fails when match discovery fails', async () => {
        client.getPlayedMatches.mockRejectedValue(
            new PitchApiHttpError('/leagues/L1/matches', 401),
        );

        await expect(ingest()).rejects.toBeInstanceOf(PitchApiHttpError);
        expect(repository.findIngestedMatchIds).not.toHaveBeenCalled();
    });

    it.each([
        [{ limit: 0 }, 'Limit must be a positive integer'],
        [{ limit: 1.5 }, 'Limit must be a positive integer'],
        [{ season: ' ' }, 'Season must be a non-empty string'],
        [
            { league: { ...league, name: '' } },
            'League name must be a non-empty string',
        ],
    ])('rejects an invalid request %o', async (overrides, message) => {
        await expect(ingest(overrides)).rejects.toThrow(message);
        expect(client.getPlayedMatches).not.toHaveBeenCalled();
    });

    it('never logs credentials or provider payloads', async () => {
        const logged: string[] = [];
        const capture = (message: unknown) => {
            logged.push(String(message));
        };

        vi.spyOn(Logger.prototype, 'log').mockImplementation(capture);
        vi.spyOn(Logger.prototype, 'warn').mockImplementation(capture);
        client.getMatchLineups.mockResolvedValue({ secret: 'PAYLOAD-MARKER' });
        repository.saveMatch.mockRejectedValueOnce(
            new QueryFailedError(
                'INSERT ...',
                ['PAYLOAD-MARKER'],
                new Error('rejected'),
            ),
        );

        await ingest();

        expect(logged.length).toBeGreaterThan(0);
        expect(logged.join('\n')).not.toContain('PAYLOAD-MARKER');
    });
});
