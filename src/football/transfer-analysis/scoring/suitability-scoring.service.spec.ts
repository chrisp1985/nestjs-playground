import { describe, expect, it } from 'vitest';
import type { ObservedPosition } from '../../squad/position-mapping.js';
import type { PlayerPositionFrequency } from '../../squad/squad-analysis.dto.js';
import {
  ADDITIVE_METRICS,
  minutesBasisOf,
  type AdditiveMetricKey,
  type MinutesBasis,
} from '../../statistics/player-metrics.js';
import { parseTransferAnalysisResult } from '../transfer-analysis.validation.js';
import {
  findScoringProfile,
  InvalidScoringProfileError,
  normaliseMetric,
  SCORING_PROFILE_VERSION,
  SCORING_PROFILES,
  scoringProfileFor,
  validateScoringProfile,
  validateScoringProfiles,
  type MetricScoringComponent,
  type ScoringProfile,
} from './suitability-profiles.js';
import {
  scoreCandidateSuitability,
  SuitabilityScoringService,
  type CandidateScoringInput,
  type CandidateSuitability,
  type ScoredCandidate,
} from './suitability-scoring.service.js';

// --- Builders ----------------------------------------------------------------

interface CandidateSpec {
  role: ObservedPosition;
  /** Per-90 values; omitted or null: not reported. */
  per90?: Partial<Record<AdditiveMetricKey, number | null>>;
  passAccuracy?: number | null;
  matches?: number;
  /** Standard-feed minutes; null: not reported. */
  minutes?: number | null;
  /** Appearances and minutes each reported metric is based on. */
  metricMatches?: number;
  metricMinutes?: number;
  /** Starts by observed position, most frequent first. */
  starts?: [ObservedPosition, number][];
}

function coverageFor(
  reported: boolean,
  minutesBasis: MinutesBasis,
  matches: number,
  minutes: number,
) {
  return {
    matchesWithData: reported ? matches : 0,
    matchesWithMinutes: reported ? matches : 0,
    minutesWithData: reported ? minutes : 0,
    minutesBasis,
  };
}

function frequency(
  position: ObservedPosition,
  starts: number,
  of: number,
): PlayerPositionFrequency {
  return {
    position,
    starts,
    shareOfStarts: {
      count: starts,
      of,
      percentage: Math.round((starts / of) * 1000) / 10,
    },
    positionIds: [],
    formations: [],
    mostRecentStartAt: new Date('2026-10-04T15:00:00Z'),
  };
}

/** A candidate shaped exactly as the football services report one. */
function candidate(spec: CandidateSpec): CandidateScoringInput {
  const matches = spec.matches ?? 6;
  const minutes = spec.minutes === undefined ? 540 : spec.minutes;
  const metricMatches = spec.metricMatches ?? matches;
  const metricMinutes = spec.metricMinutes ?? minutes ?? 0;
  const additive = (key: AdditiveMetricKey) => {
    const value = spec.per90?.[key] ?? null;

    return {
      total: value === null ? null : (value * metricMinutes) / 90,
      per90: value,
      coverage: coverageFor(
        value !== null,
        minutesBasisOf(ADDITIVE_METRICS[key]),
        metricMatches,
        metricMinutes,
      ),
    };
  };
  const passAccuracy = spec.passAccuracy ?? null;
  const starts = spec.starts ?? [[spec.role, matches]];
  const lineupStarts = starts.reduce((sum, [, count]) => sum + count, 0);
  const frequencies = starts.map(([position, count]) =>
    frequency(position, count, lineupStarts),
  );

  return {
    role: spec.role,
    appearances: {
      matches,
      starts: lineupStarts,
      matchesWithLineupData: matches,
      minutesPlayed: {
        total: minutes,
        matchesWithData: minutes === null ? 0 : matches,
      },
      advancedMinutesPlayed: {
        total: minutes,
        matchesWithData: minutes === null ? 0 : matches,
      },
    },
    core: {
      goals: additive('goals'),
      assists: additive('assists'),
      expectedGoals: additive('expectedGoals'),
      expectedAssists: additive('expectedAssists'),
      averageRating: {
        value: null,
        coverage: coverageFor(false, 'minutes_played', 0, 0),
      },
    },
    advanced: {
      passes: additive('passes'),
      passAccuracy: {
        value: passAccuracy,
        weightTotal: passAccuracy === null ? null : 300,
        coverage: coverageFor(
          passAccuracy !== null,
          'advanced_minutes_played',
          metricMatches,
          metricMinutes,
        ),
      },
      progressivePasses: additive('progressivePasses'),
      keyPasses: additive('keyPasses'),
      throughBalls: additive('throughBalls'),
      crosses: additive('crosses'),
      progressiveCarries: additive('progressiveCarries'),
      takeOns: additive('takeOns'),
      successfulTakeOns: additive('successfulTakeOns'),
      chancesCreated: additive('chancesCreated'),
      tackles: additive('tackles'),
      interceptions: additive('interceptions'),
      clearances: additive('clearances'),
      blocks: additive('blocks'),
      duelsWon: additive('duelsWon'),
      aerials: additive('aerials'),
      aerialsWon: additive('aerialsWon'),
    },
    positions: {
      primary: frequencies[0] ?? null,
      secondary: frequencies.slice(1),
    },
  };
}

function profileOf(id: string): ScoringProfile {
  return findScoringProfile(id, SCORING_PROFILE_VERSION)!;
}

function metricComponents(profile: ScoringProfile): MetricScoringComponent[] {
  return profile.components.filter(
    (item): item is MetricScoringComponent => item.kind === 'metric',
  );
}

/**
 * Every metric of a profile at `fraction` of the way from its poor to its
 * strong benchmark, so each scores fraction * 100.
 */
function valuesAt(profileId: string, fraction: number) {
  const per90: Partial<Record<AdditiveMetricKey, number>> = {};
  let passAccuracy: number | null = null;

  for (const component of metricComponents(profileOf(profileId))) {
    const { poor, strong } = component.benchmark;
    const value = poor + fraction * (strong - poor);

    if (component.metric === 'passAccuracy') {
      passAccuracy = value;
    } else {
      per90[component.metric.replace('.per90', '') as AdditiveMetricKey] =
        value;
    }
  }

  return { per90, passAccuracy };
}

function scored(result: CandidateSuitability): ScoredCandidate {
  expect(result.status).toBe('scored');
  return result as ScoredCandidate;
}

function componentOf(result: CandidateSuitability, criterion: string) {
  if (result.status === 'unsupported_position') {
    throw new Error('No components');
  }

  return result.components.find((item) => item.criterion === criterion)!;
}

/** A centre-back at the midpoint of every benchmark, with six CB starts. */
const midpointCentreBack = () =>
  candidate({ role: 'centre_back', ...valuesAt('centre_back', 0.5) });

// --- Profiles ----------------------------------------------------------------

describe('scoring profiles', () => {
  it.each(SCORING_PROFILES.map((item) => [item.id, item] as const))(
    '%s is valid, versioned, includes positional fit and weights sum to 1',
    (_id, profile) => {
      expect(() => validateScoringProfile(profile)).not.toThrow();
      expect(profile.version).toBe(SCORING_PROFILE_VERSION);
      expect(
        profile.components.some((item) => item.kind === 'positional_fit'),
      ).toBe(true);
      expect(
        profile.components.reduce((sum, item) => sum + item.weight, 0),
      ).toBeCloseTo(1, 12);
    },
  );

  it('maps every outfield position to exactly one profile, and goalkeepers to none', () => {
    expect(scoringProfileFor('centre_back')).toMatchObject({
      status: 'supported',
      profile: { id: 'centre_back' },
    });
    expect(scoringProfileFor('left_wing_back')).toMatchObject({
      profile: { id: 'full_back' },
    });
    expect(scoringProfileFor('right_wing')).toMatchObject({
      profile: { id: 'winger' },
    });
    expect(scoringProfileFor('goalkeeper')).toMatchObject({
      status: 'unsupported',
      reason: expect.stringContaining('No goalkeeping metrics'),
    });
  });

  describe('invalid profiles', () => {
    const base = profileOf('centre_back');
    const withComponent = (
      index: number,
      change: Partial<MetricScoringComponent>,
    ): ScoringProfile => ({
      ...base,
      components: base.components.map((item, position) =>
        position === index ? ({ ...item, ...change } as typeof item) : item,
      ),
    });
    const issuesOf = (profile: ScoringProfile) => {
      try {
        validateScoringProfile(profile);
      } catch (error) {
        expect(error).toBeInstanceOf(InvalidScoringProfileError);
        return (error as InvalidScoringProfileError).issues;
      }

      throw new Error('Expected the profile to be rejected');
    };

    it('rejects weights that do not sum to 1', () => {
      expect(issuesOf(withComponent(1, { weight: 0.05 }))).toContainEqual(
        expect.stringContaining('weights must sum to 1'),
      );
    });

    it('rejects a zero or negative weight', () => {
      expect(issuesOf(withComponent(1, { weight: 0 }))).toContainEqual(
        'profile "centre_back" interceptions.per90 weight must be greater than 0 and at most 1',
      );
      expect(issuesOf(withComponent(1, { weight: -0.15 }))).toContainEqual(
        'profile "centre_back" interceptions.per90 weight must be greater than 0 and at most 1',
      );
    });

    it('rejects totals, appearance counts and unknown metrics', () => {
      for (const metric of [
        'interceptions.total',
        'minutesPlayed',
        'saves.per90',
      ]) {
        expect(issuesOf(withComponent(1, { metric }))).toContainEqual(
          expect.stringContaining(
            'must be a catalogued per-90 or average metric',
          ),
        );
      }
    });

    it('rejects a benchmark that contradicts its direction', () => {
      expect(
        issuesOf(
          withComponent(1, {
            benchmark: { method: 'linear', poor: 1.5, strong: 0.3 },
          }),
        ),
      ).toContainEqual(
        'profile "centre_back" interceptions.per90 benchmark must be linear with finite values, strong above poor',
      );
    });

    it('rejects two profiles for one position', () => {
      expect(() =>
        validateScoringProfiles([base, { ...base, id: 'centre_back_copy' }]),
      ).toThrow(
        'centre_back is covered by both "centre_back" and "centre_back_copy"',
      );
    });

    it('refuses to score with an invalid custom profile', () => {
      expect(() =>
        scoreCandidateSuitability(midpointCentreBack(), {
          profiles: [withComponent(1, { weight: 0.5 })],
        }),
      ).toThrow(InvalidScoringProfileError);
    });
  });

  describe('normalisation', () => {
    const interceptions = metricComponents(profileOf('centre_back'))[0];

    it.each([
      [-1, 0],
      [0.3, 0],
      [0.6, 25],
      [0.9, 50],
      [1.5, 100],
      [9, 100],
    ])('normalises %d interceptions per 90 to %d', (value, expected) => {
      expect(interceptions.metric).toBe('interceptions.per90');
      expect(normaliseMetric(interceptions, value)).toBe(expected);
    });

    it('inverts the scale for a lower-is-better metric', () => {
      const lower: MetricScoringComponent = {
        ...interceptions,
        direction: 'lower_is_better',
        benchmark: { method: 'linear', poor: 4, strong: 1 },
      };

      expect(normaliseMetric(lower, 5)).toBe(0);
      expect(normaliseMetric(lower, 4)).toBe(0);
      expect(normaliseMetric(lower, 2.5)).toBe(50);
      expect(normaliseMetric(lower, 1)).toBe(100);
      expect(normaliseMetric(lower, 0)).toBe(100);
    });
  });
});

// --- Scoring -----------------------------------------------------------------

describe('scoreCandidateSuitability', () => {
  it('calculates the weighted score and its breakdown', () => {
    const result = scored(scoreCandidateSuitability(midpointCentreBack()));

    // 0.2 * 100 (all starts at centre-back) + 0.8 * 50.
    expect(result.suitability).toEqual({
      profileId: 'centre_back',
      profileVersion: SCORING_PROFILE_VERSION,
      score: 60,
      breakdown: [
        {
          criterion: 'positional_fit',
          status: 'scored',
          score: 100,
          weight: 0.2,
          metrics: [],
        },
        {
          criterion: 'interceptions.per90',
          status: 'scored',
          score: 50,
          weight: 0.15,
          metrics: ['interceptions.per90'],
        },
        {
          criterion: 'clearances.per90',
          status: 'scored',
          score: 50,
          weight: 0.15,
          metrics: ['clearances.per90'],
        },
        {
          criterion: 'aerialsWon.per90',
          status: 'scored',
          score: 50,
          weight: 0.15,
          metrics: ['aerialsWon.per90'],
        },
        {
          criterion: 'tackles.per90',
          status: 'scored',
          score: 50,
          weight: 0.1,
          metrics: ['tackles.per90'],
        },
        {
          criterion: 'progressivePasses.per90',
          status: 'scored',
          score: 50,
          weight: 0.15,
          metrics: ['progressivePasses.per90'],
        },
        {
          criterion: 'passAccuracy',
          status: 'scored',
          score: 50,
          weight: 0.1,
          metrics: ['passAccuracy'],
        },
      ],
    });
    expect(result.scoredWeight).toBe(1);
    expect(result.statistics.map((item) => [item.metric, item.unit])).toEqual([
      ['interceptions.per90', 'per_90_minutes'],
      ['clearances.per90', 'per_90_minutes'],
      ['aerialsWon.per90', 'per_90_minutes'],
      ['tackles.per90', 'per_90_minutes'],
      ['progressivePasses.per90', 'per_90_minutes'],
      ['passAccuracy', 'percentage'],
      ['appearances', 'matches'],
      ['minutesPlayed', 'minutes'],
    ]);
  });

  it('is deterministic and does not modify its input', () => {
    const input = midpointCentreBack();
    const snapshot = structuredClone(input);
    const service = new SuitabilityScoringService();

    const first = service.score(input);
    const second = service.score(structuredClone(input));

    expect(second).toEqual(first);
    expect(input).toEqual(snapshot);
  });

  it('ignores any score or weight supplied alongside the statistics', () => {
    const input = {
      ...midpointCentreBack(),
      suitability: { score: 99 },
      weights: { 'interceptions.per90': 1 },
    } as CandidateScoringInput;

    expect(scoreCandidateSuitability(input)).toEqual(
      scoreCandidateSuitability(midpointCentreBack()),
    );
  });

  describe('positional profiles', () => {
    it('scores a striker with the striker profile', () => {
      const result = scored(
        scoreCandidateSuitability(
          candidate({ role: 'striker', ...valuesAt('striker', 1) }),
        ),
      );

      expect(result.profile).toEqual({
        id: 'striker',
        version: SCORING_PROFILE_VERSION,
      });
      expect(
        result.suitability.breakdown.map((item) => item.criterion),
      ).toEqual([
        'positional_fit',
        'expectedGoals.per90',
        'goals.per90',
        'expectedAssists.per90',
        'chancesCreated.per90',
        'aerialsWon.per90',
        'duelsWon.per90',
      ]);
      expect(result.suitability.score).toBe(100);
    });

    it('scores the same output differently for different roles', () => {
      const output = { ...valuesAt('winger', 0.5) };
      const asWinger = scored(
        scoreCandidateSuitability(candidate({ role: 'left_wing', ...output })),
      );
      const asMidfielder = scoreCandidateSuitability(
        candidate({
          role: 'central_midfield',
          ...output,
          starts: [['left_wing', 6]],
        }),
      );

      expect(asWinger.profile.id).toBe('winger');
      expect(asWinger.suitability.score).toBe(60);
      // Winger output lacks central midfield's required passing metrics.
      expect(asMidfielder).toMatchObject({
        status: 'insufficient_evidence',
        profile: { id: 'central_midfield' },
      });
    });

    it("gives partial positional credit for the profile's related positions", () => {
      const result = scored(
        scoreCandidateSuitability(
          candidate({
            role: 'right_back',
            ...valuesAt('full_back', 0.5),
            starts: [
              ['right_back', 4],
              ['left_wing_back', 2],
              ['centre_back', 2],
            ],
          }),
        ),
      );

      // (4 + 0.5 * 2) / 8 known starts; centre-back earns no credit.
      expect(componentOf(result, 'positional_fit')).toMatchObject({
        status: 'scored',
        score: 62.5,
        observed: 0.625,
        basedOn: 8,
      });
      expect(result.suitability.score).toBe(52.5);
    });

    it('never substitutes another profile for an unsupported position', () => {
      expect(
        scoreCandidateSuitability(
          candidate({ role: 'goalkeeper', ...valuesAt('centre_back', 1) }),
        ),
      ).toEqual({
        status: 'unsupported_position',
        role: 'goalkeeper',
        reason: expect.stringContaining('No goalkeeping metrics'),
      });
    });

    it('rejects a role that is not an observed position', () => {
      expect(() =>
        scoreCandidateSuitability(
          candidate({ role: 'sweeper' as ObservedPosition }),
        ),
      ).toThrow('Unsupported recruitment role "sweeper"');
    });
  });

  describe('score boundaries', () => {
    it('scores 100 at or beyond every strong benchmark in the role', () => {
      expect(
        scored(
          scoreCandidateSuitability(
            candidate({ role: 'centre_back', ...valuesAt('centre_back', 1.5) }),
          ),
        ).suitability.score,
      ).toBe(100);
    });

    it('scores 0 at or below every poor benchmark and outside the role', () => {
      const result = scored(
        scoreCandidateSuitability(
          candidate({
            role: 'centre_back',
            ...valuesAt('centre_back', 0),
            starts: [['striker', 6]],
          }),
        ),
      );

      expect(result.suitability.score).toBe(0);
      expect(
        result.suitability.breakdown.every((item) => item.score === 0),
      ).toBe(true);
    });

    it('stays within 0 to 100 for extreme values', () => {
      for (const fraction of [-100, -1, 0.33, 2, 1000]) {
        const result = scored(
          scoreCandidateSuitability(
            candidate({ role: 'right_wing', ...valuesAt('winger', fraction) }),
          ),
        );

        expect(result.suitability.score).toBeGreaterThanOrEqual(0);
        expect(result.suitability.score).toBeLessThanOrEqual(100);
      }
    });
  });

  describe('missing evidence', () => {
    it('marks an unreported metric unavailable, with no score and no redistributed weight', () => {
      const values = valuesAt('centre_back', 0.5);
      const result = scored(
        scoreCandidateSuitability(
          candidate({
            role: 'centre_back',
            ...values,
            per90: { ...values.per90, aerialsWon: null },
          }),
        ),
      );

      expect(componentOf(result, 'aerialsWon.per90')).toMatchObject({
        status: 'unavailable',
        score: null,
        observed: null,
        unavailableReason: 'not_reported',
      });
      // 60 less aerialsWon's 0.15 * 50. Redistributing its weight would give 60.
      expect(result.suitability.score).toBe(52.5);
      expect(result.scoredWeight).toBe(0.85);
      expect(
        result.statistics.find((item) => item.metric === 'aerialsWon.per90'),
      ).toMatchObject({ value: null, coverage: { matchesWithData: 0 } });
    });

    it('scores a reported zero as a genuinely poor value, unlike a missing one', () => {
      const values = valuesAt('centre_back', 0.5);
      const zero = scored(
        scoreCandidateSuitability(
          candidate({
            role: 'centre_back',
            ...values,
            per90: { ...values.per90, aerialsWon: 0 },
          }),
        ),
      );

      expect(componentOf(zero, 'aerialsWon.per90')).toMatchObject({
        status: 'scored',
        score: 0,
        observed: 0,
        unavailableReason: null,
      });
      expect(zero.suitability.score).toBe(52.5);
      expect(
        zero.statistics.find((item) => item.metric === 'aerialsWon.per90'),
      ).toMatchObject({ value: 0, coverage: { matchesWithData: 6 } });
    });

    it('treats a value resting on too few appearances as unavailable', () => {
      const result = scoreCandidateSuitability(
        candidate({
          role: 'centre_back',
          ...valuesAt('centre_back', 0.5),
          metricMatches: 2,
          metricMinutes: 180,
        }),
      );

      expect(componentOf(result, 'interceptions.per90')).toMatchObject({
        status: 'unavailable',
        score: null,
        observed: 0.3 + 0.5 * 1.2,
        basedOn: 2,
        unavailableReason: 'insufficient_coverage',
      });
      expect(result.status).toBe('insufficient_evidence');
    });

    it('does not score a candidate missing a required component', () => {
      const values = valuesAt('centre_back', 0.9);
      const result = scoreCandidateSuitability(
        candidate({
          role: 'centre_back',
          ...values,
          per90: { ...values.per90, clearances: null },
        }),
      );

      expect(result).toMatchObject({
        status: 'insufficient_evidence',
        reasons: [
          'Required component clearances.per90 is unavailable (not_reported).',
        ],
      });
      expect(result).not.toHaveProperty('suitability');
    });

    it('does not score a candidate when too little of the profile is scored', () => {
      const values = valuesAt('centre_back', 1);
      const result = scoreCandidateSuitability(
        candidate({
          role: 'centre_back',
          ...values,
          per90: {
            ...values.per90,
            aerialsWon: null,
            tackles: null,
            progressivePasses: null,
          },
        }),
      );

      expect(result).toMatchObject({
        status: 'insufficient_evidence',
        scoredWeight: 0.6,
        reasons: [
          'Only 60% of the profile weight could be scored; at least 70% is required.',
        ],
      });
    });

    it('requires minimum appearances and reported minutes', () => {
      expect(
        scoreCandidateSuitability(
          candidate({
            role: 'striker',
            ...valuesAt('striker', 0.5),
            matches: 2,
            minutes: 180,
            metricMatches: 3,
          }),
        ),
      ).toMatchObject({
        status: 'insufficient_evidence',
        reasons: ['2 observed appearances; at least 3 are required.'],
      });

      expect(
        scoreCandidateSuitability(
          candidate({
            role: 'striker',
            ...valuesAt('striker', 0.5),
            minutes: null,
            metricMinutes: 540,
          }),
        ),
      ).toMatchObject({
        status: 'insufficient_evidence',
        reasons: ['No minutes were reported for the observed appearances.'],
      });
    });

    it('does not score a candidate without observed position evidence', () => {
      const result = scoreCandidateSuitability(
        candidate({
          role: 'striker',
          ...valuesAt('striker', 0.5),
          starts: [],
        }),
      );

      expect(componentOf(result, 'positional_fit')).toMatchObject({
        status: 'unavailable',
        unavailableReason: 'no_position_evidence',
      });
      expect(result).toMatchObject({
        status: 'insufficient_evidence',
        reasons: [
          'Required component positional_fit is unavailable (no_position_evidence).',
        ],
      });
    });

    it('reports every unmet requirement for a candidate with no statistics', () => {
      const result = scoreCandidateSuitability(
        candidate({ role: 'right_wing', matches: 1, minutes: 20, starts: [] }),
      );

      expect(result.status).toBe('insufficient_evidence');
      expect(result).toMatchObject({
        scoredWeight: 0,
        evidenceConfidence: { level: 'low' },
      });
      expect((result as { reasons: string[] }).reasons).toHaveLength(6);
    });
  });

  describe('evidence confidence', () => {
    it('gives identical performance scores different confidence for different coverage', () => {
      const values = valuesAt('centre_back', 0.5);
      // Six appearances, every metric reported in all of them.
      const complete = scored(
        scoreCandidateSuitability(
          candidate({ role: 'centre_back', ...values }),
        ),
      );
      // Eight appearances, but the metrics rest on only three of them.
      const partial = scored(
        scoreCandidateSuitability(
          candidate({
            role: 'centre_back',
            ...values,
            matches: 8,
            minutes: 720,
            metricMatches: 3,
            metricMinutes: 270,
            starts: [['centre_back', 6]],
          }),
        ),
      );

      expect(partial.suitability).toEqual(complete.suitability);
      expect(complete.evidenceConfidence).toMatchObject({
        level: 'medium',
        volumeLevel: 'medium',
        metricCoverage: 1,
      });
      expect(partial.evidenceConfidence).toMatchObject({
        level: 'low',
        volumeLevel: 'medium',
        metricCoverage: 0.375,
        coverageLevel: 'low',
      });
    });

    it('gives a high score from little evidence a provisional score with low confidence', () => {
      // Plausible for the current dataset: four appearances, 300 minutes.
      const result = scored(
        scoreCandidateSuitability(
          candidate({
            role: 'striker',
            ...valuesAt('striker', 1),
            matches: 4,
            minutes: 300,
          }),
        ),
      );

      expect(result.suitability.score).toBe(100);
      expect(result.evidenceConfidence).toMatchObject({
        level: 'low',
        volumeLevel: 'low',
        coverageLevel: 'high',
      });
    });

    it('reaches high confidence only with high volume and coverage', () => {
      expect(
        scored(
          scoreCandidateSuitability(
            candidate({
              role: 'central_midfield',
              ...valuesAt('central_midfield', 0.4),
              matches: 18,
              minutes: 1500,
            }),
          ),
        ).evidenceConfidence.level,
      ).toBe('high');
    });

    it('reduces confidence for unscored optional metrics', () => {
      const values = valuesAt('centre_back', 0.5);
      const result = scored(
        scoreCandidateSuitability(
          candidate({
            role: 'centre_back',
            ...values,
            matches: 20,
            minutes: 1800,
            per90: {
              ...values.per90,
              aerialsWon: null,
              progressivePasses: null,
            },
          }),
        ),
      );

      // 0.3 of the 0.8 metric weight is unscored: coverage 0.625.
      expect(result.evidenceConfidence).toMatchObject({
        level: 'medium',
        volumeLevel: 'high',
        metricCoverage: 0.625,
      });
    });
  });

  describe('compatibility with the transfer analysis result', () => {
    function resultWith(...scoredCandidates: ScoredCandidate[]) {
      return {
        outcome: 'recommendations',
        criteria: {
          clubId: 'club-target',
          season: '2026/2027',
          leagueId: null,
          recruitmentLeagueIds: null,
          recommendationCount: scoredCandidates.length,
          positions: null,
        },
        executiveSummary: 'Summary.',
        tacticalAssessment: {
          status: 'insufficient_evidence',
          summary: 'Not assessed in this test.',
          formations: [],
          matchesWithoutFormation: 0,
          characteristics: [],
          limitations: [],
        },
        squadNeeds: [...new Set(scoredCandidates.map((item) => item.role))].map(
          (position) => ({
            position,
            priority: 'high',
            rationale: 'Test need.',
            evidence: [
              {
                kind: 'position_usage',
                position,
                totalStarts: 6,
                distinctPlayers: 1,
                matchesWithStarter: 6,
                clubMatches: 6,
              },
            ],
          }),
        ),
        recommendations: scoredCandidates.map((item, index) => ({
          rank: index + 1,
          player: {
            playerId: `player-${index + 1}`,
            name: `Player ${index + 1}`,
          },
          mostRecentObservedClub: {
            status: 'observed',
            club: { clubId: 'club-a', name: 'Club A' },
            clubs: [{ clubId: 'club-a', name: 'Club A' }],
            lastAppearanceDate: '2026-10-04',
          },
          league: { leagueId: 'league-1', name: 'League One' },
          observedPositions: {
            lineupStarts: 6,
            primary: item.role,
            secondary: [],
          },
          role: { position: item.role, description: 'Test role.' },
          suitability: item.suitability,
          evidenceConfidence: {
            level: item.evidenceConfidence.level,
            rationale: item.evidenceConfidence.rationale,
          },
          statistics: item.statistics,
          explanation: 'Test explanation.',
          strengths: ['Test strength.'],
          risks: [],
          uncertainties: [],
        })),
        shortfall: null,
        missingEvidence: [],
        dataCoverage: {
          targetClubMatches: 6,
          targetClubMatchesWithAdvancedStatistics: 6,
          targetClubMatchesWithLineups: 6,
          recruitmentMatches: 30,
          candidatesConsidered: 10,
          earliestKickoffDate: '2026-08-15',
          latestKickoffDate: '2026-10-04',
        },
        limitations: [
          { code: 'observed_performance_only', message: 'Observed only.' },
          {
            code: 'no_contract_wage_valuation_or_availability_data',
            message: 'No contract data.',
          },
        ],
      };
    }

    it('produces suitability and statistics the result validator accepts', () => {
      const values = valuesAt('centre_back', 0.7);
      const striker = scored(
        scoreCandidateSuitability(
          candidate({ role: 'striker', ...valuesAt('striker', 0.8) }),
        ),
      );
      const centreBack = scored(
        scoreCandidateSuitability(
          candidate({
            role: 'centre_back',
            ...values,
            // An unreported optional metric and a reported zero.
            per90: { ...values.per90, aerialsWon: null, tackles: 0 },
          }),
        ),
      );

      expect(striker.suitability.score).toBeGreaterThan(
        centreBack.suitability.score,
      );

      const input = resultWith(striker, centreBack);

      expect(parseTransferAnalysisResult(input)).toEqual(input);
    });

    it('lets the validator reject a tampered score', () => {
      const result = scored(scoreCandidateSuitability(midpointCentreBack()));
      const input = resultWith({
        ...result,
        suitability: { ...result.suitability, score: 85 },
      });

      expect(() => parseTransferAnalysisResult(input)).toThrow(
        'recommendations[0].suitability.score must be the weighted sum of its scored components (60)',
      );
    });
  });
});
