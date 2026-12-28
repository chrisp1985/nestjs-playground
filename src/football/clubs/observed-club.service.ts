import { Injectable } from '@nestjs/common';
import type { FootballClub } from '../football-data.types.js';
import { requiredId } from '../recruitment/transfer-candidate.validation.js';
import { ObservedClubRepository } from './observed-club.repository.js';

export interface ObservedClubQuery {
  leagueId: string;
  season: string;
}

/** Raised before any database work for a malformed query. */
export class InvalidObservedClubQueryError extends Error {
  constructor(readonly issues: readonly string[]) {
    super(`Invalid club query: ${issues.join('; ')}`);
    this.name = 'InvalidObservedClubQueryError';
  }
}

/**
 * The clubs observed in a league's ingested matches for a season, e.g. to
 * choose the recruiting club of a transfer analysis. An unknown league or
 * season gives an empty list.
 */
@Injectable()
export class ObservedClubService {
  constructor(private readonly repository: ObservedClubRepository) {}

  async list(input: {
    leagueId?: unknown;
    season?: unknown;
  }): Promise<FootballClub[]> {
    const query = validateObservedClubQuery(input);

    return this.repository.findByLeagueAndSeason(query.leagueId, query.season);
  }

  /** The ids that are not in the local club catalogue, in the given order. */
  async unknownIds(clubIds: readonly string[]): Promise<string[]> {
    if (clubIds.length === 0) {
      return [];
    }

    const known = new Set(await this.repository.findKnownIds(clubIds));

    return clubIds.filter((clubId) => !known.has(clubId));
  }
}

export function validateObservedClubQuery(input: {
  leagueId?: unknown;
  season?: unknown;
}): ObservedClubQuery {
  const issues: string[] = [];
  const leagueId = requiredId(input.leagueId, 'leagueId', issues);
  const season = requiredId(input.season, 'season', issues);

  if (leagueId === null || season === null) {
    throw new InvalidObservedClubQueryError(issues);
  }

  return { leagueId, season };
}
