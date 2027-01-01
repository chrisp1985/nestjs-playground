import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RequestAllowance } from '../api-football-request-budget.js';
import {
  ApiFootballBudgetExceededError,
  ApiFootballValidationError,
} from '../api-football.errors.js';
import type {
  ApiFootballTeamPlayer,
  ApiFootballTransferObservation,
} from '../api-football.types.js';
import { TeamListingDiagnosticService } from './team-listing-diagnostic.service.js';

const observedAt = new Date('2026-01-02T00:00:00Z');
const source = { endpoint: '/x', observedAt };

const player = (
  id: number,
  extra: Partial<ApiFootballTeamPlayer> = {},
): ApiFootballTeamPlayer => ({
  id,
  name: null,
  firstName: null,
  lastName: null,
  birthDate: '2001-02-03',
  conflictingBirthDates: [],
  photoUrl: null,
  statisticsTeamIds: [42],
  sources: [source],
  ...extra,
});

const observation = (
  date: string | null,
  from: number | null,
  to: number | null,
): ApiFootballTransferObservation => ({
  transfer: {
    date,
    type: null,
    from: { id: from, name: null, logoUrl: null },
    to: { id: to, name: null, logoUrl: null },
  },
  source: { ...source, providerUpdatedAt: null },
});

describe('TeamListingDiagnosticService', () => {
  const getTeamPlayers = vi.fn();
  const getTeamTransfers = vi.fn();
  const getSquad = vi.fn();
  const inspectTeamPlayers = vi.fn();
  const list = vi.fn();
  const findUnmappedPlayers = vi.fn();
  const service = new TeamListingDiagnosticService(
    { getTeamPlayers, getTeamTransfers, getSquad, inspectTeamPlayers },
    { remaining: async () => 90, dailyLimit: 100 },
    { list, findUnmappedPlayers },
  );
  const allowance = new RequestAllowance(6);
  const inspect = (dryRun = false) =>
    service.inspect({
      clubId: 't_1',
      season: 2025,
      providerPlayerId: 4,
      allowance,
      dryRun,
    });

  beforeEach(() => {
    vi.resetAllMocks();
    list.mockResolvedValue([{ canonicalName: 'Club', providerId: '42' }]);
    getTeamTransfers.mockResolvedValue({
      endpoint: '/transfers?team=42',
      observedAt,
      data: {
        teamId: 42,
        coverage: 'team_listing_not_verified_as_career_history',
        players: [
          {
            playerId: 1,
            playerName: null,
            observations: [
              observation('2024-07-01', 5, 42),
              observation('2024-07-01', 5, 42),
              observation('2020-07-01', 8, 9),
              observation('0000-00-00', 42, null),
            ],
          },
          { playerId: 9, playerName: null, observations: [] },
        ],
      },
    });
    getTeamPlayers.mockResolvedValue({
      endpoint: '/players?team=42&season=2025',
      observedAt,
      data: [
        player(1, { photoUrl: 'https://media.invalid/1.png' }),
        player(2, { birthDate: null, statisticsTeamIds: [] }),
        player(3, {
          birthDate: null,
          conflictingBirthDates: ['2001-02-03', '2002-02-03'],
          sources: [source, source],
        }),
        player(4),
      ],
    });
  });

  it('summarizes both listings of the approved club', async () => {
    const report = await inspect();

    expect(list).toHaveBeenCalledExactlyOnceWith('club', ['approved'], ['t_1']);
    expect(getTeamTransfers).toHaveBeenCalledExactlyOnceWith(42, allowance);
    expect(getTeamPlayers).toHaveBeenCalledExactlyOnceWith(42, 2025, allowance);
    expect(report).toMatchObject({
      teamTransfers: {
        coverage: 'team_listing_not_verified_as_career_history',
        players: 2,
        playersWithoutTransfers: 1,
        transfers: 4,
        repeated: 1,
        involvingClub: 3,
        notInvolvingClub: 1,
        withoutRealDate: 1,
        withoutDestinationId: 1,
        earliestDate: '2020-07-01',
        latestDate: '2024-07-01',
      },
      teamPlayers: {
        players: 4,
        listedRepeatedly: 1,
        withDateOfBirth: 2,
        conflictingDatesOfBirth: 1,
        withPhoto: 1,
        notShownAtClub: 1,
      },
      playersInBoth: 1,
      failures: [],
      requests: { runLimit: 6, remainingToday: 90, dailyLimit: 100 },
    });
    expect(report.teamPlayers?.sample).toHaveLength(3);
    // Beyond the sample in one listing, and absent from the other.
    expect(report.teamPlayers?.requestedPlayer?.id).toBe(4);
    expect(report.teamTransfers?.requestedPlayer).toBeNull();
  });

  it('refuses a club without an approved mapping, before any request', async () => {
    list.mockResolvedValue([]);

    await expect(inspect()).rejects.toThrow('no approved');
    expect(getTeamTransfers).not.toHaveBeenCalled();
    expect(getTeamPlayers).not.toHaveBeenCalled();
  });

  it('sends nothing in a dry run', async () => {
    expect(await inspect(true)).toMatchObject({
      dryRun: true,
      teamTransfers: null,
      teamPlayers: null,
      failures: [],
    });
    expect(getTeamTransfers).not.toHaveBeenCalled();
    expect(getTeamPlayers).not.toHaveBeenCalled();
  });

  it('goes on after a malformed listing', async () => {
    getTeamTransfers.mockRejectedValue(
      new ApiFootballValidationError('/transfers', 'response', 'an array'),
    );

    const report = await inspect();

    expect(report.failures).toMatchObject([{ listing: 'transfers' }]);
    expect(report.teamPlayers?.players).toBe(4);
    expect(report.playersInBoth).toBeNull();
  });

  describe('inspectSquad', () => {
    const one = new RequestAllowance(1);
    const inspectSquad = (dryRun = false) =>
      service.inspectSquad({ clubId: 't_1', allowance: one, dryRun });

    beforeEach(() => {
      list.mockImplementation(async (entity: string) =>
        entity === 'club' ? [{ canonicalName: 'Club', providerId: '42' }] : [],
      );
      findUnmappedPlayers.mockResolvedValue([
        {
          playerId: 'p_1',
          name: 'Alex Example',
          clubId: 't_1',
          clubName: 'Club',
          shirtNumber: '9',
        },
      ]);
      getSquad.mockResolvedValue({
        endpoint: '/players/squads?team=42',
        observedAt,
        data: [
          {
            id: 7,
            name: 'A. Example',
            shirtNumber: 9,
            age: 25,
            photoUrl: 'https://media.invalid/7.png',
            birthDate: null,
            providedFields: ['id', 'name', 'age'],
          },
          {
            id: 8,
            name: 'B. Other',
            shirtNumber: null,
            age: null,
            photoUrl: null,
            birthDate: null,
            providedFields: ['id', 'name', 'photo'],
          },
        ],
      });
    });

    it('reports coverage and compares the whole canonical squad', async () => {
      const report = await inspectSquad();

      expect(findUnmappedPlayers).toHaveBeenCalledWith({
        clubIds: ['t_1'],
        playerIds: null,
        includeApproved: true,
      });
      expect(getSquad).toHaveBeenCalledExactlyOnceWith(42, one);
      expect(getTeamPlayers).not.toHaveBeenCalled();
      expect(getTeamTransfers).not.toHaveBeenCalled();
      expect(report).toMatchObject({
        canonicalPlayers: 1,
        squad: {
          players: 2,
          withShirtNumber: 1,
          withAge: 1,
          withPhoto: 1,
          withDateOfBirth: 0,
          providedFields: ['age', 'id', 'name', 'photo'],
        },
        comparison: { counts: { single_match: 1 } },
        failures: [],
      });
    });

    it('sends nothing in a dry run', async () => {
      expect(await inspectSquad(true)).toMatchObject({
        canonicalPlayers: 1,
        squad: null,
        comparison: null,
      });
      expect(getSquad).not.toHaveBeenCalled();
    });

    it('reports a failure without asking again', async () => {
      getSquad.mockRejectedValue(new ApiFootballBudgetExceededError('1'));

      expect(await inspectSquad()).toMatchObject({
        squad: null,
        comparison: null,
        failures: [{ listing: 'squad' }],
      });
      expect(getSquad).toHaveBeenCalledTimes(1);
    });
  });

  describe('inspectProfiles', () => {
    const three = new RequestAllowance(3);
    const inspectProfiles = (dryRun = false) =>
      service.inspectProfiles({
        clubId: 't_1',
        season: 2026,
        allowance: three,
        dryRun,
      });
    const answer = (allPagesRead: boolean | null, failure: string | null) =>
      inspectTeamPlayers.mockResolvedValue({
        endpoint: '/players?team=42&season=2026',
        observedAt,
        data: {
          pages: [],
          allPagesRead,
          failure,
          players: [
            player(7, { photoUrl: 'https://media.invalid/7.png' }),
            player(8, {
              birthDate: null,
              conflictingBirthDates: ['2001-02-03', '2002-02-03'],
            }),
          ],
        },
      });

    beforeEach(() => {
      list.mockImplementation(async (entity: string) =>
        entity === 'club'
          ? [{ canonicalName: 'Club', providerId: '42' }]
          : [
              { canonicalId: 'p_1', canonicalName: 'One', providerId: '7' },
              { canonicalId: 'p_2', canonicalName: 'Two', providerId: '9' },
            ],
      );
      findUnmappedPlayers.mockResolvedValue([{ playerId: 'p_1' }]);
    });

    it('shows the budget and sends nothing in a dry run', async () => {
      expect(await inspectProfiles(true)).toMatchObject({
        plan: {
          maxRequests: 3,
          pagesWithoutRetries: [
            '/players?team=42&season=2026',
            '/players?team=42&season=2026&page=2',
            '/players?team=42&season=2026&page=3',
          ],
        },
        canonicalPlayers: 1,
        approvedMappings: { total: 2, atClub: 1 },
        profiles: null,
        comparison: null,
        requests: { used: 0, runLimit: 3 },
      });
      expect(inspectTeamPlayers).not.toHaveBeenCalled();
    });

    it('compares the players with the approved mappings', async () => {
      answer(true, null);

      const report = await inspectProfiles();

      expect(inspectTeamPlayers).toHaveBeenCalledExactlyOnceWith(
        42,
        2026,
        three,
      );
      expect(getTeamTransfers).not.toHaveBeenCalled();
      expect(report).toMatchObject({
        profiles: {
          players: 2,
          withDateOfBirth: 1,
          withPhoto: 1,
          allPagesRead: true,
        },
        comparison: {
          approved: [
            {
              playerId: 'p_1',
              atClub: true,
              outcome: 'listed',
              birthDate: '2001-02-03',
              hasPhoto: true,
            },
            { playerId: 'p_2', atClub: false, outcome: 'not_listed' },
          ],
          listedWithoutApprovedMapping: 1,
        },
        failures: [],
      });
      expect(report.profiles?.list).toMatchObject([
        { id: 7, conflictingBirthDates: [] },
        { id: 8, conflictingBirthDates: ['2001-02-03', '2002-02-03'] },
      ]);
    });

    it.each([
      [false, 'cut short'],
      [null, null],
    ])(
      'does not take a player for absent when allPagesRead is %s',
      async (allPagesRead, failure) => {
        answer(allPagesRead, failure);

        const report = await inspectProfiles();

        expect(report.comparison?.approved[1].outcome).toBe('unknown');
        expect(report.failures).toHaveLength(failure === null ? 0 : 1);
      },
    );
  });

  it('stops when the requests are used up', async () => {
    getTeamTransfers.mockRejectedValue(new ApiFootballBudgetExceededError('6'));

    expect((await inspect()).failures).toHaveLength(1);
    expect(getTeamPlayers).not.toHaveBeenCalled();
  });
});
