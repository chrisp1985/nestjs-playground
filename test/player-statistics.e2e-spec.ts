import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DataSource } from 'typeorm';

import type {
  FootballJsonObject,
  FootballLeague,
  FootballMatchDataset,
  FootballPlayerStats,
} from '../src/football/football-data.types.js';
import { FootballRepository } from '../src/football/persistence/football.repository.js';
import { PlayerAggregationRepository } from '../src/football/statistics/player-aggregation.repository.js';
import type { PlayerStatistics } from '../src/football/statistics/player-statistics.dto.js';
import { PlayerStatisticsService } from '../src/football/statistics/player-statistics.service.js';

/*
 * Runs against the docker Postgres (db/init/10-football-recruitment.sql).
 * Fixtures are stored through FootballRepository, exactly as ingestion stores
 * them. Every identifier carries a per-run prefix, and only rows with that
 * prefix are deleted afterwards, so existing data is never touched.
 *
 * Fixture overview (season 2026/2027 unless stated):
 *
 *   m1  league-1  A v B  2026-08-20
 *   m2  league-1  A v C  2026-09-01
 *   m5  league-1  A v D  2026-09-15
 *   m3  league-2  C v D  2027-01-20
 *   m4  league-1  A v B  2025-09-01  (season 2025/2026)
 *
 *   mid        A in m1 (start), m2 (sub), m5 (0 min, unused), then C in m3
 *              (start, no advanced feed); also A in m4 (other season)
 *   bench      A in m1, 0 minutes in both feeds
 *   unused     A in m2, no statistics at all
 *   no-minutes A in m2, starter whose minutes were not reported
 *   partial    B in m1, advanced stats without advanced minutes
 *   opponent   B in m1 and C in m2, padding so joins have rows to multiply
 *   progressor A in m1 (8 progressive passes, 90 advanced minutes) and m2
 *              (4 progressive passes, advanced minutes missing)
 *   cameo      A in m1 (6 progressive passes, 90 advanced minutes) and m5
 *              (2 progressive passes, 0 advanced minutes, 3 standard minutes)
 *   zero-only  A in m5 (1 progressive pass, 0 advanced minutes)
 */
describe('PlayerStatisticsService (integration)', () => {
  const prefix = `itest-${randomUUID().slice(0, 8)}-`;
  const id = (name: string) => `${prefix}${name}`;

  const SEASON = '2026/2027';
  const PREVIOUS_SEASON = '2025/2026';

  const league1: FootballLeague = {
    leagueId: id('league-1'),
    name: 'Synthetic League One',
    country: 'Testland',
  };
  const league2: FootballLeague = {
    leagueId: id('league-2'),
    name: 'Synthetic League Two',
    country: 'Testland',
  };

  const club = {
    A: id('club-a'),
    B: id('club-b'),
    C: id('club-c'),
    D: id('club-d'),
  };

  let dataSource: DataSource;
  let service: PlayerStatisticsService;

  // --- Fixture builders ----------------------------------------------------

  interface Entry {
    player: string;
    clubId: string;
    /** Null: no line-up entry for this player. */
    starter: boolean | null;
    stats: Partial<FootballPlayerStats>;
  }

  /** Advanced statistics JSON in the shape the mapper stores. */
  function advanced(
    minutes: number | null,
    groups: Partial<
      Record<
        'passing' | 'carrying' | 'creation' | 'defending',
        FootballJsonObject
      >
    >,
  ): FootballJsonObject {
    return {
      shirt_number: 8,
      minutes_played: minutes,
      actions: 10,
      ...groups,
      goalkeeping: null,
    };
  }

  function match(
    name: string,
    league: FootballLeague,
    season: string,
    kickoff: string,
    homeClubId: string,
    awayClubId: string,
    entries: Entry[],
  ): FootballMatchDataset {
    const matchId = id(name);

    return {
      match: {
        matchId,
        leagueId: league.leagueId,
        season,
        kickoffAt: new Date(kickoff),
        status: 'finished',
        homeClubId,
        awayClubId,
        homeScore: 1,
        awayScore: 1,
      },
      clubs: [homeClubId, awayClubId].map((clubId) => ({
        clubId,
        name: `Club ${clubId.slice(prefix.length)}`,
        imageUrl: null,
      })),
      players: entries.map((entry) => ({
        playerId: id(entry.player),
        name: `Player ${entry.player}`,
        imageUrl: entry.player === 'mid' ? 'https://img.test/mid.png' : null,
      })),
      // Both clubs always have team statistics, so a join on match_id
      // alone would double every player row.
      teamStats: [homeClubId, awayClubId].map((clubId) => ({
        matchId,
        clubId,
        formation: '4-4-2',
        coachName: null,
        lineupConfirmed: true,
        advancedStats: { actions: 500 },
      })),
      lineups: entries
        .filter((entry) => entry.starter !== null)
        .map((entry) => ({
          matchId,
          playerId: id(entry.player),
          clubId: entry.clubId,
          isStarter: entry.starter!,
          positionId: null,
          shirtNumber: null,
          isCaptain: null,
          pitchX: null,
          pitchY: null,
        })),
      playerStats: entries.map((entry) => ({
        matchId,
        playerId: id(entry.player),
        clubId: entry.clubId,
        minutesPlayed: null,
        advancedMinutesPlayed: null,
        goals: null,
        assists: null,
        rating: null,
        expectedGoals: null,
        expectedAssists: null,
        standardStats: [],
        advancedStats: null,
        ...entry.stats,
      })),
    };
  }

  function opponent(clubId: string): Entry {
    return {
      player: 'opponent',
      clubId,
      starter: true,
      stats: {
        minutesPlayed: 90,
        advancedMinutesPlayed: 92,
        goals: 1,
        rating: 6.5,
        advancedStats: advanced(92, {
          passing: { passes: 40, pass_accuracy: 90, key_passes: 1 },
          defending: { tackles: 4 },
        }),
      },
    };
  }

  const fixtures: [FootballLeague, FootballMatchDataset][] = [
    [
      league1,
      match('m1', league1, SEASON, '2026-08-20T19:00:00Z', club.A, club.B, [
        {
          player: 'mid',
          clubId: club.A,
          starter: true,
          stats: {
            minutesPlayed: 90,
            advancedMinutesPlayed: 95,
            goals: 1,
            assists: 0,
            rating: 7.0,
            expectedGoals: 0.4,
            expectedAssists: 0.2,
            advancedStats: advanced(95, {
              passing: {
                passes: 50,
                pass_accuracy: 80,
                progressive_passes: 5,
                key_passes: 2,
                through_balls: 1,
                crosses: 3,
              },
              carrying: {
                progressive_carries: 4,
                take_ons: 5,
                take_ons_won: 3,
              },
              creation: { chances_created: 2 },
              defending: {
                tackles: 3,
                interceptions: 1,
                clearances: 2,
                blocks: 1,
                duels_won: 6,
                aerials: 4,
                aerials_won: 2,
              },
            }),
          },
        },
        {
          player: 'bench',
          clubId: club.A,
          starter: false,
          stats: {
            minutesPlayed: 0,
            advancedMinutesPlayed: 0,
            goals: 0,
            assists: 0,
            rating: 6.0,
            advancedStats: advanced(0, {
              passing: { passes: 0, pass_accuracy: 0 },
            }),
          },
        },
        {
          player: 'partial',
          clubId: club.B,
          starter: true,
          stats: {
            minutesPlayed: 90,
            advancedMinutesPlayed: null,
            goals: 0,
            // Reported advanced statistics, but without minutes;
            // no defending group and a JSON null for key passes.
            advancedStats: advanced(null, {
              passing: {
                passes: 20,
                pass_accuracy: 90,
                key_passes: null,
              },
            }),
          },
        },
        opponent(club.B),
        {
          player: 'progressor',
          clubId: club.A,
          starter: true,
          stats: {
            minutesPlayed: 90,
            advancedMinutesPlayed: 90,
            advancedStats: advanced(90, {
              passing: { progressive_passes: 8 },
            }),
          },
        },
        {
          player: 'cameo',
          clubId: club.A,
          starter: true,
          stats: {
            minutesPlayed: 90,
            advancedMinutesPlayed: 90,
            advancedStats: advanced(90, {
              passing: { progressive_passes: 6 },
            }),
          },
        },
      ]),
    ],
    [
      league1,
      match('m2', league1, SEASON, '2026-09-01T19:00:00Z', club.A, club.C, [
        {
          player: 'mid',
          clubId: club.A,
          starter: false,
          stats: {
            minutesPlayed: 30,
            advancedMinutesPlayed: 33,
            goals: 0,
            assists: 1,
            rating: null,
            expectedGoals: null,
            expectedAssists: 0.3,
            advancedStats: advanced(33, {
              passing: {
                passes: 10,
                pass_accuracy: 50,
                progressive_passes: 0,
                key_passes: null,
              },
              defending: { tackles: 0 },
            }),
          },
        },
        {
          player: 'unused',
          clubId: club.A,
          starter: false,
          stats: {},
        },
        {
          player: 'no-minutes',
          clubId: club.A,
          starter: true,
          stats: {
            goals: 1,
            advancedStats: advanced(null, {
              passing: { passes: 0, pass_accuracy: 0 },
            }),
          },
        },
        opponent(club.C),
        {
          // Advanced statistics reported without advanced minutes.
          player: 'progressor',
          clubId: club.A,
          starter: true,
          stats: {
            minutesPlayed: 90,
            advancedMinutesPlayed: null,
            advancedStats: advanced(null, {
              passing: { progressive_passes: 4 },
            }),
          },
        },
      ]),
    ],
    [
      league1,
      match('m5', league1, SEASON, '2026-09-15T19:00:00Z', club.A, club.D, [
        {
          // Named in the squad, never came on.
          player: 'mid',
          clubId: club.A,
          starter: false,
          stats: {
            minutesPlayed: 0,
            goals: 0,
            assists: 0,
            rating: 6.0,
          },
        },
        {
          // A late substitute: the standard feed credits 3
          // minutes, the advanced feed reports 0 yet still
          // records events.
          player: 'cameo',
          clubId: club.A,
          starter: false,
          stats: {
            minutesPlayed: 3,
            advancedMinutesPlayed: 0,
            advancedStats: advanced(0, {
              passing: { progressive_passes: 2 },
            }),
          },
        },
        {
          player: 'zero-only',
          clubId: club.A,
          starter: false,
          stats: {
            minutesPlayed: 2,
            advancedMinutesPlayed: 0,
            advancedStats: advanced(0, {
              passing: { progressive_passes: 1 },
            }),
          },
        },
      ]),
    ],
    [
      league2,
      match('m3', league2, SEASON, '2027-01-20T15:00:00Z', club.C, club.D, [
        {
          player: 'mid',
          clubId: club.C,
          starter: true,
          stats: {
            minutesPlayed: 60,
            advancedMinutesPlayed: null,
            goals: 2,
            assists: 0,
            rating: 8.0,
            expectedGoals: 1.0,
            expectedAssists: null,
            advancedStats: null,
          },
        },
      ]),
    ],
    [
      league1,
      match(
        'm4',
        league1,
        PREVIOUS_SEASON,
        '2025-09-01T15:00:00Z',
        club.A,
        club.B,
        [
          {
            player: 'mid',
            clubId: club.A,
            starter: true,
            stats: {
              minutesPlayed: 90,
              advancedMinutesPlayed: 90,
              goals: 5,
            },
          },
        ],
      ),
    ],
  ];

  beforeAll(async () => {
    dataSource = new DataSource({
      type: 'postgres',
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT),
      database: process.env.DB_NAME,
      username: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      synchronize: false,
    });

    await dataSource.initialize();

    const footballRepository = new FootballRepository(dataSource);

    for (const [league, dataset] of fixtures) {
      await footballRepository.saveMatch(league, dataset);
    }

    service = new PlayerStatisticsService(
      new PlayerAggregationRepository(dataSource),
    );
  });

  afterAll(async () => {
    if (!dataSource?.isInitialized) {
      return;
    }

    const like = `${prefix}%`;

    await dataSource.transaction(async (manager) => {
      for (const table of [
        'football_player_stats',
        'football_lineups',
        'football_team_stats',
        'football_matches',
      ]) {
        await manager.query(`DELETE FROM ${table} WHERE match_id LIKE $1`, [
          like,
        ]);
      }

      for (const [table, column] of [
        ['football_players', 'player_id'],
        ['football_clubs', 'club_id'],
        ['football_leagues', 'league_id'],
      ]) {
        await manager.query(`DELETE FROM ${table} WHERE ${column} LIKE $1`, [
          like,
        ]);
      }
    });

    await dataSource.destroy();
  });

  async function statsFor(
    player: string,
    scope: { season?: string; leagueId?: string; clubId?: string } = {},
  ): Promise<PlayerStatistics> {
    const result = await service.getPlayerStatistics({
      playerId: id(player),
      season: scope.season ?? SEASON,
      leagueId: scope.leagueId,
      clubId: scope.clubId,
    });

    expect(result).not.toBeNull();

    return result!;
  }

  // --- Multiple matches ----------------------------------------------------

  describe('multiple match aggregation', () => {
    it('sums appearances, starts and minutes across matches', async () => {
      const result = await statsFor('mid');

      expect(result).toMatchObject({
        playerId: id('mid'),
        name: 'Player mid',
        imageUrl: 'https://img.test/mid.png',
        scope: { season: SEASON, leagueId: null, clubId: null },
      });
      expect(result.appearances).toEqual({
        matches: 3,
        starts: 2,
        matchesWithLineupData: 3,
        minutesPlayed: { total: 180, matchesWithData: 3 },
        advancedMinutesPlayed: { total: 128, matchesWithData: 2 },
      });
    });

    it('sums additive statistics and averages ratings', async () => {
      const { core, advanced } = await statsFor('mid');

      expect(core.goals).toMatchObject({
        total: 3,
        coverage: {
          matchesWithData: 3,
          matchesWithMinutes: 3,
          minutesWithData: 180,
        },
      });
      expect(core.assists.total).toBe(1);
      expect(core.expectedGoals.total).toBeCloseTo(1.4);
      expect(core.expectedAssists.total).toBeCloseTo(0.5);
      expect(core.averageRating).toEqual({
        value: 7.5,
        coverage: {
          matchesWithData: 2,
          matchesWithMinutes: 2,
          minutesWithData: 150,
          minutesBasis: 'minutes_played',
        },
      });

      expect(advanced.passes.total).toBe(60);
      expect(advanced.progressivePasses.total).toBe(5);
      expect(advanced.throughBalls.total).toBe(1);
      expect(advanced.crosses.total).toBe(3);
      expect(advanced.progressiveCarries.total).toBe(4);
      expect(advanced.takeOns.total).toBe(5);
      expect(advanced.successfulTakeOns.total).toBe(3);
      expect(advanced.chancesCreated.total).toBe(2);
      expect(advanced.tackles.total).toBe(3);
      expect(advanced.interceptions.total).toBe(1);
      expect(advanced.clearances.total).toBe(2);
      expect(advanced.blocks.total).toBe(1);
      expect(advanced.duelsWon.total).toBe(6);
      expect(advanced.aerials.total).toBe(4);
      expect(advanced.aerialsWon.total).toBe(2);
    });
  });

  // --- Scope ---------------------------------------------------------------

  describe('filtering', () => {
    it('excludes other seasons', async () => {
      const previous = await statsFor('mid', {
        season: PREVIOUS_SEASON,
      });

      expect(previous.appearances.matches).toBe(1);
      expect(previous.core.goals.total).toBe(5);
      expect(previous.scope.season).toBe(PREVIOUS_SEASON);
    });

    it('filters by league', async () => {
      const leagueOne = await statsFor('mid', {
        leagueId: league1.leagueId,
      });
      const leagueTwo = await statsFor('mid', {
        leagueId: league2.leagueId,
      });

      expect(leagueOne.appearances.matches).toBe(2);
      expect(leagueOne.core.goals.total).toBe(1);
      expect(leagueOne.clubs.map((c) => c.clubId)).toEqual([club.A]);

      expect(leagueTwo.appearances.matches).toBe(1);
      expect(leagueTwo.core.goals.total).toBe(2);
      expect(leagueTwo.clubs.map((c) => c.clubId)).toEqual([club.C]);
    });

    it('filters by the club the player represented', async () => {
      const forC = await statsFor('mid', { clubId: club.C });

      expect(forC.appearances.matches).toBe(1);
      expect(forC.core.goals.total).toBe(2);
      expect(forC.scope.clubId).toBe(club.C);

      // Club C played in m2, but mid played for A in that match.
      expect(forC.appearances.minutesPlayed.total).toBe(60);
    });

    it('combines league and club filters', async () => {
      const none = await statsFor('mid', {
        leagueId: league2.leagueId,
        clubId: club.A,
      });

      expect(none.appearances.matches).toBe(0);
      expect(none.clubs).toEqual([]);
      expect(none.core.goals.total).toBeNull();
    });
  });

  // --- Ratios and rates ----------------------------------------------------

  describe('weighted pass accuracy', () => {
    it('weights accuracy by attempted passes', async () => {
      const { advanced } = await statsFor('mid');

      // (50 * 80 + 10 * 50) / 60, not the unweighted mean of 65.
      expect(advanced.passAccuracy.value).toBeCloseTo(75);
      expect(advanced.passAccuracy.weightTotal).toBe(60);
      expect(advanced.passAccuracy.coverage).toEqual({
        matchesWithData: 2,
        matchesWithMinutes: 2,
        minutesWithData: 128,
        minutesBasis: 'advanced_minutes_played',
      });
    });

    it('returns null when no passes were attempted', async () => {
      const { advanced } = await statsFor('no-minutes');

      expect(advanced.passAccuracy.value).toBeNull();
      expect(advanced.passAccuracy.weightTotal).toBe(0);
      expect(advanced.passAccuracy.coverage.matchesWithData).toBe(1);
    });
  });

  describe('per-90 calculations', () => {
    it('uses standard minutes for standard statistics', async () => {
      const { core } = await statsFor('mid');

      expect(core.goals.per90).toBeCloseTo((3 * 90) / 180);
      // xG reported in m1 (90) and m3 (60) only.
      expect(core.expectedGoals.per90).toBeCloseTo((1.4 * 90) / 150);
      expect(core.expectedGoals.coverage.minutesWithData).toBe(150);
    });

    it('uses advanced minutes for advanced statistics', async () => {
      const { advanced } = await statsFor('mid');

      expect(advanced.passes.per90).toBeCloseTo((60 * 90) / 128);
      expect(advanced.tackles.per90).toBeCloseTo((3 * 90) / 128);
      expect(advanced.passes.coverage.minutesBasis).toBe(
        'advanced_minutes_played',
      );
    });

    it('uses only the minutes of matches reporting the metric', async () => {
      const { advanced } = await statsFor('mid');

      // Key passes are null in m2, so only m1's 95 minutes count.
      expect(advanced.keyPasses).toEqual({
        total: 2,
        per90: expect.closeTo((2 * 90) / 95, 10),
        coverage: {
          matchesWithData: 1,
          matchesWithMinutes: 1,
          minutesWithData: 95,
          minutesBasis: 'advanced_minutes_played',
        },
      });
    });
  });

  describe('per-90 eligibility', () => {
    it('restricts numerator and denominator to matches with both the metric and its minutes', async () => {
      const { advanced } = await statsFor('progressor');

      // m1: 8 in 90 advanced minutes. m2: 4 with advanced minutes
      // missing. The total counts both; per-90 only m1, i.e. 8 * 90 / 90,
      // not 12 * 90 / 90.
      expect(advanced.progressivePasses).toEqual({
        total: 12,
        per90: 8,
        coverage: {
          matchesWithData: 2,
          matchesWithMinutes: 1,
          minutesWithData: 90,
          minutesBasis: 'advanced_minutes_played',
        },
      });
    });

    it('excludes a match with zero relevant minutes from per-90 but keeps it in the total', async () => {
      const { appearances, advanced } = await statsFor('cameo');

      // m5 is an appearance (3 standard minutes) with 0 advanced
      // minutes. Its 2 progressive passes count towards the total, but
      // adding them to the per-90 numerator with no denominator would
      // give 8 * 90 / 90 instead of 6 * 90 / 90.
      expect(appearances.matches).toBe(2);
      expect(appearances.advancedMinutesPlayed).toEqual({
        total: 90,
        matchesWithData: 2,
      });
      expect(advanced.progressivePasses).toEqual({
        total: 8,
        per90: 6,
        coverage: {
          matchesWithData: 2,
          matchesWithMinutes: 1,
          minutesWithData: 90,
          minutesBasis: 'advanced_minutes_played',
        },
      });
    });

    it('gives no per-90 when every reporting match has zero relevant minutes', async () => {
      const { advanced } = await statsFor('zero-only');

      expect(advanced.progressivePasses).toEqual({
        total: 1,
        per90: null,
        coverage: {
          matchesWithData: 1,
          matchesWithMinutes: 0,
          minutesWithData: 0,
          minutesBasis: 'advanced_minutes_played',
        },
      });
    });
  });

  // --- Missing versus zero -------------------------------------------------

  describe('missing statistics versus genuine zeros', () => {
    it('counts a reported zero as data and a null as missing', async () => {
      const { advanced } = await statsFor('mid');

      // Tackles: 3 in m1, a genuine 0 in m2.
      expect(advanced.tackles.coverage.matchesWithData).toBe(2);
      // Progressive passes: 5 in m1, a genuine 0 in m2.
      expect(advanced.progressivePasses.coverage.matchesWithData).toBe(2);
      // Interceptions: absent from m2's defending group.
      expect(advanced.interceptions.coverage.matchesWithData).toBe(1);
    });

    it('returns zero, not null, for a metric reported only as zero', async () => {
      const { core, advanced } = await statsFor('partial');

      expect(core.goals).toEqual({
        total: 0,
        per90: 0,
        coverage: {
          matchesWithData: 1,
          matchesWithMinutes: 1,
          minutesWithData: 90,
          minutesBasis: 'minutes_played',
        },
      });
      expect(advanced.tackles.total).toBeNull();
      expect(advanced.keyPasses.total).toBeNull();
    });
  });

  describe('partial metric coverage', () => {
    it('keeps totals but withholds per-90 when the relevant minutes are missing', async () => {
      const { appearances, advanced, core } = await statsFor('partial');

      expect(appearances.advancedMinutesPlayed).toEqual({
        total: null,
        matchesWithData: 0,
      });
      expect(advanced.passes).toEqual({
        total: 20,
        per90: null,
        coverage: {
          matchesWithData: 1,
          matchesWithMinutes: 0,
          minutesWithData: 0,
          minutesBasis: 'advanced_minutes_played',
        },
      });
      // Standard minutes are never substituted for advanced ones.
      expect(core.goals.coverage.minutesWithData).toBe(90);
      expect(advanced.passAccuracy.value).toBeCloseTo(90);
    });

    it('excludes matches without advanced data from advanced coverage', async () => {
      const { advanced } = await statsFor('mid');

      // m3 had standard but no advanced statistics.
      expect(advanced.passes.coverage.matchesWithData).toBe(2);
    });
  });

  // --- Appearances ---------------------------------------------------------

  describe('zero-minute players', () => {
    it('does not count a zero-minute squad entry as an appearance', async () => {
      const result = await statsFor('bench');

      expect(result.appearances).toEqual({
        matches: 0,
        starts: 0,
        matchesWithLineupData: 0,
        minutesPlayed: { total: 0, matchesWithData: 0 },
        advancedMinutesPlayed: { total: 0, matchesWithData: 0 },
      });
      // Its zeros and default rating are not evidence of performance.
      expect(result.core.goals.total).toBeNull();
      expect(result.core.goals.per90).toBeNull();
      expect(result.core.averageRating.value).toBeNull();
      expect(result.advanced.passAccuracy.value).toBeNull();
    });

    it('ignores a zero-minute squad entry among real appearances', async () => {
      // mid's m5 entry has 0 minutes, 0 goals and a 6.0 rating.
      const { appearances, core } = await statsFor('mid');

      expect(appearances.matches).toBe(3);
      expect(core.goals.coverage.matchesWithData).toBe(3);
      expect(core.averageRating.value).toBe(7.5);
    });

    it('counts a starter without reported minutes but gives no per-90', async () => {
      const result = await statsFor('no-minutes');

      expect(result.appearances).toMatchObject({
        matches: 1,
        starts: 1,
        minutesPlayed: { total: null, matchesWithData: 0 },
      });
      expect(result.core.goals).toEqual({
        total: 1,
        per90: null,
        coverage: {
          matchesWithData: 1,
          matchesWithMinutes: 0,
          minutesWithData: 0,
          minutesBasis: 'minutes_played',
        },
      });
    });
  });

  describe('players who did not make an appearance', () => {
    it('returns the player with no appearances, clubs or metric values', async () => {
      const result = await statsFor('unused');

      expect(result.name).toBe('Player unused');
      expect(result.clubs).toEqual([]);
      expect(result.appearances.matches).toBe(0);
      expect(result.appearances.minutesPlayed.total).toBe(0);
      expect(result.core.goals.total).toBeNull();
      expect(result.core.goals.coverage.matchesWithData).toBe(0);
    });

    it('returns an empty result for a season without data', async () => {
      const result = await statsFor('mid', { season: '1999/2000' });

      expect(result.appearances.matches).toBe(0);
      expect(result.clubs).toEqual([]);
    });
  });

  describe('players who represented multiple clubs', () => {
    it('lists each club with its own appearances, earliest first', async () => {
      const { clubs } = await statsFor('mid');

      expect(clubs).toEqual([
        {
          clubId: club.A,
          name: 'Club club-a',
          imageUrl: null,
          appearances: 2,
          starts: 1,
          minutesPlayed: { total: 120, matchesWithData: 2 },
        },
        {
          clubId: club.C,
          name: 'Club club-c',
          imageUrl: null,
          appearances: 1,
          starts: 1,
          minutesPlayed: { total: 60, matchesWithData: 1 },
        },
      ]);
    });

    it('lists a club only when the player appeared for it', async () => {
      const { clubs } = await statsFor('opponent');

      expect(clubs.map((c) => c.clubId)).toEqual([club.B, club.C]);
    });
  });

  describe('unknown players', () => {
    it('returns null for an unknown player id', async () => {
      await expect(
        service.getPlayerStatistics({
          playerId: id('nobody'),
          season: SEASON,
        }),
      ).resolves.toBeNull();
    });
  });

  describe('duplicate counting', () => {
    it('counts each match once despite multiple team statistics, line-ups and players', async () => {
      // Every fixture match has two team statistics rows and several
      // line-up rows; a join that fanned out would inflate these.
      const { appearances, core, advanced } = await statsFor('opponent');

      expect(appearances.matches).toBe(2);
      expect(appearances.starts).toBe(2);
      expect(appearances.minutesPlayed.total).toBe(180);
      expect(core.goals.total).toBe(2);
      expect(core.averageRating.value).toBe(6.5);
      expect(advanced.passes.total).toBe(80);
      expect(advanced.passAccuracy.value).toBeCloseTo(90);
    });

    it('matches the stored rows directly', async () => {
      const [stored] = await dataSource.query(
        `SELECT COUNT(*)::int AS matches, SUM(goals)::int AS goals
                FROM football_player_stats
                WHERE player_id = $1 AND minutes_played > 0`,
        [id('opponent')],
      );
      const { appearances, core } = await statsFor('opponent');

      expect(appearances.matches).toBe(stored.matches);
      expect(core.goals.total).toBe(stored.goals);
    });
  });
});
