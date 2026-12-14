import { ConfigService } from '@nestjs/config';
import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import { PitchApiClient } from './pitch-api.client.js';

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
        const matches = [
            { id: 'match-1' },
            { id: 'match-2' },
        ];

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
});