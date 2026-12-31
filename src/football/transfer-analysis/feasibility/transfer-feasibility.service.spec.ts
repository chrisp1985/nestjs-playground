import { describe, expect, it } from 'vitest';
import {
  found,
  SEASON,
  storedLeague,
} from '../../../../test/support/competitive-context.fixtures.js';
import {
  ASSESSED_ON,
  availabilityReport,
  completedTransfer,
  feeEstimate,
  gathered,
  METHODOLOGY,
  reputation,
  rivalry,
  withheldTransfer,
} from '../../../../test/support/recruitment-evidence.fixtures.js';
import { CompetitiveContextAssessmentService } from '../competitive-context/competitive-context-assessment.service.js';
import type { RecommendationObservedClub } from '../transfer-analysis.dto.js';
import { MAX_CITED_RECORDS } from './transfer-feasibility.rules.js';
import {
  TransferFeasibilityService,
  type TransferFeasibilityInput,
} from './transfer-feasibility.service.js';
import { DEFAULT_TRANSFER_FEASIBILITY_THRESHOLDS } from './transfer-feasibility.thresholds.js';
import { checkFeasibility } from './transfer-feasibility.validation.js';

const SELLER = { clubId: 'c_seller', name: 'Seller FC' };
const OTHER = { clubId: 'c_other', name: 'Other FC' };
const observed: RecommendationObservedClub = {
  status: 'observed',
  club: SELLER,
  clubs: [SELLER],
  lastAppearanceDate: '2026-11-20',
};
const ambiguous: RecommendationObservedClub = {
  ...observed,
  status: 'ambiguous',
  club: null,
  clubs: [SELLER, OTHER],
};
const cap = (maxFeePerPlayerGbp: number | null) => ({
  maxFeePerPlayerGbp,
  excludedSellingClubIds: [],
});
const excluding = (...excludedSellingClubIds: string[]) => ({
  maxFeePerPlayerGbp: null,
  excludedSellingClubIds,
});

/** Every assessment made here must also pass the runtime consistency check. */
function assess(
  overrides: Partial<TransferFeasibilityInput> = {},
  thresholds = DEFAULT_TRANSFER_FEASIBILITY_THRESHOLDS,
) {
  const input: TransferFeasibilityInput = {
    targetClub: { clubId: 'c_target', name: 'Target FC' },
    player: { playerId: 'p_1', name: 'Player One' },
    observedClub: observed,
    evidence: gathered(),
    ...overrides,
  };
  const result = new TransferFeasibilityService(thresholds).assess(input);
  const issues: string[] = [];

  checkFeasibility(
    result,
    {
      policy: input.policy,
      ranked: true,
      legacyTransferRules: false,
      targetClubId: input.targetClub.clubId,
      playerId: input.player.playerId,
      observedClub: input.observedClub,
      competitiveContext: input.competitiveContext,
    },
    'feasibility',
    issues,
  );
  expect(issues).toEqual([]);

  return result;
}

describe('TransferFeasibilityService', () => {
  describe('excluded selling clubs', () => {
    it('is a hard restriction for the most recent observed club', () => {
      expect(assess({ policy: excluding('c_seller') }).policy).toMatchObject({
        status: 'would_be_excluded',
        appliedToSelection: true,
        flags: [
          {
            code: 'excluded_selling_club',
            strength: 'hard',
            clubIds: ['c_seller'],
            statement: expect.stringContaining('Seller FC'),
          },
        ],
      });
    });

    it('matches the id exactly, not the name', () => {
      expect(
        assess({ policy: excluding('Seller FC', 'C_SELLER') }).policy,
      ).toMatchObject({ status: 'no_restriction_found', flags: [] });
    });

    it('is only possible when one of several last clubs is excluded', () => {
      expect(
        assess({ policy: excluding('c_other'), observedClub: ambiguous })
          .policy,
      ).toMatchObject({
        status: 'needs_review',
        flags: [
          {
            code: 'possible_excluded_selling_club',
            strength: 'indicative',
            clubIds: ['c_other'],
          },
        ],
      });
    });

    it('is hard when every possible last club is excluded', () => {
      expect(
        assess({
          policy: excluding('c_other', 'c_seller'),
          observedClub: ambiguous,
        }).policy.status,
      ).toBe('would_be_excluded');
    });

    it('is possible for the destination of a later documented transfer, which never lifts an exclusion', () => {
      const evidence = gathered({
        completedTransfers: [
          completedTransfer({
            fromClubId: 'c_seller',
            toClubId: 'c_new',
            completedDate: '2026-11-25',
            asOfDate: '2026-11-26',
          }),
        ],
      });
      const added = assess({ policy: excluding('c_new'), evidence });

      expect(added.policy).toMatchObject({
        status: 'needs_review',
        flags: [{ code: 'possible_excluded_selling_club', clubIds: ['c_new'] }],
      });
      expect(added.limitations.join(' ')).toContain(
        'A move to club c_new is documented',
      );
      expect(
        assess({ policy: excluding('c_seller'), evidence }).policy.status,
      ).toBe('would_be_excluded');
    });
  });

  describe('a transfer around the last observed appearance', () => {
    const flagged = (...transfers: ReturnType<typeof completedTransfer>[]) =>
      assess({
        policy: excluding('c_new', 'c_middle'),
        evidence: gathered({ completedTransfers: transfers }),
      }).policy.flags.flatMap((flag) => flag.clubIds);
    const sale = (overrides: Parameters<typeof completedTransfer>[0]) =>
      completedTransfer({
        fromClubId: 'c_seller',
        toClubId: 'c_new',
        asOfDate: '2026-11-30',
        ...overrides,
      });

    it.each([
      ['the day before', '2026-11-19', []],
      ['the same day', '2026-11-20', ['c_new']],
      ['the day after', '2026-11-21', ['c_new']],
    ])('counts one of %s accordingly', (_label, completedDate, clubIds) => {
      expect(flagged(sale({ completedDate }))).toEqual(clubIds);
    });

    it('considers only the end of a chain, but every club of an open one', () => {
      const completedDate = '2026-11-25';
      const last = sale({
        recordId: 'last',
        completedDate,
        fromClubId: 'c_middle',
      });
      const first = sale({
        recordId: 'first',
        completedDate,
        toClubId: 'c_middle',
      });

      expect(flagged(first, last)).toEqual(['c_new']);
      expect(flagged({ ...first, fromClubId: null }, last)).toEqual([
        'c_middle',
        'c_new',
      ]);
    });
  });

  describe('fee against the maximum per player', () => {
    const evidence = gathered({ feeEstimates: [feeEstimate()] });

    it.each([
      [15_000_000, 'within_estimate', []],
      [14_999_999, 'overlaps_budget', ['fee_estimate_overlaps_cap']],
      [10_000_000, 'overlaps_budget', ['fee_estimate_overlaps_cap']],
      [9_999_999, 'above_estimate', ['fee_estimate_above_cap']],
      [0, 'above_estimate', ['fee_estimate_above_cap']],
    ])('compares £10m to £15m with %i as %s', (maximum, status, codes) => {
      const { fee, policy } = assess({ policy: cap(maximum), evidence });

      expect(fee).toMatchObject({
        status,
        reason: null,
        maxFeePerPlayerGbp: maximum,
        estimatedRangeGbp: { minGbp: 10_000_000, maxGbp: 15_000_000 },
      });
      expect(fee.statement).toContain(
        'does not establish that the transfer is affordable',
      );
      expect(policy.flags.map((flag) => flag.code)).toEqual(codes);
      // An estimate never excludes a player by itself.
      expect(policy.status).toBe(
        codes.length > 0 ? 'needs_review' : 'no_restriction_found',
      );
    });

    it('quotes the provenance of every estimate', () => {
      expect(assess({ policy: cap(1), evidence }).fee.evidence).toEqual([
        { ...feeEstimate(), use: 'used' },
      ]);
    });

    it('is unknown, not zero, without an estimate', () => {
      const { fee, policy } = assess({ policy: cap(1_000_000) });

      expect(fee).toMatchObject({
        status: 'unknown',
        reason: 'no_evidence',
        estimatedRangeGbp: null,
      });
      expect(policy).toMatchObject({
        status: 'needs_review',
        flags: [{ code: 'fee_cap_not_checked' }],
      });
    });

    it.each([
      ['2026-06-04', 'used', 'within_estimate'],
      ['2026-06-03', 'stale', 'unknown'],
      ['2026-12-02', 'future_dated', 'unknown'],
    ])('treats an estimate of %s as %s', (asOfDate, use, status) => {
      const { fee } = assess({
        policy: cap(20_000_000),
        evidence: gathered({ feeEstimates: [feeEstimate({ asOfDate })] }),
      });

      expect(fee).toMatchObject({ status, evidence: [{ use }] });
      expect(fee.reason).toBe(
        status === 'unknown' ? 'no_current_evidence' : null,
      );
    });

    it('widens the range and says so when sources conflict', () => {
      const { fee } = assess({
        policy: cap(20_000_000),
        evidence: gathered({
          feeEstimates: [
            feeEstimate(),
            feeEstimate({
              recordId: 'fee-2',
              source: 'Another Source',
              minGbp: 30_000_000,
              maxGbp: 35_000_000,
            }),
          ],
        }),
      });

      expect(fee).toMatchObject({
        status: 'overlaps_budget',
        conflictingEstimates: true,
        estimatedRangeGbp: { minGbp: 10_000_000, maxGbp: 35_000_000 },
        statement: expect.stringContaining('sources that disagree'),
      });
    });

    it("prefers a source's latest estimate over its own earlier one", () => {
      const { fee } = assess({
        policy: cap(20_000_000),
        evidence: gathered({
          feeEstimates: [
            feeEstimate({
              recordId: 'fee-old',
              asOfDate: '2026-10-01',
              minGbp: 50_000_000,
              maxGbp: 60_000_000,
            }),
            feeEstimate(),
          ],
        }),
      });

      expect(fee).toMatchObject({
        status: 'within_estimate',
        conflictingEstimates: false,
        evidence: [
          { recordId: 'fee-1', use: 'used' },
          { recordId: 'fee-old', use: 'superseded' },
        ],
      });
    });

    it('compares nothing without a requested maximum, but reports the range', () => {
      expect(assess({ evidence }).fee).toMatchObject({
        status: 'unknown',
        reason: 'no_fee_cap_requested',
        estimatedRangeGbp: { minGbp: 10_000_000 },
      });
    });

    it('separates the maximum per player from a total budget', () => {
      expect(
        assess({ policy: cap(1), evidence }).limitations.join(' '),
      ).toContain('not a total transfer budget');
    });
  });

  describe('rivalry', () => {
    it('is documented in either direction, without restricting anything', () => {
      for (const clubIds of [
        ['c_target', 'c_seller'],
        ['c_seller', 'c_target'],
      ] as [string, string][]) {
        const { signals, policy } = assess({
          policy: cap(null),
          evidence: gathered({ rivalries: [rivalry({ clubIds })] }),
        });

        expect(signals.rivalry).toMatchObject({
          status: 'documented',
          evidence: [{ recordId: 'rivalry-1', use: 'used' }],
        });
        expect(signals.rivalry.statement).toContain('does not rule one out');
        expect(policy.flags).toEqual([]);
      }
    });

    it('is unknown, not absent, without a record for both clubs', () => {
      const { rivalry: signal } = assess({
        evidence: gathered({
          rivalries: [rivalry({ clubIds: ['c_target', 'c_other'] })],
        }),
      }).signals;

      expect(signal).toMatchObject({ status: 'unknown', evidence: [] });
      expect(signal.statement).toContain('does not show that');
    });
  });

  describe('recent transfers', () => {
    const signalOf = (...transfers: ReturnType<typeof completedTransfer>[]) =>
      assess({ evidence: gathered({ completedTransfers: transfers }) }).signals
        .recentTransfer;

    it.each([
      ['2025-12-01', 'recent_transfer'],
      ['2025-11-30', 'older_transfer'],
    ])('judges a transfer completed on %s as %s', (completedDate, status) => {
      expect(signalOf(completedTransfer({ completedDate }))).toMatchObject({
        status,
        statement: expect.stringContaining(completedDate),
      });
    });

    it('uses the latest transfer', () => {
      expect(
        signalOf(
          completedTransfer({
            recordId: 'old',
            completedDate: '2024-01-10',
            toClubId: 'c_previous',
            fromClubId: null,
          }),
          completedTransfer(),
        ),
      ).toMatchObject({
        status: 'recent_transfer',
        evidence: [
          { recordId: 'old', use: 'superseded' },
          { recordId: 'transfer-1', use: 'used' },
        ],
      });
    });

    it.each(['permanent', 'loan', 'not_stated'] as const)(
      'counts a recent move of type %s',
      (type) => {
        expect(signalOf(completedTransfer({ type })).status).toBe(
          'recent_transfer',
        );
      },
    );

    it('does not rely on a record dated after the assessment', () => {
      expect(
        signalOf(
          completedTransfer({
            completedDate: '2026-12-02',
            asOfDate: '2026-12-02',
          }),
        ),
      ).toMatchObject({
        status: 'unknown',
        reason: 'no_current_evidence',
        evidence: [{ use: 'future_dated' }],
      });
    });

    it('relies on no destination when sources conflict', () => {
      expect(
        signalOf(
          completedTransfer(),
          completedTransfer({ recordId: 'transfer-2', toClubId: 'c_other' }),
        ).status,
      ).toBe('conflicting');
    });

    it('takes a loan return for no signing', () => {
      const signal = signalOf(completedTransfer({ type: 'loan_return' }));

      expect(signal).toMatchObject({ status: 'loan_return', reason: null });
      expect(signal.statement).toContain('return from loan to Seller FC');
      expect(signal.statement).not.toContain('reluctant');
    });

    it.each([
      ['2025-12-01', 'recent_transfer', 'used'],
      ['2025-11-30', 'loan_return', 'used'],
    ])(
      'after a loan return, judges the signing on %s before it as %s',
      (completedDate, status, use) => {
        const signal = signalOf(
          completedTransfer({ recordId: 'signing', completedDate }),
          completedTransfer({
            recordId: 'out',
            completedDate: '2026-01-10',
            fromClubId: 'c_seller',
            toClubId: 'c_borrower',
            type: 'loan',
          }),
          completedTransfer({ recordId: 'return', type: 'loan_return' }),
        );

        expect(signal.status).toBe(status);
        expect(
          Object.fromEntries(
            signal.evidence.map((item) => [item.recordId, item.use]),
          ),
        ).toEqual({ signing: use, out: 'superseded', return: 'used' });
        expect(signal.statement.includes(`on ${completedDate}`)).toBe(
          status === 'recent_transfer',
        );
      },
    );

    it('leaves open whether it was a loan return when records disagree', () => {
      const signal = signalOf(
        completedTransfer({ type: 'loan_return' }),
        completedTransfer({
          recordId: 'transfer-2',
          source: 'Another Source',
          type: 'permanent',
        }),
      );

      expect(signal.status).toBe('conflicting');
      expect(signal.statement).toContain('disagree on whether');
    });

    const returned = completedTransfer({
      recordId: 'return',
      fromClubId: 'c_borrower',
      toClubId: 'c_parent',
      type: 'loan_return',
    });
    const sold = completedTransfer({
      recordId: 'sale',
      fromClubId: 'c_parent',
      toClubId: 'c_seller',
    });

    it('follows a loan return and a sale of one day to the buyer', () => {
      const signal = signalOf(sold, returned);

      expect(signal).toMatchObject({
        status: 'recent_transfer',
        evidence: [{ use: 'used' }, { use: 'used' }],
      });
      expect(signal.statement).toContain('permanent transfer to Seller FC');
    });

    it('relies on no order that one source does not establish', () => {
      const signal = signalOf({ ...returned, fromClubId: null }, sold);

      expect(signal.status).toBe('conflicting');
      expect(signal.statement).toContain('do not establish their order');
    });

    it('is old after the window, whatever the destination', () => {
      const signal = signalOf(
        ...[returned, { ...sold, fromClubId: 'c_elsewhere' }].map((item) => ({
          ...item,
          completedDate: '2021-07-01',
        })),
      );

      expect(signal.status).toBe('older_transfer');
      expect(signal.statement).toContain('no destination is relied on');
    });

    it.each([
      ['2026-07-09', 'recent_transfer'],
      ['2026-07-10', 'conflicting'],
      ['2026-07-11', 'conflicting'],
    ])(
      'with a transfer to an unidentified club on %s, is %s',
      (completedDate, status) => {
        const { signals, limitations } = assess({
          evidence: gathered({
            completedTransfers: [completedTransfer()],
            withheldTransfers: [
              withheldTransfer({ completedDate }),
              withheldTransfer({
                recordId: 'other',
                playerId: 'p_2',
                completedDate: '2026-11-01',
              }),
              // Neither says where the player is.
              withheldTransfer({ recordId: 'undated', completedDate: null }),
              withheldTransfer({
                recordId: 'known',
                toClubId: 'c_1',
                completedDate: '2026-07-20',
              }),
            ],
          }),
        });

        expect(signals.recentTransfer.status).toBe(status);
        expect(limitations.join(' ')).not.toContain('left out');

        if (status === 'conflicting') {
          expect(signals.recentTransfer).toMatchObject({
            reason: 'later_transfer_unidentified',
            statement: expect.stringContaining(
              `held, on ${completedDate}, but the club`,
            ),
            evidence: [{ recordId: 'transfer-1', use: 'used' }],
          });
        }
      },
    );

    it.each([
      ['an old one', [completedTransfer({ completedDate: '2021-07-01' })]],
      ['none', []],
    ])(
      'after %s, is unknown with a later unidentified transfer, and gives its date',
      (_label, completedTransfers) => {
        const { recentTransfer } = assess({
          evidence: gathered({
            completedTransfers,
            withheldTransfers: [
              withheldTransfer({ completedDate: '2026-07-10' }),
            ],
          }),
        }).signals;

        expect(recentTransfer).toMatchObject({
          status: 'unknown',
          reason: 'later_transfer_unidentified',
          statement: expect.stringContaining('dated 2026-07-10'),
        });
        expect(recentTransfer.evidence).toHaveLength(completedTransfers.length);
      },
    );

    it('keeps a possible exclusion beside an unidentified transfer', () => {
      const { policy } = assess({
        policy: excluding('c_new'),
        evidence: gathered({
          completedTransfers: [
            completedTransfer({
              fromClubId: 'c_seller',
              toClubId: 'c_new',
              completedDate: '2026-11-25',
              asOfDate: '2026-11-26',
            }),
          ],
          withheldTransfers: [
            withheldTransfer({ completedDate: '2026-11-25' }),
          ],
        }),
      });

      expect(policy.flags).toMatchObject([
        { code: 'possible_excluded_selling_club', clubIds: ['c_new'] },
      ]);
    });

    it('quotes both records of one loan return that are dated differently', () => {
      const signal = signalOf(
        completedTransfer({ recordId: 'a', type: 'loan_return' }),
        completedTransfer({
          recordId: 'b',
          source: 'Another Source',
          type: 'not_stated',
          completedDate: '2026-07-11',
        }),
      );

      expect(signal).toMatchObject({
        status: 'loan_return',
        evidence: [{ use: 'used' }, { use: 'used' }],
      });
      expect(signal.statement).toContain('return from loan to Seller FC');
    });

    it('says that a loan before a loan return is no signing', () => {
      const signal = signalOf(
        completedTransfer({
          recordId: 'loan',
          type: 'loan',
          completedDate: '2026-02-01',
        }),
        completedTransfer({ recordId: 'return', type: 'loan_return' }),
      );

      expect(signal.status).toBe('loan_return');
      expect(signal.statement).toContain('other than on loan');
    });

    it('keeps the latest transfer, however old its record', () => {
      const newerRecords = Array.from({ length: MAX_CITED_RECORDS }, (_, i) =>
        completedTransfer({
          recordId: `old-${i}`,
          completedDate: `20${10 + i}-07-01`,
          asOfDate: '2026-11-30',
        }),
      );
      const signal = signalOf(
        ...newerRecords,
        completedTransfer({ asOfDate: '2026-07-11' }),
      );

      expect(signal.status).toBe('recent_transfer');
      expect(signal.evidence).toHaveLength(MAX_CITED_RECORDS);
    });

    it('infers no signing date from observed matches', () => {
      expect(signalOf()).toMatchObject({
        status: 'unknown',
        reason: 'no_evidence',
        statement: expect.stringContaining(
          'not inferred from observed matches',
        ),
      });
    });
  });

  describe('availability', () => {
    const signalOf = (...reports: ReturnType<typeof availabilityReport>[]) =>
      assess({ evidence: gathered({ availabilityReports: reports }) }).signals
        .availability;

    it.each(['reported_available', 'reported_unavailable'] as const)(
      'passes on a report of %s as a report',
      (availability) => {
        const signal = signalOf(availabilityReport({ availability }));

        expect(signal.status).toBe(availability);
        expect(signal.statement).toContain('Synthetic Source');
      },
    );

    it('prefers neither of two conflicting current reports', () => {
      expect(
        signalOf(
          availabilityReport(),
          availabilityReport({
            recordId: 'availability-2',
            source: 'Another Source',
            availability: 'reported_unavailable',
          }),
        ).status,
      ).toBe('conflicting');
    });

    it('does not rely on a stale report', () => {
      expect(
        signalOf(availabilityReport({ asOfDate: '2026-09-01' })),
      ).toMatchObject({
        status: 'unknown',
        reason: 'no_current_evidence',
        evidence: [{ use: 'stale' }],
      });
    });
  });

  describe('reputation', () => {
    const target = (score: number, overrides = {}) =>
      reputation({
        recordId: `target-${score}`,
        clubId: 'c_target',
        score,
        ...overrides,
      });
    const signalOf = (...scores: ReturnType<typeof reputation>[]) =>
      assess({ evidence: gathered({ reputationAssessments: scores }) }).signals
        .reputation;

    it.each([
      [60, 'target_materially_lower'],
      [61, 'no_material_difference'],
      [79, 'no_material_difference'],
      [80, 'target_materially_higher'],
    ])("compares %i with the seller's 70 as %s", (score, status) => {
      expect(signalOf(reputation(), target(score))).toMatchObject({
        status,
        statement: expect.stringContaining('Synthetic Index 1'),
      });
    });

    it.each([{ methodologyId: 'another-index' }, { version: '2' }])(
      'does not compare scores across %j',
      (difference) => {
        expect(
          signalOf(
            reputation(),
            target(10, { methodology: { ...METHODOLOGY, ...difference } }),
          ),
        ).toMatchObject({
          status: 'unknown',
          reason: 'different_methodologies',
          evidence: [{ use: 'not_comparable' }, { use: 'not_comparable' }],
        });
      },
    );

    it('is conflicting when methodologies disagree', () => {
      const methodology = { ...METHODOLOGY, methodologyId: 'another-index' };

      expect(
        signalOf(
          reputation(),
          target(50),
          reputation({ recordId: 's2', score: 20, methodology }),
          target(90, { methodology }),
        ).status,
      ).toBe('conflicting');
    });

    it('is missing evidence with a score for one club only', () => {
      expect(signalOf(reputation())).toMatchObject({
        status: 'unknown',
        reason: 'no_evidence',
        evidence: [{ use: 'not_comparable' }],
      });
    });

    it('does not compare a stale score', () => {
      expect(
        signalOf(reputation({ asOfDate: '2025-01-01' }), target(50)),
      ).toMatchObject({ status: 'unknown', reason: 'no_current_evidence' });
    });
  });

  describe('sporting step down', () => {
    const contextOf = (target: string, seller: string, sellerLeague = 'l_1') =>
      new CompetitiveContextAssessmentService().assess({
        season: SEASON,
        target: {
          status: 'resolved',
          club: { clubId: 'c_target', name: 'Target FC' },
          league: { leagueId: 'l_1', name: null },
        },
        candidate: {
          status: 'resolved',
          club: SELLER,
          league: { leagueId: sellerLeague, name: null },
        },
        standings: new Map([
          [
            'l_1',
            found(storedLeague('l_1', { c_target: target, c_seller: seller })),
          ],
          ['l_2', found(storedLeague('l_2', { c_seller: seller }))],
        ]),
      });

    it.each([
      // 1.0 against 1.3 points per game: exactly the default threshold.
      ['DDDDDDDDDD', 'WWDDDDDDLD', 'material_step_down'],
      ['DDDDDDDDDD', 'WDDDDDDDDD', 'minor_step_down'],
      ['WWWWW', 'LLLLL', 'not_indicated'],
    ])('grades %s against %s as %s', (target, seller, status) => {
      expect(
        assess({ competitiveContext: contextOf(target, seller) }).signals
          .sporting.status,
      ).toBe(status);
    });

    it('uses the configured threshold, and reports it', () => {
      const result = assess(
        { competitiveContext: contextOf('DDDDDDDDDD', 'WDDDDDDDDD') },
        {
          ...DEFAULT_TRANSFER_FEASIBILITY_THRESHOLDS,
          materialPointsPerGameDifference: 0.2,
        },
      );

      expect(result.signals.sporting.status).toBe('material_step_down');
      expect(result.thresholds.materialPointsPerGameDifference).toBe(0.2);
    });

    it('is not assessed across leagues or without a context', () => {
      expect(
        assess({ competitiveContext: contextOf('LLLLL', 'WWWWW', 'l_2') })
          .signals.sporting.status,
      ).toBe('not_assessed');
      expect(assess().signals.sporting.status).toBe('not_assessed');
    });
  });

  it('assesses nothing about an ambiguous selling club, but still the player', () => {
    const { signals } = assess({
      observedClub: ambiguous,
      evidence: gathered({
        rivalries: [rivalry()],
        reputationAssessments: [
          reputation(),
          reputation({ recordId: 'r2', clubId: 'c_target' }),
        ],
        availabilityReports: [availabilityReport()],
      }),
    });

    expect(signals.rivalry).toMatchObject({
      reason: 'ambiguous_club',
      evidence: [],
    });
    expect(signals.reputation).toMatchObject({
      reason: 'ambiguous_club',
      evidence: [],
    });
    expect(signals.availability.status).toBe('reported_available');
  });

  it("ignores other players' evidence, and the order of records", () => {
    const records = {
      feeEstimates: [
        feeEstimate(),
        feeEstimate({ recordId: 'fee-2', source: 'Another Source' }),
        feeEstimate({ recordId: 'other', playerId: 'p_2', minGbp: 1 }),
      ],
    };
    const result = assess({ policy: cap(1), evidence: gathered(records) });

    expect(result.fee.evidence).toHaveLength(2);
    expect(
      assess({
        policy: cap(1),
        evidence: gathered({ feeEstimates: records.feeEstimates.toReversed() }),
      }),
    ).toEqual(result);
  });

  it('considers a bounded number of records, and says so', () => {
    const result = assess({
      evidence: gathered({
        feeEstimates: Array.from({ length: MAX_CITED_RECORDS + 1 }, (_, i) =>
          feeEstimate({ recordId: `fee-${i}`, source: `Source ${i}` }),
        ),
      }),
    });

    expect(result.fee.evidence).toHaveLength(MAX_CITED_RECORDS);
    expect(result.limitations.join(' ')).toContain('most recent records');
  });

  it('gives no overall probability, score or verdict', () => {
    const result = assess({ policy: cap(1) });

    expect(Object.keys(result).toSorted()).toEqual([
      'assessedOn',
      'basis',
      'fee',
      'limitations',
      'policy',
      'signals',
      'thresholds',
    ]);
    expect(result.assessedOn).toBe(ASSESSED_ON);
  });

  it.each([
    { materialPointsPerGameDifference: 0 },
    { feeEstimateMaxAgeDays: 1.5 },
    { recentTransferWindowDays: Number.NaN },
  ])('refuses the thresholds %j when constructed', (thresholds) => {
    expect(
      () =>
        new TransferFeasibilityService({
          ...DEFAULT_TRANSFER_FEASIBILITY_THRESHOLDS,
          ...thresholds,
        }),
    ).toThrow(Object.keys(thresholds)[0]);
  });
});
