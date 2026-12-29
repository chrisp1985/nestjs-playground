import { describe, expect, it } from 'vitest';
import type { ApiFootballTransfer } from '../api-football.types.js';
import {
  isPlausibleDateOfBirth,
  realDate,
  transferEntries,
  transferType,
} from './evidence.mapper.js';

const transfer = (
  overrides: Partial<ApiFootballTransfer> = {},
): ApiFootballTransfer => ({
  date: '2026-07-01',
  type: '€ 10M',
  from: { id: 1, name: 'One', logoUrl: null },
  to: { id: 2, name: 'Two', logoUrl: null },
  ...overrides,
});

describe('evidence mapper', () => {
  it.each([
    ['2026-07-01', '2026-07-01'],
    ['2026-02-30', null],
    ['0000-00-00', null],
    ['2026', null],
    ['01/07/2026', null],
    [null, null],
  ])('reads the date %j as %j', (value, expected) => {
    expect(realDate(value)).toBe(expected);
  });

  it.each([
    ['Loan', 'loan'],
    ['Free', 'not_stated'],
    ['N/A', 'not_stated'],
    ['€ 10M', 'not_stated'],
    ['Back from Loan', 'not_stated'],
    [null, 'not_stated'],
  ])('reads the type %j as %s', (value, expected) => {
    expect(transferType(value)).toBe(expected);
  });

  it('keeps the text of a fee, and no figure', () => {
    const [entry] = transferEntries([transfer()]);

    expect(entry).toMatchObject({
      providerType: '€ 10M',
      transferType: 'not_stated',
    });
    expect(Object.values(entry)).not.toContain(10_000_000);
  });

  it('merges repeated entries, also if a club was renamed', () => {
    expect(
      transferEntries([
        transfer(),
        transfer({ to: { id: 2, name: 'Two FC', logoUrl: null } }),
        transfer({ type: 'Loan' }),
      ]),
    ).toHaveLength(2);
  });

  it('rejects a date of birth no player has', () => {
    expect(isPlausibleDateOfBirth('2001-02-03', '2026-12-01')).toBe(true);
    expect(isPlausibleDateOfBirth('1901-02-03', '2026-12-01')).toBe(false);
    expect(isPlausibleDateOfBirth('2026-02-03', '2026-12-01')).toBe(false);
  });
});
