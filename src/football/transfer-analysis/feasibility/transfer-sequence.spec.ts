import { describe, expect, it } from 'vitest';
import { completedTransfer } from '../../../../test/support/recruitment-evidence.fixtures.js';
import type { CompletedTransfer } from '../recruitment-evidence/recruitment-evidence.types.js';
import { latestMove } from './transfer-sequence.js';

/** `A>B` is a transfer from A to B, and `?>B` one of unknown origin. */
const move = (
  route: string,
  overrides: Partial<CompletedTransfer> = {},
): CompletedTransfer => {
  const [from, to] = route.split('>');

  return completedTransfer({
    recordId: `${route} ${JSON.stringify(overrides)}`,
    fromClubId: from === '?' ? null : from,
    toClubId: to,
    type: 'not_stated',
    ...overrides,
  });
};

describe('latestMove', () => {
  it('finds none without transfers', () => {
    expect(latestMove([])).toBeNull();
  });

  it.each([
    ['one transfer', ['A>B'], 'B'],
    ['one of unknown origin', ['?>B'], 'B'],
    ['a loan return and a sale', ['B>A', 'A>C'], 'C'],
    ['three in a row', ['A>B', 'B>C', 'C>D'], 'D'],
    ['a repeated record', ['B>A', 'A>C', 'A>C'], 'C'],
    ['two origins of one destination', ['A>C', 'B>C'], 'C'],
  ])('resolves %s, in any order', (_label, routes, toClubId) => {
    // Records of one day carry no order, so theirs must not matter.
    const moves = routes.map((route, i) =>
      move(route, { recordId: String(i) }),
    );

    for (const listed of [moves, moves.toReversed()]) {
      expect(latestMove(listed)).toMatchObject({
        status: 'resolved',
        toClubId,
      });
    }
  });

  it.each([
    ['separate moves', ['A>B', 'C>D']],
    ['two destinations of one club', ['A>B', 'A>C']],
    ['a missing origin', ['?>A', 'A>C']],
    ['a circle', ['A>B', 'B>A']],
    ['a chain beside a circle', ['A>B', 'C>D', 'D>C']],
    ['a club visited twice', ['A>B', 'B>A', 'A>C']],
    ['a chain that is joined from elsewhere', ['A>B', 'B>C', 'D>B']],
  ])('leaves %s open', (_label, routes) => {
    const moves = routes.map((route) => move(route));

    for (const listed of [moves, moves.toReversed()]) {
      expect(latestMove(listed)).toMatchObject({
        status: 'unresolved',
        sourcesDisagree: false,
      });
    }
  });

  it('never joins the records of two sources into one chain', () => {
    expect(
      latestMove([move('B>A'), move('A>C', { source: 'Another Source' })]),
    ).toMatchObject({ status: 'unresolved', sourcesDisagree: true });
  });

  it('accepts a chain that another source ends at the same club', () => {
    expect(
      latestMove([
        move('B>A'),
        move('A>C'),
        move('A>C', { source: 'Another Source' }),
      ]),
    ).toMatchObject({ status: 'resolved', toClubId: 'C' });
  });

  it('looks at the latest date only', () => {
    expect(
      latestMove([move('A>B'), move('X>Y', { completedDate: '2026-07-09' })]),
    ).toMatchObject({ toClubId: 'B', sameDay: [{ toClubId: 'B' }] });
  });

  it.each([
    [['loan_return'], 'loan_return'],
    [['loan_return', 'not_stated'], 'loan_return'],
    [['loan_return', 'permanent'], 'disputed'],
    [['loan_return', 'loan'], 'disputed'],
    [['permanent', 'not_stated'], 'signing'],
    [['not_stated'], 'signing'],
    [['loan'], 'signing'],
  ] as const)('takes an arrival recorded as %j as %s', (types, kind) => {
    expect(
      latestMove(types.map((type) => move('B>A', { type }))),
    ).toMatchObject({ kind });
  });

  it('judges the last step of a chain, not the return before it', () => {
    expect(
      latestMove([move('B>A', { type: 'loan_return' }), move('A>C')]),
    ).toMatchObject({ toClubId: 'C', kind: 'signing' });
  });

  describe('with an earlier move of unstated type from the same club', () => {
    const earlier = move('B>A', { completedDate: '2026-06-30' });
    const back = move('B>A', { type: 'loan_return', source: 'Other' });

    it('takes it for the same return, dated differently', () => {
      expect(latestMove([earlier, back])).toMatchObject({
        kind: 'loan_return',
        signings: [],
      });
    });

    it('takes it for a signing once the player left in between', () => {
      const out = move('A>B', { completedDate: '2026-07-01', type: 'loan' });

      expect(latestMove([earlier, out, back])).toMatchObject({
        signings: [{ completedDate: '2026-06-30' }],
      });
    });

    it('takes a stated signing as one', () => {
      expect(
        latestMove([{ ...earlier, type: 'permanent' }, back]),
      ).toMatchObject({ signings: [{ type: 'permanent' }] });
    });
  });

  it.each([
    ['a day later', 'B>A', '2026-07-11', 'loan_return'],
    ['from an unknown club', '?>A', '2026-07-11', 'loan_return'],
    ['30 days later', 'B>A', '2026-08-09', 'loan_return'],
    ['31 days later', 'B>A', '2026-08-10', 'signing'],
    ['from another club', 'X>A', '2026-07-11', 'signing'],
  ])(
    'takes an unstated move after a loan return, %s, as %s',
    (_label, route, completedDate, kind) => {
      expect(
        latestMove([
          move('B>A', { type: 'loan_return', source: 'Other' }),
          move(route, { completedDate }),
        ]),
      ).toMatchObject({ completedDate, kind });
    },
  );

  it.each([
    ['2026-06-10', []],
    ['2026-06-09', [{ completedDate: '2026-06-09' }]],
  ])(
    'takes an unstated arrival of unknown origin on %s for a return only when close',
    (completedDate, signings) => {
      expect(
        latestMove([
          move('?>A', { completedDate }),
          move('B>A', { type: 'loan_return', source: 'Other' }),
        ]),
      ).toMatchObject({ kind: 'loan_return', signings });
    },
  );

  it('takes the records of one source for separate moves', () => {
    // Its loan to an unidentified club in between is not among them.
    expect(
      latestMove([
        move('?>A', { completedDate: '2026-06-20' }),
        move('?>A', { type: 'loan_return' }),
      ]),
    ).toMatchObject({
      kind: 'loan_return',
      signings: [{ completedDate: '2026-06-20' }],
    });
  });

  it('finds the latest signing by the club that a loan returns to', () => {
    const on = (completedDate: string, type: CompletedTransfer['type']) =>
      move('X>A', { completedDate, type });

    expect(
      latestMove([
        on('2024-01-01', 'permanent'),
        on('2025-01-01', 'not_stated'),
        on('2025-06-01', 'loan_return'),
        on('2025-07-01', 'loan'),
        move('X>B', { completedDate: '2025-08-01' }),
        move('B>A', { type: 'loan_return' }),
      ]),
    ).toMatchObject({ signings: [{ completedDate: '2025-01-01' }] });
  });
});
