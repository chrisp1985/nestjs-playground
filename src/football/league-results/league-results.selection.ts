import type { FootballLeague } from '../football-data.types.js';
import { FINISHED_MATCH_STATUS } from '../mapping/football-data.mapper.js';
import type { PitchApiMatch } from '../providers/pitch-api.types.js';
import type {
    LeagueResult,
    LeagueResultsListingCoverage,
    LeagueResultsSnapshot,
} from './league-results.types.js';

/** An ISO 8601 timestamp that states its UTC offset. */
const OFFSET_TIMESTAMP_PATTERN =
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;

/**
 * Raised when the provider listing cannot be stored as a consistent
 * snapshot, e.g. two entries for one match that disagree.
 */
export class LeagueResultsSnapshotError extends Error {
    constructor(readonly reason: string) {
        super(`League results snapshot rejected: ${reason}`);
        this.name = 'LeagueResultsSnapshotError';
    }
}

/**
 * Reduces a played-matches listing to the results of finished matches with
 * both scores and a usable kickoff time, counting everything left out.
 * Identical duplicate entries are kept once; duplicates that disagree reject
 * the listing, since either version could be wrong. Pure.
 */
export function buildLeagueResultsSnapshot(
    league: FootballLeague,
    season: string,
    matches: PitchApiMatch[],
    fetchedAt: Date,
): LeagueResultsSnapshot {
    const byId = new Map<string, PitchApiMatch>();

    for (const match of matches) {
        const seen = byId.get(match.id);

        if (seen === undefined) {
            byId.set(match.id, match);
        } else if (!sameListing(seen, match)) {
            throw new LeagueResultsSnapshotError(
                `match ${match.id} is listed more than once with different details`,
            );
        }
    }

    const listing: LeagueResultsListingCoverage = {
        providerMatches: matches.length,
        duplicateMatches: matches.length - byId.size,
        excludedNotFinished: 0,
        excludedMissingScore: 0,
        excludedInvalidKickoff: 0,
        excludedStatuses: {},
    };
    const results: LeagueResult[] = [];

    for (const match of byId.values()) {
        if (match.status !== FINISHED_MATCH_STATUS) {
            listing.excludedNotFinished += 1;
            listing.excludedStatuses[match.status] =
                (listing.excludedStatuses[match.status] ?? 0) + 1;
            continue;
        }

        if (match.score_home === null || match.score_away === null) {
            listing.excludedMissingScore += 1;
            continue;
        }

        const kickoffAt = parseKickoff(match.time_utc);

        if (kickoffAt === null) {
            listing.excludedInvalidKickoff += 1;
            continue;
        }

        results.push({
            matchId: match.id,
            kickoffAt,
            homeClubId: match.home_team.id,
            homeClubName: match.home_team.name,
            awayClubId: match.away_team.id,
            awayClubName: match.away_team.name,
            homeScore: match.score_home,
            awayScore: match.score_away,
        });
    }

    results.sort((a, b) => compareText(a.matchId, b.matchId));

    return { league, season, fetchedAt, listing, results };
}

/** Null unless the value is a real calendar instant with a UTC offset. */
export function parseKickoff(timeUtc: string): Date | null {
    if (!OFFSET_TIMESTAMP_PATTERN.test(timeUtc)) {
        return null;
    }

    const kickoff = new Date(timeUtc);

    if (Number.isNaN(kickoff.getTime())) {
        return null;
    }

    // Date rolls impossible dates over (31 June -> 1 July); the calendar date
    // must survive a round trip in the stated offset.
    const offsetMinutes = parseOffsetMinutes(timeUtc);
    const local = new Date(kickoff.getTime() + offsetMinutes * 60_000);

    return local.toISOString().slice(0, 10) === timeUtc.slice(0, 10)
        ? kickoff
        : null;
}

function parseOffsetMinutes(timeUtc: string): number {
    if (timeUtc.endsWith('Z')) {
        return 0;
    }

    const [, sign, hours, minutes] =
        /([+-])(\d{2}):?(\d{2})$/.exec(timeUtc) ?? [];

    return (sign === '-' ? -1 : 1) * (Number(hours) * 60 + Number(minutes));
}

function sameListing(a: PitchApiMatch, b: PitchApiMatch): boolean {
    return (
        a.status === b.status &&
        a.time_utc === b.time_utc &&
        a.home_team.id === b.home_team.id &&
        a.away_team.id === b.away_team.id &&
        a.score_home === b.score_home &&
        a.score_away === b.score_away
    );
}

export function compareText(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}
