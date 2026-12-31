import { describe, expect, it } from 'vitest';
import {
  assessRanking,
  compareRankingKeys,
  RECRUITMENT_RANKING_POLICY,
  rankingPolicyFeatures,
  restrictionOf,
  type RankingKey,
} from './recruitment-ranking.policy.js';

type Assessment = Parameters<typeof assessRanking>[0];

/** Nothing known about the player, as when no evidence is recorded. */
function unknown(
  overrides: {
    fee?: Record<string, unknown>;
    flags?: string[];
    signals?: Record<string, string>;
  } = {},
): Assessment {
  const signals = Object.fromEntries(
    ['rivalry', 'recentTransfer', 'availability', 'reputation', 'sporting'].map(
      (name) => [name, { status: overrides.signals?.[name] ?? 'unknown' }],
    ),
  );

  return {
    policy: { flags: (overrides.flags ?? []).map((code) => ({ code })) },
    fee: {
      status: 'unknown',
      maxFeePerPlayerGbp: null,
      conflictingEstimates: false,
      ...overrides.fee,
    },
    signals,
  } as unknown as Assessment;
}

const CAP = { maxFeePerPlayerGbp: 10 };

describe('assessRanking', () => {
  it('never treats missing evidence as an adverse signal', () => {
    expect(assessRanking(unknown())).toEqual({
      tier: 'no_identified_barrier',
      reasons: ['no_adverse_signal_identified'],
    });
  });

  it('needs review for an unknown fee only when a maximum was requested', () => {
    expect(assessRanking(unknown({ fee: CAP }))).toEqual({
      tier: 'needs_review',
      reasons: ['fee_unknown', 'no_adverse_signal_identified'],
    });
  });

  it.each([
    ['rivalry', 'documented', 'documented_rivalry'],
    ['recentTransfer', 'recent_transfer', 'recent_transfer'],
    ['availability', 'reported_unavailable', 'reported_unavailable'],
    ['reputation', 'target_materially_lower', 'materially_lower_reputation'],
    ['sporting', 'material_step_down', 'material_sporting_step_down'],
  ])('puts %s %s in the last tier', (signal, status, reason) => {
    expect(assessRanking(unknown({ signals: { [signal]: status } }))).toEqual({
      tier: 'documented_adverse_signals',
      reasons: [reason],
    });
  });

  it.each(['recentTransfer', 'availability', 'reputation'])(
    'needs review for conflicting %s',
    (signal) => {
      expect(
        assessRanking(unknown({ signals: { [signal]: 'conflicting' } })).tier,
      ).toBe('needs_review');
    },
  );

  it.each(['loan_return', 'older_transfer'])(
    'leaves the tier alone for a transfer that is %s',
    (status) => {
      expect(
        assessRanking(unknown({ signals: { recentTransfer: status } })),
      ).toEqual(assessRanking(unknown()));
    },
  );

  it('lists adverse reasons before those for review and in favour', () => {
    expect(
      assessRanking(
        unknown({
          fee: { ...CAP, status: 'within_estimate' },
          flags: ['possible_excluded_selling_club'],
          signals: { rivalry: 'documented' },
        }),
      ),
    ).toEqual({
      tier: 'documented_adverse_signals',
      reasons: [
        'documented_rivalry',
        'possible_excluded_selling_club',
        'fee_estimate_within_cap',
      ],
    });
  });
});

describe('restrictionOf', () => {
  const above = unknown({ fee: { ...CAP, status: 'above_estimate' } });

  it('always applies an excluded club, but not one that is only possible', () => {
    for (const enforcement of [null, 'advisory', 'strict'] as const) {
      expect(
        restrictionOf(
          unknown({ flags: ['excluded_selling_club'] }),
          enforcement,
        ),
      ).toBe('excluded_selling_club');
      expect(
        restrictionOf(
          unknown({ flags: ['possible_excluded_selling_club'] }),
          enforcement,
        ),
      ).toBeNull();
    }
  });

  it('applies the maximum only when strict, and never without agreement', () => {
    expect(restrictionOf(above, 'advisory')).toBeNull();
    expect(restrictionOf(above, 'strict')).toBe('above_fee_cap');
    expect(
      restrictionOf(
        unknown({
          fee: { ...CAP, status: 'above_estimate', conflictingEstimates: true },
        }),
        'strict',
      ),
    ).toBeNull();

    for (const status of ['unknown', 'overlaps_budget', 'within_estimate']) {
      expect(
        restrictionOf(unknown({ fee: { ...CAP, status } }), 'strict'),
      ).toBeNull();
    }
  });
});

describe('rankingPolicyFeatures', () => {
  it('knows the current and the previous versions, and no other', () => {
    const { id, version } = RECRUITMENT_RANKING_POLICY;

    expect(version).toBe('1.2.0');
    expect(rankingPolicyFeatures(id, version)).toEqual({
      preference: true,
      transferSequence: true,
    });
    expect(rankingPolicyFeatures(id, '1.1.0')).toEqual({
      preference: true,
      transferSequence: false,
    });
    expect(rankingPolicyFeatures(id, '1.0.0')).toEqual({
      preference: false,
      transferSequence: false,
    });
    expect(rankingPolicyFeatures(id, '9.0.0')).toBeNull();
    expect(rankingPolicyFeatures('another', version)).toBeNull();
  });
});

describe('compareRankingKeys', () => {
  it('orders by ranking score within a tier only, then by the score itself', () => {
    const key = (
      playerId: string,
      tier: RankingKey['tier'],
      score: number,
      rankingScore: number,
    ): RankingKey => ({
      playerId,
      tier,
      score,
      rankingScore,
      confidence: 'medium',
      minutes: 900,
    });
    const expected = [
      key('a', 'no_identified_barrier', 62, 67),
      key('b', 'no_identified_barrier', 66, 66),
      key('c', 'no_identified_barrier', 61, 66),
      // The largest raise does not leave the tier.
      key('d', 'needs_review', 100, 105),
      key('e', 'documented_adverse_signals', 100, 105),
    ];

    expect(expected.toReversed().toSorted(compareRankingKeys)).toEqual(
      expected,
    );
  });

  it('orders by tier, score, confidence, minutes and then player id', () => {
    const key = (overrides: Partial<RankingKey>): RankingKey => ({
      tier: 'no_identified_barrier',
      score: 50,
      // As without a preference.
      rankingScore: overrides.score ?? 50,
      confidence: 'medium',
      minutes: 900,
      playerId: 'b',
      ...overrides,
    });
    const expected = [
      key({ score: 60, confidence: 'low', minutes: 1 }),
      key({ confidence: 'high', minutes: 1 }),
      key({ minutes: 901 }),
      key({ playerId: 'B' }),
      key({ playerId: 'a' }),
      key({}),
      key({ tier: 'needs_review', score: 99 }),
      key({ tier: 'documented_adverse_signals', score: 100 }),
    ];

    expect(expected.toReversed().toSorted(compareRankingKeys)).toEqual(
      expected,
    );
    expect(compareRankingKeys(key({}), key({}))).toBe(0);
  });
});
