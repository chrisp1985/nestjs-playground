import { Inject, Injectable } from '@nestjs/common';
import type { RequestAllowance } from '../api-football-request-budget.js';
import { ApiFootballClient } from '../api-football.client.js';
import { ApiFootballError } from '../api-football.errors.js';
import type {
  ApiFootballSquadPlayer,
  ApiFootballTeam,
  Observed,
} from '../api-football.types.js';
import { IdentityMappingRepository } from './identity-mapping.repository.js';
import type {
  CanonicalClub,
  CanonicalPlayer,
  IdentityMapping,
  MappingCandidate,
} from './identity-mapping.types.js';
import {
  clubWords,
  matchClubName,
  matchPlayerName,
  nameWords,
} from './name-matching.js';

/**
 * Most players a profile search may leave for a check of their transfers,
 * which costs a request each.
 */
export const MAX_PROFILE_CANDIDATES = 3;

export interface UnresolvedIdentity {
  canonicalId: string;
  name: string;
  reason: string;
}

export interface SuggestionReport {
  dryRun: boolean;
  /** Clubs or players looked at, or that would be. */
  considered: number;
  /** One corroborated candidate each, waiting for approval. */
  suggested: IdentityMapping[];
  /** Several candidates, or a name and nothing more. */
  ambiguous: IdentityMapping[];
  unresolved: UnresolvedIdentity[];
  /** What could not be looked up, and why. The run went on. */
  failed: { item: string; error: string }[];
  requestsUsed: number;
  /** Why the run ended before everything was looked at. */
  stoppedEarly: string | null;
}

interface Found {
  candidates: MappingCandidate[];
  unresolved: UnresolvedIdentity[];
}

interface Steps {
  save(found: Found): Promise<void>;
  attempt(item: string, work: () => Promise<void>): Promise<void>;
}

/**
 * Looks for the provider's counterparts of canonical clubs and players, for a
 * person to approve. It never approves anything. A name is only where the
 * search starts: without corroboration a candidate is recorded as ambiguous.
 */
@Injectable()
export class IdentitySuggestionService {
  constructor(
    @Inject(ApiFootballClient)
    private readonly client: Pick<
      ApiFootballClient,
      'searchTeams' | 'getSquad' | 'searchPlayerProfiles' | 'getTransferHistory'
    >,
    @Inject(IdentityMappingRepository)
    private readonly mappings: IdentityMappingRepository,
  ) {}

  /** One request for each club, or none in a dry run. */
  async suggestClubs(options: {
    clubIds: string[] | null;
    limit: number;
    allowance: RequestAllowance;
    dryRun: boolean;
  }): Promise<SuggestionReport> {
    const clubs = await this.mappings.findUnmappedClubs(
      options.clubIds,
      options.limit,
    );

    const label = ({ clubId, name }: CanonicalClub) => `${name} (${clubId})`;

    return this.run(
      'club',
      clubs,
      clubs.length,
      label,
      options,
      async (club) => {
        const term = clubWords(club.name).join(' ');

        if (term.length < 3) {
          return unresolvedOnly(
            [{ canonicalId: club.clubId, name: club.name }],
            'the name is too short to search for',
          );
        }

        const teams = await this.client.searchTeams(term, options.allowance);
        const candidates = clubCandidates(club, teams);

        return candidates.length > 0
          ? { candidates, unresolved: [] }
          : unresolvedOnly(
              [{ canonicalId: club.clubId, name: club.name }],
              'no team with a similar name was found',
            );
      },
    );
  }

  /**
   * One request for each club, whose mapping has to be approved first: a
   * player is corroborated by being in its squad. With `searchProfiles`,
   * players not in the squad are searched by last name and corroborated by a
   * transfer from or to the club, at up to 1 + MAX_PROFILE_CANDIDATES
   * requests each (more if the search has several pages).
   */
  async suggestPlayers(options: {
    clubIds: string[] | null;
    playerIds: string[] | null;
    searchProfiles: boolean;
    allowance: RequestAllowance;
    dryRun: boolean;
  }): Promise<SuggestionReport> {
    const players = await this.mappings.findUnmappedPlayers(options);
    const byClub = [...new Set(players.map(({ clubId }) => clubId))].map(
      (clubId) => ({
        clubId,
        members: players.filter((player) => player.clubId === clubId),
      }),
    );
    const approved = await this.mappings.list(
      'club',
      ['approved'],
      byClub.map(({ clubId }) => clubId),
    );
    const providerClubIds = new Map(
      approved.map(({ canonicalId, providerId }) => [
        canonicalId,
        Number(providerId),
      ]),
    );

    return this.run(
      'player',
      byClub,
      players.length,
      ({ clubId, members }) => `squad of ${members[0].clubName} (${clubId})`,
      options,
      async ({ clubId, members }, { save, attempt }) => {
        const teamId = providerClubIds.get(clubId);

        if (teamId === undefined) {
          return unresolvedOnly(
            members.map(({ playerId, name }) => ({
              canonicalId: playerId,
              name,
            })),
            `the club ${clubId} (${members[0].clubName}) has no approved mapping`,
          );
        }

        const squad = await this.client.getSquad(teamId, options.allowance);
        const found: Found = { candidates: [], unresolved: [] };
        const missing: CanonicalPlayer[] = [];

        for (const player of members) {
          const matches = squadCandidates(player, squad);

          found.candidates.push(
            ...matches.map((match) => ({
              ...match,
              evidence: {
                ...match.evidence,
                observedClubId: clubId,
                providerClubId: String(teamId),
              },
            })),
          );

          if (matches.length === 0) {
            missing.push(player);
          }
        }

        if (!options.searchProfiles) {
          found.unresolved.push(
            ...missing.map(({ playerId, name }) => ({
              canonicalId: playerId,
              name,
              reason: `not in the current squad of ${members[0].clubName}`,
            })),
          );

          return found;
        }

        // What the squad gave is kept even if a search below stops the run.
        await save(found);

        for (const player of missing) {
          await attempt(`${player.name} (${player.playerId})`, async () =>
            save(await this.searchPlayer(player, teamId, options)),
          );
        }

        return { candidates: [], unresolved: [] };
      },
    );
  }

  private async searchPlayer(
    player: CanonicalPlayer,
    teamId: number,
    { allowance }: { allowance: RequestAllowance },
  ): Promise<Found> {
    const none = (reason: string) =>
      unresolvedOnly(
        [{ canonicalId: player.playerId, name: player.name }],
        reason,
      );
    const term = nameWords(player.name).at(-1) ?? '';

    if (term.length < 3) {
      return none('the last name is too short to search for');
    }

    const { data, endpoint } = await this.client.searchPlayerProfiles(
      term,
      allowance,
    );
    const matches = data.flatMap((profile) => {
      const names = [
        profile.name,
        [profile.firstName, profile.lastName].filter(Boolean).join(' '),
      ].filter((name) => name !== null && name !== '');
      const match = names
        .map((name) => matchPlayerName(player.name, name!))
        .find((result) => result !== null);

      return match ? [{ profile, match }] : [];
    });

    if (matches.length === 0) {
      return none('no player with a matching name was found');
    }

    if (matches.length > MAX_PROFILE_CANDIDATES) {
      return none(
        `${matches.length} players have a matching name, too many to check`,
      );
    }

    const candidates: MappingCandidate[] = [];

    for (const { profile, match } of matches) {
      const history = await this.client.getTransferHistory(
        profile.id,
        allowance,
      );
      const playedForClub = history.data.transfers.some(
        ({ from, to }) => from.id === teamId || to.id === teamId,
      );

      candidates.push({
        canonicalId: player.playerId,
        providerId: String(profile.id),
        providerName: profile.name,
        corroborated: playedForClub,
        evidence: {
          method: 'profile_search',
          canonicalName: player.name,
          nameMatch: match,
          observedClub: player.clubName,
          observedClubId: player.clubId,
          providerClubId: String(teamId),
          transferInvolvingObservedClub: playedForClub,
          providerDateOfBirth: profile.birthDate,
          references: [endpoint, history.endpoint],
        },
      });
    }

    return { candidates, unresolved: [] };
  }

  /** Saves after every item, so that a run that is cut short loses nothing. */
  private async run<T>(
    entity: 'club' | 'player',
    items: readonly T[],
    considered: number,
    label: (item: T) => string,
    { allowance, dryRun }: { allowance: RequestAllowance; dryRun: boolean },
    find: (item: T, steps: Steps) => Promise<Found>,
  ): Promise<SuggestionReport> {
    const saved = new Map<string, IdentityMapping>();
    const unresolved: UnresolvedIdentity[] = [];
    const failed: SuggestionReport['failed'] = [];
    let stoppedEarly: string | null = null;
    const save = async (found: Found) => {
      unresolved.push(...found.unresolved);

      for (const mapping of await this.mappings.saveCandidates(
        entity,
        found.candidates,
      )) {
        saved.set(
          JSON.stringify([mapping.canonicalId, mapping.providerId]),
          mapping,
        );
      }

      const open = new Set(
        [...saved.values()].map(({ canonicalId }) => canonicalId),
      );
      const rejected = new Map(
        found.candidates
          .filter(({ canonicalId }) => !open.has(canonicalId))
          .map(({ canonicalId, evidence }) => [
            canonicalId,
            String(evidence.canonicalName),
          ]),
      );

      for (const [canonicalId, name] of rejected) {
        unresolved.push({
          canonicalId,
          name,
          reason: 'every candidate found was rejected before',
        });
      }
    };
    // One bad answer costs one item; whatever would fail them all is thrown.
    const attempt = async (item: string, work: () => Promise<void>) => {
      try {
        await work();
      } catch (error: unknown) {
        if (!(error instanceof ApiFootballError) || error.stopsRun) {
          throw error;
        }

        failed.push({ item, error: error.message });
      }
    };

    for (const item of dryRun ? [] : items) {
      try {
        await attempt(label(item), async () =>
          save(await find(item, { save, attempt })),
        );
      } catch (error: unknown) {
        if (!(error instanceof ApiFootballError)) {
          throw error;
        }

        stoppedEarly = error.message;
        break;
      }
    }

    // Read again: a later candidate can have made an earlier one ambiguous.
    const open = dryRun
      ? []
      : await this.mappings.list(
          entity,
          ['suggested', 'ambiguous'],
          [...new Set([...saved.values()].map((item) => item.canonicalId))],
        );

    return {
      dryRun,
      considered,
      suggested: open.filter(({ status }) => status === 'suggested'),
      ambiguous: open.filter(({ status }) => status === 'ambiguous'),
      unresolved,
      failed,
      requestsUsed: allowance.used,
      stoppedEarly,
    };
  }
}

function unresolvedOnly(
  items: { canonicalId: string; name: string }[],
  reason: string,
): Found {
  return {
    candidates: [],
    unresolved: items.map((item) => ({ ...item, reason })),
  };
}

/**
 * Teams with the club's name, or failing that a similar one. Corroborated
 * only by the same name together with the country of a league it plays in.
 */
export function clubCandidates(
  club: CanonicalClub,
  { data, endpoint }: Observed<ApiFootballTeam[]>,
): MappingCandidate[] {
  const matches = data
    .filter((team) => !team.national)
    .flatMap((team) => {
      const match = matchClubName(club.name, team.name);

      return match ? [{ team, match }] : [];
    });
  const exact = matches.filter(({ match }) => match === 'same_name');
  const countries = club.countries.map((name) => nameWords(name).join(' '));

  return (exact.length > 0 ? exact : matches).map(({ team, match }) => {
    const sameCountry =
      team.country !== null &&
      countries.includes(nameWords(team.country).join(' '));

    return {
      canonicalId: club.clubId,
      providerId: String(team.id),
      providerName: team.name,
      corroborated: match === 'same_name' && sameCountry,
      evidence: {
        method: 'team_search',
        canonicalName: club.name,
        nameMatch: match,
        observedLeagueCountries: club.countries,
        providerCountry: team.country,
        sameCountry,
        references: [endpoint],
      },
    };
  });
}

/** Players of the club's current squad whose name can be the player's. */
export function squadCandidates(
  player: CanonicalPlayer,
  { data, endpoint }: Observed<ApiFootballSquadPlayer[]>,
): MappingCandidate[] {
  return data.flatMap((other) => {
    const match = matchPlayerName(player.name, other.name);

    return match
      ? [
          {
            canonicalId: player.playerId,
            providerId: String(other.id),
            providerName: other.name,
            corroborated: true,
            evidence: {
              method: 'club_squad',
              canonicalName: player.name,
              nameMatch: match,
              observedClub: player.clubName,
              inCurrentSquad: true,
              observedShirtNumber: player.shirtNumber,
              providerShirtNumber: other.shirtNumber,
              // Null when either is unknown: that is not a difference.
              sameShirtNumber:
                player.shirtNumber === null || other.shirtNumber === null
                  ? null
                  : player.shirtNumber === String(other.shirtNumber),
              references: [endpoint],
            },
          },
        ]
      : [];
  });
}
