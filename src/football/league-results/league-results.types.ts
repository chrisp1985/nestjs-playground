import type { FootballLeague } from '../football-data.types.js';

/*
 * League results, kept apart from the detailed match data in
 * football-data.types.ts. Shaped after db/init/12-football-league-results.sql.
 */

/** The final score of one finished match. */
export interface LeagueResult {
    matchId: string;
    kickoffAt: Date;
    homeClubId: string;
    homeClubName: string;
    awayClubId: string;
    awayClubName: string;
    homeScore: number;
    awayScore: number;
}

/** How the provider's listing was reduced to the stored results. */
export interface LeagueResultsListingCoverage {
    /** Entries in the provider listing, duplicates included. */
    providerMatches: number;
    /** Repeated entries for a match id, counted once each. */
    duplicateMatches: number;
    /** Matches whose status is not "finished". */
    excludedNotFinished: number;
    /** Finished matches without both scores. */
    excludedMissingScore: number;
    /** Finished, scored matches without a usable kickoff time. */
    excludedInvalidKickoff: number;
    /** Matches excluded as not finished, by provider status. */
    excludedStatuses: Record<string, number>;
}

/** Everything one ingestion run stores for a league season. */
export interface LeagueResultsSnapshot {
    league: FootballLeague;
    season: string;
    /** When the provider listing was fetched. */
    fetchedAt: Date;
    listing: LeagueResultsListingCoverage;
    /** Distinct by match id, sorted by match id. */
    results: LeagueResult[];
}

export type LeagueResultsSaveOutcome =
    | {
          status: 'stored';
          inserted: number;
          updated: number;
          unchanged: number;
          removed: number;
      }
    | {
          /** A snapshot fetched later is already stored; nothing was written. */
          status: 'stale';
          storedFetchedAt: Date;
      };

/** The stored snapshot of a league season, as read back. */
export interface StoredLeagueResults {
    league: FootballLeague;
    season: string;
    timestamps: LeagueResultsSnapshotTimestamps;
    listing: LeagueResultsListingCoverage;
    results: LeagueResult[];
}

export interface LeagueResultsSnapshotTimestamps {
    /** When the provider listing behind the stored results was fetched. */
    fetchedAt: Date;
    /** When the league season was first stored. */
    firstStoredAt: Date;
    /** When the latest snapshot was stored, whether or not anything changed. */
    storedAt: Date;
    /** When a result was last added, changed or removed. */
    resultsChangedAt: Date;
}
