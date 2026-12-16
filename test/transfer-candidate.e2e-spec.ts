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
import type {
  TransferCandidate,
  TransferCandidateSearchRequest,
  TransferCandidateSearchResult,
} from '../src/football/recruitment/transfer-candidate.dto.js';
import { TransferCandidateRepository } from '../src/football/recruitment/transfer-candidate.repository.js';
import {
  InvalidTransferCandidateSearchError,
  TransferCandidateService,
} from '../src/football/recruitment/transfer-candidate.service.js';
import { PlayerAggregationRepository } from '../src/football/statistics/player-aggregation.repository.js';
import { PlayerStatisticsService } from '../src/football/statistics/player-statistics.service.js';

/*
 * Runs against the docker Postgres (db/init/10-football-recruitment.sql).
 * Fixtures are stored through FootballRepository, exactly as ingestion stores
 * them. Every identifier carries a per-run prefix, and only rows with that
 * prefix are deleted afterwards, so existing data is never touched. The
 * season names carry the prefix too, so locally ingested real matches never
 * enter a search.
 *
 * Recruitment leagues in most tests: L1 and L2. L3 is outside them.
 *
 *   m1   L1  A v B  2026-08-10
 *   m2   L1  C v D  2026-08-20
 *   m3   L2  A v C  2026-09-01
 *   m4   L1  B v T  2026-09-15
 *   m5   L3  T v D  2026-10-01   (outside the recruitment leagues)
 *   m7   L2  B v D  2026-10-05
 *   m8a  L1  C v A  2026-11-01 15:00
 *   m8b  L2  T v B  2026-11-01 15:00   (same kick-off as m8a)
 *   m6   L1  A v B  2025-09-01   (previous season)
 *
 *   mid1        A: CM m1, m3; progressive passes 8 + 4 over 180 adv. minutes
 *   mid2        C: AM m2, m8a, CM m3; 6 progressive passes in each
 *   striker     A: ST m1, m3; goals 2, xG 1.2; no advanced statistics
 *   versatile   A: CB m1, CM m3
 *   subonly     A: substitute in m1, m3 (30 minutes each), never starts
 *   zero        B: CM m1, m4; progressive passes reported as 0
 *   missing     B: CM m1; passing reported without progressive passes
 *   twin-a/b    D: CM m2, identical statistics (tie-breaking)
 *   unknownpos  D: starts m2 with unrecognised id 999, m7 without an id
 *   cameo       D: m2, 3 standard minutes, 0 advanced minutes, 2 prog. passes
 *   mover       B: CB m4; then T in m5 (L3, latest)
 *   leaver      T: CB m4; then B in m7 (latest)
 *   tplayer     T: ST m4
 *   l2only      D: ST m7; 3 goals, no xG
 *   amb         C in m8a and T in m8b, same kick-off: ambiguous latest club
 *   oldseason   A: m6 only (previous season); mid1 also plays m6
 */
describe('TransferCandidateService (integration)', () => {
  const prefix = `itest-${randomUUID().slice(0, 8)}-`;
  const id = (name: string) => `${prefix}${name}`;

  const SEASON = id('2026/2027');
  const PREVIOUS_SEASON = id('2025/2026');

  const league = (name: string): FootballLeague => ({
    leagueId: id(name),
    name: `Synthetic ${name}`,
    country: 'Testland',
  });
  const L1 = league('league-1');
  const L2 = league('league-2');
  const L3 = league('league-3');
  const RECRUITMENT = [L1.leagueId, L2.leagueId];

  const club = {
    A: id('club-a'),
    B: id('club-b'),
    C: id('club-c'),
    D: id('club-d'),
    T: id('club-t'),
  };

  const CM = 64;
  const CB = 33;
  const AM = 84;
  const ST = 104;

  let dataSource: DataSource;
  let service: TransferCandidateService;
  let playerStatistics: PlayerStatisticsService;

  // --- Fixture builders ----------------------------------------------------

  interface Entry {
    player: string;
    clubId: string;
    lineup: { starter: boolean; positionId: number | null };
    stats: Partial<FootballPlayerStats>;
  }

  const passing = (
    minutes: number | null,
    group: FootballJsonObject,
  ): FootballJsonObject => ({ minutes_played: minutes, passing: group });

  const start = (
    player: string,
    clubId: string,
    positionId: number | null,
    stats: Partial<FootballPlayerStats> = {},
  ): Entry => ({
    player,
    clubId,
    lineup: { starter: true, positionId },
    stats: { minutesPlayed: 90, advancedMinutesPlayed: 90, goals: 0, ...stats },
  });

  const sub = (
    player: string,
    clubId: string,
    stats: Partial<FootballPlayerStats>,
  ): Entry => ({
    player,
    clubId,
    lineup: { starter: false, positionId: 2 },
    stats,
  });

  function match(
    name: string,
    competition: FootballLeague,
    season: string,
    kickoff: string,
    home: string,
    away: string,
    entries: Entry[],
  ): [FootballLeague, FootballMatchDataset] {
    const matchId = id(name);

    return [
      competition,
      {
        match: {
          matchId,
          leagueId: competition.leagueId,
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
          imageUrl: null,
        })),
        players: entries.map((entry) => ({
          playerId: id(entry.player),
          name: `Player ${entry.player}`,
          imageUrl: null,
        })),
        // Both clubs always have team statistics, so a join on match_id
        // alone would double rows.
        teamStats: [home, away].map((clubId) => ({
          matchId,
          clubId,
          formation: '4-4-2',
          coachName: null,
          lineupConfirmed: true,
          advancedStats: null,
        })),
        lineups: entries.map((entry) => ({
          matchId,
          playerId: id(entry.player),
          clubId: entry.clubId,
          isStarter: entry.lineup.starter,
          positionId: entry.lineup.positionId,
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
      },
    ];
  }

  const fixtures = [
    match('m1', L1, SEASON, '2026-08-10T15:00:00Z', club.A, club.B, [
      start('mid1', club.A, CM, {
        advancedStats: passing(90, { progressive_passes: 8 }),
      }),
      start('striker', club.A, ST, { goals: 2, expectedGoals: 1.0 }),
      start('versatile', club.A, CB),
      sub('subonly', club.A, { minutesPlayed: 30, advancedMinutesPlayed: 30 }),
      start('zero', club.B, CM, {
        advancedStats: passing(90, { progressive_passes: 0 }),
      }),
      start('missing', club.B, CM, {
        goals: null,
        advancedStats: passing(90, { passes: 20 }),
      }),
    ]),
    match('m2', L1, SEASON, '2026-08-20T15:00:00Z', club.C, club.D, [
      start('mid2', club.C, AM, {
        advancedStats: passing(90, { progressive_passes: 6 }),
      }),
      start('twin-a', club.D, CM, {
        advancedStats: passing(90, { progressive_passes: 3 }),
      }),
      start('twin-b', club.D, CM, {
        advancedStats: passing(90, { progressive_passes: 3 }),
      }),
      start('unknownpos', club.D, 999),
      sub('cameo', club.D, {
        minutesPlayed: 3,
        advancedMinutesPlayed: 0,
        advancedStats: passing(0, { progressive_passes: 2 }),
      }),
    ]),
    match('m3', L2, SEASON, '2026-09-01T15:00:00Z', club.A, club.C, [
      start('mid1', club.A, CM, {
        advancedStats: passing(90, { progressive_passes: 4 }),
      }),
      start('striker', club.A, ST, { expectedGoals: 0.2 }),
      start('versatile', club.A, CM),
      sub('subonly', club.A, { minutesPlayed: 30, advancedMinutesPlayed: 30 }),
      start('mid2', club.C, CM, {
        advancedStats: passing(90, { progressive_passes: 6 }),
      }),
    ]),
    match('m4', L1, SEASON, '2026-09-15T15:00:00Z', club.B, club.T, [
      start('zero', club.B, CM, {
        advancedStats: passing(90, { progressive_passes: 0 }),
      }),
      start('mover', club.B, CB),
      start('leaver', club.T, CB),
      start('tplayer', club.T, ST, { goals: 1 }),
    ]),
    match('m5', L3, SEASON, '2026-10-01T15:00:00Z', club.T, club.D, [
      start('mover', club.T, CB),
    ]),
    match('m7', L2, SEASON, '2026-10-05T15:00:00Z', club.B, club.D, [
      start('leaver', club.B, CB),
      start('unknownpos', club.D, null),
      start('l2only', club.D, ST, { goals: 3 }),
    ]),
    match('m8a', L1, SEASON, '2026-11-01T15:00:00Z', club.C, club.A, [
      start('mid2', club.C, AM, {
        advancedStats: passing(90, { progressive_passes: 6 }),
      }),
      start('amb', club.C, ST),
    ]),
    match('m8b', L2, SEASON, '2026-11-01T15:00:00Z', club.T, club.B, [
      start('amb', club.T, ST),
    ]),
    match('m6', L1, PREVIOUS_SEASON, '2025-09-01T15:00:00Z', club.A, club.B, [
      start('oldseason', club.A, ST, { goals: 10, expectedGoals: 5 }),
      start('mid1', club.A, ST, { goals: 5 }),
    ]),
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

    for (const [competition, dataset] of fixtures) {
      await footballRepository.saveMatch(competition, dataset);
    }

    service = new TransferCandidateService(
      new TransferCandidateRepository(dataSource),
    );
    playerStatistics = new PlayerStatisticsService(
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

  // --- Helpers -------------------------------------------------------------

  function search(
    request: Partial<TransferCandidateSearchRequest> = {},
  ): Promise<TransferCandidateSearchResult> {
    return service.searchCandidates({
      season: SEASON,
      leagueIds: RECRUITMENT,
      minMinutes: 0,
      limit: 50,
      ...request,
    });
  }

  const names = (result: TransferCandidateSearchResult) =>
    result.candidates.map((candidate) =>
      candidate.playerId.slice(prefix.length),
    );

  const sorted = (result: TransferCandidateSearchResult) =>
    [...names(result)].sort();

  function candidate(
    result: TransferCandidateSearchResult,
    name: string,
  ): TransferCandidate {
    const found = result.candidates.find((c) => c.playerId === id(name));

    expect(found, `candidate ${name}`).toBeDefined();

    return found!;
  }

  const IN_RECRUITMENT_LEAGUES = [
    'amb',
    'cameo',
    'l2only',
    'leaver',
    'mid1',
    'mid2',
    'missing',
    'mover',
    'striker',
    'subonly',
    'tplayer',
    'twin-a',
    'twin-b',
    'unknownpos',
    'versatile',
    'zero',
  ];

  // --- Scope -----------------------------------------------------------------

  describe('season and league scoping', () => {
    it('returns every player with an appearance in the season and leagues', async () => {
      const result = await search();

      expect(sorted(result)).toEqual(IN_RECRUITMENT_LEAGUES);
      expect(result.totalEligibleCandidates).toBe(16);
      expect(result.returnedCandidates).toBe(16);
      expect(result.dataCoverage).toMatchObject({
        matchesInScope: 7,
        requestedLeaguesWithoutMatches: [],
        playersWithAppearancesInScope: 16,
      });
      expect(result.dataCoverage.leagues.map((l) => l.leagueId)).toEqual(
        RECRUITMENT,
      );
    });

    it('aggregates only matches in the requested leagues', async () => {
      const result = await search({ leagueIds: [L1.leagueId] });

      expect(names(result)).not.toContain('l2only');
      expect(candidate(result, 'mid1').appearances.minutesPlayed.total).toBe(
        90,
      );
      expect(candidate(result, 'mid2').appearances.minutesPlayed.total).toBe(
        180,
      );
      expect(
        candidate(result, 'mid1').leaguesInScope.map((l) => l.leagueId),
      ).toEqual([L1.leagueId]);
    });

    it('never counts another season', async () => {
      const result = await search({ leagueIds: null });
      const mid1 = candidate(result, 'mid1');

      expect(names(result)).not.toContain('oldseason');
      expect(mid1.core.goals.total).toBe(0);
      expect(mid1.appearances.matches).toBe(2);
      // Without a league filter L3 is in scope.
      expect(candidate(result, 'mover').appearances.minutesPlayed.total).toBe(
        180,
      );
    });

    it('reports the same aggregates as player statistics', async () => {
      const result = await search({ leagueIds: null });
      const statistics = await playerStatistics.getPlayerStatistics({
        playerId: id('mid2'),
        season: SEASON,
      });
      const mid2 = candidate(result, 'mid2');

      expect(mid2.appearances).toEqual(statistics!.appearances);
      expect(mid2.core).toEqual(statistics!.core);
      expect(mid2.advanced).toEqual(statistics!.advanced);
    });
  });

  // --- Positions -------------------------------------------------------------

  describe('positions', () => {
    it('matches primary and secondary observed starting positions', async () => {
      const result = await search({ positions: ['central_midfield'] });

      expect(sorted(result)).toEqual([
        'mid1',
        'mid2',
        'missing',
        'twin-a',
        'twin-b',
        'versatile',
        'zero',
      ]);

      const mid2 = candidate(result, 'mid2');

      expect(mid2.positions.primary).toMatchObject({
        position: 'attacking_midfield',
        starts: 2,
      });
      expect(mid2.positions.matchedRequestedPositions).toEqual([
        {
          position: 'central_midfield',
          starts: 1,
          shareOfStarts: { count: 1, of: 3, percentage: 33.3 },
          isPrimary: false,
        },
      ]);
      expect(
        candidate(result, 'mid1').positions.matchedRequestedPositions[0]
          .isPrimary,
      ).toBe(true);
    });

    it('matches any of several requested positions', async () => {
      const result = await search({ positions: ['centre_back', 'striker'] });

      expect(sorted(result)).toEqual([
        'amb',
        'l2only',
        'leaver',
        'mover',
        'striker',
        'tplayer',
        'versatile',
      ]);

      const versatile = candidate(result, 'versatile');

      expect(versatile.positions.primaryTied).toBe(true);
      expect(
        versatile.positions.matchedRequestedPositions.map((p) => p.position),
      ).toEqual(['centre_back']);
    });

    it('scopes positional evidence to the requested leagues', async () => {
      const result = await search({
        leagueIds: [L1.leagueId],
        positions: ['central_midfield'],
      });

      // versatile's central midfield start and mid2's are in L2.
      expect(sorted(result)).toEqual([
        'mid1',
        'missing',
        'twin-a',
        'twin-b',
        'zero',
      ]);
    });

    it('never matches unknown positional evidence or substitutes', async () => {
      const filtered = await search({
        positions: [
          'goalkeeper',
          'right_back',
          'centre_back',
          'left_back',
          'right_wing_back',
          'left_wing_back',
          'central_midfield',
          'right_wing',
          'attacking_midfield',
          'left_wing',
          'striker',
        ],
      });

      expect(names(filtered)).not.toContain('unknownpos');
      expect(names(filtered)).not.toContain('subonly');
      expect(names(filtered)).not.toContain('cameo');

      const unfiltered = await search();
      const unknownpos = candidate(unfiltered, 'unknownpos');

      expect(unknownpos.positions.primary).toBeNull();
      expect(unknownpos.positions.unknown).toMatchObject({
        position: 'unknown',
        starts: 2,
        positionIds: [
          { positionId: 999, starts: 1 },
          { positionId: null, starts: 1 },
        ],
      });
      expect(unfiltered.limitations.map((l) => l.code)).toContain(
        'unknown_starting_positions',
      );
    });
  });

  // --- Minutes and metrics ---------------------------------------------------

  describe('minutes and metric filters', () => {
    it('applies the minimum minutes', async () => {
      const result = await search({ minMinutes: 150 });

      expect(sorted(result)).toEqual([
        'amb',
        'leaver',
        'mid1',
        'mid2',
        'striker',
        'unknownpos',
        'versatile',
        'zero',
      ]);
    });

    it('combines several metric filters, never satisfied by missing values', async () => {
      const result = await search({
        metricFilters: [
          { metric: 'goals.total', operator: 'gte', value: 1 },
          { metric: 'expectedGoals.total', operator: 'gt', value: 1 },
        ],
      });

      // l2only (3 goals) and tplayer (1 goal) have no xG reported.
      expect(names(result)).toEqual(['striker']);
      expect(candidate(result, 'striker').core.expectedGoals.total).toBeCloseTo(
        1.2,
      );
    });

    it('filters on per-90 values over eligible appearances only', async () => {
      const per90 = await search({
        metricFilters: [
          { metric: 'progressivePasses.per90', operator: 'gte', value: 5 },
        ],
      });

      expect(sorted(per90)).toEqual(['mid1', 'mid2']);
      expect(candidate(per90, 'mid1').advanced.progressivePasses.per90).toBe(6);

      // cameo's 2 progressive passes count towards the total, but its 0
      // advanced minutes make it ineligible for per-90.
      const total = await search({
        metricFilters: [
          { metric: 'progressivePasses.total', operator: 'gte', value: 2 },
        ],
      });

      expect(sorted(total)).toEqual([
        'cameo',
        'mid1',
        'mid2',
        'twin-a',
        'twin-b',
      ]);

      const anyPer90 = await search({
        metricFilters: [
          { metric: 'progressivePasses.per90', operator: 'gte', value: 0 },
        ],
      });

      expect(names(anyPer90)).not.toContain('cameo');
      expect(names(anyPer90)).toContain('zero');
    });

    it('applies coverage requirements consistently with the metric', async () => {
      const filter = {
        metric: 'progressivePasses.total',
        operator: 'gte' as const,
        value: 0,
      };
      const per90Coverage = await search({
        metricFilters: [filter],
        coverageRequirements: [
          { metric: 'progressivePasses.per90', minMatches: 1 },
        ],
      });
      const totalCoverage = await search({
        metricFilters: [filter],
        coverageRequirements: [
          { metric: 'progressivePasses.total', minMatches: 1 },
        ],
      });

      expect(names(per90Coverage)).not.toContain('cameo');
      expect(names(totalCoverage)).toContain('cameo');

      const minutes = await search({
        coverageRequirements: [
          { metric: 'progressivePasses.per90', minMinutes: 150 },
        ],
      });

      expect(sorted(minutes)).toEqual(['mid1', 'mid2', 'zero']);

      const twoMatches = await search({
        coverageRequirements: [
          { metric: 'progressivePasses.total', minMatches: 2 },
        ],
      });

      expect(sorted(twoMatches)).toEqual(['mid1', 'mid2', 'zero']);
    });

    it('distinguishes a genuine zero from a missing value', async () => {
      for (const operator of ['eq', 'lte'] as const) {
        const result = await search({
          metricFilters: [
            { metric: 'progressivePasses.total', operator, value: 0 },
          ],
        });

        expect(names(result)).toEqual(['zero']);
      }

      const all = await search();

      expect(candidate(all, 'zero').advanced.progressivePasses.total).toBe(0);
      expect(candidate(all, 'missing').advanced.progressivePasses.total).toBe(
        null,
      );
    });
  });

  // --- Sorting, limits and counts --------------------------------------------

  describe('sorting and limits', () => {
    it('sorts by the metric, then minutes, then player id, missing last', async () => {
      const result = await search({
        sort: { metric: 'progressivePasses.per90', direction: 'desc' },
      });

      // mid1 and mid2 tie on 6.0 per 90: mid2 has more minutes. The twins
      // tie on both, so player id decides.
      expect(names(result).slice(0, 5)).toEqual([
        'mid2',
        'mid1',
        'twin-a',
        'twin-b',
        'zero',
      ]);
      expect(result.candidates.map((c) => c.rank)).toEqual(
        result.candidates.map((_c, index) => index + 1),
      );
      expect(
        result.candidates.slice(5).every((c) => c.sortValue.value === null),
      ).toBe(true);

      const ascending = await search({
        sort: { metric: 'progressivePasses.per90', direction: 'asc' },
      });

      expect(names(ascending).slice(0, 5)).toEqual([
        'zero',
        'twin-a',
        'twin-b',
        'mid2',
        'mid1',
      ]);
      expect(ascending.candidates.at(-1)!.sortValue.value).toBeNull();
    });

    it('is deterministic across repeated searches', async () => {
      const request = { sort: { metric: 'goals.total' } };
      const first = await search(request);
      const second = await search(request);

      expect(names(second)).toEqual(names(first));
    });

    it('limits the page but counts every eligible candidate', async () => {
      const result = await search({
        sort: { metric: 'progressivePasses.per90' },
        limit: 2,
      });

      expect(names(result)).toEqual(['mid2', 'mid1']);
      expect(result.returnedCandidates).toBe(2);
      expect(result.totalEligibleCandidates).toBe(16);
      expect(result.criteria.limit).toBe(2);
    });

    it('returns one record per player', async () => {
      const result = await search({ leagueIds: null });
      const ids = result.candidates.map((c) => c.playerId);

      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toHaveLength(result.totalEligibleCandidates);
    });
  });

  // --- Clubs and exclusion ---------------------------------------------------

  describe('clubs and exclusion', () => {
    it('excludes players whose most recent observed club is the excluded club', async () => {
      const result = await search({ excludeClubId: club.T });

      // mover's latest appearance (m5, for T) is in L3, outside the
      // recruitment leagues; amb's latest evidence is ambiguous and includes T.
      expect(names(result)).not.toContain('mover');
      expect(names(result)).not.toContain('tplayer');
      expect(names(result)).not.toContain('amb');
      expect(names(result)).toContain('leaver');
      expect(result.totalEligibleCandidates).toBe(13);
      expect(result.exclusion).toEqual({
        clubId: club.T,
        clubName: 'Club club-t',
        excludedCandidates: 3,
        excludedWithAmbiguousClubEvidence: 1,
      });
      expect(result.limitations.map((l) => l.code)).toContain(
        'ambiguous_club_evidence_excluded',
      );
    });

    it('reports every club a player appeared for in scope', async () => {
      const result = await search();
      const leaver = candidate(result, 'leaver');

      expect(leaver.clubsInScope.map((c) => c.clubId)).toEqual([
        club.T,
        club.B,
      ]);
      expect(leaver.leaguesInScope.map((l) => l.leagueId)).toEqual(RECRUITMENT);
      expect(leaver.mostRecentObservedClub).toMatchObject({
        status: 'observed',
        club: { clubId: club.B },
      });
    });

    it('reads the most recent club outside the recruitment leagues', async () => {
      const result = await search();
      const mover = candidate(result, 'mover');

      expect(mover.mostRecentObservedClub).toMatchObject({
        status: 'observed',
        club: { clubId: club.T },
        lastAppearanceAt: new Date('2026-10-01T15:00:00Z'),
        evidence: [
          {
            matchId: id('m5'),
            leagueId: L3.leagueId,
            withinRecruitmentLeagues: false,
          },
        ],
      });
      expect(mover.mostRecentObservedClub.basis).toMatch(
        /does not establish current registration/,
      );
      expect(mover.mostRecentAppearanceInScope).toMatchObject({
        matchId: id('m4'),
        clubId: club.B,
        withinRecruitmentLeagues: true,
      });
      // Statistics stay within the recruitment leagues.
      expect(mover.clubsInScope.map((c) => c.clubId)).toEqual([club.B]);
    });

    it('does not resolve ambiguous club evidence', async () => {
      const result = await search();
      const amb = candidate(result, 'amb');

      expect(amb.mostRecentObservedClub.status).toBe('ambiguous');
      expect(amb.mostRecentObservedClub.club).toBeNull();
      expect(
        amb.mostRecentObservedClub.clubs.map((c) => c.clubId).sort(),
      ).toEqual([club.C, club.T].sort());
      expect(result.limitations.map((l) => l.code)).toContain(
        'ambiguous_most_recent_club',
      );
    });

    it('reports an unknown excluded club', async () => {
      const result = await search({ excludeClubId: id('no-such-club') });

      expect(result.totalEligibleCandidates).toBe(16);
      expect(result.exclusion?.clubName).toBeNull();
      expect(result.limitations.map((l) => l.code)).toContain(
        'excluded_club_not_found',
      );
    });
  });

  // --- Empty results and hostile input ---------------------------------------

  describe('empty results and hostile input', () => {
    it('returns a meaningful empty result', async () => {
      const result = await search({ minMinutes: 100_000 });

      expect(result.candidates).toEqual([]);
      expect(result.totalEligibleCandidates).toBe(0);
      expect(result.returnedCandidates).toBe(0);
      expect(result.dataCoverage.playersWithAppearancesInScope).toBe(16);
      expect(result.limitations.map((l) => l.code)).toContain(
        'no_matching_candidates',
      );
    });

    it('reports requested leagues without ingested matches', async () => {
      const result = await search({ leagueIds: [id('no-such-league')] });

      expect(result.candidates).toEqual([]);
      expect(result.dataCoverage.matchesInScope).toBe(0);
      expect(result.dataCoverage.requestedLeaguesWithoutMatches).toEqual([
        id('no-such-league'),
      ]);
      expect(result.limitations.map((l) => l.code)).toEqual(
        expect.arrayContaining([
          'no_ingested_matches',
          'requested_leagues_without_matches',
        ]),
      );
    });

    it('treats hostile identifiers as plain values', async () => {
      const hostile = "x' OR '1'='1'; DROP TABLE football_players; --";
      const result = await search({
        season: hostile,
        leagueIds: [hostile],
        excludeClubId: hostile,
      });

      expect(result.candidates).toEqual([]);

      const rows: { count: number }[] = await dataSource.query(
        `SELECT COUNT(*)::int AS count FROM football_players WHERE player_id LIKE $1`,
        [`${prefix}%`],
      );

      expect(rows[0].count).toBeGreaterThan(0);
    });

    it('rejects unsupported metrics and operators before querying', async () => {
      await expect(
        search({
          metricFilters: [
            {
              metric: '"goals:total"; DROP TABLE football_players; --',
              operator: 'gte',
              value: 1,
            },
          ],
        }),
      ).rejects.toBeInstanceOf(InvalidTransferCandidateSearchError);
      await expect(
        search({
          metricFilters: [
            {
              metric: 'goals.total',
              operator: '>= 0 OR 1=1' as never,
              value: 1,
            },
          ],
        }),
      ).rejects.toBeInstanceOf(InvalidTransferCandidateSearchError);
      await expect(
        search({ sort: { metric: 'player_id; DROP TABLE x' } }),
      ).rejects.toBeInstanceOf(InvalidTransferCandidateSearchError);
    });
  });
});
