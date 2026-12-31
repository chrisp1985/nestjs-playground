import { describe, expect, it } from 'vitest';
import {
  CANDIDATE_METRICS,
  findCandidateMetric,
} from '../recruitment/candidate-metrics.js';
import {
  findScoringProfile,
  SCORING_PROFILE_VERSION,
  type MetricScoringComponent,
} from './scoring/suitability-profiles.js';
import { TransferFeasibilityService } from './feasibility/transfer-feasibility.service.js';
import { DEFAULT_TRANSFER_FEASIBILITY_THRESHOLDS } from './feasibility/transfer-feasibility.thresholds.js';
import {
  availabilityReport,
  completedTransfer,
  feeEstimate,
  gathered,
  reputation,
  rivalry,
} from '../../../test/support/recruitment-evidence.fixtures.js';
import { CompetitiveContextAssessmentService } from './competitive-context/competitive-context-assessment.service.js';
import {
  found,
  storedLeague,
} from '../../../test/support/competitive-context.fixtures.js';
import {
  decodeTransferAnalysisResult,
  InvalidTransferAnalysisRequestError,
  InvalidTransferAnalysisResultError,
  parseTransferAnalysisResult,
  performanceMetricUnitOf,
  teamMetricMethod,
  validateTransferAnalysisRequest,
} from './transfer-analysis.validation.js';

// --- Fixtures ----------------------------------------------------------------

const criteria = {
  clubId: 'club-target',
  season: '2026/2027',
  leagueId: 'league-1',
  recruitmentLeagueIds: ['league-1', 'league-2'],
  recommendationCount: 2,
  positions: ['centre_back', 'striker'],
};

function statistic(overrides: Record<string, unknown> = {}) {
  return {
    metric: 'progressivePasses.per90',
    unit: 'per_90_minutes',
    value: 4.2,
    coverage: {
      matchesWithData: 6,
      matchesWithMinutes: 6,
      minutesWithData: 540,
      minutesBasis: 'advanced_minutes_played',
    },
    ...overrides,
  };
}

const CENTRE_BACK = findScoringProfile('centre_back', SCORING_PROFILE_VERSION)!;

/** Statistics are listed in this order: tests address them by index. */
const STATISTIC_ORDER = [
  'progressivePasses.per90',
  'interceptions.per90',
  'clearances.per90',
  'aerialsWon.per90',
  'tackles.per90',
  'passAccuracy',
];

function centreBackComponent(metric: string): MetricScoringComponent {
  return CENTRE_BACK.components.find(
    (item) => item.kind === 'metric' && item.metric === metric,
  ) as MetricScoringComponent;
}

/**
 * Centre-back suitability and statistics in which every metric sits at
 * `fraction` of the way from its benchmark's poor to strong value, so each
 * metric component scores fraction * 100, with positional fit 100.
 */
function centreBack(fraction: number) {
  const statistics = STATISTIC_ORDER.map((metric) => {
    const { poor, strong } = centreBackComponent(metric).benchmark;

    return statistic({
      metric,
      unit: metric === 'passAccuracy' ? 'percentage' : 'per_90_minutes',
      value: poor + fraction * (strong - poor),
    });
  });
  const metricScore = fraction * 100;

  return {
    suitability: {
      profileId: 'centre_back',
      profileVersion: SCORING_PROFILE_VERSION,
      score: Math.round((20 + 0.8 * metricScore) * 10) / 10,
      breakdown: CENTRE_BACK.components.map((item) =>
        item.kind === 'metric'
          ? {
              criterion: item.metric,
              status: 'scored',
              score: metricScore,
              weight: item.weight,
              metrics: [item.metric],
            }
          : {
              criterion: 'positional_fit',
              status: 'scored',
              score: 100,
              weight: item.weight,
              metrics: [],
            },
      ),
    },
    statistics: [
      ...statistics,
      {
        metric: 'minutesPlayed',
        unit: 'minutes',
        value: 540,
        coverage: null,
      },
    ],
  };
}

/** Rank 1: every centre-back metric scores 50, overall 60. */
function recommendation(overrides: Record<string, unknown> = {}) {
  return {
    rank: 1,
    player: { playerId: 'player-1', name: 'Player One' },
    mostRecentObservedClub: {
      status: 'observed',
      club: { clubId: 'club-a', name: 'Club A' },
      clubs: [{ clubId: 'club-a', name: 'Club A' }],
      lastAppearanceDate: '2026-10-04',
    },
    league: { leagueId: 'league-2', name: 'League Two' },
    observedPositions: {
      lineupStarts: 6,
      primary: 'centre_back',
      secondary: ['left_back'],
    },
    role: {
      position: 'centre_back',
      description: 'Ball-progressing left-sided centre-back.',
    },
    ...centreBack(0.5),
    evidenceConfidence: {
      level: 'medium',
      rationale: ['Six starts with advanced statistics in scope.'],
    },
    explanation: 'Progresses the ball at a rate the target club lacks.',
    strengths: ['Progressive passing'],
    risks: ['Limited aerial evidence'],
    uncertainties: ['Six matches is a small sample'],
    ...overrides,
  };
}

const teamMetricEvidence = {
  kind: 'team_metric',
  metric: 'passing.progressivePasses',
  measure: 'per_match',
  value: 31.5,
  coverage: {
    matchesWithData: 6,
    matchesMissingMetric: 0,
    matchesWithoutAdvancedStatistics: 0,
  },
};

function validResult(overrides: Record<string, unknown> = {}) {
  return {
    outcome: 'recommendations',
    criteria,
    executiveSummary:
      'The club needs progression from centre-back; two candidates fit.',
    tacticalAssessment: {
      status: 'assessed',
      summary: 'Possession-based back three.',
      formations: [
        { formation: '3-4-2-1', matches: 4, proportion: 4 / 6 },
        { formation: '4-2-3-1', matches: 2, proportion: 2 / 6 },
      ],
      matchesWithoutFormation: 0,
      characteristics: [
        {
          statement: 'Builds through short passing.',
          evidence: [
            teamMetricEvidence,
            {
              kind: 'formation',
              formation: '3-4-2-1',
              matches: 4,
              matchesWithFormation: 6,
            },
          ],
        },
      ],
      limitations: [
        {
          statement: 'Few progressive passes from the back line.',
          evidence: [
            {
              kind: 'player_metric',
              playerId: 'squad-cb',
              statistic: statistic({ value: 1.1 }),
            },
          ],
        },
      ],
    },
    squadNeeds: [
      {
        position: 'centre_back',
        priority: 'high',
        rationale: 'One centre-back started every match.',
        evidence: [
          {
            kind: 'position_usage',
            position: 'centre_back',
            totalStarts: 18,
            distinctPlayers: 3,
            matchesWithStarter: 6,
            clubMatches: 6,
          },
        ],
      },
    ],
    recommendations: [
      recommendation(),
      // Rank 2: every centre-back metric scores 25, overall 40.
      recommendation({
        rank: 2,
        player: { playerId: 'player-2', name: 'Player Two' },
        ...centreBack(0.25),
      }),
    ],
    shortfall: null,
    missingEvidence: [],
    dataCoverage: {
      targetClubMatches: 6,
      targetClubMatchesWithAdvancedStatistics: 6,
      targetClubMatchesWithLineups: 6,
      recruitmentMatches: 40,
      candidatesConsidered: 12,
      earliestKickoffDate: '2026-08-15',
      latestKickoffDate: '2026-10-04',
    },
    limitations: [
      {
        code: 'observed_performance_only',
        message: 'Observed match performance only.',
      },
      {
        code: 'no_contract_wage_valuation_or_availability_data',
        message: 'No contract, wage, valuation or availability data.',
      },
    ],
    ...overrides,
  };
}

function issuesOf(input: unknown): readonly string[] {
  try {
    parseTransferAnalysisResult(input);
  } catch (error) {
    expect(error).toBeInstanceOf(InvalidTransferAnalysisResultError);
    return (error as InvalidTransferAnalysisResultError).issues;
  }

  throw new Error('Expected the result to be rejected');
}

function requestIssuesOf(input: unknown): readonly string[] {
  try {
    validateTransferAnalysisRequest(input);
  } catch (error) {
    expect(error).toBeInstanceOf(InvalidTransferAnalysisRequestError);
    return (error as InvalidTransferAnalysisRequestError).issues;
  }

  throw new Error('Expected the request to be rejected');
}

/** A deep copy of a valid result with one value replaced. */
function withValue(path: (string | number)[], value: unknown) {
  const result = structuredClone(validResult()) as Record<string, unknown>;
  let target: Record<string | number, unknown> = result;

  for (const key of path.slice(0, -1)) {
    target = target[key] as Record<string | number, unknown>;
  }

  target[path[path.length - 1]] = value;

  return result;
}

// --- Request -----------------------------------------------------------------

describe('validateTransferAnalysisRequest', () => {
  it('normalises a minimal request', () => {
    expect(
      validateTransferAnalysisRequest({
        clubId: 'club-target',
        season: '2026/2027',
        recommendationCount: 3,
      }),
    ).toEqual({
      clubId: 'club-target',
      season: '2026/2027',
      leagueId: null,
      recruitmentLeagueIds: null,
      recommendationCount: 3,
      positions: null,
    });
  });

  it('deduplicates league ids and orders positions by pitch order', () => {
    expect(
      validateTransferAnalysisRequest({
        ...criteria,
        recruitmentLeagueIds: ['league-2', 'league-2'],
        positions: ['striker', 'centre_back', 'striker'],
      }),
    ).toMatchObject({
      recruitmentLeagueIds: ['league-2'],
      positions: ['centre_back', 'striker'],
    });
  });

  describe('recruitment policy', () => {
    const policyOf = (recruitmentPolicy: unknown) =>
      validateTransferAnalysisRequest({ ...criteria, recruitmentPolicy })
        .recruitmentPolicy;

    it('normalises a policy, and normalises it no further', () => {
      const policy = policyOf({
        maxFeePerPlayerGbp: 25_000_000,
        excludedSellingClubIds: ['club-b', ' club-a ', 'club-b'],
      });

      expect(policy).toEqual({
        maxFeePerPlayerGbp: 25_000_000,
        excludedSellingClubIds: ['club-b', 'club-a'],
      });
      expect(policyOf(policy)).toEqual(policy);
    });

    it('accepts either restriction alone, and a maximum of zero', () => {
      expect(policyOf({ maxFeePerPlayerGbp: 0 })).toEqual({
        maxFeePerPlayerGbp: 0,
        excludedSellingClubIds: [],
      });
      expect(policyOf({ excludedSellingClubIds: ['club-a'] })).toEqual({
        maxFeePerPlayerGbp: null,
        excludedSellingClubIds: ['club-a'],
      });
    });

    it('stores strict enforcement only, as advisory is the default', () => {
      const cap = { maxFeePerPlayerGbp: 5 };
      const strict = policyOf({ ...cap, budgetEnforcement: 'strict' });

      expect(strict).toEqual({
        ...cap,
        excludedSellingClubIds: [],
        budgetEnforcement: 'strict',
      });
      expect(policyOf(strict)).toEqual(strict);

      for (const budgetEnforcement of [undefined, 'advisory']) {
        expect(policyOf({ ...cap, budgetEnforcement })).toStrictEqual(
          policyOf(cap),
        );
      }
    });

    it.each([
      [{ maxFeePerPlayerGbp: 5, budgetEnforcement: 'hard' }],
      [{ budgetEnforcement: 'strict' }],
      [{ excludedSellingClubIds: ['club-a'], budgetEnforcement: 'strict' }],
    ])('rejects the enforcement of %j', (recruitmentPolicy) => {
      expect(
        requestIssuesOf({ ...criteria, recruitmentPolicy }).join('; '),
      ).toMatch(/budgetEnforcement/);
    });

    it.each([
      undefined,
      null,
      {},
      { maxFeePerPlayerGbp: null, excludedSellingClubIds: [] },
    ])('leaves %j out of the criteria', (recruitmentPolicy) => {
      // The same criteria as before policies existed, key for key.
      expect(
        Object.keys(
          validateTransferAnalysisRequest({ ...criteria, recruitmentPolicy }),
        ),
      ).toEqual(Object.keys(criteria));
    });

    it.each([
      [{ maxFeePerPlayerGbp: -1 }, /maxFeePerPlayerGbp must be an integer/],
      [{ maxFeePerPlayerGbp: 1.5 }, /maxFeePerPlayerGbp must be an integer/],
      [{ maxFeePerPlayerGbp: '5' }, /maxFeePerPlayerGbp must be an integer/],
      [{ maxFeePerPlayerGbp: 2e9 }, /maxFeePerPlayerGbp must be an integer/],
      [
        { excludedSellingClubIds: 'club-a' },
        /excludedSellingClubIds must be an array/,
      ],
      [
        { excludedSellingClubIds: ['club-a', ' '] },
        /excludedSellingClubIds\[1\] must be a non-empty string/,
      ],
      [
        { excludedSellingClubIds: Array.from({ length: 101 }, String) },
        /at most 100 entries/,
      ],
      // A total budget is a different thing, and is not accepted as the cap.
      [
        { totalTransferBudgetGbp: 5 },
        /recruitmentPolicy has unsupported fields: totalTransferBudgetGbp/,
      ],
      [[], /recruitmentPolicy must be an object/],
    ])('rejects %j', (recruitmentPolicy, issue) => {
      expect(
        requestIssuesOf({ ...criteria, recruitmentPolicy }).join('; '),
      ).toMatch(issue);
    });
  });

  it.each([0, 11, 2.5, '3', null])(
    'rejects recommendationCount %j',
    (recommendationCount) => {
      expect(requestIssuesOf({ ...criteria, recommendationCount })).toContain(
        'request.recommendationCount must be an integer from 1 to 10',
      );
    },
  );

  it('rejects unknown positions, empty ids and unknown fields', () => {
    const issues = requestIssuesOf({
      clubId: ' ',
      season: '2026/2027',
      recommendationCount: 1,
      positions: ['sweeper'],
      recruitmentLeagueIds: [],
      budget: 50_000_000,
    });

    expect(issues).toEqual(['request has unsupported fields: budget']);

    expect(
      requestIssuesOf({
        clubId: ' ',
        season: '2026/2027',
        recommendationCount: 1,
        positions: ['sweeper'],
        recruitmentLeagueIds: [],
      }),
    ).toEqual([
      expect.stringContaining('request.clubId must be a non-empty string'),
      expect.stringContaining(
        'request.recruitmentLeagueIds must be a non-empty array',
      ),
      expect.stringContaining('positions[0] must be one of'),
    ]);
  });
});

// --- Valid results -----------------------------------------------------------

describe('parseTransferAnalysisResult', () => {
  it('accepts a complete, consistent result', () => {
    const input = validResult();

    expect(parseTransferAnalysisResult(input)).toEqual(input);
  });

  it('returns a new object rather than the input', () => {
    const input = validResult();

    expect(parseTransferAnalysisResult(input)).not.toBe(input);
  });

  it('accepts ambiguous most recent club evidence', () => {
    const input = withValue(['recommendations', 0, 'mostRecentObservedClub'], {
      status: 'ambiguous',
      club: null,
      clubs: [
        { clubId: 'club-a', name: 'Club A' },
        { clubId: 'club-b', name: 'Club B' },
      ],
      lastAppearanceDate: '2026-10-04',
    });

    expect(() => parseTransferAnalysisResult(input)).not.toThrow();
  });

  // --- Competitive context ---------------------------------------------------

  describe('competitive context', () => {
    /** The fixture's target (league-1) and Club A, of the given league. */
    function context(candidateLeague = 'league-1') {
      const league = (leagueId: string) =>
        found(
          storedLeague(leagueId, {
            'club-target': 'WLLLL',
            'club-a': 'WWWWW',
          }),
        );
      const scope = (clubId: string, leagueId: string) => ({
        status: 'resolved' as const,
        club: { clubId, name: clubId },
        league: { leagueId, name: null },
      });

      return new CompetitiveContextAssessmentService().assess({
        season: criteria.season,
        target: scope('club-target', 'league-1'),
        candidate: scope('club-a', candidateLeague),
        standings: new Map([
          ['league-1', league('league-1')],
          ['league-2', league('league-2')],
        ]),
      });
    }

    const CONTEXT = ['recommendations', 0, 'competitiveContext'];

    /** Issues after one value of a valid context is replaced. */
    function issuesWith(path: (string | number)[], value: unknown) {
      const changed = structuredClone(context()) as unknown as Record<
        string,
        unknown
      >;
      let target = changed;

      for (const key of path.slice(0, -1)) {
        target = target[key] as Record<string, unknown>;
      }

      target[path[path.length - 1]] = value;

      return issuesOf(withValue(CONTEXT, changed)).join('\n');
    }

    it('accepts results stored without it, and adds nothing to them', () => {
      const [parsed] =
        parseTransferAnalysisResult(validResult()).recommendations;

      expect(parsed).not.toHaveProperty('competitiveContext');
    });

    it.each(['league-1', 'league-2', 'league-unread'])(
      'accepts an assessed context with the player in %s',
      (leagueId) => {
        const input = withValue(CONTEXT, context(leagueId));

        expect(parseTransferAnalysisResult(input)).toEqual(input);
      },
    );

    it.each<[(string | number)[], unknown, string]>([
      [['season'], '2025/2026', 'must be the requested season'],
      [['targetClub', 'club', 'clubId'], 'x', 'must be the requested club'],
      [['candidateClub', 'club', 'clubId'], 'x', 'most recent observed club'],
      [['evidenceAvailability'], 'partial', 'does not match the status'],
      [
        ['comparison', 'performance'],
        'target_higher',
        'must be "target_lower"',
      ],
      [['comparison', 'positionDifference'], 0, 'as the standings show'],
      [
        ['comparison'],
        { kind: 'cross_league', summary: 'x' },
        'must be "same_league"',
      ],
      [['sportingBarrier', 'status'], 'not_indicated', 'must be "possible"'],
      [['targetClub', 'standing', 'points'], 9, 'must follow from'],
      [['targetClub', 'standing', 'position'], 0, 'from 1 to clubsInStandings'],
      [['targetClub', 'standing'], null, 'standing must be null exactly when'],
      [['targetClub', 'reason'], 'lookup_failed', 'reason must be set exactly'],
      [['targetClub', 'coverage'], null, 'coverage must be set exactly'],
      [
        ['targetClub', 'coverage', 'latestResultDate'],
        null,
        'result dates must be in order',
      ],
      [['limitations'], [], 'must contain from 1'],
      [['transferProbability'], 0.4, 'unsupported fields'],
    ])('rejects %j set to %j', (path, value, issue) => {
      expect(issuesWith(path, value)).toContain(issue);
    });

    it('rejects an explicit null', () => {
      expect(issuesOf(withValue(CONTEXT, null))).toEqual([
        'recommendations[0].competitiveContext must be an object',
      ]);
    });
  });

  // --- Scores ----------------------------------------------------------------

  describe('feasibility', () => {
    const policy = {
      maxFeePerPlayerGbp: 20_000_000,
      excludedSellingClubIds: ['club-a'],
    };
    const current = new TransferFeasibilityService(
      DEFAULT_TRANSFER_FEASIBILITY_THRESHOLDS,
    ).assess({
      policy,
      targetClub: { clubId: 'club-target', name: 'Target' },
      player: { playerId: 'player-1', name: 'Player One' },
      observedClub: {
        status: 'observed',
        club: { clubId: 'club-a', name: 'Club A' },
        clubs: [{ clubId: 'club-a', name: 'Club A' }],
        lastAppearanceDate: '2026-10-04',
      },
      evidence: gathered({
        feeEstimates: [feeEstimate({ playerId: 'player-1' })],
        rivalries: [rivalry({ clubIds: ['club-a', 'club-target'] })],
        completedTransfers: [completedTransfer({ playerId: 'player-1' })],
        availabilityReports: [availabilityReport({ playerId: 'player-1' })],
        reputationAssessments: [
          reputation({ recordId: 'r1', clubId: 'club-a', score: 80 }),
          reputation({ recordId: 'r2', clubId: 'club-target', score: 50 }),
        ],
      }),
    });
    delete current.signals.recentTransfer.withheldTransfers;

    // As results of before the recruitment ranking were stored.
    const assessment = {
      ...current,
      policy: { ...current.policy, appliedToSelection: false },
    };
    const FEASIBILITY = ['recommendations', 0, 'feasibility'];
    const assessed = (path: (string | number)[] = [], value?: unknown) => {
      const result = withValue(FEASIBILITY, structuredClone(assessment));

      result.criteria = { ...criteria, recruitmentPolicy: policy };

      if (path.length > 0) {
        const keys = [...FEASIBILITY, ...path];
        const last = keys.pop()!;
        const target = keys.reduce<any>((item, key) => item[key], result);

        target[last] = value;
      }

      return result;
    };

    it('accepts the assessment the service makes, also through JSON', () => {
      const result = assessed();

      expect(parseTransferAnalysisResult(result)).toEqual(result);
      expect(decodeTransferAnalysisResult(JSON.stringify(result))).toEqual(
        result,
      );
    });

    it('checks results of before the ranking by the transfer rules of then', () => {
      const other = {
        ...structuredClone(assessment.signals.recentTransfer.evidence[0]),
        recordId: 'transfer-2',
        fromClubId: 'c_seller',
        toClubId: 'club-z',
      };
      // From c_seller on, which was a conflict and would now be a chain.
      const result = assessed(['signals', 'recentTransfer'], {
        ...structuredClone(assessment.signals.recentTransfer),
        status: 'conflicting',
        evidence: [
          structuredClone(assessment.signals.recentTransfer.evidence[0]),
          other,
        ],
      });

      expect(parseTransferAnalysisResult(result)).toEqual(result);
    });

    it('accepts results stored before it or the policy existed', () => {
      const parsed = parseTransferAnalysisResult(validResult());

      expect(parsed.recommendations[0]).not.toHaveProperty('feasibility');
      expect(parsed.criteria).not.toHaveProperty('recruitmentPolicy');
    });

    it.each<[string, (string | number)[], unknown, RegExp]>([
      [
        'a better fee comparison than the estimates give',
        ['fee', 'status'],
        'above_estimate',
        /fee\.status must be "within_estimate"/,
      ],
      [
        'another fee range',
        ['fee', 'estimatedRangeGbp', 'minGbp'],
        0,
        /fee\.estimatedRangeGbp must be/,
      ],
      [
        'another maximum than requested',
        ['fee', 'maxFeePerPlayerGbp'],
        1,
        /fee\.maxFeePerPlayerGbp must be 20000000/,
      ],
      [
        'stale evidence that is passed off as used',
        ['fee', 'evidence', 0, 'asOfDate'],
        '2020-01-01',
        /fee\.evidence uses must be \["stale"\]/,
      ],
      ['a hidden exclusion', ['policy', 'flags'], [], /policy\.flags must be/],
      [
        'a policy status the flags contradict',
        ['policy', 'status'],
        'no_restriction_found',
        /policy\.status must be "would_be_excluded"/,
      ],
      [
        'a claim that the policy was applied',
        ['policy', 'appliedToSelection'],
        true,
        /appliedToSelection must be false/,
      ],
      [
        'evidence without a source',
        ['signals', 'availability', 'evidence', 0, 'source'],
        '',
        /source must be a non-empty string/,
      ],
      [
        "another player's evidence",
        ['signals', 'availability', 'evidence', 0, 'playerId'],
        'player-9',
        /quotes evidence about another player/,
      ],
      [
        "another club's rivalry",
        ['signals', 'rivalry', 'evidence', 0, 'clubIds'],
        ['club-target', 'club-z'],
        /quotes evidence about clubs other than/,
      ],
      [
        'a sporting signal without a competitive context',
        ['signals', 'sporting', 'status'],
        'material_step_down',
        /signals\.sporting\.status must be "not_assessed"/,
      ],
      [
        'an overall probability',
        ['probability'],
        0.7,
        /unsupported fields: probability/,
      ],
      ['no limitations', ['limitations'], [], /limitations must contain/],
    ])('rejects %s', (_label, path, value, issue) => {
      expect(issuesOf(assessed(path, value)).join('; ')).toMatch(issue);
    });
  });

  describe('suitability scores', () => {
    it.each([-1, 100.5, Number.NaN, '72', null])(
      'rejects a score of %j',
      (score) => {
        expect(
          issuesOf(
            withValue(['recommendations', 0, 'suitability', 'score'], score),
          ),
        ).toContain(
          'recommendations[0].suitability.score must be a number from 0 to 100',
        );
      },
    );

    it('rejects a component score outside 0 to 100', () => {
      expect(
        issuesOf(
          withValue(
            ['recommendations', 0, 'suitability', 'breakdown', 0, 'score'],
            120,
          ),
        ),
      ).toContain(
        'recommendations[0].suitability.breakdown[0].score must be a number from 0 to 100',
      );
    });

    it('rejects a score that is not the weighted sum of its breakdown', () => {
      expect(
        issuesOf(withValue(['recommendations', 0, 'suitability', 'score'], 90)),
      ).toContain(
        'recommendations[0].suitability.score must be the weighted sum of its scored components (60)',
      );
    });

    it.each([0.5, 0, 0.25])(
      'rejects a weight of %j that is not the profile weight',
      (weight) => {
        expect(
          issuesOf(
            withValue(
              ['recommendations', 0, 'suitability', 'breakdown', 1, 'weight'],
              weight,
            ),
          ),
        ).toContainEqual(
          expect.stringContaining(
            'recommendations[0].suitability.breakdown criteria and weights must be those of profile "centre_back"',
          ),
        );
      },
    );

    it('rejects a score with no breakdown', () => {
      expect(
        issuesOf(
          withValue(['recommendations', 0, 'suitability', 'breakdown'], []),
        ),
      ).toContain(
        'recommendations[0].suitability.breakdown must contain from 1 to 12 entries',
      );
    });

    it('rejects a breakdown citing a metric the recommendation does not report', () => {
      expect(
        issuesOf(
          withValue(
            ['recommendations', 0, 'suitability', 'breakdown', 0, 'metrics'],
            ['goals.per90'],
          ),
        ),
      ).toContain(
        "recommendations[0].suitability.breakdown[0].metrics[0] must be the metric id of one of the recommendation's statistics",
      );
    });

    it('rejects recommendations out of rank or score order', () => {
      const result = validResult();
      const [first, second] = result.recommendations;

      expect(
        issuesOf({
          ...result,
          recommendations: [
            { ...second, rank: 1 },
            { ...first, rank: 2 },
          ],
        }),
      ).toContain(
        'recommendations[1].suitability.score is higher than the recommendation ranked above it',
      );

      expect(issuesOf(withValue(['recommendations', 1, 'rank'], 3))).toContain(
        'recommendations[1].rank must be 2: recommendations are listed in rank order',
      );
    });

    it('keeps evidence confidence separate from suitability', () => {
      expect(
        issuesOf(
          withValue(['recommendations', 0, 'evidenceConfidence'], {
            level: 85,
            rationale: [],
          }),
        ),
      ).toEqual([
        'recommendations[0].evidenceConfidence.level must be one of high, medium, low',
        'recommendations[0].evidenceConfidence.rationale must contain from 1 to 30 entries',
      ]);
    });
  });

  // --- Insufficient evidence -------------------------------------------------

  describe('insufficient evidence', () => {
    const insufficient = () =>
      validResult({
        outcome: 'insufficient_evidence',
        tacticalAssessment: {
          status: 'insufficient_evidence',
          summary: 'No advanced statistics were ingested for the club.',
          formations: [],
          matchesWithoutFormation: 2,
          characteristics: [],
          limitations: [],
        },
        squadNeeds: [],
        recommendations: [],
        shortfall: {
          requested: 2,
          provided: 0,
          reason: 'No candidate has enough observed minutes.',
        },
        missingEvidence: ['Advanced team statistics for the target club'],
      });

    it('accepts an explicit insufficient-evidence outcome', () => {
      const input = insufficient();

      expect(parseTransferAnalysisResult(input)).toEqual(input);
    });

    it('requires the missing evidence to be identified', () => {
      expect(issuesOf({ ...insufficient(), missingEvidence: [] })).toContain(
        'an insufficient_evidence result must identify missingEvidence',
      );
    });

    it('does not allow recommendations', () => {
      expect(
        issuesOf({
          ...insufficient(),
          squadNeeds: validResult().squadNeeds,
          recommendations: [recommendation()],
          shortfall: { requested: 2, provided: 1, reason: 'Thin evidence.' },
        }),
      ).toContain('an insufficient_evidence result must not recommend players');
    });

    it('does not allow a recommendations outcome without recommendations', () => {
      expect(
        issuesOf({ ...insufficient(), outcome: 'recommendations' }),
      ).toEqual([
        'a recommendations result needs at least one recommendation; use insufficient_evidence otherwise',
        'a recommendations result must identify at least one squad need',
      ]);
    });

    it('requires characteristics once the team is assessed', () => {
      expect(
        issuesOf(withValue(['tacticalAssessment', 'characteristics'], [])),
      ).toContain(
        'tacticalAssessment.characteristics must not be empty when the team was assessed',
      );
    });
  });

  // --- Missing metrics -------------------------------------------------------

  describe('missing metrics', () => {
    const noCoverage = {
      matchesWithData: 0,
      matchesWithMinutes: 0,
      minutesWithData: 0,
      minutesBasis: 'advanced_minutes_played',
    };

    it('accepts an unreported optional metric as null and unavailable, with no credit', () => {
      // progressivePasses.per90: statistics[0], breakdown[5], weight 0.15.
      const input = withValue(
        ['recommendations', 0, 'statistics', 0],
        statistic({ value: null, coverage: noCoverage }),
      );
      const recommendation = (
        input.recommendations as Record<string, any>[]
      )[0];

      recommendation.suitability.breakdown[5] = {
        ...recommendation.suitability.breakdown[5],
        status: 'unavailable',
        score: null,
      };
      // 60 less the 0.15 * 50 the metric earned; not redistributed.
      recommendation.suitability.score = 52.5;

      const parsed = parseTransferAnalysisResult(input).recommendations[0];

      expect(parsed.statistics[0].value).toBeNull();
      expect(parsed.suitability.breakdown[5]).toMatchObject({
        status: 'unavailable',
        score: null,
      });
    });

    it('rejects zero in place of a metric that was not reported', () => {
      expect(
        issuesOf(
          withValue(
            ['recommendations', 0, 'statistics', 1],
            statistic({
              metric: 'interceptions.per90',
              value: 0,
              coverage: noCoverage,
            }),
          ),
        ),
      ).toContain(
        'recommendations[0].statistics[1].value must be null: no appearance reported interceptions.per90 (missing evidence is not zero)',
      );
    });

    it('rejects a per-90 value without per-90-eligible minutes', () => {
      expect(
        issuesOf(
          withValue(['recommendations', 0, 'statistics', 1, 'coverage'], {
            matchesWithData: 3,
            matchesWithMinutes: 0,
            minutesWithData: 0,
            minutesBasis: 'advanced_minutes_played',
          }),
        ),
      ).toContain(
        'recommendations[0].statistics[1].value must be null: no appearance reported interceptions.per90 (missing evidence is not zero)',
      );
    });

    it('rejects null where coverage shows the metric was reported', () => {
      expect(
        issuesOf(
          withValue(['recommendations', 0, 'statistics', 1, 'value'], null),
        ),
      ).toContain(
        'recommendations[0].statistics[1].value must not be null: 6 appearances reported interceptions.per90',
      );
    });

    it('rejects zero for an unreported team metric', () => {
      expect(
        issuesOf(
          withValue(
            ['tacticalAssessment', 'characteristics', 0, 'evidence', 0],
            {
              ...teamMetricEvidence,
              value: 0,
              coverage: {
                matchesWithData: 0,
                matchesMissingMetric: 6,
                matchesWithoutAdvancedStatistics: 0,
              },
            },
          ),
        ),
      ).toContain(
        'tacticalAssessment.characteristics[0].evidence[0].value must be null: no match reported passing.progressivePasses (missing evidence is not zero)',
      );
    });

    it('rejects metrics outside the catalogue and mismatched units', () => {
      expect(
        issuesOf(
          withValue(
            ['recommendations', 0, 'statistics', 0],
            statistic({ metric: 'marketValue', unit: 'euros' }),
          ),
        ),
      ).toContain(
        'recommendations[0].statistics[0].metric must be a supported metric id (e.g. "goals.per90", "passAccuracy", "minutesPlayed")',
      );

      expect(
        issuesOf(
          withValue(['recommendations', 0, 'statistics', 0, 'unit'], 'total'),
        ),
      ).toContain(
        'recommendations[0].statistics[0].unit must be "per_90_minutes" for progressivePasses.per90',
      );
    });

    it('rejects coverage on the wrong minutes basis', () => {
      expect(
        issuesOf(
          withValue(
            ['recommendations', 0, 'statistics', 0, 'coverage', 'minutesBasis'],
            'minutes_played',
          ),
        ),
      ).toContain(
        'recommendations[0].statistics[0].coverage.minutesBasis must be "advanced_minutes_played" for progressivePasses.per90',
      );
    });

    it('rejects a percentage above 100', () => {
      expect(
        issuesOf(
          withValue(['recommendations', 0, 'statistics', 1], {
            metric: 'passAccuracy',
            unit: 'percentage',
            value: 104,
            coverage: {
              matchesWithData: 6,
              matchesWithMinutes: 6,
              minutesWithData: 540,
              minutesBasis: 'advanced_minutes_played',
            },
          }),
        ),
      ).toContain(
        'recommendations[0].statistics[1].value must be from 0 to 100',
      );
    });

    it('rejects squad needs and observations without evidence', () => {
      expect(issuesOf(withValue(['squadNeeds', 0, 'evidence'], []))).toContain(
        'squadNeeds[0].evidence must contain from 1 to 20 entries',
      );

      expect(
        issuesOf(
          withValue(
            ['tacticalAssessment', 'characteristics', 0, 'evidence'],
            [],
          ),
        ),
      ).toContain(
        'tacticalAssessment.characteristics[0].evidence must contain from 1 to 20 entries',
      );
    });
  });

  // --- Fewer recommendations -------------------------------------------------

  describe('fewer recommendations than requested', () => {
    const one = () => {
      const result = validResult();

      return { ...result, recommendations: [result.recommendations[0]] };
    };

    it('accepts fewer recommendations with a shortfall explanation', () => {
      const input = {
        ...one(),
        shortfall: {
          requested: 2,
          provided: 1,
          reason: 'Only one candidate had enough observed minutes.',
        },
      };

      expect(parseTransferAnalysisResult(input).recommendations).toHaveLength(
        1,
      );
    });

    it('requires a shortfall explanation', () => {
      expect(issuesOf(one())).toContain(
        'shortfall must explain why 1 of 2 requested recommendations were provided',
      );
    });

    it('requires the shortfall counts to match', () => {
      expect(
        issuesOf({
          ...one(),
          shortfall: { requested: 5, provided: 2, reason: 'Thin evidence.' },
        }),
      ).toEqual([
        'shortfall.requested must be 2, the requested recommendationCount',
        'shortfall.provided must be 1, the number of recommendations',
      ]);
    });

    it('rejects more recommendations than requested', () => {
      expect(
        issuesOf(withValue(['criteria', 'recommendationCount'], 1)),
      ).toContain('recommendations has 2 entries but only 1 were requested');
    });

    it('rejects a shortfall when every recommendation is provided', () => {
      expect(
        issuesOf(
          validResult({
            shortfall: { requested: 2, provided: 2, reason: 'None.' },
          }),
        ),
      ).toContain(
        'shortfall must be null when every requested recommendation is provided',
      );
    });
  });

  // --- Consistency with the request ------------------------------------------

  describe('consistency with the request', () => {
    it('rejects a player most recently observed at the target club', () => {
      expect(
        issuesOf(
          withValue(['recommendations', 0, 'mostRecentObservedClub'], {
            status: 'observed',
            club: { clubId: 'club-target', name: 'Target' },
            clubs: [{ clubId: 'club-target', name: 'Target' }],
            lastAppearanceDate: '2026-10-04',
          }),
        ),
      ).toContain(
        'recommendations[0] is a player most recently observed at the target club',
      );
    });

    it('rejects roles outside the requested positions or identified needs', () => {
      expect(
        issuesOf(
          withValue(['recommendations', 0, 'role', 'position'], 'left_back'),
        ),
      ).toEqual([
        'recommendations[0].suitability.profileId must be "full_back", the profile for left_back',
        'recommendations[0].role.position "left_back" is not an identified squad need',
        'recommendations[0].role.position "left_back" is outside the requested positions',
      ]);
    });

    it('rejects leagues outside the recruitment scope', () => {
      expect(
        issuesOf(
          withValue(['recommendations', 0, 'league'], {
            leagueId: 'league-9',
            name: 'League Nine',
          }),
        ),
      ).toContain(
        'recommendations[0].league.leagueId is outside the requested recruitment leagues',
      );
    });

    it('rejects duplicate players', () => {
      expect(
        issuesOf(
          withValue(['recommendations', 1, 'player'], {
            playerId: 'player-1',
            name: 'Player One',
          }),
        ),
      ).toContain('recommendations has duplicate player.playerId: player-1');
    });

    it('requires the standing limitations', () => {
      expect(
        issuesOf(
          validResult({
            limitations: [
              {
                code: 'observed_performance_only',
                message: 'Observed match performance only.',
              },
            ],
          }),
        ),
      ).toContain(
        'limitations must include "no_contract_wage_valuation_or_availability_data"',
      );
    });
  });

  // --- Malformed output ------------------------------------------------------

  describe('malformed structured output', () => {
    it.each([null, 'text', 42, [], [validResult()]])(
      'rejects %j as a result',
      (input) => {
        expect(issuesOf(input)).toEqual(['result must be an object']);
      },
    );

    it('rejects missing and unknown top-level fields', () => {
      const { executiveSummary: _omitted, ...missing } = validResult();

      expect(issuesOf(missing)).toEqual([
        'result is missing fields: executiveSummary',
      ]);
      expect(issuesOf({ ...validResult(), transferFee: 40_000_000 })).toEqual([
        'result has unsupported fields: transferFee',
      ]);
    });

    it('rejects fabricated fields on a recommendation', () => {
      expect(
        issuesOf(
          withValue(['recommendations', 0], {
            ...recommendation(),
            contractExpiry: '2028-06-30',
            weeklyWage: 80_000,
          }),
        ),
      ).toContain(
        'recommendations[0] has unsupported fields: contractExpiry, weeklyWage',
      );
    });

    it('rejects an unknown outcome and wrong types, reporting every issue', () => {
      const issues = issuesOf(
        validResult({
          outcome: 'maybe',
          executiveSummary: '',
          squadNeeds: 'centre_back',
        }),
      );

      expect(issues).toEqual(
        expect.arrayContaining([
          'outcome must be one of recommendations, insufficient_evidence',
          'executiveSummary must be a non-empty string of at most 4000 characters',
          'squadNeeds must be an array',
        ]),
      );
    });

    it('rejects unknown evidence kinds and team metrics', () => {
      expect(
        issuesOf(
          withValue(['squadNeeds', 0, 'evidence', 0], {
            kind: 'scout_opinion',
            statement: 'Looks good.',
          }),
        ),
      ).toContain(
        'squadNeeds[0].evidence[0].kind must be one of team_metric, formation, position_usage, player_metric',
      );

      expect(
        issuesOf(
          withValue(
            [
              'tacticalAssessment',
              'characteristics',
              0,
              'evidence',
              0,
              'metric',
            ],
            'passing.__proto__',
          ),
        ),
      ).toContain(
        'tacticalAssessment.characteristics[0].evidence[0].metric must be a team metric id as category.metric, not "passing.__proto__" (e.g. "passing.passAccuracy", "defending.ppda")',
      );
    });

    it('rejects a measure that does not fit the team metric method', () => {
      expect(
        issuesOf(
          withValue(
            [
              'tacticalAssessment',
              'characteristics',
              0,
              'evidence',
              0,
              'measure',
            ],
            'value',
          ),
        ),
      ).toContain(
        'tacticalAssessment.characteristics[0].evidence[0].measure must be "total" or "per_match" for a sum metric',
      );
    });

    it('rejects inconsistent formation proportions and invalid dates', () => {
      expect(
        issuesOf(
          withValue(['tacticalAssessment', 'formations', 0, 'proportion'], 0.9),
        ),
      ).toContain(
        'tacticalAssessment.formations[0].proportion must be matches / matches with a formation (6)',
      );

      expect(
        issuesOf(
          withValue(['dataCoverage', 'latestKickoffDate'], '2026-02-30'),
        ),
      ).toContain(
        'dataCoverage.latestKickoffDate must be a date as YYYY-MM-DD',
      );
    });

    it('rejects inconsistent observed club evidence', () => {
      expect(
        issuesOf(
          withValue(
            ['recommendations', 0, 'mostRecentObservedClub', 'clubs'],
            [{ clubId: 'club-b', name: 'Club B' }],
          ),
        ),
      ).toContain(
        'recommendations[0].mostRecentObservedClub: an observed club must be set and be the only entry of clubs',
      );
    });

    it('decodes JSON text and rejects invalid JSON', () => {
      const input = validResult();

      expect(decodeTransferAnalysisResult(JSON.stringify(input))).toEqual(
        input,
      );
      expect(() => decodeTransferAnalysisResult('{"outcome":')).toThrow(
        new InvalidTransferAnalysisResultError(['result is not valid JSON']),
      );
      expect(() => decodeTransferAnalysisResult('```json\n{}\n```')).toThrow(
        InvalidTransferAnalysisResultError,
      );
    });
  });
});

// --- Scoring profile rules ---------------------------------------------------

describe('suitability against the scoring profile', () => {
  const suitability = ['recommendations', 0, 'suitability'];

  it('rejects an unknown profile or version', () => {
    expect(
      issuesOf(withValue([...suitability, 'profileVersion'], '9.9.9')),
    ).toContain(
      'recommendations[0].suitability names unknown scoring profile "centre_back" version "9.9.9"',
    );
  });

  it('rejects a percentage the profile does not give the statistic', () => {
    // interceptions.per90 is breakdown[1]; its statistic normalises to 50.
    const input = withValue([...suitability, 'breakdown', 1, 'score'], 90);

    (input.recommendations as Record<string, any>[])[0].suitability.score = 66;

    expect(issuesOf(input)).toContainEqual(
      expect.stringMatching(
        /^recommendations\[0\]\.suitability\.breakdown\[1\]\.score must be 50, the profile normalisation of 0\.(9|89+)/,
      ),
    );
  });

  it('rejects hiding a reported, sufficiently covered metric as unavailable', () => {
    const input = withValue([...suitability, 'breakdown', 4], {
      criterion: 'tackles.per90',
      status: 'unavailable',
      score: null,
      weight: 0.1,
      metrics: ['tackles.per90'],
    });

    (input.recommendations as Record<string, any>[])[0].suitability.score = 55;

    expect(issuesOf(input)).toContain(
      'recommendations[0].suitability.breakdown[4] (tackles.per90) must be scored: its statistic meets the evidence requirement',
    );
  });

  it('rejects scoring a metric below its evidence requirement', () => {
    // tackles.per90 is statistics[4]: two appearances is below the minimum of three.
    expect(
      issuesOf(
        withValue(['recommendations', 0, 'statistics', 4, 'coverage'], {
          matchesWithData: 2,
          matchesWithMinutes: 2,
          minutesWithData: 180,
          minutesBasis: 'advanced_minutes_played',
        }),
      ),
    ).toContain(
      'recommendations[0].suitability.breakdown[4] (tackles.per90) must be unavailable: its statistic is below the evidence requirement',
    );
  });

  it('rejects a recommendation missing a required component', () => {
    const input = withValue(['recommendations', 0, 'statistics', 1], {
      metric: 'interceptions.per90',
      unit: 'per_90_minutes',
      value: null,
      coverage: {
        matchesWithData: 0,
        matchesWithMinutes: 0,
        minutesWithData: 0,
        minutesBasis: 'advanced_minutes_played',
      },
    });
    const recommendation = (input.recommendations as Record<string, any>[])[0];

    recommendation.suitability.breakdown[1].status = 'unavailable';
    recommendation.suitability.breakdown[1].score = null;
    recommendation.suitability.score = 52.5;

    expect(issuesOf(input)).toEqual([
      'recommendations[0].suitability.breakdown[1] (interceptions.per90) is required by the profile; a candidate without it cannot be recommended',
    ]);
  });

  it('rejects an unavailable component that carries a score', () => {
    expect(
      issuesOf(
        withValue([...suitability, 'breakdown', 4, 'status'], 'unavailable'),
      ),
    ).toContain(
      'recommendations[0].suitability.breakdown[4].score must be null when unavailable: missing evidence is not a score',
    );
  });

  it('rejects a recommendation with too little of the profile scored', () => {
    const input = structuredClone(validResult()) as Record<string, any>;
    const recommendation = input.recommendations[0];

    // aerialsWon, tackles, progressivePasses: 0.4 of the weight unreported.
    for (const metric of [
      'aerialsWon.per90',
      'tackles.per90',
      'progressivePasses.per90',
    ]) {
      const statistic = recommendation.statistics.find(
        (item: { metric: string }) => item.metric === metric,
      );
      const component = recommendation.suitability.breakdown.find(
        (item: { criterion: string }) => item.criterion === metric,
      );

      statistic.value = null;
      statistic.coverage = {
        ...statistic.coverage,
        matchesWithData: 0,
        matchesWithMinutes: 0,
        minutesWithData: 0,
      };
      component.status = 'unavailable';
      component.score = null;
    }

    recommendation.suitability.score = 40;

    expect(issuesOf(input)).toEqual([
      'recommendations[0].suitability: only 60% of the profile weight is scored; at least 70% is needed to recommend',
    ]);
  });

  it('rejects a recruitment role without a scoring profile', () => {
    const input = withValue(
      ['recommendations', 0, 'role', 'position'],
      'goalkeeper',
    );

    expect(issuesOf(input)).toContainEqual(
      expect.stringContaining(
        'recommendations[0].role.position "goalkeeper" has no scoring profile',
      ),
    );
  });
});

// --- Catalogue helpers -------------------------------------------------------

describe('metric catalogue helpers', () => {
  it('gives every candidate metric a unit', () => {
    for (const definition of CANDIDATE_METRICS.values()) {
      expect(performanceMetricUnitOf(definition)).toBeTruthy();
    }

    expect(performanceMetricUnitOf(findCandidateMetric('goals.total')!)).toBe(
      'total',
    );
    expect(performanceMetricUnitOf(findCandidateMetric('averageRating')!)).toBe(
      'provider_rating',
    );
    expect(performanceMetricUnitOf(findCandidateMetric('starts')!)).toBe(
      'matches',
    );
  });

  it('resolves team metric ids against the team catalogue only', () => {
    expect(teamMetricMethod('defending.ppda')).toBe('pooled_ratio');
    expect(teamMetricMethod('passing.passAccuracy')).toBe('weighted_mean');
    expect(teamMetricMethod('territory.possessionPct')).toBe(
      'mean_of_match_values',
    );
    expect(teamMetricMethod('passing')).toBeNull();
    expect(teamMetricMethod('constructor.name')).toBeNull();
    expect(teamMetricMethod('passing.toString')).toBeNull();
  });
});
