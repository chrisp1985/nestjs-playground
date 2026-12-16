import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DataSource } from 'typeorm';

import type {
  FootballJsonObject,
  FootballLeague,
  FootballMatchDataset,
} from '../src/football/football-data.types.js';
import { FootballRepository } from '../src/football/persistence/football.repository.js';
import { TEAM_TACTICAL_METRICS } from '../src/football/tactics/team-tactical-metrics.js';
import type { TeamTacticalProfile } from '../src/football/tactics/team-tactical.dto.js';
import { TeamTacticalRepository } from '../src/football/tactics/team-tactical.repository.js';
import { TeamTacticalService } from '../src/football/tactics/team-tactical.service.js';

/*
 * Runs against the docker Postgres (db/init/10-football-recruitment.sql).
 * Fixtures are stored through FootballRepository, exactly as ingestion stores
 * them. Every identifier carries a per-run prefix, and only rows with that
 * prefix are deleted afterwards, so existing data is never touched.
 *
 * Fixture overview for club A (season 2026/2027 unless stated):
 *
 *   m1  league-1  A v B  3-1   home win    4-3-3    advanced statistics
 *   m2  league-1  C v A  0-2   away win    4-3-3    advanced statistics
 *   m3  league-1  A v C  1-1   home draw   3-5-2    advanced_stats NULL
 *   m4  league-2  D v A  2-0   away loss   (none)   advanced statistics
 *   m5  league-1  A v B  1-?   no result   4-3-3    advanced statistics,
 *                                                   partly missing
 *   m6  league-1  A v E  5-0   (season 2025/2026)   advanced statistics
 *
 *   A's advanced values per match ("-" = key absent, "null" = JSON null):
 *
 *               m1    m2    m4    m5     m6 (other season)
 *   passes      400   600   500   100    5000
 *   pass_acc    80    90    70    -      99
 *   opp_passes  300   200   360   120    9000
 *   def_actions 30    40    20    -      10
 *   ppda        10    5     18    null   900
 *   possession  60    40    45    55     90
 *   through_b   0     -     0     2      50
 *   xag         1.2   null  0.3   0.5    9
 *   tackles     10    0     20    5      99
 *   gca         0     0     0     0      9
 *   tempo       1s    1s    1s    (no tempo group)
 *
 *   Every other catalogued field is 1. carries_into_box is never reported.
 *   Every opponent has its own advanced statistics with every field 1000,
 *   so any join that lets the opponent's row through changes the totals.
 */
describe('TeamTacticalService (integration)', () => {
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
  let service: TeamTacticalService;

  // --- Fixture builders ----------------------------------------------------

  /** Every field of the groups the catalogue reads, set to `fill`. */
  function advanced(
    fill: number,
    overrides: Record<string, number | null | undefined> = {},
    omitGroups: string[] = [],
  ): FootballJsonObject {
    const groups: Record<string, Record<string, number | null>> = {};

    for (const definitions of Object.values(TEAM_TACTICAL_METRICS)) {
      for (const definition of Object.values(definitions)) {
        const sources = [
          definition.source,
          ...('weight' in definition ? [definition.weight] : []),
          ...('numerator' in definition
            ? [definition.numerator, definition.denominator]
            : []),
        ];

        for (const { group, field } of sources) {
          (groups[group] ??= {})[field] = fill;
        }
      }
    }

    delete groups.carrying.carries_into_box;

    for (const [path, value] of Object.entries(overrides)) {
      const [group, field] = path.split('.');

      if (value === undefined) {
        delete groups[group][field];
      } else {
        groups[group][field] = value;
      }
    }

    for (const group of omitGroups) {
      delete groups[group];
    }

    return { actions: fill, ...groups };
  }

  function aStats(
    values: [number, number | undefined, number, number | undefined],
    rest: Record<string, number | null | undefined>,
    omitGroups: string[] = [],
  ): FootballJsonObject {
    const [passes, accuracy, opponentPasses, defensiveActions] = values;

    return advanced(
      1,
      {
        'passing.passes': passes,
        'passing.pass_accuracy': accuracy,
        'defending.opponent_passes': opponentPasses,
        'defending.defensive_actions': defensiveActions,
        ...rest,
      },
      omitGroups,
    );
  }

  function match(
    name: string,
    league: FootballLeague,
    season: string,
    kickoff: string,
    home: string,
    away: string,
    score: [number | null, number | null],
    formationOfA: string | null,
    statsOfA: FootballJsonObject | null,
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
          homeScore: score[0],
          awayScore: score[1],
        },
        clubs: [home, away].map((clubId) => ({
          clubId,
          name: `Club ${clubId.slice(prefix.length)}`,
          imageUrl: clubId === club.A ? 'https://img.test/club-a.png' : null,
        })),
        players: [],
        teamStats: [home, away].map((clubId) => ({
          matchId,
          clubId,
          formation: clubId === club.A ? formationOfA : '4-4-2',
          coachName: null,
          lineupConfirmed: true,
          advancedStats: clubId === club.A ? statsOfA : advanced(1000),
        })),
        lineups: [],
        playerStats: [],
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
      [3, 1],
      '4-3-3',
      aStats([400, 80, 300, 30], {
        'defending.ppda': 10,
        'territory.possession_pct': 60,
        'passing.through_balls': 0,
        'creation.xag': 1.2,
        'defending.tackles': 10,
        'creation.gca': 0,
      }),
    ),
    match(
      'm2',
      league1,
      SEASON,
      '2026-09-01T15:00:00Z',
      club.C,
      club.A,
      [0, 2],
      '4-3-3',
      aStats([600, 90, 200, 40], {
        'defending.ppda': 5,
        'territory.possession_pct': 40,
        'passing.through_balls': undefined,
        'creation.xag': null,
        'defending.tackles': 0,
        'creation.gca': 0,
      }),
    ),
    match(
      'm3',
      league1,
      SEASON,
      '2026-10-01T15:00:00Z',
      club.A,
      club.C,
      [1, 1],
      '3-5-2',
      null,
    ),
    match(
      'm4',
      league2,
      SEASON,
      '2026-11-01T15:00:00Z',
      club.D,
      club.A,
      [2, 0],
      null,
      aStats([500, 70, 360, 20], {
        'defending.ppda': 18,
        'territory.possession_pct': 45,
        'passing.through_balls': 0,
        'creation.xag': 0.3,
        'defending.tackles': 20,
        'creation.gca': 0,
      }),
    ),
    match(
      'm5',
      league1,
      SEASON,
      '2027-01-10T15:00:00Z',
      club.A,
      club.B,
      [1, null],
      '4-3-3',
      aStats(
        [100, undefined, 120, undefined],
        {
          'defending.ppda': null,
          'territory.possession_pct': 55,
          'passing.through_balls': 2,
          'creation.xag': 0.5,
          'defending.tackles': 5,
          'creation.gca': 0,
        },
        ['tempo'],
      ),
    ),
    match(
      'm6',
      league1,
      PREVIOUS_SEASON,
      '2025-09-01T15:00:00Z',
      club.A,
      club.E,
      [5, 0],
      '4-4-2',
      aStats([5000, 99, 9000, 10], {
        'defending.ppda': 900,
        'territory.possession_pct': 90,
        'passing.through_balls': 50,
        'creation.xag': 9,
        'defending.tackles': 99,
        'creation.gca': 9,
      }),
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

    service = new TeamTacticalService(new TeamTacticalRepository(dataSource));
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
  ): Promise<TeamTacticalProfile> {
    const result = await service.analyseTeamTactics({
      clubId,
      season: scope.season ?? SEASON,
      leagueId: scope.leagueId,
    });

    expect(result).not.toBeNull();

    return result!;
  }

  // --- Club information and results ----------------------------------------

  describe('club information and results', () => {
    it('reports the club, scope and ingested match range', async () => {
      const result = await analyse(club.A);

      expect(result.club).toEqual({
        clubId: club.A,
        name: 'Club club-a',
        imageUrl: 'https://img.test/club-a.png',
      });
      expect(result.scope).toEqual({ season: SEASON, leagueId: null });
      expect(result.matches).toEqual({
        ingested: 5,
        earliestKickoffAt: new Date('2026-08-20T19:00:00Z'),
        latestKickoffAt: new Date('2027-01-10T15:00:00Z'),
        leagueIds: [league1.leagueId, league2.leagueId],
      });
    });

    it('takes results and goals from the side the club played on', async () => {
      const { results } = await analyse(club.A);

      expect(results.overall).toEqual({
        matches: 5,
        matchesWithResult: 4,
        wins: 2,
        draws: 1,
        losses: 1,
        goalsScored: 6,
        goalsConceded: 4,
        goalDifference: 2,
        goalsScoredPerMatch: 1.5,
        goalsConcededPerMatch: 1,
      });
      expect(results.home).toMatchObject({
        matches: 3,
        matchesWithResult: 2,
        wins: 1,
        draws: 1,
        losses: 0,
        goalsScored: 4,
        goalsConceded: 2,
      });
      expect(results.away).toMatchObject({
        matches: 2,
        matchesWithResult: 2,
        wins: 1,
        draws: 0,
        losses: 1,
        goalsScored: 2,
        goalsConceded: 2,
      });
    });

    it('reports the opponent’s view of the same match', async () => {
      const { results } = await analyse(club.B);

      // m1 lost 1-3 away; m5 has no complete score.
      expect(results.overall).toMatchObject({
        matches: 2,
        matchesWithResult: 1,
        losses: 1,
        goalsScored: 1,
        goalsConceded: 3,
      });
      expect(results.away.losses).toBe(1);
    });

    it('reports formation frequencies and proportions', async () => {
      const { formations } = await analyse(club.A);

      expect(formations).toEqual({
        matchesWithFormation: 4,
        matchesWithoutFormation: 1,
        frequencies: [
          { formation: '4-3-3', matches: 3, proportion: 0.75 },
          { formation: '3-5-2', matches: 1, proportion: 0.25 },
        ],
      });
    });

    it('returns null for an unknown club id', async () => {
      await expect(
        service.analyseTeamTactics({
          clubId: id('no-such-club'),
          season: SEASON,
        }),
      ).resolves.toBeNull();
    });

    it('reports a known club without matches in scope as empty evidence', async () => {
      const result = await analyse(club.E);

      expect(result.club.clubId).toBe(club.E);
      expect(result.matches.ingested).toBe(0);
      expect(result.results.overall.matchesWithResult).toBe(0);
      expect(result.formations.frequencies).toEqual([]);
      expect(result.metrics.passing.passes).toMatchObject({
        total: null,
        perMatch: null,
        coverage: { matchesWithData: 0 },
      });
      expect(result.metrics.defending.ppda.value).toBeNull();
      expect(result.coverage.partialMetrics).toEqual([]);
      expect(result.limitations.map((l) => l.code)).toContain(
        'no_ingested_matches',
      );
    });
  });

  // --- Scope isolation -----------------------------------------------------

  describe('scope isolation', () => {
    it('excludes other seasons', async () => {
      const current = await analyse(club.A);

      expect(current.metrics.passing.passes.total).toBe(1600);

      const previous = await analyse(club.A, { season: PREVIOUS_SEASON });

      expect(previous.matches.ingested).toBe(1);
      expect(previous.results.overall).toMatchObject({
        wins: 1,
        goalsScored: 5,
      });
      expect(previous.metrics.passing.passes.total).toBe(5000);
      expect(previous.metrics.defending.ppda.value).toBe(900);
    });

    it('narrows to a league when one is given', async () => {
      const result = await analyse(club.A, { leagueId: league1.leagueId });

      expect(result.scope.leagueId).toBe(league1.leagueId);
      expect(result.matches.ingested).toBe(4);
      expect(result.matches.leagueIds).toEqual([league1.leagueId]);
      expect(result.results.overall).toMatchObject({
        matchesWithResult: 3,
        wins: 2,
        draws: 1,
        losses: 0,
      });
      expect(result.metrics.passing.passes).toMatchObject({
        total: 1100,
        coverage: { matchesWithData: 3 },
      });
    });

    it('reads only the club’s own team statistics', async () => {
      const opponent = await analyse(club.B);

      // B's two matches (m1, m5) each carry 1000 passes.
      expect(opponent.metrics.passing.passes).toMatchObject({
        total: 2000,
        perMatch: 1000,
      });
    });
  });

  // --- Aggregation ---------------------------------------------------------

  describe('aggregation', () => {
    it('sums additive metrics and averages them over reporting matches', async () => {
      const { metrics } = await analyse(club.A);

      expect(metrics.passing.passes).toEqual({
        method: 'sum',
        source: 'passing.passes',
        total: 1600,
        perMatch: 400,
        coverage: {
          matchesWithData: 4,
          matchesMissingMetric: 0,
          matchesWithoutAdvancedStatistics: 1,
        },
      });
      expect(metrics.defending.tackles).toMatchObject({
        total: 35,
        perMatch: 8.75,
      });
      expect(metrics.creation.xag.total).toBeCloseTo(2.0, 12);
    });

    it('weights pass accuracy by attempts, using matches that report both', async () => {
      const { passAccuracy } = (await analyse(club.A)).metrics.passing;

      // (400*80 + 600*90 + 500*70) / 1500; the unweighted mean would be 80.
      expect(passAccuracy).toMatchObject({
        method: 'weighted_mean',
        weightSource: 'passing.passes',
        weightTotal: 1500,
        coverage: {
          matchesWithData: 3,
          matchesMissingMetric: 1,
          matchesWithoutAdvancedStatistics: 1,
        },
      });
      expect(passAccuracy.value).toBeCloseTo(121000 / 1500, 12);
    });

    it('pools PPDA from opponent passes and defensive actions', async () => {
      const { ppda } = (await analyse(club.A)).metrics.defending;

      expect(ppda).toMatchObject({
        method: 'pooled_ratio',
        numeratorTotal: 860,
        denominatorTotal: 90,
        coverage: { matchesWithData: 3, matchesMissingMetric: 1 },
        meanOfMatchValues: {
          method: 'mean_of_match_values',
          value: 11,
          coverage: { matchesWithData: 3, matchesMissingMetric: 1 },
        },
      });
      expect(ppda.value).toBeCloseTo(860 / 90, 12);
    });

    it('averages non-additive match values, labelled as such', async () => {
      const { possessionPct } = (await analyse(club.A)).metrics.territory;

      expect(possessionPct).toEqual({
        method: 'mean_of_match_values',
        source: 'territory.possession_pct',
        value: 50,
        coverage: {
          matchesWithData: 4,
          matchesMissingMetric: 0,
          matchesWithoutAdvancedStatistics: 1,
        },
      });
    });
  });

  // --- Missing data --------------------------------------------------------

  describe('missing versus zero', () => {
    it('keeps reported zeros as zero', async () => {
      const { gca } = (await analyse(club.A)).metrics.creation;

      expect(gca).toMatchObject({
        total: 0,
        perMatch: 0,
        coverage: { matchesWithData: 4, matchesMissingMetric: 0 },
      });
    });

    it('does not divide by matches missing the metric', async () => {
      const { throughBalls } = (await analyse(club.A)).metrics.passing;

      // 0 + 0 + 2 over the three reporting matches; m2 omitted the key.
      expect(throughBalls).toMatchObject({
        total: 2,
        coverage: { matchesWithData: 3, matchesMissingMetric: 1 },
      });
      expect(throughBalls.perMatch).toBeCloseTo(2 / 3, 12);
    });

    it('treats a JSON null like an absent key', async () => {
      const { xag } = (await analyse(club.A)).metrics.creation;

      expect(xag.coverage).toEqual({
        matchesWithData: 3,
        matchesMissingMetric: 1,
        matchesWithoutAdvancedStatistics: 1,
      });
      expect(xag.perMatch).toBeCloseTo(2.0 / 3, 12);
    });

    it('returns null for a metric no match reports', async () => {
      const { carriesIntoBox } = (await analyse(club.A)).metrics.carrying;

      expect(carriesIntoBox).toMatchObject({
        total: null,
        perMatch: null,
        coverage: { matchesWithData: 0, matchesMissingMetric: 4 },
      });
    });

    it('treats a missing group as missing metrics', async () => {
      const { sequenceTime, buildupAttacks } = (await analyse(club.A)).metrics
        .tempo;

      expect(sequenceTime).toMatchObject({
        value: 1,
        coverage: { matchesWithData: 3, matchesMissingMetric: 1 },
      });
      expect(buildupAttacks).toMatchObject({ total: 3, perMatch: 1 });
    });
  });

  // --- Coverage and limitations --------------------------------------------

  describe('coverage and limitations', () => {
    it('distinguishes ingested matches from matches with advanced statistics', async () => {
      const { coverage } = await analyse(club.A);

      expect(coverage).toMatchObject({
        ingestedMatches: 5,
        matchesWithResult: 4,
        matchesWithTeamStatistics: 5,
        matchesWithFormation: 4,
        matchesWithAdvancedStatistics: 4,
      });
      expect(coverage.partialMetrics.map((p) => p.metric).sort()).toEqual(
        [
          'carrying.carriesIntoBox',
          'creation.xag',
          'defending.defensiveActions',
          'defending.ppda',
          'passing.passAccuracy',
          'passing.throughBalls',
          'tempo.buildupAttacks',
          'tempo.directAttacks',
          'tempo.directSpeed',
          'tempo.passesPerSequence',
          'tempo.sequenceTime',
        ].sort(),
      );
    });

    it('states the limitations that apply', async () => {
      const codes = (await analyse(club.A)).limitations.map((l) => l.code);

      expect(codes).toEqual([
        'ingested_matches_not_full_season',
        'no_tactical_labels',
        'provider_metric_definitions',
        'match_level_averages_not_season_ratios',
        'matches_without_advanced_statistics',
        'matches_without_result',
        'matches_without_formation',
        'partial_metric_coverage',
      ]);
    });
  });

  // --- Join integrity ------------------------------------------------------

  describe('join integrity', () => {
    it('matches direct sums of the underlying rows, so no join duplicates them', async () => {
      const result = await analyse(club.A);
      const [direct] = await dataSource.query(
        `SELECT
            COUNT(*)::int AS rows,
            SUM((t.advanced_stats -> 'passing' ->> 'passes')::numeric)::int
                AS passes,
            SUM((t.advanced_stats -> 'defending' ->> 'tackles')::numeric)::int
                AS tackles
        FROM football_team_stats t
        JOIN football_matches m ON m.match_id = t.match_id
        WHERE t.club_id = $1 AND m.season = $2
            AND t.advanced_stats IS NOT NULL`,
        [club.A, SEASON],
      );

      expect(direct).toEqual({ rows: 4, passes: 1600, tackles: 35 });
      expect(result.metrics.passing.passes.total).toBe(direct.passes);
      expect(result.metrics.defending.tackles.total).toBe(direct.tackles);
      expect(result.coverage.matchesWithAdvancedStatistics).toBe(direct.rows);
    });
  });
});
