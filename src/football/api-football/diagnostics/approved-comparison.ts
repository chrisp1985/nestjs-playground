import type { ApiFootballTeamPlayerPages } from '../api-football.types.js';
import type { IdentityMapping } from '../identity/identity-mapping.types.js';

export interface ApprovedComparison {
  approved: {
    playerId: string;
    name: string;
    providerId: string;
    /** Whether the latest ingested lineup of the player was for the club. */
    atClub: boolean;
    /** Not seen is only absence when every page was read. */
    outcome: 'listed' | 'not_listed' | 'unknown';
    birthDate: string | null;
    /** The dates given when there are several, which leaves it unknown. */
    conflictingBirthDates: string[];
    hasPhoto: boolean | null;
  }[];
  /** Listed players that are the counterpart of nobody yet. */
  listedWithoutApprovedMapping: number;
}

/** Compares by approved ID alone: suggests nobody, and reads no names. */
export function compareWithApproved(
  approved: readonly IdentityMapping[],
  atClub: ReadonlySet<string>,
  { players, allPagesRead }: ApiFootballTeamPlayerPages,
): ApprovedComparison {
  const listed = new Map(players.map((player) => [String(player.id), player]));
  const mapped = new Set(approved.map(({ providerId }) => providerId));

  return {
    approved: approved.map(({ canonicalId, canonicalName, providerId }) => {
      const player = listed.get(providerId);

      return {
        playerId: canonicalId,
        name: canonicalName,
        providerId,
        atClub: atClub.has(canonicalId),
        outcome: player
          ? 'listed'
          : allPagesRead === true
            ? 'not_listed'
            : 'unknown',
        birthDate: player?.birthDate ?? null,
        conflictingBirthDates: player?.conflictingBirthDates ?? [],
        hasPhoto: player ? player.photoUrl !== null : null,
      };
    }),
    listedWithoutApprovedMapping: [...listed.keys()].filter(
      (id) => !mapped.has(id),
    ).length,
  };
}
