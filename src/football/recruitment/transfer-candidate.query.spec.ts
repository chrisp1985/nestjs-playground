import { describe, expect, it } from 'vitest';
import {
  APPEARANCE_PREDICATE,
  playerAggregateSelect,
} from '../statistics/player-aggregation.query.js';
import {
  buildCandidateLeaguesQuery,
  buildCandidateSearchQuery,
  buildCandidateStartingSlotsQuery,
  buildRecentAppearancesQuery,
  buildScopeCoverageQuery,
  decodeCandidateSearchRows,
  positionIdsFor,
} from './transfer-candidate.query.js';
import { validateTransferCandidateSearch } from './transfer-candidate.validation.js';

// SQL behaviour against real data is covered by
// test/transfer-candidate.e2e-spec.ts; these tests cover the generated text,
// parameter binding and row decoding.
describe('transfer candidate query', () => {
  const minimal = validateTransferCandidateSearch({
    season: '2026/2027',
    minMinutes: 90,
  });

  describe('buildCandidateSearchQuery', () => {
    it('embeds the shared appearance and aggregate logic', () => {
      const { sql } = buildCandidateSearchQuery(minimal);

      expect(sql).toContain(APPEARANCE_PREDICATE);
      expect(sql).toContain(playerAggregateSelect());
    });

    it('binds only season, minimum minutes and limit for a minimal search', () => {
      const query = buildCandidateSearchQuery(minimal);

      expect(query.parameters).toEqual([90, '2026/2027', 20]);
      expect(query.sql).toContain(
        `COALESCE(pa."minutesPlayed:total", 0) >= $1::int`,
      );
      expect(query.sql).toContain('m.season = $2::text');
      expect(query.sql).toContain('LIMIT $3::int');
      expect(query.sql).not.toContain('latest_clubs');
      expect(query.sql).not.toContain('league_id = ANY');
    });

    it('binds every filter value and never splices it', () => {
      const hostile = "x'; DROP TABLE football_players; --";
      const search = validateTransferCandidateSearch({
        season: hostile,
        leagueIds: [hostile],
        excludeClubId: hostile,
        positions: ['striker'],
        minMinutes: 10,
        metricFilters: [
          { metric: 'goals.per90', operator: 'gte', value: 0.5 },
          { metric: 'passAccuracy', operator: 'eq', value: 80 },
        ],
        coverageRequirements: [
          { metric: 'goals.per90', minMatches: 2, minMinutes: 180 },
        ],
        limit: 5,
      });
      const query = buildCandidateSearchQuery(search);

      expect(query.sql).not.toContain('DROP TABLE');
      expect(query.parameters).toEqual([
        10,
        0.5,
        80,
        2,
        180,
        positionIdsFor(['striker']),
        hostile,
        [hostile],
        hostile,
        hostile,
        5,
      ]);
    });

    it('requires a value for every metric filter', () => {
      const query = buildCandidateSearchQuery(
        validateTransferCandidateSearch({
          season: 's',
          minMinutes: 0,
          metricFilters: [
            { metric: 'progressivePasses.per90', operator: 'lte', value: 1 },
            { metric: 'averageRating', operator: 'gt', value: 7 },
          ],
        }),
      );

      expect(query.sql).toContain(
        `(pa."progressivePasses:per90" IS NOT NULL AND pa."progressivePasses:per90" <= $2::double precision)`,
      );
      expect(query.sql).toContain(
        `(pa."averageRating:value" IS NOT NULL AND pa."averageRating:value" > $3::double precision)`,
      );
    });

    it('compares equality with a tolerance', () => {
      const query = buildCandidateSearchQuery(
        validateTransferCandidateSearch({
          season: 's',
          minMinutes: 0,
          metricFilters: [{ metric: 'goals.total', operator: 'eq', value: 0 }],
        }),
      );

      expect(query.sql).toContain(
        `ABS(pa."goals:total" - $2::double precision) <= 1e-9 * GREATEST(1.0, ABS($2::double precision))`,
      );
    });

    it('applies coverage to the columns of the metric kind', () => {
      const query = buildCandidateSearchQuery(
        validateTransferCandidateSearch({
          season: 's',
          minMinutes: 0,
          coverageRequirements: [
            { metric: 'tackles.per90', minMatches: 3, minMinutes: 270 },
            { metric: 'tackles.total', minMatches: 4 },
          ],
        }),
      );

      expect(query.sql).toContain(`pa."tackles:eligible" >= $2::int`);
      expect(query.sql).toContain(`pa."tackles:minutes" >= $3::int`);
      expect(query.sql).toContain(`pa."tackles:matches" >= $4::int`);
    });

    it('matches requested positions through any start in scope', () => {
      const query = buildCandidateSearchQuery(
        validateTransferCandidateSearch({
          season: 's',
          minMinutes: 0,
          positions: ['central_midfield', 'striker'],
        }),
      );

      expect(query.sql).toMatch(
        /pos\.is_starter IS TRUE\s+AND pos\.position_id = ANY\(\$2::int\[\]\)/,
      );
      expect(query.parameters[1]).toEqual([
        64, 66, 73, 75, 77, 104, 105, 106, 115,
      ]);
    });

    it('reads the most recent club from every league in the season', () => {
      const query = buildCandidateSearchQuery(
        validateTransferCandidateSearch({
          season: 's',
          leagueIds: ['l_1'],
          excludeClubId: 'c_1',
          minMinutes: 0,
        }),
      );
      const seasonCte = query.sql.slice(
        query.sql.indexOf('season_appearances AS'),
        query.sql.indexOf('latest_clubs AS'),
      );

      expect(seasonCte).toContain(APPEARANCE_PREDICATE);
      expect(seasonCte).not.toContain('league_id');
      expect(query.sql).toContain(
        `COALESCE($5::text = ANY(lc.club_ids), FALSE) AS "excluded"`,
      );
    });

    it('sorts by the catalogue column with stable tie-breakers', () => {
      const query = buildCandidateSearchQuery(
        validateTransferCandidateSearch({
          season: 's',
          minMinutes: 0,
          sort: { metric: 'passAccuracy', direction: 'asc' },
        }),
      );
      const order = `m."passAccuracy:value" ASC NULLS LAST,
        m."minutesPlayed:total" DESC NULLS LAST,
        m."playerId" COLLATE "C" ASC`;

      expect(query.sql).toContain(`ROW_NUMBER() OVER (ORDER BY ${order})`);
      expect(query.sql).toContain(`ORDER BY ${order}\n    LIMIT`);
    });
  });

  describe('detail queries', () => {
    const search = validateTransferCandidateSearch({
      season: 's',
      leagueIds: ['l_1', 'l_2'],
      minMinutes: 0,
    });

    it('restrict the scope to the returned players', () => {
      for (const query of [
        buildCandidateLeaguesQuery(search, ['p_1']),
        buildCandidateStartingSlotsQuery(search, ['p_1']),
      ]) {
        expect(query.parameters).toEqual(['s', ['l_1', 'l_2'], ['p_1']]);
        expect(query.sql).toContain(APPEARANCE_PREDICATE);
      }
    });

    it('read recent appearances season-wide and flag the recruitment leagues', () => {
      const query = buildRecentAppearancesQuery(search, ['p_1']);

      expect(query.parameters).toEqual([['l_1', 'l_2'], 's', ['p_1']]);
      expect(query.sql).toContain('m.league_id = ANY($1::text[]) AS in_scope');
      expect(query.sql).not.toContain('m.league_id = ANY($2');
    });

    it('scope coverage to the season and leagues', () => {
      expect(buildScopeCoverageQuery(search).parameters).toEqual([
        's',
        ['l_1', 'l_2'],
      ]);
    });
  });

  describe('decodeCandidateSearchRows', () => {
    const summary = {
      totalEligible: 0,
      excludedByClub: 2,
      excludedWithAmbiguousClubEvidence: 1,
      playersInScope: 9,
    };

    it('decodes an empty page from the summary row', () => {
      expect(
        decodeCandidateSearchRows([{ ...summary, playerId: null }]),
      ).toEqual({ ...summary, candidates: [] });
    });

    it('requires the summary row', () => {
      expect(() => decodeCandidateSearchRows([])).toThrow(/summary row/);
    });
  });

  it('maps positions to their provisional provider ids', () => {
    expect(positionIdsFor(['goalkeeper'])).toEqual([11]);
    expect(positionIdsFor(['centre_back'])).toEqual([33, 34, 35, 36, 37]);
  });
});
