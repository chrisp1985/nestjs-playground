import { findCandidateMetric } from '../recruitment/candidate-metrics.js';
import type {
  AdditiveStatistic,
  AverageStatistic,
  PlayerStatistics,
  WeightedAverageStatistic,
} from '../statistics/player-statistics.dto.js';
import { performanceMetricUnitOf } from './performance-metric-units.js';
import type { PerformanceStatistic } from './transfer-analysis.dto.js';

export type PlayerStatisticsSections = Pick<
  PlayerStatistics,
  'appearances' | 'core' | 'advanced'
>;

/**
 * Any catalogued metric of a player as a PerformanceStatistic, with the value
 * and coverage exactly as the football service reported them.
 */
export function readPerformanceStatistic(
  metric: string,
  { appearances, core, advanced }: PlayerStatisticsSections,
): PerformanceStatistic {
  const definition = findCandidateMetric(metric);

  if (!definition) {
    throw new Error(`Unknown candidate metric "${metric}"`);
  }

  const unit = performanceMetricUnitOf(definition);

  if (definition.kind === 'appearance') {
    const values: Readonly<Record<string, number | null>> = {
      appearances: appearances.matches,
      starts: appearances.starts,
      minutesPlayed: appearances.minutesPlayed.total,
    };

    return { metric, unit, value: values[metric], coverage: null };
  }

  // Catalogue ids are "<key>.total", "<key>.per90" or "<key>".
  const [key] = metric.split('.');
  const statistic = (
    { ...core, ...advanced } as Record<
      string,
      AdditiveStatistic | AverageStatistic | WeightedAverageStatistic
    >
  )[key];
  const value =
    definition.kind === 'total' || definition.kind === 'per90'
      ? (statistic as AdditiveStatistic)[definition.kind]
      : (statistic as AverageStatistic | WeightedAverageStatistic).value;

  return { metric, unit, value, coverage: { ...statistic.coverage } };
}
