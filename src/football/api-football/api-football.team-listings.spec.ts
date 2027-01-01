import { ConfigService } from '@nestjs/config';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RequestAllowance } from './api-football-request-budget.js';
import { ApiFootballClient } from './api-football.client.js';
import {
  ApiFootballBudgetExceededError,
  ApiFootballRequestError,
  ApiFootballValidationError,
} from './api-football.errors.js';

const TEAM = 42;

class InstantClient extends ApiFootballClient {
  protected override async wait(): Promise<void> {}
}

const page = (response: unknown[], current = 1, total = 1) =>
  Response.json({ errors: [], paging: { current, total }, response });

const player = (id: number, extra: Record<string, unknown> = {}) => ({
  player: {
    id,
    name: `Player ${id}`,
    firstname: 'Alex',
    lastname: 'Example',
    birth: { date: '2001-02-03' },
    photo: `https://media.invalid/${id}.png`,
    ...extra,
  },
  statistics: [{ team: { id: TEAM, name: 'Club' } }],
});

const move = (date: string | null, from: number, to: number) => ({
  date,
  type: 'Loan',
  teams: { in: { id: to, name: 'To' }, out: { id: from, name: 'From' } },
});

const entry = (id: number, transfers: unknown[], update?: string) => ({
  player: { id, name: `Player ${id}` },
  update,
  transfers,
});

describe('team listings of ApiFootballClient', () => {
  const fetchMock = vi.fn();
  const reserve = vi.fn();
  let client: ApiFootballClient;
  let allowance: RequestAllowance;

  const urls = () => fetchMock.mock.calls.map(([url]) => url);

  beforeEach(() => {
    fetchMock.mockReset();
    reserve.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    client = new InstantClient(
      new ConfigService({
        API_FOOTBALL_API_KEY: 'key',
        API_FOOTBALL_BASE_URL: 'https://football.invalid',
        API_FOOTBALL_MIN_INTERVAL_MS: 0,
      }),
      { reserve },
    );
    allowance = new RequestAllowance(6);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('getTeamPlayers', () => {
    const read = () => client.getTeamPlayers(TEAM, 2025, allowance);

    it('reads every page, and keeps the page each player is from', async () => {
      fetchMock
        .mockResolvedValueOnce(page([player(1)], 1, 2))
        .mockResolvedValueOnce(page([player(2)], 2, 2));

      const { data, endpoint } = await read();

      expect(endpoint).toBe('/players?team=42&season=2025');
      expect(urls()).toEqual([
        'https://football.invalid/players?team=42&season=2025',
        'https://football.invalid/players?team=42&season=2025&page=2',
      ]);
      expect(reserve).toHaveBeenCalledTimes(2);
      expect(allowance.used).toBe(2);
      expect(data.map(({ id }) => id)).toEqual([1, 2]);
      expect(data[1]).toEqual({
        id: 2,
        name: 'Player 2',
        firstName: 'Alex',
        lastName: 'Example',
        birthDate: '2001-02-03',
        conflictingBirthDates: [],
        photoUrl: 'https://media.invalid/2.png',
        statisticsTeamIds: [TEAM],
        sources: [
          {
            endpoint: '/players?team=42&season=2025&page=2',
            observedAt: expect.any(Date),
          },
        ],
      });
    });

    it('gives a repeated player once, completed from the other entry', async () => {
      fetchMock
        .mockResolvedValueOnce(page([player(1, { birth: null })], 1, 2))
        .mockResolvedValueOnce(page([player(1, { photo: null })], 2, 2));

      const { data } = await read();

      expect(data).toHaveLength(1);
      expect(data[0]).toMatchObject({
        birthDate: '2001-02-03',
        conflictingBirthDates: [],
        photoUrl: 'https://media.invalid/1.png',
      });
      expect(data[0].sources).toHaveLength(2);
    });

    it('does not choose between different dates of birth', async () => {
      fetchMock.mockResolvedValue(
        page([player(1), player(1, { birth: { date: '2002-02-03' } })]),
      );

      expect((await read()).data[0]).toMatchObject({
        birthDate: null,
        conflictingBirthDates: ['2001-02-03', '2002-02-03'],
      });
    });

    it('gives null for missing fields', async () => {
      fetchMock.mockResolvedValue(page([{ player: { id: 1 } }]));

      expect((await read()).data[0]).toMatchObject({
        name: null,
        birthDate: null,
        photoUrl: null,
        statisticsTeamIds: [],
      });
    });

    it.each([
      ['no player', [{ statistics: [] }]],
      ['no player id', [{ player: { name: 'A' } }]],
      ['a date of birth of a wrong type', [player(1, { birth: { date: 7 } })]],
      [
        'statistics of a wrong type',
        [{ player: { id: 1 }, statistics: 'none' }],
      ],
    ])('rejects %s without retrying', async (_name, response) => {
      fetchMock.mockResolvedValue(page(response));

      await expect(read()).rejects.toThrow(ApiFootballValidationError);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('rejects a second page that is the first one again', async () => {
      fetchMock.mockImplementation(async () => page([player(1)], 1, 2));

      await expect(read()).rejects.toThrow('paging.current');
    });

    it('refuses a listing over the page limit after one request', async () => {
      fetchMock.mockResolvedValue(page([player(1)], 1, 6));

      await expect(read()).rejects.toThrow(ApiFootballRequestError);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('gives nothing when the allowance ends between pages', async () => {
      allowance = new RequestAllowance(1);
      fetchMock.mockResolvedValue(page([player(1)], 1, 2));

      await expect(read()).rejects.toThrow(ApiFootballBudgetExceededError);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(reserve).toHaveBeenCalledTimes(1);
    });

    it('gives nothing when the daily budget ends between pages', async () => {
      reserve
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new ApiFootballBudgetExceededError('daily'));
      fetchMock.mockResolvedValue(page([player(1)], 1, 2));

      await expect(read()).rejects.toThrow(ApiFootballBudgetExceededError);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('inspectTeamPlayers', () => {
    const read = async () =>
      (await client.inspectTeamPlayers(TEAM, 2025, allowance)).data;

    beforeEach(() => {
      allowance = new RequestAllowance(3);
    });

    it('reports what every page says about itself', async () => {
      fetchMock
        .mockResolvedValueOnce(
          Response.json({
            errors: [],
            results: 1,
            paging: { current: 1, total: 2 },
            response: [player(1)],
          }),
        )
        .mockResolvedValueOnce(page([player(2)], 2, 2));

      expect(await read()).toMatchObject({
        pages: [
          {
            endpoint: '/players?team=42&season=2025',
            currentPage: 1,
            totalPages: 2,
            reportedResults: 1,
            entries: 1,
          },
          {
            endpoint: '/players?team=42&season=2025&page=2',
            reportedResults: null,
          },
        ],
        allPagesRead: true,
        players: [{ id: 1 }, { id: 2 }],
        failure: null,
      });
    });

    it('keeps the pages read when the allowance ends', async () => {
      let current = 0;
      fetchMock.mockImplementation(async () => {
        current += 1;
        return page([player(current)], current, 6);
      });

      const found = await read();

      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(reserve).toHaveBeenCalledTimes(3);
      expect(found.players).toHaveLength(3);
      expect(found.allPagesRead).toBe(false);
      expect(found.failure).toContain('3 requests in this run');
    });

    it('counts retries against the allowance', async () => {
      fetchMock
        .mockResolvedValueOnce(page([player(1)], 1, 2))
        .mockImplementation(async () => new Response(null, { status: 503 }));

      const found = await read();

      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(found.players).toHaveLength(1);
      expect(found.allPagesRead).toBe(false);
    });

    it('does not claim to be complete without a page count', async () => {
      fetchMock.mockResolvedValue(
        Response.json({ errors: [], response: [player(1)] }),
      );

      expect(await read()).toMatchObject({
        pages: [{ totalPages: null }],
        allPagesRead: null,
        failure: null,
      });
    });

    it.each([
      ['falls', [3, 2]],
      ['grows', [2, 3, 3]],
    ])(
      'does not claim to be complete when the page count %s',
      async (_name, totals) => {
        totals.forEach((total, index) =>
          fetchMock.mockResolvedValueOnce(
            page([player(index + 1)], index + 1, total),
          ),
        );

        const found = await read();

        expect(fetchMock).toHaveBeenCalledTimes(totals.length);
        expect(found.pages.map(({ totalPages }) => totalPages)).toEqual(totals);
        expect(found).toMatchObject({ allPagesRead: null, failure: null });
      },
    );

    it('reports a provider error, such as a season outside the plan', async () => {
      fetchMock.mockResolvedValue(
        Response.json({ errors: { plan: 'x' }, response: [] }),
      );

      expect(await read()).toMatchObject({
        pages: [],
        allPagesRead: false,
        failure: expect.stringContaining('plan'),
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('getTeamTransfers', () => {
    const read = () => client.getTeamTransfers(TEAM, allowance);

    it('groups by player across pages, each transfer with its source', async () => {
      fetchMock
        .mockResolvedValueOnce(
          page(
            [
              entry(1, [move('2024-07-01', 5, TEAM)], '2025-01-01T00:00:00Z'),
              entry(2, [move('2024-08-01', TEAM, 6)]),
            ],
            1,
            2,
          ),
        )
        .mockResolvedValueOnce(
          page([entry(1, [move('2025-07-01', TEAM, 5)], 'unknown')], 2, 2),
        );

      const { data, endpoint } = await read();

      expect(endpoint).toBe('/transfers?team=42');
      expect(data.teamId).toBe(TEAM);
      expect(data.players.map(({ playerId }) => playerId)).toEqual([1, 2]);
      expect(
        data.players[0].observations.map(({ transfer, source }) => [
          transfer.date,
          source,
        ]),
      ).toEqual([
        [
          '2024-07-01',
          {
            endpoint: '/transfers?team=42',
            observedAt: expect.any(Date),
            providerUpdatedAt: new Date('2025-01-01T00:00:00Z'),
          },
        ],
        [
          '2025-07-01',
          {
            endpoint: '/transfers?team=42&page=2',
            observedAt: expect.any(Date),
            providerUpdatedAt: null,
          },
        ],
      ]);
    });

    it('does not pass for career histories', async () => {
      fetchMock.mockResolvedValue(page([entry(1, [])]));

      const { data } = await read();

      expect(data.coverage).toBe('team_listing_not_verified_as_career_history');
      // The shape of ApiFootballTransferHistory, which ingestion stores.
      expect(data.players[0]).not.toHaveProperty('transfers');
      expect(data.players[0]).not.toHaveProperty('updatedAt');
    });

    it('keeps repeats and moves between other clubs as listed', async () => {
      const other = move('2020-07-01', 8, 9);
      fetchMock.mockResolvedValue(page([entry(1, [other, other])]));

      expect((await read()).data.players[0].observations).toHaveLength(2);
    });

    it('gives null for missing fields', async () => {
      fetchMock.mockResolvedValue(
        page([{ player: { id: 1 }, transfers: [{ teams: {} }] }]),
      );

      const [{ playerName, observations }] = (await read()).data.players;
      const none = { id: null, name: null, logoUrl: null };

      expect(playerName).toBeNull();
      expect(observations[0].transfer).toEqual({
        date: null,
        type: null,
        from: none,
        to: none,
      });
    });

    it.each([
      ['no player id', [{ player: {}, transfers: [] }]],
      ['no transfer list', [{ player: { id: 1 } }]],
      ['a transfer without teams', [entry(1, [{ date: '2024-07-01' }])]],
    ])('rejects %s without retrying', async (_name, response) => {
      fetchMock.mockResolvedValue(page(response));

      await expect(read()).rejects.toThrow(ApiFootballValidationError);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('holds retries to the allowance', async () => {
      allowance = new RequestAllowance(2);
      fetchMock.mockImplementation(
        async () => new Response(null, { status: 503 }),
      );

      await expect(read()).rejects.toThrow(ApiFootballBudgetExceededError);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });
});
