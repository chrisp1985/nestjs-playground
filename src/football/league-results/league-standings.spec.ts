import { describe, expect, it } from 'vitest';
import type { LeagueResult } from './league-results.types.js';
import { calculateStandings } from './league-standings.js';

let sequence = 0;

/** A result between clubs named after their ids, e.g. "A" is "Club A". */
function result(
    home: string,
    homeScore: number,
    awayScore: number,
    away: string,
    kickoff = '2026-08-15T14:00:00Z',
): LeagueResult {
    sequence += 1;

    return {
        matchId: `M${String(sequence).padStart(3, '0')}`,
        kickoffAt: new Date(kickoff),
        homeClubId: home,
        homeClubName: `Club ${home}`,
        awayClubId: away,
        awayClubName: `Club ${away}`,
        homeScore,
        awayScore,
    };
}

const byClub = (rows: ReturnType<typeof calculateStandings>) =>
    Object.fromEntries(rows.map((row) => [row.clubId, row]));

describe('calculateStandings', () => {
    it('returns no rows for no results', () => {
        expect(calculateStandings([])).toEqual([]);
    });

    it('calculates every record field from home and away results', () => {
        const rows = byClub(
            calculateStandings([
                result('A', 3, 1, 'B'),
                result('B', 2, 2, 'A'),
                result('C', 1, 0, 'A'),
            ]),
        );

        expect(rows.A).toEqual({
            clubId: 'A',
            clubName: 'Club A',
            played: 3,
            won: 1,
            drawn: 1,
            lost: 1,
            points: 4,
            pointsPerGame: 1.33,
            goalsFor: 5,
            goalsAgainst: 4,
            goalDifference: 1,
            position: 1,
            sharesPosition: false,
        });
        expect(rows.B).toMatchObject({
            played: 2,
            won: 0,
            drawn: 1,
            lost: 1,
            points: 1,
            pointsPerGame: 0.5,
            goalsFor: 3,
            goalsAgainst: 5,
            goalDifference: -2,
        });
        expect(rows.C).toMatchObject({
            played: 1,
            won: 1,
            points: 3,
            pointsPerGame: 3,
            goalDifference: 1,
        });
    });

    it('orders by points, then goal difference, then goals for', () => {
        const rows = calculateStandings([
            // A and B: 3 points each; A has the better goal difference.
            result('A', 3, 0, 'X'),
            result('B', 1, 0, 'Y'),
            // C: 3 points, same goal difference as B but more goals.
            result('C', 2, 1, 'Z'),
            // D: 4 points from two matches.
            result('D', 1, 1, 'X'),
            result('D', 1, 0, 'Y'),
        ]);

        expect(rows.slice(0, 4).map((row) => row.clubId)).toEqual([
            'D',
            'A',
            'C',
            'B',
        ]);
        expect(rows.map((row) => row.position)).toEqual(
            rows.map((_, index) => index + 1),
        );
    });

    it('shares a position between clubs level on every ordering criterion', () => {
        const rows = calculateStandings([
            result('A', 2, 0, 'B'),
            result('C', 2, 0, 'D'),
            result('E', 1, 1, 'F'),
        ]);

        expect(
            rows.map((row) => [row.clubId, row.position, row.sharesPosition]),
        ).toEqual([
            ['A', 1, true],
            ['C', 1, true],
            ['E', 3, true],
            ['F', 3, true],
            ['B', 5, true],
            ['D', 5, true],
        ]);
    });

    it('uses the club name from its most recent result', () => {
        const rows = byClub(
            calculateStandings([
                {
                    ...result('A', 1, 0, 'B', '2026-09-01T14:00:00Z'),
                    homeClubName: 'Renamed A',
                },
                result('B', 0, 0, 'A', '2026-08-01T14:00:00Z'),
            ]),
        );

        expect(rows.A.clubName).toBe('Renamed A');
    });

    it('does not depend on the order of the results', () => {
        const results = [
            result('A', 1, 0, 'B'),
            result('B', 2, 2, 'C'),
            result('C', 0, 3, 'A'),
        ];

        expect(calculateStandings([...results].reverse())).toEqual(
            calculateStandings(results),
        );
    });
});
