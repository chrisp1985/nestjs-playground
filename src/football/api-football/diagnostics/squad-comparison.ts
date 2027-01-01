import type {
  ApiFootballSquadPlayer,
  Observed,
} from '../api-football.types.js';
import type {
  CanonicalPlayer,
  IdentityMapping,
} from '../identity/identity-mapping.types.js';
import { squadCandidates } from '../identity/identity-suggestion.service.js';

export const SQUAD_MATCH_OUTCOMES = [
  /** The approved counterpart is in the squad. */
  'approved',
  /** There is an approved counterpart, but it is not in the squad. */
  'approved_not_in_squad',
  /** One candidate, that nobody else shares: would be suggested. */
  'single_match',
  /** Would be recorded as ambiguous. */
  'ambiguous',
  'no_match',
] as const;

export type SquadMatchOutcome = (typeof SQUAD_MATCH_OUTCOMES)[number];

export interface SquadComparison {
  counts: Record<SquadMatchOutcome, number>;
  players: {
    playerId: string;
    name: string;
    shirtNumber: string | null;
    outcome: SquadMatchOutcome;
    candidates: {
      providerId: string;
      name: string | null;
      shirtNumber: number | null;
    }[];
  }[];
  /** In the squad, but no candidate or approved counterpart of anybody. */
  onlyInProviderSquad: { providerId: string; name: string }[];
}

type Pair = Pick<IdentityMapping, 'canonicalId' | 'providerId'>;

/**
 * What suggesting players from this squad would come to, without saving it.
 * Candidates are those of squadCandidates; as in saveCandidates, one that is
 * not the only one for its player on either side is ambiguous, stored
 * mappings included, and a pair that was rejected does not come back.
 */
export function compareSquad(
  players: readonly CanonicalPlayer[],
  squad: Observed<ApiFootballSquadPlayer[]>,
  stored: readonly IdentityMapping[],
): SquadComparison {
  const members = new Map(squad.data.map((item) => [String(item.id), item]));
  const approved = new Map(
    stored
      .filter(({ status }) => status === 'approved')
      .map(({ canonicalId, providerId }) => [canonicalId, providerId]),
  );
  const rejected = stored.filter(({ status }) => status === 'rejected');
  const found = players.map((player) => {
    const providerId = approved.get(player.playerId);

    return {
      player,
      pairs:
        providerId === undefined
          ? squadCandidates(player, squad).filter(
              (pair) => !rejected.some((other) => samePair(pair, other)),
            )
          : [{ canonicalId: player.playerId, providerId }],
    };
  });
  const open: Pair[] = [
    ...found.flatMap(({ pairs }) => pairs),
    ...stored.filter(({ status }) => status !== 'rejected'),
  ];
  const outcomeOf = (playerId: string, pairs: Pair[]): SquadMatchOutcome => {
    if (approved.has(playerId)) {
      return members.has(pairs[0].providerId)
        ? 'approved'
        : 'approved_not_in_squad';
    }

    if (pairs.length === 0) {
      return 'no_match';
    }

    return pairs.some((pair) => open.some((other) => competes(pair, other)))
      ? 'ambiguous'
      : 'single_match';
  };
  const results = found.map(({ player, pairs }) => ({
    playerId: player.playerId,
    name: player.name,
    shirtNumber: player.shirtNumber,
    outcome: outcomeOf(player.playerId, pairs),
    candidates: pairs.map(({ providerId }) => ({
      providerId,
      name: members.get(providerId)?.name ?? null,
      shirtNumber: members.get(providerId)?.shirtNumber ?? null,
    })),
  }));
  const matched = new Set(open.map(({ providerId }) => providerId));

  return {
    counts: Object.fromEntries(
      SQUAD_MATCH_OUTCOMES.map((outcome) => [
        outcome,
        results.filter((result) => result.outcome === outcome).length,
      ]),
    ) as Record<SquadMatchOutcome, number>,
    players: results,
    onlyInProviderSquad: [...members]
      .filter(([providerId]) => !matched.has(providerId))
      .map(([providerId, { name }]) => ({ providerId, name })),
  };
}

function samePair(one: Pair, other: Pair): boolean {
  return (
    one.canonicalId === other.canonicalId && one.providerId === other.providerId
  );
}

/** The same player on one side, and another on the other side. */
function competes(one: Pair, other: Pair): boolean {
  return (
    (one.canonicalId === other.canonicalId) !==
    (one.providerId === other.providerId)
  );
}
