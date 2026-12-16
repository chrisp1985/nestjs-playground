import {
  aggregateAlias,
  quote,
} from '../statistics/player-aggregation.query.js';
import {
  ADDITIVE_METRICS,
  AVERAGE_METRICS,
  minutesBasisOf,
  WEIGHTED_AVERAGE_METRICS,
  type MinutesBasis,
} from '../statistics/player-metrics.js';

/*
 * The catalogue of aggregated values a transfer candidate search may filter
 * and sort on. Derived entirely from the shared metric definitions
 * (player-metrics.ts) and the column aliases of the shared aggregate SELECT
 * (player-aggregation.query.ts): there is no second list of metrics.
 *
 * Callers name a metric by its id. The id is only ever used to look up an
 * entry here; the SQL column an entry refers to comes from the catalogue,
 * never from the caller.
 */

/**
 * - appearance: appearance counts and minutes, always reported.
 * - total: the sum over appearances that reported the metric.
 * - per90: the per-90 rate over appearances with positive minutes.
 * - average: the mean over appearances that reported the metric.
 * - weighted_average: a weighted mean, e.g. pass accuracy over attempts.
 */
export type CandidateMetricKind =
  'appearance' | 'total' | 'per90' | 'average' | 'weighted_average';

/** Where a metric's coverage counts are, in the aggregate SELECT. */
export interface CandidateMetricCoverage {
  /**
   * Appearances the value is based on: every reporting appearance for
   * totals and averages, only per-90-eligible appearances for per-90.
   */
  matchesAlias: string;
  /**
   * Minutes the value is measured over; per-90 only (it is the per-90
   * denominator). Other kinds have no minutes coverage.
   */
  minutesAlias: string | null;
  minutesBasis: MinutesBasis;
}

export interface CandidateMetricDefinition {
  id: string;
  kind: CandidateMetricKind;
  description: string;
  /** Column alias of the value in the aggregate SELECT. */
  valueAlias: string;
  /** Null for appearance metrics, which are always reported. */
  coverage: CandidateMetricCoverage | null;
}

function appearanceMetric(
  id: string,
  valueAlias: string,
  description: string,
): CandidateMetricDefinition {
  return { id, kind: 'appearance', description, valueAlias, coverage: null };
}

function buildCatalogue(): ReadonlyMap<string, CandidateMetricDefinition> {
  const definitions: CandidateMetricDefinition[] = [
    appearanceMetric(
      'appearances',
      'appearances',
      'Appearances in scope (minutes in either feed, or a start).',
    ),
    appearanceMetric('starts', 'starts', 'Starts in scope.'),
    appearanceMetric(
      'minutesPlayed',
      aggregateAlias('minutesPlayed', 'total'),
      'Minutes played in scope, from the standard feed; null when none were reported.',
    ),
  ];

  for (const [key, source] of Object.entries(ADDITIVE_METRICS)) {
    const minutesBasis = minutesBasisOf(source);

    definitions.push(
      {
        id: `${key}.total`,
        kind: 'total',
        description: `Total ${key} over the appearances that reported it.`,
        valueAlias: aggregateAlias(key, 'total'),
        coverage: {
          matchesAlias: aggregateAlias(key, 'matches'),
          minutesAlias: null,
          minutesBasis,
        },
      },
      {
        id: `${key}.per90`,
        kind: 'per90',
        description: `${key} per 90 minutes of ${minutesBasis}, over appearances that reported it with positive minutes.`,
        valueAlias: aggregateAlias(key, 'per90'),
        coverage: {
          matchesAlias: aggregateAlias(key, 'eligible'),
          minutesAlias: aggregateAlias(key, 'minutes'),
          minutesBasis,
        },
      },
    );
  }

  for (const [key, source] of Object.entries(AVERAGE_METRICS)) {
    definitions.push({
      id: key,
      kind: 'average',
      description: `Mean ${key} over the appearances that reported it.`,
      valueAlias: aggregateAlias(key, 'value'),
      coverage: {
        matchesAlias: aggregateAlias(key, 'matches'),
        minutesAlias: null,
        minutesBasis: minutesBasisOf(source),
      },
    });
  }

  for (const [key, metric] of Object.entries(WEIGHTED_AVERAGE_METRICS)) {
    definitions.push({
      id: key,
      kind: 'weighted_average',
      description: `${key}, weighted over the appearances that reported both it and its weight.`,
      valueAlias: aggregateAlias(key, 'value'),
      coverage: {
        matchesAlias: aggregateAlias(key, 'matches'),
        minutesAlias: null,
        minutesBasis: minutesBasisOf(metric.value),
      },
    });
  }

  const catalogue = new Map<string, CandidateMetricDefinition>();

  for (const definition of definitions) {
    if (catalogue.has(definition.id)) {
      throw new Error(`Duplicate candidate metric id "${definition.id}"`);
    }

    // Fails at start-up, not at query time, if an alias is not safe SQL.
    quote(definition.valueAlias);

    if (definition.coverage) {
      quote(definition.coverage.matchesAlias);

      if (definition.coverage.minutesAlias) {
        quote(definition.coverage.minutesAlias);
      }
    }

    catalogue.set(definition.id, Object.freeze(definition));
  }

  return catalogue;
}

export const CANDIDATE_METRICS: ReadonlyMap<string, CandidateMetricDefinition> =
  buildCatalogue();

export const CANDIDATE_METRIC_IDS: readonly string[] = [
  ...CANDIDATE_METRICS.keys(),
];

export function findCandidateMetric(
  id: string,
): CandidateMetricDefinition | undefined {
  return CANDIDATE_METRICS.get(id);
}
