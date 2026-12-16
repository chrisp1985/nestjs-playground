import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  emptyPlayerAggregate,
  type PlayerAggregate,
} from './player-aggregation.query.js';
import type { PlayerAggregationRepository } from './player-aggregation.repository.js';
import {
  InvalidPlayerStatisticsQueryError,
  PlayerStatisticsService,
} from './player-statistics.service.js';

// Aggregation itself is covered by test/player-statistics.e2e-spec.ts; these
// tests cover validation, scoping and the shape of the result.
describe('PlayerStatisticsService', () => {
  const findPlayer = vi.fn();
  const aggregate = vi.fn();
  const repository = {
    findPlayer,
    aggregate,
  } as unknown as PlayerAggregationRepository;

  const player = {
    playerId: 'p_1',
    name: 'Synthetic Player',
    imageUrl: 'https://img.test/p_1.png',
  };

  let service: PlayerStatisticsService;

  beforeEach(() => {
    vi.clearAllMocks();
    findPlayer.mockResolvedValue(player);
    aggregate.mockResolvedValue({ aggregates: [], clubs: [] });
    service = new PlayerStatisticsService(repository);
  });

  function aggregateWithGoals(): PlayerAggregate {
    const result = emptyPlayerAggregate('p_1');

    result.appearances = 2;
    result.starts = 1;
    result.matchesWithLineupData = 2;
    result.minutesPlayed = { total: 120, matchesWithData: 2 };
    result.additive.goals = {
      total: 2,
      per90: 1.5,
      coverage: {
        matchesWithData: 2,
        matchesWithMinutes: 2,
        minutesWithData: 120,
        minutesBasis: 'minutes_played',
      },
    };
    result.weightedAverages.passAccuracy = {
      value: 75,
      weightTotal: 60,
      coverage: {
        matchesWithData: 2,
        matchesWithMinutes: 2,
        minutesWithData: 128,
        minutesBasis: 'advanced_minutes_played',
      },
    };

    return result;
  }

  it('returns null for an unknown player without aggregating', async () => {
    findPlayer.mockResolvedValue(null);

    await expect(
      service.getPlayerStatistics({
        playerId: 'missing',
        season: '2026/2027',
      }),
    ).resolves.toBeNull();
    expect(aggregate).not.toHaveBeenCalled();
  });

  it.each([
    [{ playerId: '', season: '2026/2027' }, 'playerId'],
    [{ playerId: 'p_1', season: '  ' }, 'season'],
    [{ playerId: 'p_1', season: '2026/2027', leagueId: '' }, 'leagueId'],
    [{ playerId: 'p_1', season: '2026/2027', clubId: ' ' }, 'clubId'],
  ])('rejects %o before any database work', async (query, field) => {
    const error = await service
      .getPlayerStatistics(query)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidPlayerStatisticsQueryError);
    expect((error as Error).message).toContain(field);
    expect(findPlayer).not.toHaveBeenCalled();
  });

  it('aggregates only the requested player within the requested scope', async () => {
    await service.getPlayerStatistics({
      playerId: 'p_1',
      season: '2026/2027',
      leagueId: 'l_1',
    });

    expect(aggregate).toHaveBeenCalledWith({
      season: '2026/2027',
      leagueId: 'l_1',
      clubId: null,
      playerIds: ['p_1'],
    });
  });

  it('reports a known player without appearances as zero appearances and null metrics', async () => {
    const result = await service.getPlayerStatistics({
      playerId: 'p_1',
      season: '2026/2027',
    });

    expect(result).toMatchObject({
      playerId: 'p_1',
      name: 'Synthetic Player',
      imageUrl: 'https://img.test/p_1.png',
      scope: { season: '2026/2027', leagueId: null, clubId: null },
      clubs: [],
      appearances: {
        matches: 0,
        starts: 0,
        minutesPlayed: { total: 0, matchesWithData: 0 },
      },
    });
    expect(result!.core.goals.total).toBeNull();
    expect(result!.core.averageRating.value).toBeNull();
    expect(result!.advanced.passAccuracy.value).toBeNull();
  });

  it('groups aggregated metrics into core and advanced statistics', async () => {
    aggregate.mockResolvedValue({
      aggregates: [aggregateWithGoals()],
      clubs: [
        {
          playerId: 'p_1',
          clubId: 'c_1',
          name: 'First Club',
          imageUrl: null,
          appearances: 2,
          starts: 1,
          minutesPlayed: { total: 120, matchesWithData: 2 },
        },
      ],
    });

    const result = await service.getPlayerStatistics({
      playerId: 'p_1',
      season: '2026/2027',
      clubId: 'c_1',
    });

    expect(result!.scope.clubId).toBe('c_1');
    expect(result!.clubs).toEqual([
      {
        clubId: 'c_1',
        name: 'First Club',
        imageUrl: null,
        appearances: 2,
        starts: 1,
        minutesPlayed: { total: 120, matchesWithData: 2 },
      },
    ]);
    expect(result!.appearances).toEqual({
      matches: 2,
      starts: 1,
      matchesWithLineupData: 2,
      minutesPlayed: { total: 120, matchesWithData: 2 },
      advancedMinutesPlayed: { total: 0, matchesWithData: 0 },
    });
    expect(result!.core.goals.per90).toBe(1.5);
    expect(result!.advanced.passAccuracy.value).toBe(75);
    expect(Object.keys(result!.core).sort()).toEqual([
      'assists',
      'averageRating',
      'expectedAssists',
      'expectedGoals',
      'goals',
    ]);
    expect(Object.keys(result!.advanced)).toHaveLength(17);
  });
});
