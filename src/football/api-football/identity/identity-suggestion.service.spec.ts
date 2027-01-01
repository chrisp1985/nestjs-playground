import { describe, expect, it } from 'vitest';
import { squadCandidates } from './identity-suggestion.service.js';

describe('squadCandidates', () => {
  it.each([
    ['9', 9, true],
    ['9', 10, false],
    ['9', null, null],
    [null, 9, null],
    [null, null, null],
  ])('compares shirt %s with %s as %s', (shirtNumber, other, expected) => {
    const [candidate] = squadCandidates(
      {
        playerId: 'p_1',
        name: 'Alex Example',
        clubId: 't_1',
        clubName: 'Club',
        shirtNumber,
      },
      {
        endpoint: '/players/squads?team=42',
        observedAt: new Date('2026-01-02T00:00:00Z'),
        data: [
          {
            id: 7,
            name: 'A. Example',
            shirtNumber: other,
            age: null,
            photoUrl: null,
            birthDate: null,
            providedFields: [],
          },
        ],
      },
    );

    expect(candidate.evidence.sameShirtNumber).toBe(expected);
  });
});
