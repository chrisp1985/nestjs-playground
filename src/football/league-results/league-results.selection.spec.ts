import { describe, expect, it } from 'vitest';
import type { FootballLeague } from '../football-data.types.js';
import type { PitchApiMatch } from '../providers/pitch-api.types.js';
import {
    buildLeagueResultsSnapshot,
    LeagueResultsSnapshotError,
    parseKickoff,
} from './league-results.selection.js';

const league: FootballLeague = {
    leagueId: 'L1',
    name: 'Synthetic League',
    country: null,
};
const SEASON = '2026/2027';
const FETCHED_AT = new Date('2026-12-01T12:00:00Z');

function match(
    id: string,
    overrides: Partial<PitchApiMatch> = {},
): PitchApiMatch {
    return {
        id,
        date: '2026-08-15',
        time_utc: '2026-08-15T14:00:00Z',
        status: 'finished',
        home_team: { id: 'C1', name: 'Home FC', image_url: null },
        away_team: { id: 'C2', name: 'Away FC', image_url: null },
        score_home: 2,
        score_away: 1,
        ...overrides,
    };
}

const build = (matches: PitchApiMatch[]) =>
    buildLeagueResultsSnapshot(league, SEASON, matches, FETCHED_AT);

describe('buildLeagueResultsSnapshot', () => {
    it('maps finished, scored matches to results sorted by match id', () => {
        const snapshot = build([match('M2'), match('M1', { score_home: 0 })]);

        expect(snapshot).toMatchObject({
            league,
            season: SEASON,
            fetchedAt: FETCHED_AT,
        });
        expect(snapshot.results).toEqual([
            {
                matchId: 'M1',
                kickoffAt: new Date('2026-08-15T14:00:00Z'),
                homeClubId: 'C1',
                homeClubName: 'Home FC',
                awayClubId: 'C2',
                awayClubName: 'Away FC',
                homeScore: 0,
                awayScore: 1,
            },
            expect.objectContaining({ matchId: 'M2', homeScore: 2 }),
        ]);
    });

    it('counts every excluded match by reason and status', () => {
        const snapshot = build([
            match('M1'),
            match('M2', { status: 'postponed', score_home: null, score_away: null }),
            match('M3', { status: 'postponed' }),
            match('M4', { status: 'cancelled' }),
            match('M5', { score_away: null }),
            match('M6', { time_utc: '2026-08-15 14:00' }),
        ]);

        expect(snapshot.results.map((result) => result.matchId)).toEqual(['M1']);
        expect(snapshot.listing).toEqual({
            providerMatches: 6,
            duplicateMatches: 0,
            excludedNotFinished: 3,
            excludedMissingScore: 1,
            excludedInvalidKickoff: 1,
            excludedStatuses: { postponed: 2, cancelled: 1 },
        });
    });

    it('keeps identical duplicates once and counts them', () => {
        const snapshot = build([match('M1'), match('M1'), match('M2')]);

        expect(snapshot.results).toHaveLength(2);
        expect(snapshot.listing.providerMatches).toBe(3);
        expect(snapshot.listing.duplicateMatches).toBe(1);
    });

    it('rejects duplicates that disagree', () => {
        expect(() =>
            build([match('M1'), match('M1', { score_home: 3 })]),
        ).toThrow(LeagueResultsSnapshotError);
    });

    it('treats a 0-0 as a result, not a missing score', () => {
        const snapshot = build([match('M1', { score_home: 0, score_away: 0 })]);

        expect(snapshot.results).toHaveLength(1);
        expect(snapshot.listing.excludedMissingScore).toBe(0);
    });

    it('returns an empty snapshot for an empty listing', () => {
        const snapshot = build([]);

        expect(snapshot.results).toEqual([]);
        expect(snapshot.listing.providerMatches).toBe(0);
    });
});

describe('parseKickoff', () => {
    it.each([
        ['2026-08-15T14:00:00Z', '2026-08-15T14:00:00.000Z'],
        ['2026-08-15T14:00Z', '2026-08-15T14:00:00.000Z'],
        ['2026-08-15T14:00:00.500Z', '2026-08-15T14:00:00.500Z'],
        ['2026-08-15T16:00:00+02:00', '2026-08-15T14:00:00.000Z'],
        ['2026-08-15T00:30:00+0100', '2026-08-14T23:30:00.000Z'],
        ['2026-08-15T23:30:00-05:00', '2026-08-16T04:30:00.000Z'],
    ])('accepts %s', (value, expected) => {
        expect(parseKickoff(value)?.toISOString()).toBe(expected);
    });

    it.each([
        '2026-08-15T14:00:00',
        '2026-08-15',
        '2026-06-31T14:00:00Z',
        '2026-02-30T14:00:00+01:00',
        '2026-08-15T25:00:00Z',
        'not a date',
    ])('rejects %s', (value) => {
        expect(parseKickoff(value)).toBeNull();
    });
});
