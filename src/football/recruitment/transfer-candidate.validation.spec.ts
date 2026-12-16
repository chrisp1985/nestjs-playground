import { describe, expect, it } from 'vitest';
import {
  InvalidTransferCandidateSearchError,
  SEARCH_LIMITS,
  validateTransferCandidateSearch,
} from './transfer-candidate.validation.js';

const base = { season: '2026/2027', minMinutes: 0 };

function issuesOf(input: unknown): readonly string[] {
  try {
    validateTransferCandidateSearch(input);
  } catch (error) {
    expect(error).toBeInstanceOf(InvalidTransferCandidateSearchError);
    return (error as InvalidTransferCandidateSearchError).issues;
  }

  throw new Error('Expected the search to be rejected');
}

describe('validateTransferCandidateSearch', () => {
  it('applies defaults to a minimal search', () => {
    const { criteria, sort } = validateTransferCandidateSearch(base);

    expect(criteria).toEqual({
      season: '2026/2027',
      leagueIds: null,
      positions: null,
      excludeClubId: null,
      minMinutes: 0,
      metricFilters: [],
      coverageRequirements: [],
      sort: {
        metric: 'minutesPlayed',
        kind: 'appearance',
        direction: 'desc',
        nulls: 'last',
        tieBreakers: ['minutesPlayed desc (nulls last)', 'playerId asc'],
      },
      limit: 20,
    });
    expect(sort.definition.id).toBe('minutesPlayed');
  });

  it('normalises a full search', () => {
    const { criteria, metricFilters, coverageRequirements } =
      validateTransferCandidateSearch({
        ...base,
        leagueIds: ['l_2', 'l_1', 'l_2'],
        positions: ['striker', 'centre_back', 'striker'],
        excludeClubId: 'c_1',
        minMinutes: 450,
        metricFilters: [
          { metric: 'goals.per90', operator: 'gte', value: 0.3 },
          { metric: 'passAccuracy', operator: 'lt', value: 90 },
        ],
        coverageRequirements: [
          { metric: 'goals.per90', minMatches: 3, minMinutes: 270 },
          { metric: 'passAccuracy', minMatches: 2 },
        ],
        sort: { metric: 'expectedGoals.per90', direction: 'asc' },
        limit: 50,
      });

    expect(criteria.leagueIds).toEqual(['l_2', 'l_1']);
    expect(criteria.positions).toEqual(['centre_back', 'striker']);
    expect(criteria.metricFilters).toEqual([
      { metric: 'goals.per90', kind: 'per90', operator: 'gte', value: 0.3 },
      {
        metric: 'passAccuracy',
        kind: 'weighted_average',
        operator: 'lt',
        value: 90,
      },
    ]);
    expect(criteria.coverageRequirements).toEqual([
      {
        metric: 'goals.per90',
        kind: 'per90',
        minMatches: 3,
        minMinutes: 270,
        appliesTo: 'per90_eligible_appearances',
      },
      {
        metric: 'passAccuracy',
        kind: 'weighted_average',
        minMatches: 2,
        minMinutes: null,
        appliesTo: 'reporting_appearances',
      },
    ]);
    expect(metricFilters[0].definition.valueAlias).toBe('goals:per90');
    expect(coverageRequirements[0].definition.coverage?.minutesAlias).toBe(
      'goals:minutes',
    );
    expect(criteria.sort).toMatchObject({
      metric: 'expectedGoals.per90',
      direction: 'asc',
    });
  });

  describe('rejects', () => {
    it.each([
      ['a non-object request', null],
      ['an array request', []],
      ['a missing season', { minMinutes: 0 }],
      ['a blank season', { ...base, season: '  ' }],
      ['a non-string season', { ...base, season: 2026 }],
      ['a season with control characters', { ...base, season: '2026\u0000' }],
      [
        'an over-long id',
        { ...base, excludeClubId: 'x'.repeat(SEARCH_LIMITS.maxIdLength + 1) },
      ],
      ['missing minMinutes', { season: '2026/2027' }],
      ['negative minMinutes', { ...base, minMinutes: -1 }],
      ['fractional minMinutes', { ...base, minMinutes: 1.5 }],
      ['string minMinutes', { ...base, minMinutes: '90' }],
      ['a zero limit', { ...base, limit: 0 }],
      ['a limit over the maximum', { ...base, limit: 51 }],
      ['a fractional limit', { ...base, limit: 10.5 }],
      ['a non-finite limit', { ...base, limit: Number.POSITIVE_INFINITY }],
      ['an empty league list', { ...base, leagueIds: [] }],
      ['a non-array league list', { ...base, leagueIds: 'l_1' }],
      [
        'too many leagues',
        {
          ...base,
          leagueIds: Array.from(
            { length: SEARCH_LIMITS.maxLeagueIds + 1 },
            (_v, i) => `l_${i}`,
          ),
        },
      ],
      ['an unknown position', { ...base, positions: ['winger'] }],
      ['the unknown position', { ...base, positions: ['unknown'] }],
      ['an empty position list', { ...base, positions: [] }],
      ['unknown request fields', { ...base, orderBy: 'player_id' }],
    ])('%s', (_name, input) => {
      expect(issuesOf(input).length).toBeGreaterThan(0);
    });

    it('unsupported metrics, including injection attempts', () => {
      for (const metric of [
        'goals',
        'goals:total',
        'goals.total; DROP TABLE football_players',
        '"goals:total" DESC, (SELECT 1)',
        'player_id',
        '__proto__',
        42,
      ]) {
        expect(
          issuesOf({
            ...base,
            metricFilters: [{ metric, operator: 'gte', value: 1 }],
          }),
        ).toEqual([expect.stringContaining('metricFilters[0].metric')]);
        expect(issuesOf({ ...base, sort: { metric } })).toEqual([
          expect.stringContaining('sort.metric'),
        ]);
      }
    });

    it('unsupported operators', () => {
      for (const operator of ['>=', 'GTE', 'like', 'gte OR 1=1', 'neq', null]) {
        expect(
          issuesOf({
            ...base,
            metricFilters: [{ metric: 'goals.total', operator, value: 1 }],
          }),
        ).toEqual([expect.stringContaining('metricFilters[0].operator')]);
      }
    });

    it('non-finite and non-numeric filter values', () => {
      for (const value of [
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        '1',
        null,
        SEARCH_LIMITS.maxAbsoluteFilterValue * 10,
      ]) {
        expect(
          issuesOf({
            ...base,
            metricFilters: [{ metric: 'goals.total', operator: 'gte', value }],
          }),
        ).toEqual([expect.stringContaining('metricFilters[0].value')]);
      }
    });

    it('too many metric filters', () => {
      const filter = { metric: 'goals.total', operator: 'gte', value: 0 };

      expect(
        issuesOf({
          ...base,
          metricFilters: Array.from(
            { length: SEARCH_LIMITS.maxMetricFilters + 1 },
            () => filter,
          ),
        }),
      ).toEqual([expect.stringContaining('at most')]);
    });

    it('unknown fields inside a filter', () => {
      expect(
        issuesOf({
          ...base,
          metricFilters: [
            {
              metric: 'goals.total',
              operator: 'gte',
              value: 1,
              sql: '1=1',
            },
          ],
        }),
      ).toEqual([expect.stringContaining('unsupported fields: sql')]);
    });

    it('invalid coverage thresholds', () => {
      const cases: [unknown, string][] = [
        [{ metric: 'goals.per90', minMatches: -1 }, 'minMatches'],
        [{ metric: 'goals.per90', minMatches: 1.5 }, 'minMatches'],
        [{ metric: 'goals.per90', minMatches: Number.NaN }, 'minMatches'],
        [
          {
            metric: 'goals.per90',
            minMatches: SEARCH_LIMITS.maxCoverageMatches + 1,
          },
          'minMatches',
        ],
        [{ metric: 'goals.per90', minMinutes: -90 }, 'minMinutes'],
        [{ metric: 'goals.total', minMinutes: 90 }, 'per-90 metrics'],
        [{ metric: 'minutesPlayed', minMatches: 1 }, 'appearance metric'],
        [{ metric: 'goals.per90' }, 'minMatches or minMinutes'],
        [{ metric: 'nope', minMatches: 1 }, 'metric'],
      ];

      for (const [requirement, message] of cases) {
        expect(
          issuesOf({ ...base, coverageRequirements: [requirement] }),
        ).toEqual(expect.arrayContaining([expect.stringContaining(message)]));
      }
    });

    it('an invalid sort direction', () => {
      expect(
        issuesOf({
          ...base,
          sort: { metric: 'goals.total', direction: 'DESC; DROP' },
        }),
      ).toEqual([expect.stringContaining('sort.direction')]);
    });

    it('reports every issue at once', () => {
      expect(issuesOf({ season: '', minMinutes: -1, limit: 99 })).toHaveLength(
        3,
      );
    });
  });
});
