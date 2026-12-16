import { describe, expect, it } from 'vitest';
import { TEAM_TACTICAL_METRICS } from './team-tactical-metrics.js';
import {
  buildTeamMatchesQuery,
  buildTeamMetricsQuery,
  decodeTeamMatchRow,
  decodeTeamMetricsRow,
  type TeamTacticalSqlScope,
} from './team-tactical.query.js';

// SQL behaviour against real data is covered by test/team-tactical.e2e-spec.ts;
// these tests cover the generated text, parameter binding and row decoding.
describe('team tactical queries', () => {
  const scope: TeamTacticalSqlScope = {
    clubId: 'c_1',
    season: '2026/2027',
    leagueId: null,
  };
  const builders = [buildTeamMatchesQuery, buildTeamMetricsQuery].map(
    (build) => [build.name, build] as const,
  );

  it.each(builders)(
    '%s binds club and season, and league only when set',
    (_name, build) => {
      const query = build(scope);

      expect(query.parameters).toEqual(['c_1', '2026/2027']);
      expect(query.sql).toContain('m.season = $2::text');
      expect(query.sql).toContain(
        '(m.home_club_id = $1::text OR m.away_club_id = $1::text)',
      );
      expect(query.sql).not.toContain('league_id = ');

      const scoped = build({ ...scope, leagueId: 'l_1' });

      expect(scoped.parameters).toEqual(['c_1', '2026/2027', 'l_1']);
      expect(scoped.sql).toContain('m.league_id = $3::text');
    },
  );

  it.each(builders)(
    '%s never splices caller values into the SQL',
    (_name, build) => {
      const hostile = "x'; DROP TABLE football_matches; --";
      const query = build({
        clubId: hostile,
        season: hostile,
        leagueId: hostile,
      });

      expect(query.sql).not.toContain(hostile);
      expect(query.parameters).toEqual([hostile, hostile, hostile]);
    },
  );

  it.each(builders)(
    '%s joins team statistics on their full key, for the club only',
    (_name, build) => {
      expect(build(scope).sql).toContain(
        'ON t.match_id = cm.match_id AND t.club_id = $1::text',
      );
    },
  );

  it('takes goals for and against from the side the club played on', () => {
    const { sql } = buildTeamMatchesQuery(scope);

    expect(sql).toContain(
      `CASE WHEN m.home_club_id = $1::text
            THEN m.home_score ELSE m.away_score END AS goals_for`,
    );
    expect(sql).toContain(
      `CASE WHEN m.home_club_id = $1::text
            THEN m.away_score ELSE m.home_score END AS goals_against`,
    );
  });

  describe('metrics query', () => {
    const { sql } = buildTeamMetricsQuery(scope);

    it('aggregates only matches whose advanced statistics are an object', () => {
      expect(sql).toContain(`WHERE jsonb_typeof(t.advanced_stats) = 'object'`);
    });

    it('treats only JSON numbers as reported values', () => {
      expect(sql).toContain(
        `CASE WHEN jsonb_typeof(t.advanced_stats -> 'passing' -> 'passes') = 'number'
            THEN (t.advanced_stats -> 'passing' -> 'passes')::text::double precision END AS "passing.passes"`,
      );
    });

    it('extracts each source field once, even when several metrics use it', () => {
      expect(sql.match(/AS "passing\.passes"/g)).toHaveLength(1);
      expect(sql.match(/AS "defending\.defensive_actions"/g)).toHaveLength(1);
    });

    it('averages additive metrics over the matches that report them only', () => {
      expect(sql).toContain(
        `AVG("passing.passes") AS "passing.passes:perMatch"`,
      );
      expect(sql).toContain(
        `COUNT("passing.passes")::int AS "passing.passes:matches"`,
      );
    });

    it('weights pass accuracy by attempts from matches reporting both', () => {
      const both = `"passing.pass_accuracy" IS NOT NULL AND "passing.passes" IS NOT NULL`;

      expect(sql).toContain(
        `(SUM("passing.pass_accuracy" * "passing.passes") FILTER (WHERE ${both})
            / NULLIF(SUM("passing.passes") FILTER (WHERE ${both}), 0)
        ) AS "passing.passAccuracy:value"`,
      );
    });

    it('pools PPDA from its numerator and denominator', () => {
      const both = `"defending.opponent_passes" IS NOT NULL AND "defending.defensive_actions" IS NOT NULL`;

      expect(sql).toContain(
        `(SUM("defending.opponent_passes") FILTER (WHERE ${both})
            / NULLIF(SUM("defending.defensive_actions") FILTER (WHERE ${both}), 0)
        ) AS "defending.ppda:value"`,
      );
      expect(sql).toContain(
        `AVG("defending.ppda") AS "defending.ppda:meanValue"`,
      );
    });
  });

  describe('decodeTeamMatchRow', () => {
    const row = {
      matchId: 'm_1',
      leagueId: 'l_1',
      kickoffAt: new Date('2026-08-20T19:00:00Z'),
      status: 'finished',
      isHome: true,
      goalsFor: 2,
      goalsAgainst: 0,
      hasTeamStatistics: true,
      formation: '4-3-3',
      hasAdvancedStatistics: true,
    };

    it('decodes a match', () => {
      expect(decodeTeamMatchRow(row)).toEqual(row);
    });

    it('keeps missing scores and formation as null, and zero goals as zero', () => {
      expect(
        decodeTeamMatchRow({
          ...row,
          goalsFor: 0,
          goalsAgainst: null,
          formation: null,
        }),
      ).toMatchObject({ goalsFor: 0, goalsAgainst: null, formation: null });
    });

    it('rejects malformed rows', () => {
      expect(() => decodeTeamMatchRow({ ...row, isHome: 't' })).toThrow(
        TypeError,
      );
      expect(() => decodeTeamMatchRow({ ...row, goalsFor: 1.5 })).toThrow(
        TypeError,
      );
    });
  });

  describe('decodeTeamMetricsRow', () => {
    const counts = { clubMatches: 4, matchesWithAdvancedStatistics: 3 };

    /** An all-empty row, as returned when no match has advanced statistics. */
    function emptyRow(): Record<string, unknown> {
      const row: Record<string, unknown> = {};

      for (const [category, metrics] of Object.entries(TEAM_TACTICAL_METRICS)) {
        for (const key of Object.keys(metrics)) {
          for (const suffix of [
            'total',
            'perMatch',
            'value',
            'weight',
            'numerator',
            'denominator',
            'meanValue',
          ]) {
            row[`${category}.${key}:${suffix}`] = null;
          }

          row[`${category}.${key}:matches`] = 0;
          row[`${category}.${key}:meanMatches`] = 0;
        }
      }

      return row;
    }

    it('decodes every catalogued metric with its method and source', () => {
      const metrics = decodeTeamMetricsRow(emptyRow(), counts);

      for (const [category, definitions] of Object.entries(
        TEAM_TACTICAL_METRICS,
      )) {
        for (const [key, definition] of Object.entries(definitions)) {
          const metric = (
            metrics as unknown as Record<
              string,
              Record<string, { method: string; source: string }>
            >
          )[category][key];

          expect(metric.method).toBe(definition.method);
          expect(metric.source).toBe(
            `${definition.source.group}.${definition.source.field}`,
          );
        }
      }
    });

    it('distinguishes reported zeros from missing values', () => {
      const metrics = decodeTeamMetricsRow(
        {
          ...emptyRow(),
          'passing.throughBalls:total': 0,
          'passing.throughBalls:perMatch': 0,
          'passing.throughBalls:matches': 3,
        },
        counts,
      );

      expect(metrics.passing.throughBalls).toEqual({
        method: 'sum',
        source: 'passing.through_balls',
        total: 0,
        perMatch: 0,
        coverage: {
          matchesWithData: 3,
          matchesMissingMetric: 0,
          matchesWithoutAdvancedStatistics: 1,
        },
      });
      expect(metrics.creation.xag).toMatchObject({
        total: null,
        perMatch: null,
        coverage: {
          matchesWithData: 0,
          matchesMissingMetric: 3,
          matchesWithoutAdvancedStatistics: 1,
        },
      });
    });

    it('decodes weighted, pooled and match-mean statistics at full precision', () => {
      const metrics = decodeTeamMetricsRow(
        {
          ...emptyRow(),
          'passing.passAccuracy:value': 81.23456789,
          'passing.passAccuracy:weight': 1200,
          'passing.passAccuracy:matches': 3,
          'defending.ppda:value': 731 / 67,
          'defending.ppda:numerator': 731,
          'defending.ppda:denominator': 67,
          'defending.ppda:matches': 2,
          'defending.ppda:meanValue': 11.111111,
          'defending.ppda:meanMatches': 3,
          'territory.possessionPct:value': 52.36666666,
          'territory.possessionPct:matches': 3,
        },
        counts,
      );

      expect(metrics.passing.passAccuracy).toEqual({
        method: 'weighted_mean',
        source: 'passing.pass_accuracy',
        weightSource: 'passing.passes',
        value: 81.23456789,
        weightTotal: 1200,
        coverage: {
          matchesWithData: 3,
          matchesMissingMetric: 0,
          matchesWithoutAdvancedStatistics: 1,
        },
      });
      expect(metrics.defending.ppda).toEqual({
        method: 'pooled_ratio',
        source: 'defending.ppda',
        numeratorSource: 'defending.opponent_passes',
        denominatorSource: 'defending.defensive_actions',
        value: 731 / 67,
        numeratorTotal: 731,
        denominatorTotal: 67,
        coverage: {
          matchesWithData: 2,
          matchesMissingMetric: 1,
          matchesWithoutAdvancedStatistics: 1,
        },
        meanOfMatchValues: {
          method: 'mean_of_match_values',
          value: 11.111111,
          coverage: {
            matchesWithData: 3,
            matchesMissingMetric: 0,
            matchesWithoutAdvancedStatistics: 1,
          },
        },
      });
      expect(metrics.territory.possessionPct.value).toBe(52.36666666);
    });

    it('decodes PostgreSQL numeric strings', () => {
      const metrics = decodeTeamMetricsRow(
        {
          ...emptyRow(),
          'passing.passes:total': '1500',
          'passing.passes:perMatch': '500',
          'passing.passes:matches': '3',
        },
        counts,
      );

      expect(metrics.passing.passes).toMatchObject({
        total: 1500,
        perMatch: 500,
        coverage: { matchesWithData: 3 },
      });
    });

    it('rejects coverage beyond the matches with advanced statistics', () => {
      expect(() =>
        decodeTeamMetricsRow(
          { ...emptyRow(), 'passing.passes:matches': 4 },
          counts,
        ),
      ).toThrow(/only 3 have advanced statistics/);
    });

    it('rejects a non-finite value', () => {
      expect(() =>
        decodeTeamMetricsRow(
          { ...emptyRow(), 'passing.passes:total': 'NaN' },
          counts,
        ),
      ).toThrow(TypeError);
    });
  });
});
