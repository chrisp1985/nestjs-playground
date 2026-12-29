import { describe, expect, it } from 'vitest';
import { matchClubName, matchPlayerName, nameWords } from './name-matching.js';

describe('nameWords', () => {
  it('ignores case, accents, punctuation and apostrophes', () => {
    expect(nameWords("Jens Hjertø-Dahl O'Reilly")).toEqual([
      'jens',
      'hjerto',
      'dahl',
      'oreilly',
    ]);
  });
});

describe('matchPlayerName', () => {
  it.each([
    ['Lucá Williams-Barnett', 'Luca Williams Barnett', 'full_name'],
    ['Omar Marmoush', 'O. Marmoush', 'initial_and_last_name'],
    ['Lucá Williams-Barnett', 'L. Williams-Barnett', 'initial_and_last_name'],
    ['Murillo', 'Murillo', 'full_name'],
    ['Omar Marmoush', 'A. Marmoush', null],
    ['Omar Marmoush', 'Marmoush', null],
    ['Omar Marmoush', 'Omar Mascarell', null],
    ['Murillo', 'M. Murillo', null],
    ['', '', null],
  ])('%s and %s: %s', (name, other, expected) => {
    expect(matchPlayerName(name, other)).toBe(expected);
  });
});

describe('matchClubName', () => {
  it.each([
    ['Union Berlin', 'Union Berlin', 'same_name'],
    ['Arsenal', 'Arsenal FC', 'same_name'],
    ['Brighton & Hove Albion', 'Brighton', 'partial_name'],
    ['Arsenal', 'Arsenal W', null],
    ['Arsenal', 'Arsenal U21', null],
    ['Manchester City', 'Manchester United', null],
  ])('%s and %s: %s', (name, other, expected) => {
    expect(matchClubName(name, other)).toBe(expected);
  });
});
