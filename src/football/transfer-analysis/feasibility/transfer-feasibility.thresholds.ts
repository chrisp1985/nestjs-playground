/** Injection token of the thresholds; override it to configure them. */
export const TRANSFER_FEASIBILITY_THRESHOLDS = Symbol(
  'TRANSFER_FEASIBILITY_THRESHOLDS',
);

export interface TransferFeasibilityThresholds {
  /** Oldest fee estimate still compared with the maximum fee. */
  feeEstimateMaxAgeDays: number;
  /** Oldest availability report still relied on. */
  availabilityMaxAgeDays: number;
  /** Oldest club reputation score still compared. */
  reputationMaxAgeDays: number;
  /** How long after completion a transfer counts as recent. */
  recentTransferWindowDays: number;
  /** Points per game gap from which a sporting step down is material. */
  materialPointsPerGameDifference: number;
}

/*
 * Heuristics: judgements about when evidence stops being informative, not
 * calibrated against transfer outcomes. Every assessment reports the values
 * it used.
 *
 * - feeEstimateMaxAgeDays: about one transfer window to the next.
 * - availabilityMaxAgeDays: a club's stance changes faster than a price.
 * - reputationMaxAgeDays, recentTransferWindowDays: about one season.
 * - materialPointsPerGameDifference: 0.3 is about 11 points over a 38-match
 *   season. Smaller gaps are still reported, as minor.
 *
 * Two kinds of record have no threshold. A rivalry does not expire, and a
 * completed transfer stays a fact; only its recency is judged. What counts as
 * a material reputation difference is declared by each methodology.
 */
export const DEFAULT_TRANSFER_FEASIBILITY_THRESHOLDS: TransferFeasibilityThresholds =
  {
    feeEstimateMaxAgeDays: 180,
    availabilityMaxAgeDays: 90,
    reputationMaxAgeDays: 365,
    recentTransferWindowDays: 365,
    materialPointsPerGameDifference: 0.3,
  };

export const THRESHOLD_FIELDS = Object.keys(
  DEFAULT_TRANSFER_FEASIBILITY_THRESHOLDS,
) as (keyof TransferFeasibilityThresholds)[];

const MAX_DAYS = 36_500;
const MAX_POINTS_PER_GAME = 3;

/** The problems with the thresholds; empty when they are usable. */
export function thresholdIssues(
  thresholds: Readonly<Record<keyof TransferFeasibilityThresholds, unknown>>,
): string[] {
  return THRESHOLD_FIELDS.flatMap((name) => {
    const value = thresholds[name];
    const days = name !== 'materialPointsPerGameDifference';
    const max = days ? MAX_DAYS : MAX_POINTS_PER_GAME;
    const valid =
      typeof value === 'number' &&
      Number.isFinite(value) &&
      value > 0 &&
      value <= max &&
      (!days || Number.isInteger(value));

    return valid
      ? []
      : [
          `${name} must be a positive ${days ? 'whole number of days' : 'number'}, at most ${max}`,
        ];
  });
}
