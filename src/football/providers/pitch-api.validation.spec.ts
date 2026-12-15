import { describe, expect, it } from 'vitest';
import {
    parsePitchApiEnvelope,
    parsePlayedMatchesResponse,
    PitchApiValidationError,
} from './pitch-api.validation.js';

const ENDPOINT = '/leagues/league-1/matches?season=2026%2F2027&status=played';

function buildMatch(
    overrides: Record<string, unknown> = {},
): Record<string, unknown> {
    return {
        id: 'match-1',
        date: '2026-08-15',
        time_utc: '14:00',
        status: 'played',
        home_team: {
            id: 'team-home',
            name: 'Home FC',
            image_url: 'https://example.com/home.png',
        },
        away_team: {
            id: 'team-away',
            name: 'Away FC',
            image_url: 'https://example.com/away.png',
        },
        score_home: 2,
        score_away: 1,
        ...overrides,
    };
}

function parseMatches(matches: unknown): unknown {
    return parsePlayedMatchesResponse({ matches }, ENDPOINT);
}

function expectFieldError(
    action: () => unknown,
    field: string,
    reason: string,
): void {
    let caught: unknown;

    try {
        action();
    } catch (error) {
        caught = error;
    }

    expect(caught).toBeInstanceOf(PitchApiValidationError);
    expect(caught).toMatchObject({
        endpoint: ENDPOINT,
        field,
        reason,
    });
}

describe('parsePitchApiEnvelope', () => {
    it('returns the data payload', () => {
        expect(
            parsePitchApiEnvelope({ data: { matches: [] } }, ENDPOINT),
        ).toEqual({ matches: [] });
    });

    it('allows null data, leaving its meaning to the endpoint parser', () => {
        expect(parsePitchApiEnvelope({ data: null }, ENDPOINT)).toBeNull();
    });

    it.each([
        ['null', null, 'null'],
        ['an array', [], 'array'],
        ['a string', 'ok', 'string'],
    ])('rejects a body that is %s', (_label, body, received) => {
        expectFieldError(
            () => parsePitchApiEnvelope(body, ENDPOINT),
            'response body',
            `must be an object (received ${received})`,
        );
    });

    it('rejects a body without data', () => {
        expectFieldError(
            () => parsePitchApiEnvelope({ matches: [] }, ENDPOINT),
            'data',
            'must be present (received missing)',
        );
    });
});

describe('parsePlayedMatchesResponse', () => {
    it('returns valid matches', () => {
        const match = buildMatch();

        expect(parseMatches([match])).toEqual({ matches: [match] });
    });

    it('returns an empty list', () => {
        expect(parseMatches([])).toEqual({ matches: [] });
    });

    it('preserves null scores and null image URLs', () => {
        const match = buildMatch({
            score_home: null,
            score_away: null,
            home_team: { id: 'team-home', name: 'Home FC', image_url: null },
            away_team: { id: 'team-away', name: 'Away FC', image_url: null },
        });

        expect(parseMatches([match])).toEqual({ matches: [match] });
    });

    it('accepts a score of zero', () => {
        const match = buildMatch({ score_home: 0, score_away: 0 });

        expect(parseMatches([match])).toEqual({ matches: [match] });
    });

    it('drops undocumented properties', () => {
        const match = buildMatch({ venue: 'Somewhere' });
        const { venue: _venue, ...expected } = match;

        expect(parseMatches([match])).toEqual({ matches: [expected] });
    });

    it.each([null, [], 'matches'])('rejects data of %j', (data) => {
        expect(() => parsePlayedMatchesResponse(data, ENDPOINT)).toThrow(
            PitchApiValidationError,
        );
    });

    it('rejects a missing matches array', () => {
        expectFieldError(
            () => parsePlayedMatchesResponse({}, ENDPOINT),
            'data.matches',
            'must be an array (received missing)',
        );
    });

    it('rejects a match that is not an object', () => {
        expectFieldError(
            () => parseMatches([buildMatch(), null]),
            'data.matches[1]',
            'must be an object (received null)',
        );
    });

    it.each(['id', 'date', 'time_utc', 'status'])(
        'rejects a match with a missing %s',
        (field) => {
            expectFieldError(
                () => parseMatches([buildMatch({ [field]: undefined })]),
                `data.matches[0].${field}`,
                'must be a non-empty string (received missing)',
            );
        },
    );

    it('rejects a blank match id', () => {
        expectFieldError(
            () => parseMatches([buildMatch({ id: '   ' })]),
            'data.matches[0].id',
            'must be a non-empty string (received blank string)',
        );
    });

    it('rejects a numeric match id', () => {
        expectFieldError(
            () => parseMatches([buildMatch({ id: 123 })]),
            'data.matches[0].id',
            'must be a non-empty string (received number)',
        );
    });

    it.each(['home_team', 'away_team'])('rejects a missing %s', (team) => {
        expectFieldError(
            () => parseMatches([buildMatch({ [team]: undefined })]),
            `data.matches[0].${team}`,
            'must be an object (received missing)',
        );
    });

    it.each(['id', 'name'])('rejects a team with a missing %s', (field) => {
        const homeTeam = {
            id: 'team-home',
            name: 'Home FC',
            image_url: null,
            [field]: undefined,
        };

        expectFieldError(
            () => parseMatches([buildMatch({ home_team: homeTeam })]),
            `data.matches[0].home_team.${field}`,
            'must be a non-empty string (received missing)',
        );
    });

    it('rejects a team whose image_url is missing rather than null', () => {
        expectFieldError(
            () =>
                parseMatches([
                    buildMatch({
                        away_team: { id: 'team-away', name: 'Away FC' },
                    }),
                ]),
            'data.matches[0].away_team.image_url',
            'must be a string or null (received missing)',
        );
    });

    it('rejects a non-string image_url', () => {
        expectFieldError(
            () =>
                parseMatches([
                    buildMatch({
                        away_team: {
                            id: 'team-away',
                            name: 'Away FC',
                            image_url: 42,
                        },
                    }),
                ]),
            'data.matches[0].away_team.image_url',
            'must be a string or null (received number)',
        );
    });

    it('rejects a match where both teams share an id', () => {
        expectFieldError(
            () =>
                parseMatches([
                    buildMatch({
                        away_team: {
                            id: 'team-home',
                            name: 'Home FC',
                            image_url: null,
                        },
                    }),
                ]),
            'data.matches[0].away_team.id',
            'must differ from home_team.id',
        );
    });

    it.each([
        ['missing', undefined, 'missing'],
        ['a string', '2', 'string'],
        ['negative', -1, 'number'],
        ['fractional', 1.5, 'number'],
        ['NaN', Number.NaN, 'non-finite number'],
    ])('rejects a score that is %s', (_label, score, received) => {
        expectFieldError(
            () => parseMatches([buildMatch({ score_away: score })]),
            'data.matches[0].score_away',
            `must be a non-negative integer or null (received ${received})`,
        );
    });

    it('reports the index of the first invalid match', () => {
        expectFieldError(
            () =>
                parseMatches([
                    buildMatch(),
                    buildMatch({ id: 'match-2' }),
                    buildMatch({ id: 'match-3', status: '' }),
                ]),
            'data.matches[2].status',
            'must be a non-empty string (received blank string)',
        );
    });
});
