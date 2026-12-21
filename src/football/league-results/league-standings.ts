import { compareText } from './league-results.selection.js';
import type { LeagueResult } from './league-results.types.js';

export const POINTS_FOR_WIN = 3;
export const POINTS_FOR_DRAW = 1;
export const POINTS_FOR_LOSS = 0;

/** The order calculated standings are sorted by, most significant first. */
export const CALCULATED_STANDINGS_ORDERING = [
    'points',
    'goal_difference',
    'goals_for',
] as const;

/** A club's record over a set of results. */
export interface ClubRecord {
    clubId: string;
    /** As named in the club's most recent result. */
    clubName: string;
    played: number;
    won: number;
    drawn: number;
    lost: number;
    points: number;
    /** Rounded to two decimal places. */
    pointsPerGame: number;
    goalsFor: number;
    goalsAgainst: number;
    goalDifference: number;
}

export interface CalculatedStanding extends ClubRecord {
    /**
     * 1-based. Clubs level on points, goal difference and goals for share a
     * position, and the next position is skipped (1, 2, 2, 4).
     */
    position: number;
    /** True when at least one other club has the same position. */
    sharesPosition: boolean;
}

/**
 * Calculates every club's record from the results and orders them by points,
 * goal difference and goals for. Only clubs with at least one result appear.
 * No deductions or competition tie-breakers are applied. Pure.
 */
export function calculateStandings(
    results: readonly LeagueResult[],
): CalculatedStanding[] {
    const records = new Map<string, ClubRecord>();
    const nameSource = new Map<string, LeagueResult>();

    const recordFor = (clubId: string): ClubRecord => {
        let record = records.get(clubId);

        if (record === undefined) {
            record = {
                clubId,
                clubName: '',
                played: 0,
                won: 0,
                drawn: 0,
                lost: 0,
                points: 0,
                pointsPerGame: 0,
                goalsFor: 0,
                goalsAgainst: 0,
                goalDifference: 0,
            };
            records.set(clubId, record);
        }

        return record;
    };

    const nameFrom = (clubId: string, result: LeagueResult) => {
        const current = nameSource.get(clubId);

        if (current === undefined || isLater(result, current)) {
            nameSource.set(clubId, result);
        }
    };

    for (const result of results) {
        addResult(recordFor(result.homeClubId), result.homeScore, result.awayScore);
        addResult(recordFor(result.awayClubId), result.awayScore, result.homeScore);
        nameFrom(result.homeClubId, result);
        nameFrom(result.awayClubId, result);
    }

    for (const record of records.values()) {
        const source = nameSource.get(record.clubId)!;

        record.clubName =
            source.homeClubId === record.clubId
                ? source.homeClubName
                : source.awayClubName;
        record.goalDifference = record.goalsFor - record.goalsAgainst;
        record.pointsPerGame =
            Math.round((record.points / record.played) * 100) / 100;
    }

    const ordered = [...records.values()].sort(
        (a, b) =>
            compareRank(a, b) ||
            compareText(a.clubName, b.clubName) ||
            compareText(a.clubId, b.clubId),
    );

    // A league table has a few dozen clubs at most, so quadratic is fine.
    return ordered.map((record) => {
        const level = (other: ClubRecord) => compareRank(other, record) === 0;

        return {
            ...record,
            position: ordered.findIndex(level) + 1,
            sharesPosition: ordered.filter(level).length > 1,
        };
    });
}

function addResult(record: ClubRecord, scored: number, conceded: number): void {
    record.played += 1;
    record.goalsFor += scored;
    record.goalsAgainst += conceded;

    if (scored > conceded) {
        record.won += 1;
        record.points += POINTS_FOR_WIN;
    } else if (scored === conceded) {
        record.drawn += 1;
        record.points += POINTS_FOR_DRAW;
    } else {
        record.lost += 1;
        record.points += POINTS_FOR_LOSS;
    }
}

/** Negative when a ranks above b. */
function compareRank(a: ClubRecord, b: ClubRecord): number {
    return (
        b.points - a.points ||
        b.goalsFor - b.goalsAgainst - (a.goalsFor - a.goalsAgainst) ||
        b.goalsFor - a.goalsFor
    );
}

function isLater(a: LeagueResult, b: LeagueResult): boolean {
    const byTime = a.kickoffAt.getTime() - b.kickoffAt.getTime();

    return byTime > 0 || (byTime === 0 && a.matchId > b.matchId);
}
