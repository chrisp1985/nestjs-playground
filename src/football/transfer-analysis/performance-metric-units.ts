import {
  CANDIDATE_METRICS,
  type CandidateMetricDefinition,
} from '../recruitment/candidate-metrics.js';
import type {
  AverageMetricKey,
  WeightedAverageMetricKey,
} from '../statistics/player-metrics.js';
import type { PerformanceMetricUnit } from './transfer-analysis.dto.js';

/*
 * The unit of every candidate metric (CANDIDATE_METRICS), derived from its
 * catalogue definition. Shared by the result validation and the suitability
 * scoring, so a statistic's unit is never chosen freely.
 */

const APPEARANCE_UNITS: Readonly<Record<string, PerformanceMetricUnit>> = {
  appearances: 'matches',
  starts: 'matches',
  minutesPlayed: 'minutes',
};

/** Typed against the catalogue: a new metric without a unit fails to compile. */
const AVERAGE_UNITS: Readonly<Record<AverageMetricKey, PerformanceMetricUnit>> =
  { averageRating: 'provider_rating' };

const WEIGHTED_AVERAGE_UNITS: Readonly<
  Record<WeightedAverageMetricKey, PerformanceMetricUnit>
> = { passAccuracy: 'percentage' };

/** The unit of a candidate metric, from its catalogue definition. */
export function performanceMetricUnitOf(
  definition: CandidateMetricDefinition,
): PerformanceMetricUnit {
  const unit = {
    appearance: () => APPEARANCE_UNITS[definition.id],
    total: () => 'total' as const,
    per90: () => 'per_90_minutes' as const,
    average: () => AVERAGE_UNITS[definition.id as AverageMetricKey],
    weighted_average: () =>
      WEIGHTED_AVERAGE_UNITS[definition.id as WeightedAverageMetricKey],
  }[definition.kind]();

  if (!unit) {
    throw new Error(
      `No unit is defined for candidate metric "${definition.id}"`,
    );
  }

  return unit;
}

// Fails at start-up, not when a result is validated, if a unit is missing.
for (const definition of CANDIDATE_METRICS.values()) {
  performanceMetricUnitOf(definition);
}
