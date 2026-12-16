import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AGGREGATION_METHOD_DESCRIPTIONS,
  TEAM_TACTICAL_METRICS,
  type TeamTacticalMetrics,
} from './team-tactical-metrics.js';
import type { TeamTacticalScope } from './team-tactical.dto.js';
import {
  decodeTeamMetricsRow,
  type TeamMatchRow,
} from './team-tactical.query.js';
import type {
  TeamTacticalEvidence,
  TeamTacticalRepository,
} from './team-tactical.repository.js';
import {
  buildTeamTacticalProfile,
  InvalidTeamTacticalQueryError,
  TeamTacticalService,
} from './team-tactical.service.js';

// Database behaviour is covered by test/team-tactical.e2e-spec.ts; these tests
// cover validation and how evidence is assembled into the profile.
describe('TeamTacticalService', () => {
  const scope: TeamTacticalScope = { season: '2026/2027', leagueId: null };
  const club = { clubId: 'c_1', name: 'Synthetic FC', imageUrl: null };
  const day = (n: number) => new Date(Date.UTC(2026, 7, n, 15));

  function match(
    n: number,
    overrides: Partial<TeamMatchRow> = {},
  ): TeamMatchRow {
    return {
      matchId: `m_${n}`,
      leagueId: 'l_1',
      kickoffAt: day(n),
      status: 'finished',
      isHome: true,
      goalsFor: 1,
      goalsAgainst: 1,
      hasTeamStatistics: true,
      formation: '4-3-3',
      hasAdvancedStatistics: true,
      ...overrides,
    };
  }

  /** Metrics as decoded from a row; `values` overrides individual columns. */
  function metrics(
    matches: TeamMatchRow[],
    values: Record<string, unknown> = {},
  ): TeamTacticalMetrics {
    const matchesWithAdvancedStatistics = matches.filter(
      (m) => m.hasAdvancedStatistics,
    ).length;
    const row: Record<string, unknown> = {};

    // By default every metric is reported in every match with advanced
    // statistics (values themselves left null).
    for (const [category, definitions] of Object.entries(
      TEAM_TACTICAL_METRICS,
    )) {
      for (const key of Object.keys(definitions)) {
        row[`${category}.${key}:matches`] = matchesWithAdvancedStatistics;
        row[`${category}.${key}:meanMatches`] = matchesWithAdvancedStatistics;
      }
    }

    return decodeTeamMetricsRow(
      { ...row, ...values },
      { clubMatches: matches.length, matchesWithAdvancedStatistics },
    );
  }

  function evidence(
    matches: TeamMatchRow[],
    values: Record<string, unknown> = {},
  ): TeamTacticalEvidence {
    return { club, matches, metrics: metrics(matches, values) };
  }

  describe('analyseTeamTactics', () => {
    const loadEvidence = vi.fn();
    const repository = { loadEvidence } as unknown as TeamTacticalRepository;
    let service: TeamTacticalService;

    beforeEach(() => {
      vi.clearAllMocks();
      loadEvidence.mockResolvedValue(evidence([]));
      service = new TeamTacticalService(repository);
    });

    it.each([
      [{ clubId: '', season: '2026/2027' }, 'clubId'],
      [{ clubId: 'c_1', season: ' ' }, 'season'],
      [{ clubId: 'c_1', season: '2026/2027', leagueId: '' }, 'leagueId'],
    ])('rejects %o before any database work', async (query, field) => {
      const error = await service
        .analyseTeamTactics(query)
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(InvalidTeamTacticalQueryError);
      expect((error as Error).message).toContain(field);
      expect(loadEvidence).not.toHaveBeenCalled();
    });

    it('loads evidence for exactly the requested club and scope', async () => {
      await service.analyseTeamTactics({
        clubId: 'c_1',
        season: '2026/2027',
        leagueId: 'l_1',
      });

      expect(loadEvidence).toHaveBeenCalledWith({
        clubId: 'c_1',
        season: '2026/2027',
        leagueId: 'l_1',
      });
    });

    it('returns null for an unknown club', async () => {
      loadEvidence.mockResolvedValue(null);

      await expect(
        service.analyseTeamTactics({ clubId: 'missing', season: '2026/2027' }),
      ).resolves.toBeNull();
    });
  });

  describe('a known club with no ingested matches', () => {
    const profile = buildTeamTacticalProfile(scope, evidence([]));

    it('reports the club with empty evidence', () => {
      expect(profile.club).toEqual(club);
      expect(profile.matches).toEqual({
        ingested: 0,
        earliestKickoffAt: null,
        latestKickoffAt: null,
        leagueIds: [],
      });
      expect(profile.results.overall).toEqual({
        matches: 0,
        matchesWithResult: 0,
        wins: 0,
        draws: 0,
        losses: 0,
        goalsScored: 0,
        goalsConceded: 0,
        goalDifference: 0,
        goalsScoredPerMatch: null,
        goalsConcededPerMatch: null,
      });
      expect(profile.formations).toEqual({
        matchesWithFormation: 0,
        matchesWithoutFormation: 0,
        frequencies: [],
      });
      expect(profile.metrics.passing.passes).toMatchObject({
        total: null,
        perMatch: null,
        coverage: {
          matchesWithData: 0,
          matchesMissingMetric: 0,
          matchesWithoutAdvancedStatistics: 0,
        },
      });
    });

    it('states that nothing was observed', () => {
      expect(profile.limitations.map((l) => l.code)).toEqual([
        'ingested_matches_not_full_season',
        'no_tactical_labels',
        'provider_metric_definitions',
        'match_level_averages_not_season_ratios',
        'no_ingested_matches',
      ]);
    });
  });

  describe('results', () => {
    const matches = [
      match(1, { isHome: true, goalsFor: 3, goalsAgainst: 1 }),
      match(2, { isHome: true, goalsFor: 0, goalsAgainst: 0 }),
      match(3, { isHome: false, goalsFor: 0, goalsAgainst: 2 }),
      match(4, { isHome: false, goalsFor: 2, goalsAgainst: 1 }),
      // Incomplete scorelines and an unfinished match: never a result.
      match(5, { isHome: false, goalsFor: 4, goalsAgainst: null }),
      match(6, { isHome: true, goalsFor: null, goalsAgainst: null }),
      match(7, { isHome: true, status: 'postponed', goalsFor: 5 }),
    ];
    const { results, coverage, limitations } = buildTeamTacticalProfile(
      scope,
      evidence(matches),
    );

    it('splits results and goals by home and away', () => {
      expect(results.home).toEqual({
        matches: 4,
        matchesWithResult: 2,
        wins: 1,
        draws: 1,
        losses: 0,
        goalsScored: 3,
        goalsConceded: 1,
        goalDifference: 2,
        goalsScoredPerMatch: 1.5,
        goalsConcededPerMatch: 0.5,
      });
      expect(results.away).toEqual({
        matches: 3,
        matchesWithResult: 2,
        wins: 1,
        draws: 0,
        losses: 1,
        goalsScored: 2,
        goalsConceded: 3,
        goalDifference: -1,
        goalsScoredPerMatch: 1,
        goalsConcededPerMatch: 1.5,
      });
    });

    it('combines home and away overall, dividing only by matches with a result', () => {
      expect(results.overall).toEqual({
        matches: 7,
        matchesWithResult: 4,
        wins: 2,
        draws: 1,
        losses: 1,
        goalsScored: 5,
        goalsConceded: 4,
        goalDifference: 1,
        goalsScoredPerMatch: 1.25,
        goalsConcededPerMatch: 1,
      });
      expect(coverage.matchesWithResult).toBe(4);
    });

    it('flags matches without a result', () => {
      expect(
        limitations.find((l) => l.code === 'matches_without_result')?.message,
      ).toContain('3 of 7 ingested matches');
    });

    it('keeps full precision in per-match figures', () => {
      const { results: thirds } = buildTeamTacticalProfile(
        scope,
        evidence([
          match(1, { goalsFor: 1, goalsAgainst: 0 }),
          match(2, { goalsFor: 0, goalsAgainst: 0 }),
          match(3, { goalsFor: 0, goalsAgainst: 0 }),
        ]),
      );

      expect(thirds.overall.goalsScoredPerMatch).toBe(1 / 3);
    });
  });

  describe('formations', () => {
    it('reports frequencies and unrounded proportions of matches with a formation', () => {
      const { formations, limitations } = buildTeamTacticalProfile(
        scope,
        evidence([
          match(1, { formation: '4-3-3' }),
          match(2, { formation: '3-4-2-1' }),
          match(3, { formation: '4-3-3' }),
          match(4, { formation: '4-2-3-1' }),
          match(5, { formation: '4-3-3' }),
          match(6, { formation: '3-4-2-1' }),
          match(7, { formation: null }),
        ]),
      );

      expect(formations).toEqual({
        matchesWithFormation: 6,
        matchesWithoutFormation: 1,
        frequencies: [
          { formation: '4-3-3', matches: 3, proportion: 0.5 },
          { formation: '3-4-2-1', matches: 2, proportion: 2 / 6 },
          { formation: '4-2-3-1', matches: 1, proportion: 1 / 6 },
        ],
      });
      expect(limitations.map((l) => l.code)).toContain(
        'matches_without_formation',
      );
    });
  });

  describe('coverage and limitations', () => {
    const matches = [
      match(1),
      match(2),
      match(3, { hasAdvancedStatistics: false }),
      match(4, {
        hasTeamStatistics: false,
        hasAdvancedStatistics: false,
        formation: null,
      }),
    ];
    const profile = buildTeamTacticalProfile(
      scope,
      evidence(matches, {
        'passing.passes:total': 900,
        'passing.passes:perMatch': 450,
        'passing.passes:matches': 2,
        'creation.xag:total': 0.75,
        'creation.xag:perMatch': 0.75,
        'creation.xag:matches': 1,
      }),
    );

    it('distinguishes ingested matches from matches with advanced statistics', () => {
      expect(profile.coverage).toMatchObject({
        ingestedMatches: 4,
        matchesWithResult: 4,
        matchesWithTeamStatistics: 3,
        matchesWithFormation: 3,
        matchesWithAdvancedStatistics: 2,
      });
      expect(profile.metrics.passing.passes.coverage).toEqual({
        matchesWithData: 2,
        matchesMissingMetric: 0,
        matchesWithoutAdvancedStatistics: 2,
      });
      expect(
        profile.limitations.find(
          (l) => l.code === 'matches_without_advanced_statistics',
        )?.message,
      ).toBe(
        '2 of 4 ingested matches have no advanced statistics for the club; tactical metrics are based on the other 2.',
      );
    });

    it('lists metrics missing from some matches with advanced statistics', () => {
      const partial = profile.coverage.partialMetrics;

      expect(partial).toEqual([
        {
          metric: 'creation.xag',
          matchesWithData: 1,
          matchesWithAdvancedStatistics: 2,
        },
      ]);
      expect(
        profile.limitations.find((l) => l.code === 'partial_metric_coverage')
          ?.message,
      ).toContain('creation.xag: 1 of 2');
    });

    it('labels every aggregation method', () => {
      expect(profile.aggregationMethods).toBe(AGGREGATION_METHOD_DESCRIPTIONS);
      expect(Object.keys(profile.aggregationMethods).sort()).toEqual([
        'mean_of_match_values',
        'pooled_ratio',
        'sum',
        'weighted_mean',
      ]);
    });

    it('reports the match range and leagues', () => {
      const { matches: summary } = buildTeamTacticalProfile(
        scope,
        evidence([
          match(9, { leagueId: 'l_2' }),
          match(2),
          match(5, { leagueId: 'l_2' }),
        ]),
      );

      expect(summary).toEqual({
        ingested: 3,
        earliestKickoffAt: day(2),
        latestKickoffAt: day(9),
        leagueIds: ['l_1', 'l_2'],
      });
    });

    it('adds no conditional limitations when evidence is complete', () => {
      const complete = buildTeamTacticalProfile(
        scope,
        evidence([match(1), match(2)]),
      );

      expect(complete.limitations.map((l) => l.code)).toEqual([
        'ingested_matches_not_full_season',
        'no_tactical_labels',
        'provider_metric_definitions',
        'match_level_averages_not_season_ratios',
      ]);
    });
  });
});
