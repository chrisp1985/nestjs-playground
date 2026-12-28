import { buildCalculatedStandings } from '../../src/football/league-results/club-competitive-context.service.js';
import type {
  LeagueResult,
  LeagueResultsListingCoverage,
  StoredLeagueResults,
} from '../../src/football/league-results/league-results.types.js';
import type { LeagueStandingsLookup } from '../../src/football/transfer-analysis/competitive-context/league-standings-evidence.service.js';

/* Synthetic league results for the competitive context tests. */

export const SEASON = '2026/2027';

/** A club's results: W, D or L per match, each against its own opponent. */
export type Form = Record<string, string>;

/**
 * Stored results in which each club has exactly the given form. Opponents are
 * filler clubs that play once each, so they never affect a club's record.
 */
export function storedLeague(
  leagueId: string,
  form: Form,
  listing: Partial<LeagueResultsListingCoverage> = {},
): StoredLeagueResults {
  const results: LeagueResult[] = Object.entries(form).flatMap(
    ([clubId, outcomes]) =>
      [...outcomes].map((outcome, index) => ({
        matchId: `${leagueId}_${clubId}_${index}`,
        kickoffAt: new Date(Date.UTC(2026, 7, index + 1, 15)),
        homeClubId: clubId,
        homeClubName: `Club ${clubId}`,
        awayClubId: `${clubId}_opponent_${index}`,
        awayClubName: `Opponent ${index} of ${clubId}`,
        homeScore: outcome === 'W' ? 2 : 1,
        awayScore: outcome === 'L' ? 2 : 1,
      })),
  );
  const at = new Date('2026-12-01T12:00:00Z');

  return {
    league: { leagueId, name: `League ${leagueId}`, country: null },
    season: SEASON,
    timestamps: {
      fetchedAt: at,
      firstStoredAt: at,
      storedAt: at,
      resultsChangedAt: at,
    },
    listing: {
      providerMatches: results.length,
      duplicateMatches: 0,
      excludedNotFinished: 0,
      excludedMissingScore: 0,
      excludedInvalidKickoff: 0,
      excludedStatuses: {},
      ...listing,
    },
    results,
  };
}

export function found(stored: StoredLeagueResults): LeagueStandingsLookup {
  return { status: 'found', standings: buildCalculatedStandings(stored) };
}
