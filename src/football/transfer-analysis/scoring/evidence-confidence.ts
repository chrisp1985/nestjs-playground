import type {
  ConfidenceLevel,
  EvidenceConfidence,
} from '../transfer-analysis.dto.js';

/*
 * Evidence confidence: how much observed evidence a suitability score rests
 * on. It is calculated separately from suitability and never from it: a
 * high score can have low confidence and the reverse.
 *
 * Two independent measures, the weaker of which decides the level:
 *
 * - Volume: observed appearances and standard-feed minutes.
 * - Relevant metric coverage: for the metrics the scoring profile uses, the
 *   weighted share of the player's appearances that the scored values are
 *   based on. A metric that could not be scored counts as no coverage. This
 *   stops extensive playing time from concealing missing performance
 *   evidence.
 *
 * PROVISIONAL. The thresholds are heuristics, not calibrated statistics.
 */

export interface VolumeThreshold {
  matches: number;
  minutes: number;
}

export interface EvidenceConfidenceThresholds {
  version: string;
  volume: { high: VolumeThreshold; medium: VolumeThreshold };
  /** Minimum relevant metric coverage, 0 to 1. */
  metricCoverage: { high: number; medium: number };
}

export const EVIDENCE_CONFIDENCE_THRESHOLDS: EvidenceConfidenceThresholds = {
  version: '0.1.0',
  volume: {
    high: { matches: 15, minutes: 900 },
    medium: { matches: 5, minutes: 450 },
  },
  metricCoverage: { high: 0.8, medium: 0.5 },
};

/** One metric the scoring profile uses, and how much evidence it has. */
export interface RelevantMetricCoverage {
  metric: string;
  /** The metric's weight in the profile. */
  weight: number;
  /** Appearances the value is based on (per-90-eligible ones for per-90). */
  matchesBasedOn: number;
  /** Whether the metric met its evidence requirement and was scored. */
  scored: boolean;
}

export interface EvidenceConfidenceInput {
  /** Observed appearances in scope. */
  matches: number;
  /** Standard-feed minutes; null when none were reported. */
  minutes: number | null;
  metrics: readonly RelevantMetricCoverage[];
}

/** The contract's confidence, with the figures that produced it. */
export interface EvidenceConfidenceAssessment extends EvidenceConfidence {
  thresholdsVersion: string;
  matches: number;
  minutes: number | null;
  volumeLevel: ConfidenceLevel;
  /** 0 to 1, rounded to three decimals. */
  metricCoverage: number;
  coverageLevel: ConfidenceLevel;
}

const ORDER: readonly ConfidenceLevel[] = ['low', 'medium', 'high'];

export class InvalidConfidenceThresholdsError extends Error {
  constructor(readonly issues: readonly string[]) {
    super(`Invalid evidence confidence thresholds: ${issues.join('; ')}`);
    this.name = 'InvalidConfidenceThresholdsError';
  }
}

export function validateConfidenceThresholds(
  thresholds: EvidenceConfidenceThresholds,
): void {
  const issues: string[] = [];
  const { high, medium } = thresholds.volume;
  const coverage = thresholds.metricCoverage;
  const nonNegativeInteger = (value: number) =>
    Number.isInteger(value) && value >= 0;

  if (
    ![high.matches, high.minutes, medium.matches, medium.minutes].every(
      nonNegativeInteger,
    )
  ) {
    issues.push('volume thresholds must be non-negative integers');
  }

  if (high.matches < medium.matches || high.minutes < medium.minutes) {
    issues.push('high volume thresholds must not be below medium');
  }

  if (!(
    coverage.medium >= 0 &&
    coverage.high <= 1 &&
    coverage.high >= coverage.medium
  )) {
    issues.push(
      'metric coverage thresholds must satisfy 0 <= medium <= high <= 1',
    );
  }

  if (issues.length > 0) {
    throw new InvalidConfidenceThresholdsError(issues);
  }
}

validateConfidenceThresholds(EVIDENCE_CONFIDENCE_THRESHOLDS);

/**
 * Weighted share of appearances the relevant metrics are based on. Each
 * scored metric contributes its weight times the share of the player's
 * appearances it covers (at most 1); an unscored metric contributes 0.
 */
export function relevantMetricCoverage(input: EvidenceConfidenceInput): number {
  const totalWeight = input.metrics.reduce((sum, item) => sum + item.weight, 0);

  if (totalWeight === 0 || input.matches === 0) {
    return 0;
  }

  const covered = input.metrics.reduce(
    (sum, item) =>
      item.scored
        ? sum + item.weight * Math.min(1, item.matchesBasedOn / input.matches)
        : sum,
    0,
  );

  return Math.round((covered / totalWeight) * 1000) / 1000;
}

export function calculateEvidenceConfidence(
  input: EvidenceConfidenceInput,
  thresholds: EvidenceConfidenceThresholds = EVIDENCE_CONFIDENCE_THRESHOLDS,
): EvidenceConfidenceAssessment {
  validateConfidenceThresholds(thresholds);

  const { high, medium } = thresholds.volume;
  // Unreported minutes cannot meet a minutes threshold; they are not zero,
  // they are simply not evidence.
  const meets = (threshold: VolumeThreshold) =>
    input.matches >= threshold.matches &&
    input.minutes !== null &&
    input.minutes >= threshold.minutes;
  const volumeLevel: ConfidenceLevel = meets(high)
    ? 'high'
    : meets(medium)
      ? 'medium'
      : 'low';

  const coverage = relevantMetricCoverage(input);
  const coverageLevel: ConfidenceLevel =
    coverage >= thresholds.metricCoverage.high
      ? 'high'
      : coverage >= thresholds.metricCoverage.medium
        ? 'medium'
        : 'low';

  const level =
    ORDER[Math.min(ORDER.indexOf(volumeLevel), ORDER.indexOf(coverageLevel))];

  const percent = (value: number) => `${Math.round(value * 1000) / 10}%`;
  const rationale = [
    `Volume: ${input.matches} observed appearances and ${
      input.minutes === null ? 'no reported' : input.minutes
    } minutes, ${volumeLevel} (high needs ${high.matches} and ${high.minutes}, medium ${medium.matches} and ${medium.minutes}).`,
    `Relevant metric coverage: ${percent(coverage)}, ${coverageLevel} (high needs ${percent(thresholds.metricCoverage.high)}, medium ${percent(thresholds.metricCoverage.medium)}).`,
  ];

  const unscored = input.metrics
    .filter((item) => !item.scored)
    .map((item) => item.metric);

  if (unscored.length > 0) {
    rationale.push(
      `Metrics without sufficient evidence: ${unscored.join(', ')}.`,
    );
  }

  if (volumeLevel !== coverageLevel) {
    rationale.push(
      `Limited to ${level} by ${level === volumeLevel ? 'playing time' : 'metric coverage'}.`,
    );
  }

  rationale.push(
    `Thresholds are provisional heuristics (version ${thresholds.version}).`,
  );

  return {
    level,
    rationale,
    thresholdsVersion: thresholds.version,
    matches: input.matches,
    minutes: input.minutes,
    volumeLevel,
    metricCoverage: coverage,
    coverageLevel,
  };
}
