import { describe, expect, it } from 'vitest';
import {
    CARRYING_KEYS,
    CREATION_KEYS,
    PASSING_KEYS,
    PLAYER_CREATION_KEYS,
    PLAYER_DEFENDING_KEYS,
    POSSESSION_VALUE_KEYS,
    TEAM_DEFENDING_KEYS,
    TEMPO_KEYS,
    TERRITORY_KEYS,
    type PitchApiAdvancedPlayerStats,
    type PitchApiAdvancedTeamStats,
    type PitchApiLineupPlayer,
    type PitchApiLineupSide,
    type PitchApiLineupSubstitute,
    type PitchApiMetricGroup,
    type PitchApiPlayerStatsEntry,
    type PitchApiStandardStatGroup,
} from '../providers/pitch-api.types.js';
import {
    FootballDataMapper,
    FootballDataMappingError,
    type PitchApiMatchDetails,
} from './football-data.mapper.js';

const HOME = 't_home';
const AWAY = 't_away';

function metrics<const Keys extends readonly string[]>(
    keys: Keys,
    value: number | null = 1,
): PitchApiMetricGroup<Keys> {
    return Object.fromEntries(
        keys.map((key) => [key, value]),
    ) as PitchApiMetricGroup<Keys>;
}

function lineupPlayer(
    playerId: string,
    overrides: Partial<PitchApiLineupPlayer> = {},
): PitchApiLineupPlayer {
    return {
        player_id: playerId,
        name: `Name ${playerId}`,
        shirt_number: '7',
        position_id: 105,
        is_captain: false,
        pitch_x: 0.87,
        pitch_y: 0.5,
        ...overrides,
    };
}

function lineupSide(
    starters: PitchApiLineupPlayer[],
    subs: PitchApiLineupSubstitute[] = [],
    overrides: Partial<PitchApiLineupSide> = {},
): PitchApiLineupSide {
    return {
        formation: '4-3-3',
        confirmed: true,
        coach: { name: 'Coach' },
        starters,
        subs,
        ...overrides,
    };
}

type StandardValues = Record<string, number | null>;

/** Builds the provider's grouped stats from `{ machine_key: value }`. */
function standardGroups(
    topStats: StandardValues,
    attack: StandardValues = {},
): PitchApiStandardStatGroup[] {
    const group = (
        key: string,
        title: string,
        values: StandardValues,
    ): PitchApiStandardStatGroup => ({
        key,
        title,
        stats: Object.fromEntries(
            Object.entries(values).map(([statKey, value]) => [
                `Label ${statKey}`,
                {
                    key: statKey,
                    stat: {
                        type: Number.isInteger(value) ? 'integer' : 'double',
                        value,
                    },
                },
            ]),
        ),
    });

    return [
        group('top_stats', 'Top stats', topStats),
        group('attack', 'Attack', attack),
    ];
}

function standardEntry(
    playerId: string,
    teamId: string,
    stats: PitchApiStandardStatGroup[],
    overrides: Partial<PitchApiPlayerStatsEntry['player']> = {},
): PitchApiPlayerStatsEntry {
    return {
        player: {
            id: playerId,
            name: `Name ${playerId}`,
            position_id: null,
            image_url: `https://example.com/${playerId}.png`,
            ...overrides,
        },
        team_id: teamId,
        stats,
    };
}

function advancedTeam(id: string): PitchApiAdvancedTeamStats {
    return {
        team: { id, name: `Advanced ${id}` },
        actions: 884,
        possession_value: metrics(POSSESSION_VALUE_KEYS),
        passing: metrics(PASSING_KEYS),
        carrying: metrics(CARRYING_KEYS),
        creation: {
            ...metrics(CREATION_KEYS),
            sca_breakdown: { pass_live: 36, shot: 0 },
        },
        defending: metrics(TEAM_DEFENDING_KEYS),
        territory: metrics(TERRITORY_KEYS),
        tempo: metrics(TEMPO_KEYS),
    };
}

function advancedPlayer(
    playerId: string,
    teamId: string,
    minutesPlayed: number | null,
): PitchApiAdvancedPlayerStats {
    return {
        player: { id: playerId, name: `Name ${playerId}`, shirt_number: 7 },
        team_id: teamId,
        minutes_played: minutesPlayed,
        actions: 41,
        possession_value: metrics(POSSESSION_VALUE_KEYS),
        passing: metrics(PASSING_KEYS),
        carrying: metrics(CARRYING_KEYS),
        creation: {
            ...metrics(PLAYER_CREATION_KEYS),
            sca_breakdown: {},
        },
        defending: metrics(PLAYER_DEFENDING_KEYS),
        goalkeeping: null,
    };
}

/**
 * A finished match with two players per side:
 * - p_h1 (home starter): standard and advanced statistics
 * - p_h2 (home sub): empty standard statistics, no advanced record
 * - p_a1 (away starter): standard and advanced statistics
 * - p_a2 (away sub): standard statistics only
 */
function buildDetails(): PitchApiMatchDetails {
    const homeTeam = {
        id: HOME,
        name: 'Home FC',
        image_url: 'https://example.com/home.png',
    };
    const awayTeam = { id: AWAY, name: 'Away FC', image_url: null };

    return {
        leagueId: 'l_1',
        season: '2026/2027',
        match: {
            id: 'm_1',
            date: '2026-08-21',
            time_utc: '2026-08-21T19:00:00Z',
            status: 'finished',
            home_team: homeTeam,
            away_team: awayTeam,
            score_home: 3,
            score_away: 0,
        },
        lineups: {
            match_id: 'm_1',
            home_team: homeTeam,
            away_team: { ...awayTeam, image_url: 'https://example.com/away.png' },
            home: lineupSide(
                [lineupPlayer('p_h1', { is_captain: true })],
                [lineupPlayer('p_h2', { pitch_x: 0, pitch_y: 0 })],
            ),
            away: lineupSide(
                [lineupPlayer('p_a1')],
                [lineupPlayer('p_a2')],
                { formation: '5-4-1', coach: null, confirmed: null },
            ),
        },
        playerStats: [
            standardEntry(
                'p_h1',
                HOME,
                standardGroups(
                    {
                        minutes_played: 90,
                        goals: 2,
                        assists: 0,
                        rating_title: 8.4,
                        expected_goals: 1.32,
                        expected_assists: 0.08,
                    },
                    { touches: 67 },
                ),
            ),
            standardEntry('p_h2', HOME, []),
            standardEntry(
                'p_a1',
                AWAY,
                standardGroups({
                    minutes_played: 90,
                    goals: 0,
                    assists: 0,
                    rating_title: 6.1,
                }),
            ),
            standardEntry(
                'p_a2',
                AWAY,
                standardGroups({ minutes_played: 14, rating_title: null }),
            ),
        ],
        advancedStats: {
            match_id: 'm_1',
            teams: [advancedTeam(HOME), advancedTeam(AWAY)],
        },
        advancedPlayerStats: {
            match_id: 'm_1',
            sorted_by: 'possession_value.vaep_total',
            players: [
                advancedPlayer('p_a1', AWAY, 94),
                advancedPlayer('p_h1', HOME, 94),
            ],
        },
    };
}

const mapper = new FootballDataMapper();

function map(details: PitchApiMatchDetails) {
    return mapper.mapPitchApiMatch(details).dataset;
}

function statsFor(details: PitchApiMatchDetails, playerId: string) {
    return map(details).playerStats.find((row) => row.playerId === playerId);
}

function expectMappingError(
    details: PitchApiMatchDetails,
    reason: string | RegExp,
): void {
    let caught: unknown;

    try {
        map(details);
    } catch (error) {
        caught = error;
    }

    expect(caught).toBeInstanceOf(FootballDataMappingError);
    expect((caught as FootballDataMappingError).matchId).toBe('m_1');
    expect((caught as FootballDataMappingError).reason).toMatch(reason);
}

describe('FootballDataMapper', () => {
    describe('successful mapping', () => {
        it('maps the match', () => {
            expect(map(buildDetails()).match).toEqual({
                matchId: 'm_1',
                leagueId: 'l_1',
                season: '2026/2027',
                kickoffAt: new Date('2026-08-21T19:00:00.000Z'),
                status: 'finished',
                homeClubId: HOME,
                awayClubId: AWAY,
                homeScore: 3,
                awayScore: 0,
            });
        });

        it('maps clubs, filling a missing image URL from another source', () => {
            expect(map(buildDetails()).clubs).toEqual([
                {
                    clubId: HOME,
                    name: 'Home FC',
                    imageUrl: 'https://example.com/home.png',
                },
                {
                    clubId: AWAY,
                    name: 'Away FC',
                    imageUrl: 'https://example.com/away.png',
                },
            ]);
        });

        it('maps each player once, with the image URL from standard statistics', () => {
            const { players } = map(buildDetails());

            expect(players.map((player) => player.playerId)).toEqual([
                'p_h1',
                'p_h2',
                'p_a1',
                'p_a2',
            ]);
            expect(players[0]).toEqual({
                playerId: 'p_h1',
                name: 'Name p_h1',
                imageUrl: 'https://example.com/p_h1.png',
            });
        });

        it('maps team statistics with formations, coaches and advanced stats', () => {
            const [home, away] = map(buildDetails()).teamStats;

            expect(home).toMatchObject({
                matchId: 'm_1',
                clubId: HOME,
                formation: '4-3-3',
                coachName: 'Coach',
                lineupConfirmed: true,
            });
            expect(home.advancedStats).toMatchObject({
                actions: 884,
                creation: { sca_breakdown: { pass_live: 36, shot: 0 } },
                territory: { possession_pct: 1 },
            });
            expect(home.advancedStats).not.toHaveProperty('team');
            expect(away).toMatchObject({
                clubId: AWAY,
                formation: '5-4-1',
                coachName: null,
                lineupConfirmed: null,
            });
        });

        it('maps lineups with starter flags and the side club', () => {
            const { lineups } = map(buildDetails());

            expect(lineups).toHaveLength(4);
            expect(lineups[0]).toEqual({
                matchId: 'm_1',
                playerId: 'p_h1',
                clubId: HOME,
                isStarter: true,
                positionId: 105,
                shirtNumber: '7',
                isCaptain: true,
                pitchX: 0.87,
                pitchY: 0.5,
            });
            expect(
                lineups.map(({ playerId, clubId, isStarter }) => [
                    playerId,
                    clubId,
                    isStarter,
                ]),
            ).toEqual([
                ['p_h1', HOME, true],
                ['p_h2', HOME, false],
                ['p_a1', AWAY, true],
                ['p_a2', AWAY, false],
            ]);
        });

        it('extracts dedicated metrics and keeps the full statistics', () => {
            const row = statsFor(buildDetails(), 'p_h1');

            expect(row).toMatchObject({
                matchId: 'm_1',
                playerId: 'p_h1',
                clubId: HOME,
                minutesPlayed: 90,
                advancedMinutesPlayed: 94,
                goals: 2,
                assists: 0,
                rating: 8.4,
                expectedGoals: 1.32,
                expectedAssists: 0.08,
            });
            expect(row!.standardStats).toHaveLength(2);
            expect(row!.standardStats![1]).toEqual({
                key: 'attack',
                title: 'Attack',
                stats: [
                    {
                        key: 'touches',
                        label: 'Label touches',
                        type: 'integer',
                        value: 67,
                    },
                ],
            });
            expect(row!.advancedStats).toMatchObject({
                shirt_number: 7,
                minutes_played: 94,
                creation: { xg_chain: 1, sca_breakdown: {} },
                goalkeeping: null,
            });
            expect(row!.advancedStats).not.toHaveProperty('player');
            expect(row!.advancedStats).not.toHaveProperty('team_id');
        });

        it('keeps fraction totals and turns a blank stat key into null', () => {
            const details = buildDetails();
            details.playerStats[0].stats = [
                {
                    key: 'top_stats',
                    title: 'Top stats',
                    stats: {
                        'Accurate passes': {
                            key: 'accurate_passes',
                            stat: {
                                type: 'fractionWithPercentage',
                                value: 49,
                                total: 55,
                            },
                        },
                        Shotmap: {
                            key: '',
                            stat: { type: 'boolean', value: 0 },
                        },
                    },
                },
            ];

            expect(statsFor(details, 'p_h1')!.standardStats).toEqual([
                {
                    key: 'top_stats',
                    title: 'Top stats',
                    stats: [
                        {
                            key: 'accurate_passes',
                            label: 'Accurate passes',
                            type: 'fractionWithPercentage',
                            value: 49,
                            total: 55,
                        },
                        {
                            key: null,
                            label: 'Shotmap',
                            type: 'boolean',
                            value: 0,
                        },
                    ],
                },
            ]);
        });

        it('joins on provider ids regardless of array order', () => {
            const details = buildDetails();
            const expected = map(details).playerStats;

            details.playerStats.reverse();
            details.advancedPlayerStats.players.reverse();
            details.advancedStats.teams.reverse();

            const actual = map(details);
            const byId = (id: string) =>
                actual.playerStats.find((row) => row.playerId === id);

            for (const row of expected) {
                expect(byId(row.playerId)).toEqual(row);
            }

            expect(actual.teamStats[0].clubId).toBe(HOME);
        });

        it('does not join on player names', () => {
            const details = buildDetails();
            details.advancedPlayerStats.players[0].player.name = 'Name p_h1';

            // p_a1's advanced record now carries p_h1's name but is still
            // attributed to p_a1 by id.
            expect(statsFor(details, 'p_a1')!.advancedMinutesPlayed).toBe(94);
            expect(statsFor(details, 'p_a1')!.clubId).toBe(AWAY);
        });

        it('is exposed as an injectable with no dependencies', () => {
            expect(mapper.mapPitchApiMatch(buildDetails()).dataset.match.matchId).toBe(
                'm_1',
            );
        });
    });

    describe('missing advanced statistics', () => {
        it('maps a player with standard statistics only', () => {
            expect(statsFor(buildDetails(), 'p_a2')).toMatchObject({
                minutesPlayed: 14,
                advancedMinutesPlayed: null,
                advancedStats: null,
            });
        });

        it('maps a player with advanced statistics only', () => {
            const details = buildDetails();
            details.advancedPlayerStats.players.push(
                advancedPlayer('p_a3', AWAY, 5),
            );

            const dataset = map(details);
            const row = dataset.playerStats.find(
                (stats) => stats.playerId === 'p_a3',
            );

            expect(row).toMatchObject({
                clubId: AWAY,
                advancedMinutesPlayed: 5,
                minutesPlayed: null,
                goals: null,
                assists: null,
                rating: null,
                expectedGoals: null,
                expectedAssists: null,
                standardStats: null,
            });
            expect(dataset.players).toContainEqual({
                playerId: 'p_a3',
                name: 'Name p_a3',
                imageUrl: null,
            });
        });

        it('leaves advanced team statistics null when none are reported', () => {
            const details = buildDetails();
            details.advancedStats.teams = [advancedTeam(AWAY)];

            const [home, away] = map(details).teamStats;

            expect(home.advancedStats).toBeNull();
            expect(away.advancedStats).not.toBeNull();
        });

        it('maps a match with no advanced statistics at all', () => {
            const details = buildDetails();
            details.advancedStats.teams = [];
            details.advancedPlayerStats.players = [];

            const dataset = map(details);

            expect(
                dataset.teamStats.map((team) => team.advancedStats),
            ).toEqual([null, null]);
            expect(
                dataset.playerStats.every(
                    (row) =>
                        row.advancedStats === null &&
                        row.advancedMinutesPlayed === null,
                ),
            ).toBe(true);
        });
    });

    describe('empty statistics arrays', () => {
        it('keeps an empty standard record distinct from a missing one', () => {
            expect(statsFor(buildDetails(), 'p_h2')).toEqual({
                matchId: 'm_1',
                playerId: 'p_h2',
                clubId: HOME,
                minutesPlayed: null,
                advancedMinutesPlayed: null,
                goals: null,
                assists: null,
                rating: null,
                expectedGoals: null,
                expectedAssists: null,
                standardStats: [],
                advancedStats: null,
            });
        });

        it('maps a match whose statistics endpoints return nothing', () => {
            const details = buildDetails();
            details.playerStats = [];
            details.advancedPlayerStats.players = [];

            const dataset = map(details);

            expect(dataset.playerStats).toEqual([]);
            expect(dataset.lineups).toHaveLength(4);
            expect(dataset.players).toHaveLength(4);
        });

        it('does not create statistics rows for lineup-only players', () => {
            const details = buildDetails();
            details.playerStats = details.playerStats.filter(
                (entry) => entry.player.id !== 'p_a2',
            );

            const dataset = map(details);

            expect(statsFor(details, 'p_a2')).toBeUndefined();
            expect(dataset.players.map((p) => p.playerId)).toContain('p_a2');
        });
    });

    describe('nullable values', () => {
        it('preserves null lineup positions and attributes', () => {
            const details = buildDetails();
            details.lineups.away.subs = [
                lineupPlayer('p_a2', {
                    position_id: null,
                    shirt_number: null,
                    is_captain: null,
                    pitch_x: null,
                    pitch_y: null,
                }),
            ];

            const entry = map(details).lineups.find(
                (row) => row.playerId === 'p_a2',
            );

            expect(entry).toMatchObject({
                positionId: null,
                shirtNumber: null,
                isCaptain: null,
                pitchX: null,
                pitchY: null,
            });
        });

        it('keeps reported null metrics and absent metrics as null', () => {
            // p_a2 reports rating as null and omits goals entirely.
            expect(statsFor(buildDetails(), 'p_a2')).toMatchObject({
                rating: null,
                goals: null,
                expectedGoals: null,
            });
        });

        it('preserves null scores and null advanced minutes', () => {
            const details = buildDetails();
            details.match.score_home = null;
            details.match.score_away = null;
            details.advancedPlayerStats.players[0].minutes_played = null;

            const dataset = map(details);

            expect(dataset.match).toMatchObject({
                homeScore: null,
                awayScore: null,
            });
            expect(statsFor(details, 'p_a1')!.advancedMinutesPlayed).toBeNull();
        });
    });

    describe('substitutes without a name', () => {
        const unnamed = (playerId: string): PitchApiLineupSubstitute => ({
            ...lineupPlayer(playerId),
            name: null,
        });

        const playerNamed = (details: PitchApiMatchDetails, id: string) =>
            map(details).players.find((player) => player.playerId === id)?.name;

        it('reports no issues when every substitute is named', () => {
            expect(
                mapper.mapPitchApiMatch(buildDetails()).dataQualityIssues,
            ).toEqual([]);
        });

        it('uses the name from standard statistics', () => {
            const details = buildDetails();
            details.lineups.home.subs = [
                { ...details.lineups.home.subs[0], name: null },
            ];

            // Exactly the result of a response that had the name.
            expect(mapper.mapPitchApiMatch(details)).toEqual(
                mapper.mapPitchApiMatch(buildDetails()),
            );
            expect(playerNamed(details, 'p_h2')).toBe('Name p_h2');
        });

        it('uses the name from advanced statistics when there are no standard ones', () => {
            const details = buildDetails();
            details.lineups.home.subs.push(unnamed('p_h3'));
            details.advancedPlayerStats.players.push(
                advancedPlayer('p_h3', HOME, 5),
            );

            const { dataset, dataQualityIssues } =
                mapper.mapPitchApiMatch(details);

            expect(playerNamed(details, 'p_h3')).toBe('Name p_h3');
            expect(dataset.lineups).toContainEqual(
                expect.objectContaining({
                    playerId: 'p_h3',
                    clubId: HOME,
                    isStarter: false,
                }),
            );
            expect(dataQualityIssues).toEqual([]);
        });

        it('omits and reports a substitute no response names, keeping everything else', () => {
            const details = buildDetails();
            details.lineups.home.subs.push(unnamed('p_h3'));

            expect(mapper.mapPitchApiMatch(details)).toEqual({
                dataset: map(buildDetails()),
                dataQualityIssues: [
                    {
                        type: 'unresolved_substitute_name',
                        matchId: 'm_1',
                        clubId: HOME,
                        playerId: 'p_h3',
                    },
                ],
            });
        });

        it('rejects an unnamed substitute whose statistics are for the other club', () => {
            const details = buildDetails();
            details.lineups.home.subs.push(unnamed('p_a2'));

            expectMappingError(
                details,
                `player "p_a2" belongs to club "${AWAY}" in standard player statistics but to "${HOME}" in lineups`,
            );
        });

        it('rejects an unnamed substitute who is also a starter without statistics', () => {
            const details = buildDetails();
            details.lineups.home.starters.push(lineupPlayer('p_h3'));
            details.lineups.home.subs.push(unnamed('p_h3'));

            expectMappingError(
                details,
                'conflicting duplicate lineup entry for "p_h3"',
            );
        });
    });

    describe('zero values', () => {
        it('keeps genuine zeros as zero', () => {
            const details = buildDetails();
            details.match.score_home = 0;
            details.playerStats[2].stats = standardGroups({
                minutes_played: 0,
                goals: 0,
                assists: 0,
                rating_title: 0,
                expected_goals: 0,
                expected_assists: 0,
            });
            details.advancedPlayerStats.players[0].minutes_played = 0;

            const dataset = map(details);

            expect(dataset.match.homeScore).toBe(0);
            expect(statsFor(details, 'p_a1')).toMatchObject({
                minutesPlayed: 0,
                advancedMinutesPlayed: 0,
                goals: 0,
                assists: 0,
                rating: 0,
                expectedGoals: 0,
                expectedAssists: 0,
            });
        });

        it('keeps zero pitch coordinates', () => {
            const entry = map(buildDetails()).lineups.find(
                (row) => row.playerId === 'p_h2',
            );

            expect(entry).toMatchObject({ pitchX: 0, pitchY: 0 });
        });

        it('keeps zero and null metrics inside advanced statistics', () => {
            const details = buildDetails();
            details.advancedStats.teams[0].passing = metrics(PASSING_KEYS, 0);
            details.advancedStats.teams[0].tempo = metrics(TEMPO_KEYS, null);

            const [home] = map(details).teamStats;

            expect(home.advancedStats).toMatchObject({
                passing: { passes: 0, assists: 0 },
                tempo: { sequence_time: null },
            });
        });
    });

    describe('duplicate records', () => {
        it('deduplicates clubs across the match and lineup responses', () => {
            expect(map(buildDetails()).clubs).toHaveLength(2);
        });

        it('deduplicates players seen in several responses', () => {
            const dataset = map(buildDetails());
            const ids = dataset.players.map((player) => player.playerId);

            expect(ids).toHaveLength(new Set(ids).size);
        });

        it('collapses exact duplicate records', () => {
            const details = buildDetails();
            details.playerStats.push(structuredClone(details.playerStats[0]));
            details.advancedPlayerStats.players.push(
                structuredClone(details.advancedPlayerStats.players[0]),
            );
            details.advancedStats.teams.push(
                structuredClone(details.advancedStats.teams[0]),
            );
            details.lineups.home.subs.push(
                lineupPlayer('p_h2', { pitch_x: 0, pitch_y: 0 }),
            );

            const dataset = map(details);

            expect(dataset.playerStats).toHaveLength(4);
            expect(dataset.lineups).toHaveLength(4);
            expect(dataset.teamStats).toHaveLength(2);
        });

        it('rejects conflicting duplicate standard statistics', () => {
            const details = buildDetails();
            details.playerStats.push(
                standardEntry('p_h1', HOME, standardGroups({ goals: 1 })),
            );

            expectMappingError(
                details,
                'conflicting duplicate standard player statistics for "p_h1"',
            );
        });

        it('rejects conflicting duplicate advanced player statistics', () => {
            const details = buildDetails();
            details.advancedPlayerStats.players.push(
                advancedPlayer('p_h1', HOME, 12),
            );

            expectMappingError(
                details,
                'conflicting duplicate advanced player statistics for "p_h1"',
            );
        });

        it('rejects conflicting duplicate advanced team statistics', () => {
            const details = buildDetails();
            const duplicate = advancedTeam(HOME);
            duplicate.actions = 1;
            details.advancedStats.teams.push(duplicate);

            expectMappingError(
                details,
                `conflicting duplicate advanced team statistics for "${HOME}"`,
            );
        });

        it('rejects a player listed as both starter and substitute', () => {
            const details = buildDetails();
            details.lineups.home.subs.push(lineupPlayer('p_h1'));

            expectMappingError(
                details,
                'conflicting duplicate lineup entry for "p_h1"',
            );
        });

        it('accepts a statistic repeated in two groups with the same value', () => {
            const details = buildDetails();
            details.playerStats[0].stats = standardGroups(
                { goals: 2 },
                { goals: 2 },
            );

            expect(statsFor(details, 'p_h1')!.goals).toBe(2);
        });

        it('rejects a statistic repeated in two groups with different values', () => {
            const details = buildDetails();
            details.playerStats[0].stats = standardGroups(
                { goals: 2 },
                { goals: 3 },
            );

            expectMappingError(
                details,
                'player "p_h1" has conflicting values for standard statistic "goals"',
            );
        });
    });

    describe('inconsistent identifiers', () => {
        it.each([
            ['lineups', 'lineups'],
            ['advancedStats', 'advanced team statistics'],
            ['advancedPlayerStats', 'advanced player statistics'],
        ] as const)(
            'rejects %s for another match',
            (response, source) => {
                const details = buildDetails();
                details[response].match_id = 'm_other';

                expectMappingError(
                    details,
                    `${source} are for match "m_other", not "m_1"`,
                );
            },
        );

        it('rejects lineups whose clubs differ from the match', () => {
            const details = buildDetails();
            details.lineups.away_team = {
                id: 't_other',
                name: 'Other',
                image_url: null,
            };

            expectMappingError(
                details,
                `lineups away_team.id "t_other" does not match the match's club "${AWAY}"`,
            );
        });

        it('rejects lineups with home and away swapped', () => {
            const details = buildDetails();
            [details.lineups.home_team, details.lineups.away_team] = [
                details.lineups.away_team,
                details.lineups.home_team,
            ];

            expectMappingError(details, /lineups home_team\.id/);
        });

        it.each([
            [
                'standard statistics',
                (details: PitchApiMatchDetails) => {
                    details.playerStats[0].team_id = 't_other';
                },
                'standard player statistics for player "p_h1"',
            ],
            [
                'advanced player statistics',
                (details: PitchApiMatchDetails) => {
                    details.advancedPlayerStats.players[0].team_id =
                        't_other';
                },
                'advanced player statistics for player "p_a1"',
            ],
            [
                'advanced team statistics',
                (details: PitchApiMatchDetails) => {
                    details.advancedStats.teams[0].team.id = 't_other';
                },
                'advanced team statistics',
            ],
        ])(
            'rejects %s for a club not in the match',
            (_label, mutate, source) => {
                const details = buildDetails();
                mutate(details);

                expectMappingError(
                    details,
                    `${source} refers to club "t_other", which is not playing in this match`,
                );
            },
        );

        it('rejects a player whose club differs between responses', () => {
            const details = buildDetails();
            details.advancedPlayerStats.players[1].team_id = AWAY;

            expectMappingError(
                details,
                `player "p_h1" belongs to club "${HOME}" in standard player statistics but to "${AWAY}" in advanced player statistics`,
            );
        });

        it('rejects a player listed in both lineups', () => {
            const details = buildDetails();
            details.lineups.away.subs.push(lineupPlayer('p_h1'));

            expectMappingError(
                details,
                `player "p_h1" belongs to club "${HOME}" in standard player statistics but to "${AWAY}" in lineups`,
            );
        });
    });

    describe('match validation', () => {
        it.each([
            'not a date',
            '2026-08-21',
            '19:00',
            '2026-08-21 19:00:00Z',
            '2026-08-21T19:00:00',
            '2026-02-30T19:00:00Z',
            '2026-13-01T19:00:00Z',
            '2026-08-21T24:00:00Z',
            '2026-08-21T19:60:00Z',
            '2026-08-21T19:00:60Z',
            '2026-08-21T19:00:00+25:00',
        ])('rejects the invalid timestamp %j', (timeUtc) => {
            const details = buildDetails();
            details.match.time_utc = timeUtc;

            expectMappingError(
                details,
                'time_utc must be an ISO 8601 timestamp with a UTC offset',
            );
        });

        it.each([
            ['2026-08-21T19:00Z', '2026-08-21T19:00:00.000Z'],
            ['2026-08-21T19:00:00.123Z', '2026-08-21T19:00:00.123Z'],
            ['2026-08-21T20:00:00+01:00', '2026-08-21T19:00:00.000Z'],
            ['2028-02-29T12:00:00Z', '2028-02-29T12:00:00.000Z'],
        ])('accepts the timestamp %j', (timeUtc, iso) => {
            const details = buildDetails();
            details.match.time_utc = timeUtc;

            expect(map(details).match.kickoffAt.toISOString()).toBe(iso);
        });

        it.each(['played', 'scheduled', 'FINISHED'])(
            'rejects the status %j',
            (status) => {
                const details = buildDetails();
                details.match.status = status;

                expectMappingError(
                    details,
                    `status must be "finished" (received "${status}")`,
                );
            },
        );

        it.each([
            ['leagueId', 'leagueId must be a non-empty string'],
            ['season', 'season must be a non-empty string'],
        ] as const)('rejects a blank %s', (field, reason) => {
            const details = buildDetails();
            details[field] = ' ';

            expectMappingError(details, reason);
        });

        it.each([
            ['minutes_played', -1, 'minutes_played'],
            ['goals', 1.5, 'goals'],
            ['assists', -2, 'assists'],
        ])(
            'rejects %s of %d, which the schema cannot store',
            (key, value, field) => {
                const details = buildDetails();
                details.playerStats[0].stats = standardGroups({ [key]: value });

                expectMappingError(
                    details,
                    `player "p_h1" ${field} must be a non-negative integer`,
                );
            },
        );

        it('rejects fractional advanced minutes', () => {
            const details = buildDetails();
            details.advancedPlayerStats.players[0].minutes_played = 93.5;

            expectMappingError(
                details,
                'player "p_a1" advanced minutes_played must be a non-negative integer',
            );
        });

        it('does not modify its input', () => {
            const details = buildDetails();
            const snapshot = structuredClone(details);

            map(details);

            expect(details).toEqual(snapshot);
        });
    });
});
