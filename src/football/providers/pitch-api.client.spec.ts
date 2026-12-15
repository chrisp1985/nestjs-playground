import { ConfigService } from '@nestjs/config';
import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import { PitchApiClient, PitchApiHttpError } from './pitch-api.client.js';
import { PitchApiValidationError } from './pitch-api.validation.js';

function buildMatch(id: string): Record<string, unknown> {
    return {
        id,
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
            image_url: null,
        },
        score_home: 2,
        score_away: 1,
    };
}

describe('PitchApiClient', () => {
    let client: PitchApiClient;
    const fetchMock = vi.fn();

    beforeEach(() => {
        fetchMock.mockReset();
        vi.stubGlobal('fetch', fetchMock);

        const configService = new ConfigService({
            PITCH_API_BASE_URL: 'https://example.com/v1',
            PITCH_API_KEY: 'test-api-key',
        });

        client = new PitchApiClient(configService);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('returns played matches', async () => {
        const matches = [buildMatch('match-1'), buildMatch('match-2')];

        fetchMock.mockResolvedValue(
            Response.json({
                data: { matches },
            }),
        );

        const result = await client.getPlayedMatches(
            'league-1',
            '2026/2027',
        );

        expect(result).toEqual(matches);
    });

    it('sends the correct URL and headers', async () => {
        fetchMock.mockResolvedValue(
            Response.json({
                data: { matches: [] },
            }),
        );

        await client.getPlayedMatches(
            'league-1',
            '2026/2027',
        );

        expect(fetchMock).toHaveBeenCalledWith(
            'https://example.com/v1/leagues/league-1/matches?season=2026%2F2027&status=played',
            expect.objectContaining({
                headers: {
                    'X-API-KEY': 'test-api-key',
                    Accept: 'application/json',
                },
                signal: expect.any(AbortSignal),
            }),
        );
    });

    it('rejects unsuccessful HTTP responses', async () => {
        fetchMock.mockResolvedValue(
            new Response(null, { status: 429 }),
        );

        await expect(
            client.getPlayedMatches(
                'league-1',
                '2026/2027',
            ),
        ).rejects.toThrow(
            'PitchAPI request failed: HTTP 429',
        );
    });

    it('preserves the HTTP status and Retry-After in the error', async () => {
        fetchMock.mockResolvedValue(
            new Response(null, {
                status: 429,
                headers: { 'Retry-After': '30' },
            }),
        );

        const error = await client
            .getMatchLineups('match-1')
            .catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(PitchApiHttpError);
        expect(error).toMatchObject({
            status: 429,
            endpoint: '/matches/match-1/lineups',
            retryAfterSeconds: 30,
            isRateLimited: true,
            isAuthenticationFailure: false,
        });
        expect(String(error)).not.toContain('test-api-key');
    });

    it.each([401, 403])(
        'identifies HTTP %i as an authentication failure',
        async (status) => {
            fetchMock.mockResolvedValue(new Response(null, { status }));

            await expect(
                client.getMatchPlayerStats('match-1'),
            ).rejects.toMatchObject({
                status,
                isAuthenticationFailure: true,
                retryAfterSeconds: null,
            });
        },
    );

    it('propagates network errors', async () => {
        fetchMock.mockRejectedValue(
            new Error('Network unavailable'),
        );

        await expect(
            client.getPlayedMatches(
                'league-1',
                '2026/2027',
            ),
        ).rejects.toThrow('Network unavailable');
    });

    it('returns an empty array when no matches exist', async () => {
        fetchMock.mockResolvedValue(
            Response.json({
                data: { matches: [] },
            }),
        );

        const result = await client.getPlayedMatches(
            'league-1',
            '2026/2027',
        );

        expect(result).toEqual([]);
    });

    it('rejects a played match with a missing required field', async () => {
        const { id: _omitted, ...matchWithoutId } = buildMatch('match-1');

        fetchMock.mockResolvedValue(
            Response.json({
                data: { matches: [matchWithoutId] },
            }),
        );

        await expect(
            client.getPlayedMatches('league-1', '2026/2027'),
        ).rejects.toThrow(
            'PitchAPI response validation failed for /leagues/league-1/matches?season=2026%2F2027&status=played: data.matches[0].id must be a non-empty string (received missing)',
        );
    });

    it('rejects a response without the data envelope', async () => {
        fetchMock.mockResolvedValue(
            Response.json({ matches: [] }),
        );

        await expect(
            client.getPlayedMatches('league-1', '2026/2027'),
        ).rejects.toThrow(PitchApiValidationError);
    });

    it('rejects a response body that is not valid JSON', async () => {
        fetchMock.mockResolvedValue(
            new Response('<html>Bad gateway</html>', { status: 200 }),
        );

        await expect(
            client.getPlayedMatches('league-1', '2026/2027'),
        ).rejects.toThrow(
            'PitchAPI response validation failed for /leagues/league-1/matches?season=2026%2F2027&status=played: response body must be valid JSON',
        );
    });

    it('does not include the API key or base URL in validation errors', async () => {
        fetchMock.mockResolvedValue(
            Response.json({ data: { matches: 'not-an-array' } }),
        );

        const error = await client
            .getPlayedMatches('league-1', '2026/2027')
            .catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(PitchApiValidationError);
        expect((error as Error).message).not.toContain('test-api-key');
        expect((error as Error).message).not.toContain('example.com');
    });

    it.each([
        ['getMatchLineups', '/matches/match-1/lineups', 'must be an object (received array)'],
        ['getMatchPlayerStats', '/matches/match-1/players', 'must be an array (received object)'],
        ['getMatchAdvancedStats', '/matches/match-1/advanced', 'must be an object (received array)'],
        ['getMatchAdvancedPlayerStats', '/matches/match-1/advanced/players', 'must be an object (received array)'],
    ] as const)(
        'validates the data payload of %s',
        async (method, path, reason) => {
            fetchMock.mockResolvedValue(
                Response.json({
                    data:
                        method === 'getMatchPlayerStats'
                            ? { anything: 'goes' }
                            : [{ anything: 'goes' }],
                }),
            );

            await expect(client[method]('match-1')).rejects.toThrow(
                `PitchAPI response validation failed for ${path}: data ${reason}`,
            );
        },
    );

    it('returns validated match detail data', async () => {
        fetchMock.mockResolvedValue(
            Response.json({ data: { match_id: 'match-1', teams: [] } }),
        );

        await expect(
            client.getMatchAdvancedStats('match-1'),
        ).resolves.toEqual({ match_id: 'match-1', teams: [] });
        expect(fetchMock).toHaveBeenCalledWith(
            'https://example.com/v1/matches/match-1/advanced',
            expect.anything(),
        );
    });

    it('rejects a match detail response without the data envelope', async () => {
        const lineups = [{ anything: 'goes' }];

        fetchMock.mockResolvedValue(Response.json({ lineups }));

        await expect(
            client.getMatchLineups('match-1'),
        ).rejects.toThrow(
            'PitchAPI response validation failed for /matches/match-1/lineups: data must be present (received missing)',
        );
    });
});
