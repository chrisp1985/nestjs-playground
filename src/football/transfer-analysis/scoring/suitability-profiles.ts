import { findCandidateMetric } from '../../recruitment/candidate-metrics.js';
import {
  OBSERVED_POSITIONS,
  type ObservedPosition,
} from '../../squad/position-mapping.js';
import type { MetricCoverage } from '../../statistics/player-metrics.js';

/*
 * Position-specific suitability scoring profiles.
 *
 * HEURISTIC, NOT CALIBRATED. The metrics, weights and benchmarks below are
 * initial recruitment assumptions chosen by hand to be plausible for senior
 * football. They have not been fitted to, or validated against, outcomes of
 * any kind. A suitability score measures how closely a player's observed
 * output matches these assumptions; it is not a probability of transfer
 * success, nor a prediction of future performance.
 *
 * Every profile:
 * - uses only metrics of the candidate metric catalogue (CANDIDATE_METRICS),
 *   i.e. values the football services actually aggregate, and only rate or
 *   average metrics (per-90, averages), never totals, so that playing time
 *   does not drive the score (it drives evidence confidence instead);
 * - includes observed positional suitability: the player's observed starting
 *   formation slots, the only position evidence the services provide;
 * - has weights that sum to 1 and is checked when this module loads.
 *
 * Profiles are versioned: a change to any metric, weight, benchmark or rule
 * must change the version, so a stored score can always be traced to the
 * exact rules that produced it.
 */

export const SCORING_PROFILE_VERSION = '0.1.0';

/** Which side of a benchmark range is better. */
export type MetricDirection = 'higher_is_better' | 'lower_is_better';

/**
 * Linear normalisation between two benchmark values, bounded to 0-100:
 * `poor` scores 0, `strong` scores 100, values beyond either end are
 * clamped. For a higher-is-better metric `strong` exceeds `poor`; for a
 * lower-is-better metric it is below it.
 */
export interface LinearBenchmark {
  method: 'linear';
  poor: number;
  strong: number;
}

/** The evidence a metric needs before it can be scored. */
export interface MetricEvidenceRequirement {
  /**
   * Appearances the value is based on: per-90-eligible appearances for a
   * per-90 metric, reporting appearances otherwise.
   */
  minMatches: number;
  /** Minutes the value is measured over, in the metric's minutes basis. */
  minMinutes: number;
}

export interface MetricScoringComponent {
  kind: 'metric';
  /** The candidate metric id; also the breakdown criterion. */
  metric: string;
  weight: number;
  direction: MetricDirection;
  benchmark: LinearBenchmark;
  /** Without this component the candidate cannot be scored at all. */
  required: boolean;
  evidence: MetricEvidenceRequirement;
}

export const POSITIONAL_FIT_CRITERION = 'positional_fit';

/**
 * Observed positional suitability: the share of the player's starts with a
 * known position that were in the role's position, with partial credit for
 * the profile's other positions.
 *
 *   score = 100 * (startsInRole + relatedCredit * startsInRelated)
 *                 / knownPositionStarts
 *
 * Starts whose position is unknown are not counted either way: unknown is
 * not evidence against the role.
 */
export interface PositionalFitComponent {
  kind: 'positional_fit';
  weight: number;
  /** Credit, 0 to 1, for a start in another position of the profile. */
  relatedCredit: number;
  /** Minimum starts with a known position. */
  minKnownStarts: number;
  required: boolean;
}

export type ScoringComponent = MetricScoringComponent | PositionalFitComponent;

export interface ScoringProfile {
  id: string;
  version: string;
  label: string;
  /** Recruitment roles the profile scores. */
  positions: readonly ObservedPosition[];
  components: readonly ScoringComponent[];
  /**
   * Share of the profile's weight that must be scored, required components
   * included. Unscored weight earns no credit; it is never redistributed.
   */
  minScoredWeight: number;
  /** Below this a candidate is not scored at all. */
  minimumEvidence: {
    matches: number;
    /** Standard-feed minutes (minutes_played). */
    minutes: number;
  };
}

export function criterionOf(component: ScoringComponent): string {
  return component.kind === 'metric'
    ? component.metric
    : POSITIONAL_FIT_CRITERION;
}

// --- Profiles ----------------------------------------------------------------

/** Default evidence per scored metric: three appearances, two halves. */
const METRIC_EVIDENCE: MetricEvidenceRequirement = {
  minMatches: 3,
  minMinutes: 180,
};

const CANDIDATE_MINIMUM_EVIDENCE = { matches: 3, minutes: 180 } as const;

const positionalFit = (weight: number): PositionalFitComponent => ({
  kind: 'positional_fit',
  weight,
  relatedCredit: 0.5,
  minKnownStarts: 2,
  required: true,
});

/** A higher-is-better per-90 or average metric. */
const higher = (
  metric: string,
  weight: number,
  poor: number,
  strong: number,
  required = false,
): MetricScoringComponent => ({
  kind: 'metric',
  metric,
  weight,
  direction: 'higher_is_better',
  benchmark: { method: 'linear', poor, strong },
  required,
  evidence: METRIC_EVIDENCE,
});

const profile = (
  id: string,
  label: string,
  positions: readonly ObservedPosition[],
  components: readonly ScoringComponent[],
): ScoringProfile => ({
  id,
  version: SCORING_PROFILE_VERSION,
  label,
  positions,
  components,
  minScoredWeight: 0.7,
  minimumEvidence: CANDIDATE_MINIMUM_EVIDENCE,
});

/*
 * Benchmarks are per 90 minutes unless the metric is a percentage. `poor`
 * is roughly a low output for the role and `strong` a high one; both are
 * heuristic assumptions (see the module comment).
 */
export const SCORING_PROFILES: readonly ScoringProfile[] = [
  profile(
    'centre_back',
    'Centre-back',
    ['centre_back'],
    [
      positionalFit(0.2),
      higher('interceptions.per90', 0.15, 0.3, 1.5, true),
      higher('clearances.per90', 0.15, 1.5, 5, true),
      higher('aerialsWon.per90', 0.15, 0.8, 3),
      higher('tackles.per90', 0.1, 0.5, 2),
      higher('progressivePasses.per90', 0.15, 1, 5),
      higher('passAccuracy', 0.1, 75, 92),
    ],
  ),
  profile(
    'full_back',
    'Full-back / wing-back',
    ['right_back', 'left_back', 'right_wing_back', 'left_wing_back'],
    [
      positionalFit(0.2),
      higher('tackles.per90', 0.15, 0.8, 2.5, true),
      higher('interceptions.per90', 0.1, 0.3, 1.5),
      higher('progressivePasses.per90', 0.15, 1.5, 6, true),
      higher('progressiveCarries.per90', 0.15, 0.5, 3),
      higher('crosses.per90', 0.1, 0.5, 3),
      higher('chancesCreated.per90', 0.15, 0.3, 1.5),
    ],
  ),
  profile(
    'central_midfield',
    'Central midfield',
    ['central_midfield'],
    [
      positionalFit(0.2),
      higher('progressivePasses.per90', 0.2, 2, 8, true),
      higher('passAccuracy', 0.15, 78, 92, true),
      higher('chancesCreated.per90', 0.15, 0.3, 1.8),
      higher('tackles.per90', 0.1, 0.8, 2.5),
      higher('interceptions.per90', 0.1, 0.3, 1.5),
      higher('progressiveCarries.per90', 0.1, 0.5, 2.5),
    ],
  ),
  profile(
    'attacking_midfield',
    'Attacking midfield',
    ['attacking_midfield'],
    [
      positionalFit(0.2),
      higher('chancesCreated.per90', 0.2, 0.6, 3, true),
      higher('expectedAssists.per90', 0.15, 0.05, 0.3, true),
      higher('expectedGoals.per90', 0.1, 0.05, 0.35),
      higher('progressivePasses.per90', 0.1, 1.5, 6),
      higher('progressiveCarries.per90', 0.15, 0.8, 3.5),
      higher('successfulTakeOns.per90', 0.1, 0.3, 2),
    ],
  ),
  profile(
    'winger',
    'Winger',
    ['right_wing', 'left_wing'],
    [
      positionalFit(0.2),
      higher('successfulTakeOns.per90', 0.15, 0.5, 2.5, true),
      higher('progressiveCarries.per90', 0.15, 1, 4.5, true),
      higher('chancesCreated.per90', 0.15, 0.5, 2.5),
      higher('expectedGoals.per90', 0.15, 0.08, 0.45),
      higher('expectedAssists.per90', 0.1, 0.05, 0.3),
      higher('crosses.per90', 0.1, 0.5, 3.5),
    ],
  ),
  profile(
    'striker',
    'Striker',
    ['striker'],
    [
      positionalFit(0.2),
      higher('expectedGoals.per90', 0.25, 0.15, 0.6, true),
      higher('goals.per90', 0.15, 0.1, 0.7, true),
      higher('expectedAssists.per90', 0.1, 0.03, 0.2),
      higher('chancesCreated.per90', 0.1, 0.3, 1.5),
      higher('aerialsWon.per90', 0.1, 0.5, 3),
      higher('duelsWon.per90', 0.1, 2, 8),
    ],
  ),
];

/**
 * Positions without a profile, and why. Never scored with another
 * position's profile.
 */
export const UNSUPPORTED_POSITIONS: Readonly<
  Partial<Record<ObservedPosition, string>>
> = {
  goalkeeper:
    'No goalkeeping metrics (saves, goals prevented, claims, distribution) are aggregated by the football services, so goalkeepers cannot be scored.',
};

// --- Lookup ------------------------------------------------------------------

export type ProfileLookup =
  | { status: 'supported'; profile: ScoringProfile }
  | { status: 'unsupported'; position: ObservedPosition; reason: string };

/** The profile for a recruitment role; never a substitute profile. */
export function scoringProfileFor(
  position: ObservedPosition,
  profiles: readonly ScoringProfile[] = SCORING_PROFILES,
): ProfileLookup {
  const found = profiles.find((item) => item.positions.includes(position));

  return found
    ? { status: 'supported', profile: found }
    : {
        status: 'unsupported',
        position,
        reason:
          UNSUPPORTED_POSITIONS[position] ??
          `No scoring profile covers ${position}.`,
      };
}

export function findScoringProfile(
  id: string,
  version: string,
): ScoringProfile | undefined {
  return SCORING_PROFILES.find(
    (item) => item.id === id && item.version === version,
  );
}

// --- Normalisation -----------------------------------------------------------

/** Component scores and the overall score are rounded to one decimal. */
export function roundScore(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * A metric value normalised to 0-100 against its benchmark (see
 * LinearBenchmark). Only for a reported value: an unreported metric has no
 * score, it is not normalised from zero.
 */
export function normaliseMetric(
  component: MetricScoringComponent,
  value: number,
): number {
  const { poor, strong } = component.benchmark;
  const position = (value - poor) / (strong - poor);

  return roundScore(Math.min(1, Math.max(0, position)) * 100);
}

/**
 * Whether a metric has the evidence to be scored, and its score if so. The
 * single rule, used by the scorer and by the result validation:
 *
 * - not_reported: the value is null. Never scored as zero.
 * - insufficient_coverage: a value exists but rests on fewer appearances or
 *   minutes than the component requires.
 * - scored: the value normalised against the benchmark. A reported zero is a
 *   genuine observation and scores as such (usually 0).
 */
export type MetricEvidenceAssessment =
  | {
      status: 'scored';
      value: number;
      matchesBasedOn: number;
      score: number;
    }
  | {
      status: 'unavailable';
      reason: 'not_reported' | 'insufficient_coverage';
      value: number | null;
      matchesBasedOn: number;
    };

export function assessMetricEvidence(
  component: MetricScoringComponent,
  value: number | null,
  coverage: MetricCoverage,
): MetricEvidenceAssessment {
  const definition = findCandidateMetric(component.metric);

  if (!definition) {
    throw new Error(`Unknown candidate metric "${component.metric}"`);
  }

  // Per-90 rests on its per-90-eligible appearances only.
  const matchesBasedOn =
    definition.kind === 'per90'
      ? coverage.matchesWithMinutes
      : coverage.matchesWithData;

  if (value === null) {
    return {
      status: 'unavailable',
      reason: 'not_reported',
      value,
      matchesBasedOn,
    };
  }

  if (
    matchesBasedOn < component.evidence.minMatches ||
    coverage.minutesWithData < component.evidence.minMinutes
  ) {
    return {
      status: 'unavailable',
      reason: 'insufficient_coverage',
      value,
      matchesBasedOn,
    };
  }

  return {
    status: 'scored',
    value,
    matchesBasedOn,
    score: normaliseMetric(component, value),
  };
}

// --- Profile validation ------------------------------------------------------

export class InvalidScoringProfileError extends Error {
  constructor(readonly issues: readonly string[]) {
    super(`Invalid scoring profile: ${issues.join('; ')}`);
    this.name = 'InvalidScoringProfileError';
  }
}

const WEIGHT_TOLERANCE = 1e-9;

/** Kinds a profile may score: rates and averages, never totals or volume. */
const SCORABLE_METRIC_KINDS = ['per90', 'average', 'weighted_average'];

/**
 * Checks a profile's rules before it is used: weights positive and summing
 * to 1, catalogued scorable metrics, benchmarks agreeing with direction,
 * bounded evidence requirements. Throws with every issue found.
 */
export function validateScoringProfile(profile: ScoringProfile): void {
  const issues: string[] = [];
  const name = `profile "${profile.id}"`;

  if (!profile.id.trim() || !/^\d+\.\d+\.\d+$/.test(profile.version)) {
    issues.push(`${name} needs an id and a MAJOR.MINOR.PATCH version`);
  }

  if (profile.positions.length === 0) {
    issues.push(`${name} must cover at least one position`);
  }

  for (const position of profile.positions) {
    if (!(OBSERVED_POSITIONS as readonly string[]).includes(position)) {
      issues.push(`${name} covers unknown position "${position}"`);
    }
  }

  const criteria = profile.components.map(criterionOf);

  if (new Set(criteria).size !== criteria.length) {
    issues.push(`${name} has duplicate criteria`);
  }

  if (!profile.components.some((item) => item.required)) {
    issues.push(`${name} must have at least one required component`);
  }

  let total = 0;

  for (const component of profile.components) {
    const field = `${name} ${criterionOf(component)}`;

    if (!(component.weight > 0 && component.weight <= 1)) {
      issues.push(`${field} weight must be greater than 0 and at most 1`);
    }

    total += component.weight;

    if (component.kind === 'positional_fit') {
      if (!(component.relatedCredit >= 0 && component.relatedCredit <= 1)) {
        issues.push(`${field} relatedCredit must be from 0 to 1`);
      }

      if (
        !Number.isInteger(component.minKnownStarts) ||
        component.minKnownStarts < 1
      ) {
        issues.push(`${field} minKnownStarts must be a positive integer`);
      }

      continue;
    }

    const definition = findCandidateMetric(component.metric);

    if (!definition || !SCORABLE_METRIC_KINDS.includes(definition.kind)) {
      issues.push(
        `${field} must be a catalogued per-90 or average metric, not a total or appearance count`,
      );
    }

    const { poor, strong } = component.benchmark;

    if (
      component.benchmark.method !== 'linear' ||
      !Number.isFinite(poor) ||
      !Number.isFinite(strong) ||
      (component.direction === 'higher_is_better'
        ? strong <= poor
        : strong >= poor)
    ) {
      issues.push(
        `${field} benchmark must be linear with finite values, strong ${component.direction === 'higher_is_better' ? 'above' : 'below'} poor`,
      );
    }

    if (
      !Number.isInteger(component.evidence.minMatches) ||
      component.evidence.minMatches < 1 ||
      !Number.isInteger(component.evidence.minMinutes) ||
      component.evidence.minMinutes < 1
    ) {
      issues.push(
        `${field} evidence requirement must be at least one match and one minute`,
      );
    }
  }

  if (Math.abs(total - 1) > WEIGHT_TOLERANCE) {
    issues.push(`${name} weights must sum to 1 (they sum to ${total})`);
  }

  if (!(profile.minScoredWeight > 0 && profile.minScoredWeight <= 1)) {
    issues.push(`${name} minScoredWeight must be greater than 0 and at most 1`);
  }

  if (
    !Number.isInteger(profile.minimumEvidence.matches) ||
    profile.minimumEvidence.matches < 1 ||
    !Number.isInteger(profile.minimumEvidence.minutes) ||
    profile.minimumEvidence.minutes < 1
  ) {
    issues.push(
      `${name} minimumEvidence must be at least one match and one minute`,
    );
  }

  if (issues.length > 0) {
    throw new InvalidScoringProfileError(issues);
  }
}

/** Checks a set of profiles, including that no position has two. */
export function validateScoringProfiles(
  profiles: readonly ScoringProfile[],
): void {
  const issues: string[] = [];
  const seen = new Map<ObservedPosition, string>();

  for (const item of profiles) {
    try {
      validateScoringProfile(item);
    } catch (error) {
      issues.push(...(error as InvalidScoringProfileError).issues);
    }

    for (const position of item.positions) {
      const other = seen.get(position);

      if (other) {
        issues.push(
          `${position} is covered by both "${other}" and "${item.id}"`,
        );
      }

      seen.set(position, item.id);
    }
  }

  if (issues.length > 0) {
    throw new InvalidScoringProfileError(issues);
  }
}

// Fails at start-up, not when a candidate is scored, if a profile is invalid.
validateScoringProfiles(SCORING_PROFILES);

for (const position of OBSERVED_POSITIONS) {
  const covered = SCORING_PROFILES.some((item) =>
    item.positions.includes(position),
  );

  if (covered === position in UNSUPPORTED_POSITIONS) {
    throw new Error(
      `${position} must have exactly one of a scoring profile or an unsupported reason`,
    );
  }
}
