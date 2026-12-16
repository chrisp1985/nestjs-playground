import { describe, expect, it } from 'vitest';
import { playerAggregateSelect } from '../statistics/player-aggregation.query.js';
import {
  ADDITIVE_METRICS,
  AVERAGE_METRICS,
  WEIGHTED_AVERAGE_METRICS,
} from '../statistics/player-metrics.js';
import {
  CANDIDATE_METRIC_IDS,
  CANDIDATE_METRICS,
  findCandidateMetric,
} from './candidate-metrics.js';

describe('candidate metric catalogue', () => {
  it('derives every metric from the shared definitions', () => {
    const expected = [
      'appearances',
      'starts',
      'minutesPlayed',
      ...Object.keys(ADDITIVE_METRICS).flatMap((key) => [
        `${key}.total`,
        `${key}.per90`,
      ]),
      ...Object.keys(AVERAGE_METRICS),
      ...Object.keys(WEIGHTED_AVERAGE_METRICS),
    ];

    expect([...CANDIDATE_METRIC_IDS].sort()).toEqual(expected.sort());
  });

  it('refers only to columns the shared aggregate SELECT returns', () => {
    const sql = playerAggregateSelect();

    for (const definition of CANDIDATE_METRICS.values()) {
      expect(sql).toContain(`AS "${definition.valueAlias}"`);

      if (definition.coverage) {
        expect(sql).toContain(`AS "${definition.coverage.matchesAlias}"`);

        if (definition.coverage.minutesAlias) {
          expect(sql).toContain(`AS "${definition.coverage.minutesAlias}"`);
        }
      }
    }
  });

  it('measures per-90 coverage over per-90-eligible appearances', () => {
    expect(findCandidateMetric('progressivePasses.per90')).toMatchObject({
      kind: 'per90',
      valueAlias: 'progressivePasses:per90',
      coverage: {
        matchesAlias: 'progressivePasses:eligible',
        minutesAlias: 'progressivePasses:minutes',
        minutesBasis: 'advanced_minutes_played',
      },
    });
    expect(findCandidateMetric('goals.per90')?.coverage?.minutesBasis).toBe(
      'minutes_played',
    );
  });

  it('measures other coverage over reporting appearances', () => {
    expect(findCandidateMetric('goals.total')?.coverage).toMatchObject({
      matchesAlias: 'goals:matches',
      minutesAlias: null,
    });
    expect(findCandidateMetric('passAccuracy')).toMatchObject({
      kind: 'weighted_average',
      valueAlias: 'passAccuracy:value',
    });
    expect(findCandidateMetric('averageRating')?.kind).toBe('average');
    expect(findCandidateMetric('minutesPlayed')).toMatchObject({
      kind: 'appearance',
      valueAlias: 'minutesPlayed:total',
      coverage: null,
    });
  });

  it('resolves nothing for unknown or inherited names', () => {
    for (const name of ['goals', '__proto__', 'constructor', 'toString', '']) {
      expect(findCandidateMetric(name)).toBeUndefined();
    }
  });
});
