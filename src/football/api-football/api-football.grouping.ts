import type {
  ApiFootballPlayerObservations,
  ApiFootballTeamPlayer,
} from './api-football.types.js';

/*
 * Brings together what a team listing says about one player: the provider can
 * repeat a player within a page or on another. Pure, in the order listed.
 */

/**
 * One item for each player. A field missing from one entry is taken from
 * another. Different dates of birth leave it unknown, as neither is better.
 */
export function groupTeamPlayers(
  entries: readonly ApiFootballTeamPlayer[],
): ApiFootballTeamPlayer[] {
  return [...byKey(entries, ({ id }) => id).values()].map((repeats) => {
    const first = <K extends 'name' | 'firstName' | 'lastName' | 'photoUrl'>(
      field: K,
    ) => repeats.find((entry) => entry[field] !== null)?.[field] ?? null;
    const birthDates = distinct(
      repeats.flatMap(({ birthDate }) => birthDate ?? []),
    );

    return {
      id: repeats[0].id,
      name: first('name'),
      firstName: first('firstName'),
      lastName: first('lastName'),
      birthDate: birthDates.length === 1 ? birthDates[0] : null,
      conflictingBirthDates: birthDates.length > 1 ? birthDates : [],
      photoUrl: first('photoUrl'),
      statisticsTeamIds: distinct(
        repeats.flatMap(({ statisticsTeamIds }) => statisticsTeamIds),
      ),
      sources: repeats.flatMap(({ sources }) => sources),
    };
  });
}

/** One item for each player, with every observation and its own source. */
export function groupTeamTransfers(
  entries: readonly ApiFootballPlayerObservations[],
): ApiFootballPlayerObservations[] {
  return [...byKey(entries, ({ playerId }) => playerId)].map(
    ([playerId, repeats]) => ({
      playerId,
      playerName:
        repeats.find(({ playerName }) => playerName !== null)?.playerName ??
        null,
      observations: repeats.flatMap(({ observations }) => observations),
    }),
  );
}

function byKey<T>(
  items: readonly T[],
  keyOf: (item: T) => number,
): Map<number, T[]> {
  const groups = new Map<number, T[]>();

  for (const item of items) {
    const group = groups.get(keyOf(item));

    if (group) {
      group.push(item);
    } else {
      groups.set(keyOf(item), [item]);
    }
  }

  return groups;
}

function distinct<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}
