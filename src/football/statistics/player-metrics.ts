import type {
  CARRYING_KEYS,
  PASSING_KEYS,
  PLAYER_CREATION_KEYS,
  PLAYER_DEFENDING_KEYS,
} from '../providers/pitch-api.types.js';

/*
 * The catalogue of player metrics that can be aggregated across matches.
 *
 * This is the single definition of where each metric is stored, how it is
 * aggregated and which minutes it is measured against. The SQL that performs
 * the aggregation is generated from it (player-aggregation.query.ts), so any
 * service that needs aggregated player metrics (player statistics, transfer
 * candidate search) shares exactly the same rules.
 */

/** Numeric columns of football_player_stats taken from standard statistics. */
export type StandardMetricColumn =
  'goals' | 'assists' | 'expected_goals' | 'expected_assists' | 'rating';

/** Fields available in each aggregated group of the advanced_stats JSONB. */
interface AdvancedFieldsByGroup {
  passing: (typeof PASSING_KEYS)[number];
  carrying: (typeof CARRYING_KEYS)[number];
  creation: (typeof PLAYER_CREATION_KEYS)[number];
  defending: (typeof PLAYER_DEFENDING_KEYS)[number];
}

export type AdvancedStatGroup = keyof AdvancedFieldsByGroup;

export interface StandardMetricSource {
  kind: 'standard';
  column: StandardMetricColumn;
}

export type AdvancedMetricSource = {
  [Group in AdvancedStatGroup]: {
    kind: 'advanced';
    group: Group;
    field: AdvancedFieldsByGroup[Group];
  };
}[AdvancedStatGroup];

export type MetricSource = StandardMetricSource | AdvancedMetricSource;

/**
 * The minutes column a metric is measured against.
 *
 * Standard statistics are measured against `minutes_played`. Advanced
 * statistics come from a separate provider feed that reports its own
 * `minutes_played`, stored as `advanced_minutes_played`; it includes stoppage
 * time and differs from the standard figure in either direction. Advanced
 * events are counted over the advanced feed's minutes, so that is their
 * denominator. The two are never substituted for each other: a match without
 * positive minutes in the relevant basis (missing or zero) simply does not
 * contribute to that metric's per-90, neither its value nor its minutes.
 */
export type MinutesBasis = 'minutes_played' | 'advanced_minutes_played';

export function minutesBasisOf(source: MetricSource): MinutesBasis {
  return source.kind === 'standard'
    ? 'minutes_played'
    : 'advanced_minutes_played';
}

const standard = (column: StandardMetricColumn): StandardMetricSource => ({
  kind: 'standard',
  column,
});

const advanced = <Group extends AdvancedStatGroup>(
  group: Group,
  field: AdvancedFieldsByGroup[Group],
) => ({ kind: 'advanced', group, field }) as AdvancedMetricSource;

/** Counts and expected values: summed, and reported per 90 minutes. */
export const ADDITIVE_METRICS = {
  goals: standard('goals'),
  assists: standard('assists'),
  expectedGoals: standard('expected_goals'),
  expectedAssists: standard('expected_assists'),

  /** Pass attempts (the provider's `passes` counts attempts). */
  passes: advanced('passing', 'passes'),
  progressivePasses: advanced('passing', 'progressive_passes'),
  keyPasses: advanced('passing', 'key_passes'),
  throughBalls: advanced('passing', 'through_balls'),
  crosses: advanced('passing', 'crosses'),

  progressiveCarries: advanced('carrying', 'progressive_carries'),
  takeOns: advanced('carrying', 'take_ons'),
  successfulTakeOns: advanced('carrying', 'take_ons_won'),

  chancesCreated: advanced('creation', 'chances_created'),

  tackles: advanced('defending', 'tackles'),
  interceptions: advanced('defending', 'interceptions'),
  clearances: advanced('defending', 'clearances'),
  blocks: advanced('defending', 'blocks'),
  duelsWon: advanced('defending', 'duels_won'),
  aerials: advanced('defending', 'aerials'),
  aerialsWon: advanced('defending', 'aerials_won'),
} as const satisfies Record<string, MetricSource>;

/** Per-match values averaged over the matches that report them. */
export const AVERAGE_METRICS = {
  averageRating: standard('rating'),
} as const satisfies Record<string, MetricSource>;

export interface WeightedAverageMetric {
  value: MetricSource;
  weight: MetricSource;
}

/**
 * Per-match values averaged with a per-match weight. Only matches reporting
 * both the value and the weight contribute.
 */
export const WEIGHTED_AVERAGE_METRICS = {
  /** Percentage (0-100) weighted by pass attempts. */
  passAccuracy: {
    value: advanced('passing', 'pass_accuracy'),
    weight: advanced('passing', 'passes'),
  },
} as const satisfies Record<string, WeightedAverageMetric>;

export type AdditiveMetricKey = keyof typeof ADDITIVE_METRICS;
export type AverageMetricKey = keyof typeof AVERAGE_METRICS;
export type WeightedAverageMetricKey = keyof typeof WEIGHTED_AVERAGE_METRICS;

// --- Aggregated values -------------------------------------------------------

/**
 * How much of the selected appearances a metric is based on, at two levels:
 *
 * - available: appearances that reported the metric (`matchesWithData`).
 *   Totals and averages use all of them.
 * - eligible for per-90: the subset that also reported positive minutes in
 *   `minutesBasis` (`matchesWithMinutes`, totalling `minutesWithData`).
 *   Per-90 uses only these, for both its numerator and its denominator.
 *
 * `matchesWithData - matchesWithMinutes` is the number of appearances whose
 * values count towards the total but not towards per-90.
 */
export interface MetricCoverage {
  /** Appearances in which the metric was reported (zero included). */
  matchesWithData: number;
  /**
   * Of `matchesWithData`, the appearances that also reported positive
   * minutes in `minutesBasis`: the ones eligible for per-90.
   */
  matchesWithMinutes: number;
  /**
   * Minutes, in `minutesBasis`, of the `matchesWithMinutes` appearances:
   * the per-90 denominator.
   */
  minutesWithData: number;
  minutesBasis: MinutesBasis;
}

export interface AdditiveStatistic {
  /**
   * Sum over every appearance that reported the metric
   * (`coverage.matchesWithData`); null when none reported it.
   */
  total: number | null;
  /**
   * Sum over the `coverage.matchesWithMinutes` appearances * 90 /
   * `coverage.minutesWithData`. Usually not total / minutes * 90: values
   * from appearances without positive minutes are in the total but not
   * here. Null when no appearance is eligible.
   */
  per90: number | null;
  coverage: MetricCoverage;
}

export interface AverageStatistic {
  /** Mean over reporting appearances; null when none reported it. */
  value: number | null;
  coverage: MetricCoverage;
}

export interface WeightedAverageStatistic {
  /** Weighted mean; null without data or when the total weight is zero. */
  value: number | null;
  /** Sum of the weights used, e.g. pass attempts. */
  weightTotal: number | null;
  coverage: MetricCoverage;
}

/** A minutes total and the number of appearances that reported minutes. */
export interface MinutesTotal {
  /**
   * Null when appearances exist but none reported minutes; zero when there
   * were no appearances at all.
   */
  total: number | null;
  matchesWithData: number;
}
