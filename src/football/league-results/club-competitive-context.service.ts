import { Injectable } from '@nestjs/common';
import type { FootballLeague } from '../football-data.types.js';
import { LeagueResultsReadRepository } from './league-results-read.repository.js';
import type {
    LeagueResultsListingCoverage,
    LeagueResultsSnapshotTimestamps,
    StoredLeagueResults,
} from './league-results.types.js';
import {
    CALCULATED_STANDINGS_ORDERING,
    calculateStandings,
    POINTS_FOR_DRAW,
    POINTS_FOR_LOSS,
    POINTS_FOR_WIN,
    type CalculatedStanding,
} from './league-standings.js';

/** Raised before any database work for a malformed query. */
export class InvalidCompetitiveContextQueryError extends Error {
    constructor(readonly reason: string) {
        super(`Invalid competitive context query: ${reason}`);
        this.name = 'InvalidCompetitiveContextQueryError';
    }
}

/**
 * How the standings were produced. Always calculated: an official table can
 * differ because of points deductions, awarded matches and competition rules
 * that results alone do not reveal.
 */
export interface StandingsBasis {
    kind: 'calculated_from_results';
    official: false;
    points: { win: number; draw: number; loss: number };
    ordering: readonly (typeof CALCULATED_STANDINGS_ORDERING)[number][];
    limitations: readonly string[];
}

export const CALCULATED_STANDINGS_BASIS: StandingsBasis = {
    kind: 'calculated_from_results',
    official: false,
    points: { win: POINTS_FOR_WIN, draw: POINTS_FOR_DRAW, loss: POINTS_FOR_LOSS },
    ordering: CALCULATED_STANDINGS_ORDERING,
    limitations: [
        'Calculated from stored match results; this is not the official league table.',
        'Points deductions, awarded or annulled matches and other sanctions are not reflected.',
        'Competition-specific tie-breakers (such as head-to-head records or play-offs) are not applied: clubs level on points, goal difference and goals for share a position.',
        'Only matches the provider reported as finished with both scores are counted.',
    ],
};

export interface LeagueResultsCoverage extends LeagueResultsListingCoverage {
    resultsCounted: number;
    clubsWithResults: number;
    earliestKickoffAt: Date | null;
    latestKickoffAt: Date | null;
    /** Fewest and most matches played by any club; they differ mid-round. */
    fewestClubMatches: number | null;
    mostClubMatches: number | null;
}

export interface CalculatedLeagueStandings {
    league: FootballLeague;
    season: string;
    basis: StandingsBasis;
    snapshot: LeagueResultsSnapshotTimestamps;
    coverage: LeagueResultsCoverage;
    standings: CalculatedStanding[];
}

export interface ClubCompetitiveStanding extends CalculatedStanding {
    clubsInStandings: number;
    pointsBehindLeader: number;
    /** Matches this club has played fewer than the club with the most. */
    matchesBehindMostPlayed: number;
}

export interface ClubCompetitiveContext {
    league: FootballLeague;
    season: string;
    clubId: string;
    basis: StandingsBasis;
    snapshot: LeagueResultsSnapshotTimestamps;
    coverage: LeagueResultsCoverage;
    /** Null when the club has no stored result in this league season. */
    club: ClubCompetitiveStanding | null;
}

export interface LeagueSeasonQuery {
    leagueId: string;
    season: string;
}

export interface ClubCompetitiveContextQuery extends LeagueSeasonQuery {
    clubId: string;
}

/**
 * A club's competitive position in a league season, calculated from stored
 * league results. Reads only locally stored data, and always labels the
 * result as calculated rather than official.
 */
@Injectable()
export class ClubCompetitiveContextService {
    constructor(private readonly repository: LeagueResultsReadRepository) {}

    /** Null when no results have been stored for the league season. */
    async getCalculatedStandings(
        query: LeagueSeasonQuery,
    ): Promise<CalculatedLeagueStandings | null> {
        const { leagueId, season } = normaliseLeagueSeason(query);
        const stored = await this.repository.findLeagueResults(leagueId, season);

        return stored ? buildCalculatedStandings(stored) : null;
    }

    /** Null when no results have been stored for the league season. */
    async getClubContext(
        query: ClubCompetitiveContextQuery,
    ): Promise<ClubCompetitiveContext | null> {
        const { leagueId, season } = normaliseLeagueSeason(query);
        const clubId = requireText(query.clubId, 'clubId');
        const stored = await this.repository.findLeagueResults(leagueId, season);

        return stored ? buildClubContext(stored, clubId) : null;
    }
}

/** Pure. */
export function buildCalculatedStandings(
    stored: StoredLeagueResults,
): CalculatedLeagueStandings {
    const standings = calculateStandings(stored.results);

    return {
        league: stored.league,
        season: stored.season,
        basis: CALCULATED_STANDINGS_BASIS,
        snapshot: stored.timestamps,
        coverage: buildCoverage(stored, standings),
        standings,
    };
}

/** Pure. */
export function buildClubContext(
    stored: StoredLeagueResults,
    clubId: string,
): ClubCompetitiveContext {
    return clubContextFrom(buildCalculatedStandings(stored), clubId);
}

/**
 * One club's context from standings already calculated, so that several clubs
 * of a league need only one read. Pure.
 */
export function clubContextFrom(
    calculated: CalculatedLeagueStandings,
    clubId: string,
): ClubCompetitiveContext {
    const { league, season, basis, snapshot, coverage, standings } = calculated;
    const standing = standings.find((row) => row.clubId === clubId);

    return {
        league,
        season,
        clubId,
        basis,
        snapshot,
        coverage,
        club: standing
            ? {
                  ...standing,
                  clubsInStandings: standings.length,
                  pointsBehindLeader: standings[0].points - standing.points,
                  matchesBehindMostPlayed:
                      coverage.mostClubMatches! - standing.played,
              }
            : null,
    };
}

function buildCoverage(
    stored: StoredLeagueResults,
    standings: CalculatedStanding[],
): LeagueResultsCoverage {
    const kickoffs = stored.results.map((result) => result.kickoffAt.getTime());
    const played = standings.map((row) => row.played);

    return {
        ...stored.listing,
        resultsCounted: stored.results.length,
        clubsWithResults: standings.length,
        earliestKickoffAt:
            kickoffs.length > 0 ? new Date(Math.min(...kickoffs)) : null,
        latestKickoffAt:
            kickoffs.length > 0 ? new Date(Math.max(...kickoffs)) : null,
        fewestClubMatches: played.length > 0 ? Math.min(...played) : null,
        mostClubMatches: played.length > 0 ? Math.max(...played) : null,
    };
}

function normaliseLeagueSeason(query: LeagueSeasonQuery): LeagueSeasonQuery {
    return {
        leagueId: requireText(query.leagueId, 'leagueId'),
        season: requireText(query.season, 'season'),
    };
}

function requireText(value: unknown, field: string): string {
    if (typeof value !== 'string' || value.trim().length === 0) {
        throw new InvalidCompetitiveContextQueryError(
            `${field} must be a non-empty string`,
        );
    }

    return value.trim();
}
