import type {
  CARRYING_KEYS,
  CREATION_KEYS,
  PASSING_KEYS,
  TEAM_DEFENDING_KEYS,
  TEMPO_KEYS,
  TERRITORY_KEYS,
} from '../providers/pitch-api.types.js';

/*
 * The catalogue of team tactical metrics read from football_team_stats
 * advanced_stats, and how each is aggregated across matches.
 *
 * The aggregation method of every metric was chosen from the provider's
 * semantics, checked against ingested 2026/2027 Premier League matches:
 *
 * - Counts (passes, tackles, attacks, entries, ...) and expected values (xag)
 *   are additive: summed, and averaged per match over the matches that
 *   report them.
 * - pass_accuracy is completed / attempted passes as a percentage, and
 *   `passes` counts attempts: the team figure equals the pass-weighted mean of
 *   its players' figures. Weighting each match by its attempts therefore
 *   gives the pooled accuracy over all attempts (up to the provider's
 *   one-decimal rounding of each match).
 * - ppda is opponent_passes / defensive_actions (both reported alongside it).
 *   The season figure is pooled from those totals, which is the exact ratio,
 *   rather than an average of match ratios.
 * - possession_pct, field_tilt, avg_action_x, avg_defensive_action_x,
 *   ball_recovery_time, direct_speed, passes_per_sequence and sequence_time
 *   are per-match shares, positions, durations or rates whose numerator and
 *   denominator (touches, sequences, recoveries, ...) are not reported.
 *   They are returned as the plain mean of the reported match values and
 *   labelled as such: it is not a season-level ratio.
 *
 * The SQL is generated from this catalogue (team-tactical.query.ts).
 */

/** Fields available in each team group of the advanced_stats JSONB. */
interface TeamFieldsByGroup {
  passing: (typeof PASSING_KEYS)[number];
  carrying: (typeof CARRYING_KEYS)[number];
  creation: (typeof CREATION_KEYS)[number];
  defending: (typeof TEAM_DEFENDING_KEYS)[number];
  territory: (typeof TERRITORY_KEYS)[number];
  tempo: (typeof TEMPO_KEYS)[number];
}

export type TeamStatGroup = keyof TeamFieldsByGroup;

/** A numeric field of football_team_stats.advanced_stats. */
export type TeamStatSource = {
  [Group in TeamStatGroup]: { group: Group; field: TeamFieldsByGroup[Group] };
}[TeamStatGroup];

export type TeamMetricMethod =
  'sum' | 'weighted_mean' | 'pooled_ratio' | 'mean_of_match_values';

export interface SumMetric {
  method: 'sum';
  source: TeamStatSource;
}

export interface WeightedMeanMetric {
  method: 'weighted_mean';
  source: TeamStatSource;
  weight: TeamStatSource;
}

export interface PooledRatioMetric {
  method: 'pooled_ratio';
  /** The provider's own per-match ratio. */
  source: TeamStatSource;
  numerator: TeamStatSource;
  denominator: TeamStatSource;
}

export interface MeanOfMatchValuesMetric {
  method: 'mean_of_match_values';
  source: TeamStatSource;
}

export type TeamMetricDefinition =
  SumMetric | WeightedMeanMetric | PooledRatioMetric | MeanOfMatchValuesMetric;

const field = <Group extends TeamStatGroup>(
  group: Group,
  name: TeamFieldsByGroup[Group],
) => ({ group, field: name }) as TeamStatSource;

const sum = <Group extends TeamStatGroup>(
  group: Group,
  name: TeamFieldsByGroup[Group],
): SumMetric => ({ method: 'sum', source: field(group, name) });

const meanOfMatchValues = <Group extends TeamStatGroup>(
  group: Group,
  name: TeamFieldsByGroup[Group],
): MeanOfMatchValuesMetric => ({
  method: 'mean_of_match_values',
  source: field(group, name),
});

export const TEAM_TACTICAL_METRICS = {
  passing: {
    /** Pass attempts. */
    passes: sum('passing', 'passes'),
    /** Completed / attempted passes, %, weighted by attempts. */
    passAccuracy: {
      method: 'weighted_mean',
      source: field('passing', 'pass_accuracy'),
      weight: field('passing', 'passes'),
    } satisfies WeightedMeanMetric,
    progressivePasses: sum('passing', 'progressive_passes'),
    keyPasses: sum('passing', 'key_passes'),
    crosses: sum('passing', 'crosses'),
    throughBalls: sum('passing', 'through_balls'),
    passesIntoBox: sum('passing', 'passes_into_box'),
  },
  carrying: {
    carries: sum('carrying', 'carries'),
    progressiveCarries: sum('carrying', 'progressive_carries'),
    carriesIntoBox: sum('carrying', 'carries_into_box'),
    carriesIntoFinalThird: sum('carrying', 'carries_into_final_third'),
    takeOns: sum('carrying', 'take_ons'),
    takeOnsWon: sum('carrying', 'take_ons_won'),
  },
  creation: {
    chancesCreated: sum('creation', 'chances_created'),
    /** Shot-creating actions. */
    sca: sum('creation', 'sca'),
    /** Goal-creating actions. */
    gca: sum('creation', 'gca'),
    /** Expected assisted goals. */
    xag: sum('creation', 'xag'),
  },
  defending: {
    /** Opponent passes per defensive action, pooled across matches. */
    ppda: {
      method: 'pooled_ratio',
      source: field('defending', 'ppda'),
      numerator: field('defending', 'opponent_passes'),
      denominator: field('defending', 'defensive_actions'),
    } satisfies PooledRatioMetric,
    tackles: sum('defending', 'tackles'),
    interceptions: sum('defending', 'interceptions'),
    clearances: sum('defending', 'clearances'),
    /** The defensive actions PPDA is measured against. */
    defensiveActions: sum('defending', 'defensive_actions'),
    avgDefensiveActionX: meanOfMatchValues(
      'defending',
      'avg_defensive_action_x',
    ),
    /** Seconds. */
    ballRecoveryTime: meanOfMatchValues('defending', 'ball_recovery_time'),
    counterpressRegains5s: sum('defending', 'counterpress_regains_5s'),
    highTurnovers: sum('defending', 'high_turnovers'),
  },
  tempo: {
    buildupAttacks: sum('tempo', 'buildup_attacks'),
    directAttacks: sum('tempo', 'direct_attacks'),
    directSpeed: meanOfMatchValues('tempo', 'direct_speed'),
    passesPerSequence: meanOfMatchValues('tempo', 'passes_per_sequence'),
    /** Seconds. */
    sequenceTime: meanOfMatchValues('tempo', 'sequence_time'),
  },
  territory: {
    possessionPct: meanOfMatchValues('territory', 'possession_pct'),
    fieldTilt: meanOfMatchValues('territory', 'field_tilt'),
    avgActionX: meanOfMatchValues('territory', 'avg_action_x'),
    boxEntries: sum('territory', 'box_entries'),
    finalThirdEntries: sum('territory', 'final_third_entries'),
  },
} as const satisfies Record<string, Record<string, TeamMetricDefinition>>;

export type TacticalCategory = keyof typeof TEAM_TACTICAL_METRICS;

/** Every team metric id, as `category.metric`, e.g. `passing.passAccuracy`. */
export const TEAM_TACTICAL_METRIC_IDS: readonly string[] = Object.entries(
  TEAM_TACTICAL_METRICS,
).flatMap(([category, metrics]) =>
  Object.keys(metrics).map((key) => `${category}.${key}`),
);

export const AGGREGATION_METHOD_DESCRIPTIONS: Readonly<
  Record<TeamMetricMethod, string>
> = {
  sum: 'Total over the matches that report the metric; perMatch divides that total by those matches only.',
  weighted_mean:
    'Mean of the per-match values weighted by the per-match weight (pass attempts for pass accuracy): the pooled season figure.',
  pooled_ratio:
    'Ratio of the summed numerator to the summed denominator over matches reporting both: the exact season-level ratio. The plain mean of the provider’s per-match values is given alongside.',
  mean_of_match_values:
    'Unweighted mean of the per-match values the provider reported. The underlying numerator and denominator are not available, so this is not a season-level ratio.',
};

// --- Aggregated values -------------------------------------------------------

/**
 * How much of the club's matches a metric is based on. The three counts add
 * up to the club's ingested matches in scope.
 */
export interface TeamMetricCoverage {
  /** Matches reporting every input of the metric (zero included). */
  matchesWithData: number;
  /** Matches with advanced statistics that did not report the metric. */
  matchesMissingMetric: number;
  /** Matches without any advanced statistics for the club. */
  matchesWithoutAdvancedStatistics: number;
}

/** `group.field` of a source in advanced_stats, e.g. `passing.passes`. */
export type TeamStatPath = string;

export interface SumStatistic {
  method: 'sum';
  source: TeamStatPath;
  /** Null when no match reported the metric; zero when they reported zero. */
  total: number | null;
  /** total / coverage.matchesWithData. */
  perMatch: number | null;
  coverage: TeamMetricCoverage;
}

export interface WeightedMeanStatistic {
  method: 'weighted_mean';
  source: TeamStatPath;
  weightSource: TeamStatPath;
  /** Null without data or when the total weight is zero. */
  value: number | null;
  weightTotal: number | null;
  coverage: TeamMetricCoverage;
}

export interface MeanOfMatchValuesStatistic {
  method: 'mean_of_match_values';
  source: TeamStatPath;
  value: number | null;
  coverage: TeamMetricCoverage;
}

export interface PooledRatioStatistic {
  method: 'pooled_ratio';
  source: TeamStatPath;
  numeratorSource: TeamStatPath;
  denominatorSource: TeamStatPath;
  /** numeratorTotal / denominatorTotal; null without data or a zero total. */
  value: number | null;
  numeratorTotal: number | null;
  denominatorTotal: number | null;
  /** Matches reporting both the numerator and the denominator. */
  coverage: TeamMetricCoverage;
  /** The plain mean of the provider's per-match ratio, for reference. */
  meanOfMatchValues: Omit<MeanOfMatchValuesStatistic, 'source'>;
}

export type TeamMetricStatistic<Definition> = Definition extends SumMetric
  ? SumStatistic
  : Definition extends WeightedMeanMetric
    ? WeightedMeanStatistic
    : Definition extends PooledRatioMetric
      ? PooledRatioStatistic
      : MeanOfMatchValuesStatistic;

/** Every catalogued metric, aggregated, by category. */
export type TeamTacticalMetrics = {
  [Category in TacticalCategory]: {
    [
      Key in keyof (typeof TEAM_TACTICAL_METRICS)[Category]
    ]: TeamMetricStatistic<(typeof TEAM_TACTICAL_METRICS)[Category][Key]>;
  };
};

export function sourcePath(source: TeamStatSource): TeamStatPath {
  return `${source.group}.${source.field}`;
}
