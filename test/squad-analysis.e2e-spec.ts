import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DataSource } from 'typeorm';

import type {
  FootballLeague,
  FootballMatchDataset,
  FootballPlayerStats,
} from '../src/football/football-data.types.js';
import { FootballRepository } from '../src/football/persistence/football.repository.js';
import type {
  ObservedSquadPlayer,
  PositionAnalysis,
  SquadAnalysis,
} from '../src/football/squad/squad-analysis.dto.js';
import { SquadAnalysisRepository } from '../src/football/squad/squad-analysis.repository.js';
import { SquadAnalysisService } from '../src/football/squad/squad-analysis.service.js';
import { PlayerAggregationRepository } from '../src/football/statistics/player-aggregation.repository.js';

/*
 * Runs against the docker Postgres (db/init/10-football-recruitment.sql).
 * Fixtures are stored through FootballRepository, exactly as ingestion stores
 * them. Every identifier carries a per-run prefix, and only rows with that
 * prefix are deleted afterwards, so existing data is never touched.
 *
 * Fixture overview (season 2026/2027 unless stated):
 *
 *   m1  league-1  A v B  2026-08-20  A 4-2-3-1
 *   m2  league-1  A v C  2026-09-01  A 3-4-2-1
 *   m6  league-1  C v A  2026-11-01  A: no line-up, no formation
 *   m3  league-2  D v A  2027-01-10  A 5-3-2
 *   m4  league-1  A v E  2025-09-01  (season 2025/2026)
 *
 *   gk         A: starts m1, m2, m3 (11); statistics only in m6
 *   cb1, cb2   A: centre-back in m1 (34, 36) and m2 (33, 35)
 *   versatile  A: central midfield m1 (64) and m3 (64), right wing-back m2
 *              (62); goalkeeper in m4 (other season)
 *   striker    A: m1 (115), m2 (105), m3 (104), statistics only in m6;
 *              one goal in each
 *   nopos      A: starts m2 without a position id
 *   oddpos     A: starts m2 with unrecognised position id 999
 *   sub        A: bench in m1 (substitute code 2), 20 minutes
 *   unused     A: bench in m1 and m3 with 0 minutes; in m2 a line-up entry
 *              without statistics
 *   mover      B: starts m1 (34) with 3 goals; A: starts m3 (37)
 *   oldboy     A: starts m4 only (other season)
 *   bgk/cgk/dgk/egk  opponents' goalkeepers
 *
 * Every club in every match has team statistics and every player row has a
 * matching row for the other club, so any join missing part of its key would
 * multiply rows.
 */
describe('SquadAnalysisService (integration)', () => {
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
    E: id('club-e'),
  };

  let dataSource: DataSource;
  let service: SquadAnalysisService;

  // --- Fixture builders ----------------------------------------------------

  interface Entry {
    player: string;
    clubId: string;
    /** Null: no line-up entry. */
    lineup: { starter: boolean; positionId: number | null } | null;
    /** Null: no player statistics record. */
    stats: Partial<FootballPlayerStats> | null;
  }

  const starter = (
    player: string,
    clubId: string,
    positionId: number | null,
    stats: Partial<FootballPlayerStats> = {},
  ): Entry => ({
    player,
    clubId,
    lineup: { starter: true, positionId },
    stats: { minutesPlayed: 90, advancedMinutesPlayed: 92, goals: 0, ...stats },
  });

  const bench = (
    player: string,
    clubId: string,
    benchCode: number,
    stats: Partial<FootballPlayerStats> | null,
  ): Entry => ({
    player,
    clubId,
    lineup: { starter: false, positionId: benchCode },
    stats,
  });

  const statsOnly = (
    player: string,
    clubId: string,
    stats: Partial<FootballPlayerStats>,
  ): Entry => ({ player, clubId, lineup: null, stats });

  function match(
    name: string,
    league: FootballLeague,
    season: string,
    kickoff: string,
    home: string,
    away: string,
    formations: Record<string, string | null>,
    entries: Entry[],
  ): [FootballLeague, FootballMatchDataset] {
    const matchId = id(name);

    return [
      league,
      {
        match: {
          matchId,
          leagueId: league.leagueId,
          season,
          kickoffAt: new Date(kickoff),
          status: 'finished',
          homeClubId: home,
          awayClubId: away,
          homeScore: 1,
          awayScore: 1,
        },
        clubs: [home, away].map((clubId) => ({
          clubId,
          name: `Club ${clubId.slice(prefix.length)}`,
          imageUrl: clubId === club.A ? 'https://img.test/club-a.png' : null,
        })),
        players: entries.map((entry) => ({
          playerId: id(entry.player),
          name: `Player ${entry.player}`,
          imageUrl: null,
        })),
        teamStats: [home, away].map((clubId) => ({
          matchId,
          clubId,
          formation: formations[clubId] ?? null,
          coachName: null,
          lineupConfirmed: true,
          advancedStats: null,
        })),
        lineups: entries
          .filter((entry) => entry.lineup !== null)
          .map((entry) => ({
            matchId,
            playerId: id(entry.player),
            clubId: entry.clubId,
            isStarter: entry.lineup!.starter,
            positionId: entry.lineup!.positionId,
            shirtNumber: null,
            isCaptain: null,
            pitchX: entry.lineup!.starter ? 0.5 : 0,
            pitchY: entry.lineup!.starter ? 0.5 : 0,
          })),
        playerStats: entries
          .filter((entry) => entry.stats !== null)
          .map((entry) => ({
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
      },
    ];
  }

  const fixtures = [
    match(
      'm1',
      league1,
      SEASON,
      '2026-08-20T19:00:00Z',
      club.A,
      club.B,
      { [club.A]: '4-2-3-1', [club.B]: '4-4-2' },
      [
        starter('gk', club.A, 11),
        starter('cb1', club.A, 34),
        starter('cb2', club.A, 36),
        starter('versatile', club.A, 64, { goals: 1 }),
        starter('striker', club.A, 115, { goals: 1 }),
        bench('sub', club.A, 2, {
          minutesPlayed: 20,
          advancedMinutesPlayed: 22,
          goals: 0,
        }),
        bench('unused', club.A, 1, {
          minutesPlayed: 0,
          advancedMinutesPlayed: 0,
        }),
        starter('bgk', club.B, 11),
        starter('mover', club.B, 34, { goals: 3 }),
      ],
    ),
    match(
      'm2',
      league1,
      SEASON,
      '2026-09-01T15:00:00Z',
      club.A,
      club.C,
      { [club.A]: '3-4-2-1', [club.C]: '4-4-2' },
      [
        starter('gk', club.A, 11),
        starter('cb1', club.A, 33),
        starter('cb2', club.A, 35),
        starter('versatile', club.A, 62),
        starter('striker', club.A, 105, { goals: 1 }),
        starter('nopos', club.A, null),
        starter('oddpos', club.A, 999),
        bench('unused', club.A, 1, null),
        starter('cgk', club.C, 11),
      ],
    ),
    match(
      'm6',
      league1,
      SEASON,
      '2026-11-01T15:00:00Z',
      club.C,
      club.A,
      { [club.C]: '4-4-2', [club.A]: null },
      [
        starter('cgk', club.C, 11),
        statsOnly('gk', club.A, { minutesPlayed: 90, goals: 0 }),
        statsOnly('striker', club.A, { minutesPlayed: 90, goals: 1 }),
      ],
    ),
    match(
      'm3',
      league2,
      SEASON,
      '2027-01-10T15:00:00Z',
      club.D,
      club.A,
      { [club.D]: '4-4-2', [club.A]: '5-3-2' },
      [
        starter('dgk', club.D, 11),
        starter('gk', club.A, 11),
        starter('versatile', club.A, 64),
        starter('mover', club.A, 37),
        starter('striker', club.A, 104, { goals: 1 }),
        bench('unused', club.A, 1, {
          minutesPlayed: 0,
          advancedMinutesPlayed: 0,
        }),
      ],
    ),
    match(
      'm4',
      league1,
      PREVIOUS_SEASON,
      '2025-09-01T15:00:00Z',
      club.A,
      club.E,
      { [club.A]: '4-4-2', [club.E]: '4-4-2' },
      [
        starter('versatile', club.A, 11, { goals: 5 }),
        starter('oldboy', club.A, 115),
        starter('egk', club.E, 11),
      ],
    ),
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

    service = new SquadAnalysisService(
      new SquadAnalysisRepository(
        dataSource,
        new PlayerAggregationRepository(dataSource),
      ),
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

  async function analyse(
    clubId: string,
    scope: { season?: string; leagueId?: string } = {},
  ): Promise<SquadAnalysis> {
    const result = await service.analyseSquad({
      clubId,
      season: scope.season ?? SEASON,
      leagueId: scope.leagueId,
    });

    expect(result).not.toBeNull();

    return result!;
  }

  const playerIn = (analysis: SquadAnalysis, name: string) =>
    analysis.observedSquad.find((player) => player.playerId === id(name));

  const squadPlayer = (
    analysis: SquadAnalysis,
    name: string,
  ): ObservedSquadPlayer => {
    const player = playerIn(analysis, name);

    expect(player).toBeDefined();

    return player!;
  };

  const positionIn = (
    analysis: SquadAnalysis,
    position: string,
  ): PositionAnalysis =>
    analysis.positionalAnalysis.positions.find(
      (entry) => entry.position === position,
    )!;

  // --- Club information ----------------------------------------------------

  describe('club information', () => {
    it('reports the club, scope and ingested match range', async () => {
      const result = await analyse(club.A);

      expect(result.club).toEqual({
        clubId: club.A,
        name: 'Club club-a',
        imageUrl: 'https://img.test/club-a.png',
      });
      expect(result.scope).toEqual({ season: SEASON, leagueId: null });
      expect(result.matches).toEqual({
        total: 4,
        earliestKickoffAt: new Date('2026-08-20T19:00:00Z'),
        latestKickoffAt: new Date('2027-01-10T15:00:00Z'),
        leagueIds: [league1.leagueId, league2.leagueId],
        formations: [
          { formation: '3-4-2-1', matches: 1 },
          { formation: '4-2-3-1', matches: 1 },
          { formation: '5-3-2', matches: 1 },
          { formation: null, matches: 1 },
        ],
      });
    });

    it('returns null for an unknown club id', async () => {
      await expect(
        service.analyseSquad({ clubId: id('no-such-club'), season: SEASON }),
      ).resolves.toBeNull();
    });

    it('reports a known club without ingested matches in scope as empty evidence', async () => {
      const result = await analyse(club.E);

      expect(result.club.clubId).toBe(club.E);
      expect(result.matches.total).toBe(0);
      expect(result.matches.earliestKickoffAt).toBeNull();
      expect(result.observedSquad).toEqual([]);
      expect(
        result.positionalAnalysis.positions.every(
          (position) => position.totalStarts === 0,
        ),
      ).toBe(true);
      expect(result.coverage.clubMatches).toBe(0);
      expect(result.limitations.map((l) => l.code)).toContain(
        'no_ingested_matches',
      );
    });
  });

  // --- Scope isolation -----------------------------------------------------

  describe('scope isolation', () => {
    it('includes only players who represented the club', async () => {
      const result = await analyse(club.A);

      expect(result.observedSquad.map((p) => p.playerId).sort()).toEqual(
        [
          'cb1',
          'cb2',
          'gk',
          'mover',
          'nopos',
          'oddpos',
          'striker',
          'sub',
          'unused',
          'versatile',
        ]
          .map(id)
          .sort(),
      );
    });

    it('excludes other seasons', async () => {
      const current = await analyse(club.A);
      const versatile = squadPlayer(current, 'versatile');

      expect(versatile.appearances.matches).toBe(3);
      expect(versatile.core.goals.total).toBe(1);
      expect(
        positionIn(current, 'goalkeeper').players.map((p) => p.playerId),
      ).toEqual([id('gk')]);

      const previous = await analyse(club.A, { season: PREVIOUS_SEASON });

      expect(previous.matches.total).toBe(1);
      expect(previous.observedSquad.map((p) => p.playerId).sort()).toEqual(
        [id('oldboy'), id('versatile')].sort(),
      );
      expect(
        squadPlayer(previous, 'versatile').positions.primary,
      ).toMatchObject({ position: 'goalkeeper', starts: 1 });
      expect(squadPlayer(previous, 'versatile').core.goals.total).toBe(5);
    });

    it('narrows to a league when one is given', async () => {
      const result = await analyse(club.A, { leagueId: league1.leagueId });

      expect(result.scope.leagueId).toBe(league1.leagueId);
      expect(result.matches.total).toBe(3);
      expect(result.matches.leagueIds).toEqual([league1.leagueId]);
      expect(playerIn(result, 'mover')).toBeUndefined();
      expect(squadPlayer(result, 'versatile').positions.lineupStarts).toBe(2);
      expect(squadPlayer(result, 'gk').appearances.matches).toBe(3);
    });

    it('splits a player who represented two clubs between them', async () => {
      const forA = squadPlayer(await analyse(club.A), 'mover');
      const forB = squadPlayer(await analyse(club.B), 'mover');

      expect(forA.appearances).toMatchObject({ matches: 1, starts: 1 });
      expect(forA.core.goals.total).toBe(0);
      expect(forA.positions.primary).toMatchObject({
        position: 'centre_back',
        positionIds: [{ positionId: 37, starts: 1 }],
        formations: [{ formation: '5-3-2', matches: 1 }],
      });

      expect(forB.appearances).toMatchObject({ matches: 1, starts: 1 });
      expect(forB.core.goals.total).toBe(3);
      expect(forB.positions.primary).toMatchObject({
        position: 'centre_back',
        positionIds: [{ positionId: 34, starts: 1 }],
        formations: [{ formation: '4-4-2', matches: 1 }],
      });
    });
  });

  // --- Observed squad ------------------------------------------------------

  describe('observed squad', () => {
    it('aggregates appearances, starts, minutes and metrics through the shared aggregation', async () => {
      const result = await analyse(club.A);
      const striker = squadPlayer(result, 'striker');

      expect(striker).toMatchObject({
        name: 'Player striker',
        status: 'appeared',
        matchdaySquads: {
          matches: 4,
          withoutAppearance: 0,
          mostRecentKickoffAt: new Date('2027-01-10T15:00:00Z'),
        },
        mostRecentAppearanceAt: new Date('2027-01-10T15:00:00Z'),
        appearances: {
          matches: 4,
          starts: 3,
          matchesWithLineupData: 3,
          minutesPlayed: { total: 360, matchesWithData: 4 },
        },
      });
      expect(striker.core.goals.total).toBe(4);
      expect(striker.core.goals.per90).toBeCloseTo(1);
    });

    it('keeps substitutes who played distinct from unused squad members', async () => {
      const result = await analyse(club.A);

      expect(squadPlayer(result, 'sub')).toMatchObject({
        status: 'appeared',
        appearances: {
          matches: 1,
          starts: 0,
          minutesPlayed: { total: 20, matchesWithData: 1 },
        },
        positions: { lineupStarts: 0, primary: null, secondary: [] },
      });
      expect(squadPlayer(result, 'unused')).toMatchObject({
        status: 'named_without_appearance',
        matchdaySquads: {
          matches: 3,
          withoutAppearance: 3,
          mostRecentKickoffAt: new Date('2027-01-10T15:00:00Z'),
        },
        mostRecentAppearanceAt: null,
        appearances: { matches: 0, starts: 0 },
      });
      expect(result.observedSquad.at(-1)!.playerId).toBe(id('unused'));
    });

    it('ranks the most frequent starting position as primary and keeps the rest as secondary', async () => {
      const { positions } = squadPlayer(await analyse(club.A), 'versatile');

      expect(positions).toMatchObject({
        lineupStarts: 3,
        shareOfClubMatchesStarted: { count: 3, of: 4, percentage: 75 },
        primaryTied: false,
        primary: {
          position: 'central_midfield',
          starts: 2,
          shareOfStarts: { count: 2, of: 3, percentage: 66.7 },
          positionIds: [{ positionId: 64, starts: 2 }],
          formations: [
            { formation: '4-2-3-1', matches: 1 },
            { formation: '5-3-2', matches: 1 },
          ],
        },
        secondary: [
          {
            position: 'right_wing_back',
            starts: 1,
            positionIds: [{ positionId: 62, starts: 1 }],
            formations: [{ formation: '3-4-2-1', matches: 1 }],
          },
        ],
        unknown: null,
      });
    });

    it('maps different position ids across formations to one position', async () => {
      const { positions } = squadPlayer(await analyse(club.A), 'striker');

      expect(positions.primary).toMatchObject({
        position: 'striker',
        starts: 3,
        positionIds: [
          { positionId: 104, starts: 1 },
          { positionId: 105, starts: 1 },
          { positionId: 115, starts: 1 },
        ],
      });
      expect(positions.secondary).toEqual([]);
    });

    it('reports missing and unrecognised position evidence as unknown', async () => {
      const result = await analyse(club.A);

      expect(squadPlayer(result, 'nopos').positions).toMatchObject({
        primary: null,
        unknown: { starts: 1, positionIds: [{ positionId: null, starts: 1 }] },
      });
      expect(squadPlayer(result, 'oddpos').positions).toMatchObject({
        primary: null,
        unknown: { starts: 1, positionIds: [{ positionId: 999, starts: 1 }] },
      });
    });
  });

  // --- Positional analysis -------------------------------------------------

  describe('positional analysis', () => {
    it('counts distinct players and the distribution of starts per position', async () => {
      const result = await analyse(club.A);

      expect(positionIn(result, 'centre_back')).toMatchObject({
        distinctPlayers: 3,
        totalStarts: 5,
        matchesWithStarter: 3,
        players: [
          {
            playerId: id('cb1'),
            starts: 2,
            shareOfPositionStarts: { count: 2, of: 5, percentage: 40 },
            shareOfClubMatches: { count: 2, of: 4, percentage: 50 },
          },
          {
            playerId: id('cb2'),
            starts: 2,
            shareOfPositionStarts: { count: 2, of: 5, percentage: 40 },
          },
          {
            playerId: id('mover'),
            starts: 1,
            shareOfPositionStarts: { count: 1, of: 5, percentage: 20 },
          },
        ],
      });
      expect(positionIn(result, 'goalkeeper')).toMatchObject({
        distinctPlayers: 1,
        totalStarts: 3,
        players: [
          {
            playerId: id('gk'),
            shareOfClubMatches: { count: 3, of: 4, percentage: 75 },
          },
        ],
      });
      expect(positionIn(result, 'central_midfield').totalStarts).toBe(2);
      expect(positionIn(result, 'right_wing_back').totalStarts).toBe(1);
      expect(positionIn(result, 'left_back')).toMatchObject({
        distinctPlayers: 0,
        totalStarts: 0,
        players: [],
      });
    });

    it('reports unknown position evidence separately', async () => {
      const { positionalAnalysis } = await analyse(club.A);

      expect(positionalAnalysis.unknown).toMatchObject({
        position: 'unknown',
        distinctPlayers: 2,
        totalStarts: 2,
      });
      expect(positionalAnalysis.unknownEvidence).toEqual({
        missingPositionId: 1,
        unrecognisedPositionIds: [{ positionId: 999, starts: 1 }],
      });
    });

    it('never treats substitute codes as positions', async () => {
      const { positionalAnalysis } = await analyse(club.A);
      const placed = [
        ...positionalAnalysis.positions,
        positionalAnalysis.unknown!,
      ].flatMap((position) => position.players.map((p) => p.playerId));

      expect(placed).not.toContain(id('sub'));
      expect(placed).not.toContain(id('unused'));
    });
  });

  // --- Coverage and limitations --------------------------------------------

  describe('coverage and limitations', () => {
    it('reports data coverage', async () => {
      const { coverage } = await analyse(club.A);

      expect(coverage).toEqual({
        clubMatches: 4,
        matchesWithTeamStatistics: 4,
        matchesWithFormation: 3,
        matchesWithLineups: 3,
        matchesWithPlayerStatistics: 4,
        startingSlots: {
          total: 16,
          mappedPosition: 14,
          missingPositionId: 1,
          unrecognisedPositionId: 1,
        },
        matchdaySquadEntries: {
          total: 22,
          withoutLineupEntry: 2,
          withoutPlayerStatistics: 1,
        },
      });
    });

    it('states the limitations that apply', async () => {
      const codes = (await analyse(club.A)).limitations.map((l) => l.code);

      expect(codes).toEqual(
        expect.arrayContaining([
          'observed_not_authoritative_squad',
          'historical_membership_not_current',
          'absence_not_interpreted',
          'formation_slot_not_natural_position',
          'minutes_not_attributed_to_positions',
          'provisional_position_mapping',
          'no_depth_judgement',
          'matches_without_lineups',
          'unknown_starting_positions',
          'lineup_entries_without_statistics',
        ]),
      );
      expect(codes).not.toContain('no_ingested_matches');
      expect(codes).not.toContain('matches_without_player_statistics');
    });
  });

  // --- Join integrity ------------------------------------------------------

  describe('join integrity', () => {
    it('matches direct counts of the underlying rows, so no join duplicates them', async () => {
      const result = await analyse(club.A);
      const [direct] = await dataSource.query(
        `SELECT
            (SELECT COUNT(*)::int
                FROM football_player_stats s
                JOIN football_matches m ON m.match_id = s.match_id
                WHERE s.club_id = $1 AND m.season = $2
                    AND (s.minutes_played > 0 OR s.advanced_minutes_played > 0
                        OR EXISTS (SELECT 1 FROM football_lineups l
                            WHERE l.match_id = s.match_id
                                AND l.player_id = s.player_id
                                AND l.is_starter))
            ) AS appearances,
            (SELECT COALESCE(SUM(s.goals), 0)::int
                FROM football_player_stats s
                JOIN football_matches m ON m.match_id = s.match_id
                WHERE s.club_id = $1 AND m.season = $2
            ) AS goals,
            (SELECT COUNT(*)::int
                FROM football_lineups l
                JOIN football_matches m ON m.match_id = l.match_id
                WHERE l.club_id = $1 AND m.season = $2 AND l.is_starter
            ) AS starts`,
        [club.A, SEASON],
      );

      const sum = (values: (number | null)[]) =>
        values.reduce<number>((total, value) => total + (value ?? 0), 0);
      const { positions, unknown } = result.positionalAnalysis;

      expect(sum(result.observedSquad.map((p) => p.appearances.matches))).toBe(
        direct.appearances,
      );
      expect(sum(result.observedSquad.map((p) => p.core.goals.total))).toBe(
        direct.goals,
      );
      expect(
        sum([...positions, unknown!].map((position) => position.totalStarts)),
      ).toBe(direct.starts);
      expect(
        sum(result.observedSquad.map((p) => p.positions.lineupStarts)),
      ).toBe(direct.starts);
      expect(direct).toEqual({ appearances: 19, goals: 5, starts: 16 });
    });
  });
});
