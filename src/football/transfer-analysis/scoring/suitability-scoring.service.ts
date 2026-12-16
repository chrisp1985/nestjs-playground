import { Injectable } from '@nestjs/common';
import {
  findCandidateMetric,
  type CandidateMetricDefinition,
} from '../../recruitment/candidate-metrics.js';
import {
  OBSERVED_POSITIONS,
  type ObservedPosition,
} from '../../squad/position-mapping.js';
import type { PlayerPositionFrequency } from '../../squad/squad-analysis.dto.js';
import type { MetricCoverage } from '../../statistics/player-metrics.js';
import type {
  AdditiveStatistic,
  AverageStatistic,
  PlayerAdvancedStatistics,
  PlayerAppearanceSummary,
  PlayerCoreStatistics,
  WeightedAverageStatistic,
} from '../../statistics/player-statistics.dto.js';
import { performanceMetricUnitOf } from '../performance-metric-units.js';
import type {
  PerformanceStatistic,
  SuitabilityAssessment,
  SuitabilityComponentStatus,
} from '../transfer-analysis.dto.js';
import {
  calculateEvidenceConfidence,
  EVIDENCE_CONFIDENCE_THRESHOLDS,
  type EvidenceConfidenceAssessment,
  type EvidenceConfidenceThresholds,
} from './evidence-confidence.js';
import {
  assessMetricEvidence,
  criterionOf,
  roundScore,
  SCORING_PROFILES,
  scoringProfileFor,
  validateScoringProfiles,
  type MetricScoringComponent,
  type PositionalFitComponent,
  type ScoringComponent,
  type ScoringProfile,
} from './suitability-profiles.js';

/*
 * Deterministic suitability scoring of one candidate for one recruitment
 * role. A pure calculation over the football services' own aggregates:
 * the same input and profile always give the same result, and nothing in
 * the input is a score, a weight or a percentage proposed by an LLM.
 *
 * The overall score is the sum of weight * component score over the scored
 * components. A component without the evidence its profile requires is
 * `unavailable`: it has no score and contributes nothing, and its weight is
 * not handed to the other components, so missing evidence can only lower a
 * score, never raise it. A candidate is not scored at all (outcome
 * `insufficient_evidence`) below the profile's minimum evidence, when a
 * required component is unavailable, or when too little of the profile's
 * weight could be scored.
 */

/**
 * What the scorer needs about a candidate. A TransferCandidate or an
 * ObservedSquadPlayer, with the role to score them for, satisfies it.
 */
export interface CandidateScoringInput {
  role: ObservedPosition;
  appearances: PlayerAppearanceSummary;
  core: PlayerCoreStatistics;
  advanced: PlayerAdvancedStatistics;
  positions: {
    primary: PlayerPositionFrequency | null;
    secondary: readonly PlayerPositionFrequency[];
  };
}

export type ComponentUnavailableReason =
  | 'not_reported'
  | 'insufficient_coverage'
  | 'no_position_evidence'
  | 'insufficient_position_evidence';

export interface ComponentEvaluation {
  criterion: string;
  kind: ScoringComponent['kind'];
  weight: number;
  required: boolean;
  status: SuitabilityComponentStatus;
  /** 0 to 100 when scored. */
  score: number | null;
  /**
   * What was scored: the metric value, or for positional fit the credited
   * share of known-position starts (0 to 1). Null when nothing was observed.
   */
  observed: number | null;
  /** Appearances (or known-position starts) the component is based on. */
  basedOn: number;
  unavailableReason: ComponentUnavailableReason | null;
}

export interface ProfileReference {
  id: string;
  version: string;
}

interface EvaluatedCandidate {
  role: ObservedPosition;
  profile: ProfileReference;
  /** Share of the profile's weight that was scored, 0 to 1. */
  scoredWeight: number;
  components: ComponentEvaluation[];
  /** The profile's metrics, plus appearances and minutes, as reported. */
  statistics: PerformanceStatistic[];
  evidenceConfidence: EvidenceConfidenceAssessment;
}

export interface ScoredCandidate extends EvaluatedCandidate {
  status: 'scored';
  suitability: SuitabilityAssessment;
}

export interface InsufficientEvidenceCandidate extends EvaluatedCandidate {
  status: 'insufficient_evidence';
  /** At least one reason the candidate could not be scored. */
  reasons: string[];
}

export interface UnsupportedPositionCandidate {
  status: 'unsupported_position';
  role: ObservedPosition;
  reason: string;
}

export type CandidateSuitability =
  | ScoredCandidate
  | InsufficientEvidenceCandidate
  | UnsupportedPositionCandidate;

export interface SuitabilityScoringOptions {
  /** Defaults to SCORING_PROFILES; validated before use. */
  profiles?: readonly ScoringProfile[];
  thresholds?: EvidenceConfidenceThresholds;
}

const WEIGHT_TOLERANCE = 1e-9;

export function scoreCandidateSuitability(
  input: CandidateScoringInput,
  options: SuitabilityScoringOptions = {},
): CandidateSuitability {
  const profiles = options.profiles ?? SCORING_PROFILES;

  if (profiles !== SCORING_PROFILES) {
    validateScoringProfiles(profiles);
  }

  if (!(OBSERVED_POSITIONS as readonly string[]).includes(input.role)) {
    throw new Error(`Unsupported recruitment role "${String(input.role)}"`);
  }

  const lookup = scoringProfileFor(input.role, profiles);

  if (lookup.status === 'unsupported') {
    return {
      status: 'unsupported_position',
      role: input.role,
      reason: lookup.reason,
    };
  }

  const { profile } = lookup;
  const evaluations = profile.components.map((component) =>
    component.kind === 'metric'
      ? evaluateMetric(component, input)
      : evaluatePositionalFit(component, input, profile),
  );
  const components = evaluations.map((item) => item.evaluation);
  const scoredWeight = roundWeight(
    components
      .filter((item) => item.status === 'scored')
      .reduce((sum, item) => sum + item.weight, 0),
  );

  const evidenceConfidence = calculateEvidenceConfidence(
    {
      matches: input.appearances.matches,
      minutes: input.appearances.minutesPlayed.total,
      metrics: components
        .filter((item) => item.kind === 'metric')
        .map((item) => ({
          metric: item.criterion,
          weight: item.weight,
          matchesBasedOn: item.basedOn,
          scored: item.status === 'scored',
        })),
    },
    options.thresholds ?? EVIDENCE_CONFIDENCE_THRESHOLDS,
  );

  const evaluated: EvaluatedCandidate = {
    role: input.role,
    profile: { id: profile.id, version: profile.version },
    scoredWeight,
    components,
    statistics: [
      ...evaluations.flatMap((item) =>
        item.statistic ? [item.statistic] : [],
      ),
      ...appearanceStatistics(input.appearances),
    ],
    evidenceConfidence,
  };

  const reasons = insufficiencyReasons(
    profile,
    input,
    components,
    scoredWeight,
  );

  if (reasons.length > 0) {
    return { status: 'insufficient_evidence', ...evaluated, reasons };
  }

  return {
    status: 'scored',
    ...evaluated,
    suitability: {
      profileId: profile.id,
      profileVersion: profile.version,
      score: roundScore(
        components.reduce(
          (sum, item) =>
            item.score === null ? sum : sum + item.weight * item.score,
          0,
        ),
      ),
      breakdown: components.map((item) => ({
        criterion: item.criterion,
        status: item.status,
        score: item.score,
        weight: item.weight,
        metrics: item.kind === 'metric' ? [item.criterion] : [],
      })),
    },
  };
}

/** Injectable wrapper, for the transfer analysis orchestration. */
@Injectable()
export class SuitabilityScoringService {
  score(
    input: CandidateScoringInput,
    options?: SuitabilityScoringOptions,
  ): CandidateSuitability {
    return scoreCandidateSuitability(input, options);
  }
}

// --- Components --------------------------------------------------------------

interface Evaluation {
  evaluation: ComponentEvaluation;
  statistic: PerformanceStatistic | null;
}

function evaluateMetric(
  component: MetricScoringComponent,
  input: CandidateScoringInput,
): Evaluation {
  const definition = findCandidateMetric(component.metric)!;
  const { value, coverage } = readMetric(definition, input);
  const assessment = assessMetricEvidence(component, value, coverage);

  return {
    evaluation: {
      criterion: component.metric,
      kind: 'metric',
      weight: component.weight,
      required: component.required,
      status: assessment.status,
      score: assessment.status === 'scored' ? assessment.score : null,
      observed: value,
      basedOn: assessment.matchesBasedOn,
      unavailableReason:
        assessment.status === 'scored' ? null : assessment.reason,
    },
    statistic: {
      metric: definition.id,
      unit: performanceMetricUnitOf(definition),
      value,
      coverage,
    },
  };
}

/** The value and coverage of a catalogued per-90 or average metric. */
function readMetric(
  definition: CandidateMetricDefinition,
  input: CandidateScoringInput,
): { value: number | null; coverage: MetricCoverage } {
  const sections: Readonly<
    Record<
      string,
      AdditiveStatistic | AverageStatistic | WeightedAverageStatistic
    >
  > = { ...input.core, ...input.advanced };

  if (definition.kind === 'per90') {
    const key = definition.id.slice(0, -'.per90'.length);
    const statistic = Object.hasOwn(sections, key)
      ? (sections[key] as AdditiveStatistic)
      : undefined;

    if (statistic) {
      return { value: statistic.per90, coverage: statistic.coverage };
    }
  } else if (
    (definition.kind === 'average' || definition.kind === 'weighted_average') &&
    Object.hasOwn(sections, definition.id)
  ) {
    const statistic = sections[definition.id] as
      AverageStatistic | WeightedAverageStatistic;

    return { value: statistic.value, coverage: statistic.coverage };
  }

  throw new Error(`Metric "${definition.id}" is not in the player statistics`);
}

function evaluatePositionalFit(
  component: PositionalFitComponent,
  input: CandidateScoringInput,
  profile: ScoringProfile,
): Evaluation {
  const known = [
    ...(input.positions.primary ? [input.positions.primary] : []),
    ...input.positions.secondary,
  ].filter((item) => item.position !== 'unknown');
  const knownStarts = known.reduce((sum, item) => sum + item.starts, 0);
  const startsIn = (accept: (position: string) => boolean) =>
    known
      .filter((item) => accept(item.position))
      .reduce((sum, item) => sum + item.starts, 0);

  const base = {
    criterion: criterionOf(component),
    kind: 'positional_fit' as const,
    weight: component.weight,
    required: component.required,
    basedOn: knownStarts,
  };

  if (knownStarts < component.minKnownStarts) {
    return {
      evaluation: {
        ...base,
        status: 'unavailable',
        score: null,
        observed: null,
        unavailableReason:
          knownStarts === 0
            ? 'no_position_evidence'
            : 'insufficient_position_evidence',
      },
      statistic: null,
    };
  }

  const inRole = startsIn((position) => position === input.role);
  const related = startsIn(
    (position) =>
      position !== input.role &&
      (profile.positions as readonly string[]).includes(position),
  );
  const share = (inRole + component.relatedCredit * related) / knownStarts;

  return {
    evaluation: {
      ...base,
      status: 'scored',
      score: roundScore(share * 100),
      observed: Math.round(share * 1000) / 1000,
      unavailableReason: null,
    },
    statistic: null,
  };
}

function appearanceStatistics(
  appearances: PlayerAppearanceSummary,
): PerformanceStatistic[] {
  return [
    {
      metric: 'appearances',
      unit: 'matches',
      value: appearances.matches,
      coverage: null,
    },
    {
      metric: 'minutesPlayed',
      unit: 'minutes',
      value: appearances.minutesPlayed.total,
      coverage: null,
    },
  ];
}

// --- Minimum evidence --------------------------------------------------------

function insufficiencyReasons(
  profile: ScoringProfile,
  input: CandidateScoringInput,
  components: readonly ComponentEvaluation[],
  scoredWeight: number,
): string[] {
  const reasons: string[] = [];
  const { matches, minutes } = profile.minimumEvidence;
  const observedMinutes = input.appearances.minutesPlayed.total;

  if (input.appearances.matches < matches) {
    reasons.push(
      `${input.appearances.matches} observed appearances; at least ${matches} are required.`,
    );
  }

  if (observedMinutes === null) {
    reasons.push('No minutes were reported for the observed appearances.');
  } else if (observedMinutes < minutes) {
    reasons.push(
      `${observedMinutes} observed minutes; at least ${minutes} are required.`,
    );
  }

  for (const item of components) {
    if (item.required && item.status === 'unavailable') {
      reasons.push(
        `Required component ${item.criterion} is unavailable (${item.unavailableReason}).`,
      );
    }
  }

  if (scoredWeight + WEIGHT_TOLERANCE < profile.minScoredWeight) {
    reasons.push(
      `Only ${Math.round(scoredWeight * 100)}% of the profile weight could be scored; at least ${Math.round(profile.minScoredWeight * 100)}% is required.`,
    );
  }

  return reasons;
}

function roundWeight(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}
