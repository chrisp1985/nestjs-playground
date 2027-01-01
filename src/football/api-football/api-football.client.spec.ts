import { ConfigService } from '@nestjs/config';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RequestAllowance } from './api-football-request-budget.js';
import { ApiFootballClient } from './api-football.client.js';
import {
  ApiFootballAuthenticationError,
  ApiFootballBudgetExceededError,
  ApiFootballNotConfiguredError,
  ApiFootballRateLimitError,
  ApiFootballRequestError,
  ApiFootballValidationError,
} from './api-football.errors.js';

const KEY = 'secret-test-key';

/** Records waits instead of waiting. */
class InstantClient extends ApiFootballClient {
  readonly waits: number[] = [];

  protected override async wait(milliseconds: number): Promise<void> {
    this.waits.push(milliseconds);
  }
}

function envelope(response: unknown[], extra: Record<string, unknown> = {}) {
  return {
    errors: [],
    results: response.length,
    paging: { current: 1, total: 1 },
    response,
    ...extra,
  };
}

const profile = (id: number, birth: unknown = { date: '2001-02-03' }) => ({
  player: {
    id,
    name: 'A. Example',
    firstname: 'Alex',
    lastname: 'Example',
    birth,
    photo: `https://media.api-sports.io/football/players/${id}.png`,
  },
});

describe('ApiFootballClient', () => {
  const fetchMock = vi.fn();
  const reserve = vi.fn();
  let client: InstantClient;
  let allowance: RequestAllowance;

  const create = (env: Record<string, unknown> = {}) =>
    new InstantClient(
      new ConfigService({
        API_FOOTBALL_API_KEY: KEY,
        API_FOOTBALL_BASE_URL: 'https://football.invalid/',
        API_FOOTBALL_MIN_INTERVAL_MS: 0,
        ...env,
      }),
      { reserve },
    );

  beforeEach(() => {
    fetchMock.mockReset();
    reserve.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    client = create();
    allowance = new RequestAllowance(20);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends the key as a header only, and does not follow redirects', async () => {
    fetchMock.mockResolvedValue(Response.json(envelope([profile(7)])));

    const { data, endpoint } = await client.getPlayerProfile(7, allowance);

    expect(data).toEqual({
      id: 7,
      name: 'A. Example',
      firstName: 'Alex',
      lastName: 'Example',
      birthDate: '2001-02-03',
      photoUrl: 'https://media.api-sports.io/football/players/7.png',
    });
    expect(endpoint).toBe('/players/profiles?player=7');
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      'https://football.invalid/players/profiles?player=7',
      expect.objectContaining({
        headers: { 'x-apisports-key': KEY, Accept: 'application/json' },
        redirect: 'error',
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it.each([undefined, '', '  '])(
    'can be created with the key %j, and then sends and reserves nothing',
    async (key) => {
      client = create({ API_FOOTBALL_API_KEY: key });

      expect(client.isConfigured).toBe(false);
      await expect(client.getSquad(1, allowance)).rejects.toThrow(
        ApiFootballNotConfiguredError,
      );
      expect(reserve).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  describe('responses', () => {
    it('gives null for fields the provider leaves out', async () => {
      fetchMock.mockResolvedValue(
        Response.json(envelope([{ player: { id: 7, name: null } }])),
      );

      expect((await client.getPlayerProfile(7, allowance)).data).toEqual({
        id: 7,
        name: null,
        firstName: null,
        lastName: null,
        birthDate: null,
        photoUrl: null,
      });
    });

    it('keeps odd transfer values as given', async () => {
      fetchMock.mockResolvedValue(
        Response.json(
          envelope([
            {
              player: { id: 7, name: 'A. Example' },
              update: '2026-02-06T00:08:15+00:00',
              transfers: [
                {
                  date: '0000-00-00',
                  type: null,
                  teams: { in: { id: null, name: null }, out: null },
                },
              ],
            },
          ]),
        ),
      );

      expect((await client.getTransferHistory(7, allowance)).data).toEqual({
        updatedAt: new Date('2026-02-06T00:08:15Z'),
        transfers: [
          {
            date: '0000-00-00',
            type: null,
            from: { id: null, name: null, logoUrl: null },
            to: { id: null, name: null, logoUrl: null },
          },
        ],
      });
    });

    it('drops an image that is not an https URL', async () => {
      const entry = profile(7);
      entry.player.photo = 'javascript:alert(1)';
      fetchMock.mockResolvedValue(Response.json(envelope([entry])));

      expect((await client.getPlayerProfile(7, allowance)).data?.photoUrl).toBe(
        null,
      );
    });

    it.each([
      ['another player', envelope([profile(8)])],
      ['a wrong type', envelope([profile(7, 'yesterday')])],
      ['no id', envelope([{ player: { name: 'A. Example' } }])],
      ['no response list', { errors: [], paging: { total: 1 } }],
    ])('rejects %s without retrying', async (_name, body) => {
      fetchMock.mockResolvedValue(Response.json(body));

      await expect(client.getPlayerProfile(7, allowance)).rejects.toThrow(
        ApiFootballValidationError,
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('rejects a body that is not JSON', async () => {
      fetchMock.mockResolvedValue(new Response('<html>'));

      await expect(client.getSquad(1, allowance)).rejects.toThrow(
        ApiFootballValidationError,
      );
    });
  });

  describe('pagination', () => {
    it('reads every page', async () => {
      fetchMock
        .mockResolvedValueOnce(
          Response.json(envelope([profile(1)], { paging: { total: 2 } })),
        )
        .mockResolvedValueOnce(
          Response.json(envelope([profile(2)], { paging: { total: 2 } })),
        );

      const { data } = await client.searchPlayerProfiles('example', allowance);

      expect(data.map(({ id }) => id)).toEqual([1, 2]);
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        'https://football.invalid/players/profiles?search=example',
        'https://football.invalid/players/profiles?search=example&page=2',
      ]);
      expect(reserve).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['falls', [3, 2], 2],
      ['falls to one page', [2, 1], 2],
      ['grows', [2, 3], 2],
      ['grows on a later page', [3, 3, 4], 3],
      ['is no longer given', [3, null], 2],
    ])(
      'fails without retrying when the page count %s',
      async (_name, totals, requests) => {
        totals.forEach((total, index) =>
          fetchMock.mockResolvedValueOnce(
            Response.json(
              envelope([profile(index + 1)], {
                paging: total && { current: index + 1, total },
              }),
            ),
          ),
        );

        const error = await client
          .searchPlayerProfiles('example', allowance)
          .catch((reason: unknown) => reason);

        expect(error).toBeInstanceOf(ApiFootballValidationError);
        expect(error).toMatchObject({ field: 'paging.total', stopsRun: false });
        expect(fetchMock).toHaveBeenCalledTimes(requests);
      },
    );

    it('gives up on a listing that is too long, after one request', async () => {
      fetchMock.mockResolvedValue(
        Response.json(envelope([profile(1)], { paging: { total: 6 } })),
      );

      await expect(
        client.searchPlayerProfiles('example', allowance),
      ).rejects.toThrow('6 pages');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('failures', () => {
    it('retries a server error, and counts every attempt', async () => {
      fetchMock
        .mockResolvedValueOnce(new Response(null, { status: 500 }))
        .mockRejectedValueOnce(new TypeError('fetch failed'))
        .mockResolvedValueOnce(Response.json(envelope([profile(7)])));

      expect((await client.getPlayerProfile(7, allowance)).data?.id).toBe(7);
      expect(reserve).toHaveBeenCalledTimes(3);
      expect(allowance.used).toBe(3);
      expect(client.waits).toEqual([2_000, 4_000]);
    });

    it('gives up after three attempts', async () => {
      fetchMock.mockImplementation(async () => {
        throw new DOMException('timed out', 'TimeoutError');
      });

      await expect(client.getSquad(1, allowance)).rejects.toThrow(
        'no answer within 10000 ms',
      );
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('waits out the per-minute limit, however it is reported', async () => {
      fetchMock
        .mockResolvedValueOnce(new Response(null, { status: 429 }))
        .mockResolvedValueOnce(
          Response.json(envelope([], { errors: { rateLimit: 'Too many' } })),
        )
        .mockResolvedValueOnce(Response.json(envelope([])));

      expect((await client.getSquad(1, allowance)).data).toEqual([]);
      expect(client.waits).toEqual([60_000, 120_000]);
    });

    it.each([
      [
        'an error with HTTP 200',
        () => Response.json(envelope([], { errors: { requests: 'Limit' } })),
      ],
      [
        'HTTP 429 with nothing left',
        () =>
          new Response(null, {
            status: 429,
            headers: { 'x-ratelimit-requests-remaining': '0' },
          }),
      ],
    ])(
      'stops at the daily limit of the provider: %s',
      async (_name, answer) => {
        fetchMock.mockImplementation(async () => answer());

        const error = await client.getSquad(1, allowance).catch((e) => e);

        expect(error).toBeInstanceOf(ApiFootballRateLimitError);
        expect(error).toMatchObject({ limit: 'daily', stopsRun: true });
        expect(fetchMock).toHaveBeenCalledTimes(1);
      },
    );

    it.each([
      ['HTTP 401', () => new Response(null, { status: 401 })],
      [
        'an error with HTTP 200',
        () =>
          Response.json(envelope([], { errors: { token: `bad key ${KEY}` } })),
      ],
    ])('stops at a refused key without showing it: %s', async (_n, answer) => {
      fetchMock.mockImplementation(async () => answer());

      const error = await client.getSquad(1, allowance).catch((e) => e);

      expect(error).toBeInstanceOf(ApiFootballAuthenticationError);
      expect(error.message).not.toContain(KEY);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('does not retry another provider error', async () => {
      fetchMock.mockResolvedValue(
        Response.json(envelope([], { errors: { search: 'Too short' } })),
      );

      const error = await client.searchTeams('ab', allowance).catch((e) => e);

      expect(error).toBeInstanceOf(ApiFootballRequestError);
      expect(error.stopsRun).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('getSquad', () => {
    const squad = (players: unknown[]) =>
      Response.json(envelope([{ team: { id: 1 }, players }]));

    it('reads age and photo, and names the fields that were given', async () => {
      fetchMock.mockResolvedValue(
        squad([
          {
            id: 7,
            name: 'A. Example',
            age: 25,
            number: null,
            position: 'Attacker',
            photo: 'https://media.invalid/7.png',
          },
          { id: 8, name: 'B. Example', birth: { date: '2001-02-03' } },
        ]),
      );

      expect((await client.getSquad(1, allowance)).data).toEqual([
        {
          id: 7,
          name: 'A. Example',
          shirtNumber: null,
          age: 25,
          photoUrl: 'https://media.invalid/7.png',
          birthDate: null,
          providedFields: ['id', 'name', 'age', 'position', 'photo'],
        },
        {
          id: 8,
          name: 'B. Example',
          shirtNumber: null,
          age: null,
          photoUrl: null,
          birthDate: '2001-02-03',
          providedFields: ['id', 'name', 'birth'],
        },
      ]);
    });

    it('rejects an age of a wrong type', async () => {
      fetchMock.mockResolvedValue(squad([{ id: 7, name: 'A', age: 'old' }]));

      await expect(client.getSquad(1, allowance)).rejects.toThrow('.age');
    });

    it('sends one request on an allowance of one, and says why it failed', async () => {
      fetchMock.mockResolvedValue(new Response(null, { status: 503 }));

      await expect(client.getSquad(1, new RequestAllowance(1))).rejects.toThrow(
        'HTTP 503',
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(reserve).toHaveBeenCalledTimes(1);
      expect(client.waits).toEqual([]);
    });
  });

  describe('budget', () => {
    it('does not send what the daily budget refuses', async () => {
      reserve.mockRejectedValue(new ApiFootballBudgetExceededError('100'));

      await expect(client.getSquad(1, allowance)).rejects.toThrow(
        ApiFootballBudgetExceededError,
      );
      expect(fetchMock).not.toHaveBeenCalled();
      expect(allowance.used).toBe(0);
    });

    it('holds retries to the allowance of the run', async () => {
      fetchMock.mockImplementation(
        async () => new Response(null, { status: 503 }),
      );

      await expect(client.getSquad(1, new RequestAllowance(2))).rejects.toThrow(
        '2 requests in this run',
      );
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(reserve).toHaveBeenCalledTimes(2);
    });

    it('spaces requests out', async () => {
      client = create({ API_FOOTBALL_MIN_INTERVAL_MS: 6_500 });
      fetchMock.mockImplementation(async () => Response.json(envelope([])));

      await client.getSquad(1, allowance);
      await client.getSquad(2, allowance);

      expect(client.waits).toHaveLength(1);
      expect(client.waits[0]).toBeGreaterThan(6_000);
    });
  });
});
