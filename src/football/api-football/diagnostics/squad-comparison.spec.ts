import { describe, expect, it } from 'vitest';
import type {
  IdentityMapping,
  MappingStatus,
} from '../identity/identity-mapping.types.js';
import { compareSquad } from './squad-comparison.js';

const canonical = (playerId: string, name: string) => ({
  playerId,
  name,
  clubId: 't_1',
  clubName: 'Club',
  shirtNumber: null,
});

const squad = (...players: [number, string][]) => ({
  endpoint: '/players/squads?team=42',
  observedAt: new Date('2026-01-02T00:00:00Z'),
  data: players.map(([id, name]) => ({
    id,
    name,
    shirtNumber: null,
    age: null,
    photoUrl: null,
    birthDate: null,
    providedFields: [],
  })),
});

const mapping = (
  canonicalId: string,
  providerId: string,
  status: MappingStatus,
): IdentityMapping => ({
  canonicalId,
  canonicalName: '',
  providerId,
  providerName: null,
  status,
  evidence: {},
  reviewedBy: null,
  reviewedAt: null,
  reviewNote: null,
  updatedAt: new Date('2026-01-02T00:00:00Z'),
});

const outcomes = (...args: Parameters<typeof compareSquad>) =>
  compareSquad(...args).players.map(({ outcome }) => outcome);

describe('compareSquad', () => {
  it('matches by name, and lists who is left on either side', () => {
    const result = compareSquad(
      [canonical('p_1', 'Alex Example'), canonical('p_2', 'Gone Player')],
      squad([7, 'A. Example'], [8, 'New Signing']),
      [],
    );

    expect(result.players).toMatchObject([
      { outcome: 'single_match', candidates: [{ providerId: '7' }] },
      { outcome: 'no_match', candidates: [] },
    ]);
    expect(result.counts).toEqual({
      approved: 0,
      approved_not_in_squad: 0,
      single_match: 1,
      ambiguous: 0,
      no_match: 1,
    });
    expect(result.onlyInProviderSquad).toEqual([
      { providerId: '8', name: 'New Signing' },
    ]);
  });

  it('is ambiguous when either side has several counterparts', () => {
    expect(
      outcomes(
        [canonical('p_1', 'Alex Example'), canonical('p_2', 'Adam Example')],
        squad([7, 'A. Example']),
        [],
      ),
    ).toEqual(['ambiguous', 'ambiguous']);
    expect(
      outcomes(
        [canonical('p_1', 'Alex Example')],
        squad([7, 'A. Example'], [8, 'Alex Example']),
        [],
      ),
    ).toEqual(['ambiguous']);
  });

  it('takes an approved counterpart by id, whatever its name', () => {
    const players = [canonical('p_1', 'Alex Example')];
    const stored = [mapping('p_1', '7', 'approved')];

    expect(outcomes(players, squad([7, 'Nickname']), stored)).toEqual([
      'approved',
    ]);
    expect(outcomes(players, squad([8, 'A. Example']), stored)).toEqual([
      'approved_not_in_squad',
    ]);
  });

  it('counts stored mappings: approved ones compete, rejected ones are out', () => {
    const players = [canonical('p_1', 'Alex Example')];
    const provider = squad([7, 'A. Example']);

    expect(
      outcomes(players, provider, [mapping('p_9', '7', 'approved')]),
    ).toEqual(['ambiguous']);
    expect(
      outcomes(players, provider, [mapping('p_1', '7', 'rejected')]),
    ).toEqual(['no_match']);
  });
});
