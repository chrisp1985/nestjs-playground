import { describe, expect, it } from 'vitest';
import {
  APPEARANCE_PREDICATE,
  appearanceSource,
  SqlParameters,
  buildPlayerAggregateQuery,
  buildPlayerClubQuery,
  decodePlayerAggregateRow,
  decodePlayerClubRow,
  emptyPlayerAggregate,
  type PlayerAggregationScope,
} from './player-aggregation.query.js';
import {
  ADDITIVE_METRICS,
  AVERAGE_METRICS,
  minutesBasisOf,
  WEIGHTED_AVERAGE_METRICS,
} from './player-metrics.js';

// SQL behaviour against real data is covered by
// test/player-statistics.e2e-spec.ts; these tests cover the generated text,
// parameter binding and row decoding.
describe('player aggregation query', () => {
  const scope: PlayerAggregationScope = {
    season: '2026/2027',
    leagueId: null,
    clubId: null,
    playerIds: ['p_1'],
  };

  describe('buildPlayerAggregateQuery', () => {
    it('binds only the filters that are set, in order', () => {
      expect(buildPlayerAggregateQuery(scope).parameters).toEqual([
        '2026/2027',
        ['p_1'],
      ]);

      const query = buildPlayerAggregateQuery({
        ...scope,
        leagueId: 'l_1',
        clubId: 'c_1',
      });

      expect(query.parameters).toEqual(['2026/2027', 'l_1', 'c_1', ['p_1']]);
      expect(query.sql).toContain('m.season = $1::text');
      expect(query.sql).toContain('m.league_id = $2::text');
      expect(query.sql).toContain('s.club_id = $3::text');
      expect(query.sql).toContain('s.player_id = ANY($4::text[])');
    });

    it('omits the player filter when aggregating every player', () => {
      const query = buildPlayerAggregateQuery({
        ...scope,
        playerIds: null,
      });

      expect(query.parameters).toEqual(['2026/2027']);
      expect(query.sql).not.toContain('ANY(');
      expect(query.sql).not.toContain('league_id =');
    });

    it('never splices caller values into the SQL', () => {
      const hostile = "x'; DROP TABLE football_players; --";
      const query = buildPlayerAggregateQuery({
        season: hostile,
        leagueId: hostile,
        clubId: hostile,
        playerIds: [hostile],
      });

      expect(query.sql).not.toContain('DROP TABLE');
      expect(query.parameters).toHaveLength(4);
    });

    it('counts only appearances', () => {
      expect(buildPlayerAggregateQuery(scope).sql).toContain(
        APPEARANCE_PREDICATE,
      );
      expect(buildPlayerClubQuery(scope).sql).toContain(APPEARANCE_PREDICATE);
    });

    it('joins line-ups and matches on their full primary keys', () => {
      const { sql } = buildPlayerAggregateQuery(scope);

      expect(sql).toContain(
        'JOIN football_matches m ON m.match_id = s.match_id',
      );
      expect(sql).toMatch(
        /LEFT JOIN football_lineups l\s+ON l\.match_id = s\.match_id AND l\.player_id = s\.player_id/,
      );
      expect(sql).not.toContain('football_team_stats');
    });

    it('extracts advanced metrics only when the JSON value is a number', () => {
      const { sql } = buildPlayerAggregateQuery(scope);

      expect(sql).toContain(
        `CASE WHEN jsonb_typeof(s.advanced_stats -> 'passing' -> 'progressive_passes') = 'number'`,
      );
    });

    it("filters per-90 numerator and denominator by the same eligibility, on the metric's own minutes", () => {
      const { sql } = buildPlayerAggregateQuery(scope);

      expect(sql).toMatch(
        /SUM\(a\."goals"\) FILTER \(WHERE a\."goals" IS NOT NULL AND a\.minutes_played > 0\) \* 90\.0\s+\/ NULLIF\(SUM\(a\.minutes_played\) FILTER \(WHERE a\."goals" IS NOT NULL AND a\.minutes_played > 0\), 0\)/,
      );
      expect(sql).toMatch(
        /SUM\(a\."tackles"\) FILTER \(WHERE a\."tackles" IS NOT NULL AND a\.advanced_minutes_played > 0\) \* 90\.0\s+\/ NULLIF\(SUM\(a\.advanced_minutes_played\) FILTER \(WHERE a\."tackles" IS NOT NULL AND a\.advanced_minutes_played > 0\), 0\)/,
      );
    });

    it('produces every column the decoder reads', () => {
      const { sql } = buildPlayerAggregateQuery(scope);

      for (const key of Object.keys(ADDITIVE_METRICS)) {
        for (const suffix of [
          'total',
          'per90',
          'matches',
          'eligible',
          'minutes',
        ]) {
          expect(sql).toContain(`AS "${key}:${suffix}"`);
        }
      }

      for (const key of [
        ...Object.keys(AVERAGE_METRICS),
        ...Object.keys(WEIGHTED_AVERAGE_METRICS),
      ]) {
        for (const suffix of ['value', 'matches', 'eligible', 'minutes']) {
          expect(sql).toContain(`AS "${key}:${suffix}"`);
        }
      }

      expect(sql).toContain('AS "passAccuracy:weight"');
    });

    it('keeps every alias within the PostgreSQL identifier limit', () => {
      const aliases = [
        ...buildPlayerAggregateQuery(scope).sql.matchAll(/AS "([^"]+)"/g),
      ].map((match) => match[1]);

      expect(aliases.length).toBeGreaterThan(0);
      expect(aliases.filter((alias) => alias.length > 63)).toEqual([]);
    });
  });

  describe('multi-league scope', () => {
    it('binds a league list as one array parameter', () => {
      const query = buildPlayerClubQuery({
        season: '2026/2027',
        leagueIds: ['l_1', 'l_2'],
        clubId: null,
        playerIds: ['p_1'],
      });

      expect(query.parameters).toEqual(['2026/2027', ['l_1', 'l_2'], ['p_1']]);
      expect(query.sql).toContain('m.league_id = ANY($2::text[])');
    });

    it('omits the league filter for a null league list', () => {
      const parameters = new SqlParameters();
      const source = appearanceSource(
        { season: 's', leagueIds: null, clubId: null, playerIds: null },
        parameters,
      );

      expect(source).not.toContain('league_id');
      expect(source).toContain(APPEARANCE_PREDICATE);
      expect(parameters.values).toEqual(['s']);
    });

    it('shares one parameter list between fragments', () => {
      const parameters = new SqlParameters();

      appearanceSource(
        { season: 'a', leagueId: null, clubId: null, playerIds: null },
        parameters,
      );
      const second = appearanceSource(
        { season: 'b', leagueIds: ['l'], clubId: 'c', playerIds: null },
        parameters,
      );

      expect(second).toContain('m.season = $2::text');
      expect(second).toContain('m.league_id = ANY($3::text[])');
      expect(second).toContain('s.club_id = $4::text');
      expect(parameters.values).toEqual(['a', 'b', ['l'], 'c']);
    });
  });

  describe('metric catalogue', () => {
    it('weights each weighted average by a metric on the same minutes', () => {
      for (const metric of Object.values(WEIGHTED_AVERAGE_METRICS)) {
        expect(minutesBasisOf(metric.weight)).toBe(
          minutesBasisOf(metric.value),
        );
      }
    });

    it('uses advanced minutes for advanced metrics only', () => {
      expect(minutesBasisOf(ADDITIVE_METRICS.goals)).toBe('minutes_played');
      expect(minutesBasisOf(ADDITIVE_METRICS.passes)).toBe(
        'advanced_minutes_played',
      );
    });
  });

  describe('decodePlayerAggregateRow', () => {
    function row(overrides: Record<string, unknown> = {}) {
      const columns: Record<string, unknown> = {
        playerId: 'p_1',
        appearances: 3,
        starts: 2,
        matchesWithLineupData: 3,
        'minutesPlayed:total': 180,
        'minutesPlayed:matches': 3,
        'advancedMinutesPlayed:total': null,
        'advancedMinutesPlayed:matches': 0,
      };

      for (const key of Object.keys(ADDITIVE_METRICS)) {
        Object.assign(columns, {
          [`${key}:total`]: null,
          [`${key}:per90`]: null,
          [`${key}:matches`]: 0,
          [`${key}:eligible`]: 0,
          [`${key}:minutes`]: 0,
        });
      }

      for (const key of [
        ...Object.keys(AVERAGE_METRICS),
        ...Object.keys(WEIGHTED_AVERAGE_METRICS),
      ]) {
        Object.assign(columns, {
          [`${key}:value`]: null,
          [`${key}:weight`]: null,
          [`${key}:matches`]: 0,
          [`${key}:eligible`]: 0,
          [`${key}:minutes`]: 0,
        });
      }

      return { ...columns, ...overrides };
    }

    it('keeps zero distinct from null', () => {
      const decoded = decodePlayerAggregateRow(
        row({
          'goals:total': 0,
          'goals:per90': 0,
          'goals:matches': 3,
          'goals:eligible': 2,
          'goals:minutes': 180,
        }),
      );

      expect(decoded.additive.goals).toEqual({
        total: 0,
        per90: 0,
        coverage: {
          matchesWithData: 3,
          matchesWithMinutes: 2,
          minutesWithData: 180,
          minutesBasis: 'minutes_played',
        },
      });
      expect(decoded.additive.assists.total).toBeNull();
      expect(decoded.additive.assists.per90).toBeNull();
      expect(decoded.advancedMinutesPlayed).toEqual({
        total: null,
        matchesWithData: 0,
      });
    });

    it('parses numeric strings returned by the driver', () => {
      const decoded = decodePlayerAggregateRow(
        row({
          appearances: '3',
          'passAccuracy:value': '75.5',
          'passAccuracy:weight': '60',
          'passAccuracy:matches': '2',
          'passAccuracy:eligible': '2',
          'passAccuracy:minutes': '128',
          'averageRating:value': '7.25',
          'averageRating:matches': '2',
        }),
      );

      expect(decoded.appearances).toBe(3);
      expect(decoded.weightedAverages.passAccuracy).toEqual({
        value: 75.5,
        weightTotal: 60,
        coverage: {
          matchesWithData: 2,
          matchesWithMinutes: 2,
          minutesWithData: 128,
          minutesBasis: 'advanced_minutes_played',
        },
      });
      expect(decoded.averages.averageRating.value).toBe(7.25);
    });

    it('rejects malformed counts', () => {
      expect(() => decodePlayerAggregateRow(row({ appearances: 1.5 }))).toThrow(
        TypeError,
      );
      expect(() =>
        decodePlayerAggregateRow(row({ appearances: null })),
      ).toThrow(TypeError);
      expect(() =>
        decodePlayerAggregateRow(row({ 'goals:total': 'abc' })),
      ).toThrow(TypeError);
    });
  });

  describe('decodePlayerClubRow', () => {
    it('decodes a club row', () => {
      expect(
        decodePlayerClubRow({
          playerId: 'p_1',
          clubId: 'c_1',
          name: 'Club',
          imageUrl: null,
          appearances: 2,
          starts: 1,
          'minutesPlayed:total': 120,
          'minutesPlayed:matches': 2,
        }),
      ).toEqual({
        playerId: 'p_1',
        clubId: 'c_1',
        name: 'Club',
        imageUrl: null,
        appearances: 2,
        starts: 1,
        minutesPlayed: { total: 120, matchesWithData: 2 },
      });
    });
  });

  describe('emptyPlayerAggregate', () => {
    it('reports zero appearances and minutes but no metric values', () => {
      const empty = emptyPlayerAggregate('p_1');

      expect(empty).toMatchObject({
        playerId: 'p_1',
        appearances: 0,
        starts: 0,
        minutesPlayed: { total: 0, matchesWithData: 0 },
      });

      for (const metric of Object.values(empty.additive)) {
        expect(metric.total).toBeNull();
        expect(metric.per90).toBeNull();
        expect(metric.coverage.matchesWithData).toBe(0);
        expect(metric.coverage.matchesWithMinutes).toBe(0);
      }

      expect(empty.averages.averageRating.value).toBeNull();
      expect(empty.weightedAverages.passAccuracy.value).toBeNull();
      expect(empty.additive.tackles.coverage.minutesBasis).toBe(
        'advanced_minutes_played',
      );
    });
  });
});
