import { describe, expect, it } from 'vitest';
import {
    parseMatchAdvancedPlayerStatsResponse,
    parseMatchAdvancedStatsResponse,
    parseMatchLineupsResponse,
    parseMatchPlayerStatsResponse,
} from './pitch-api-match-detail.validation.js';
import {
    CARRYING_KEYS,
    CREATION_KEYS,
    GOALKEEPING_KEYS,
    PASSING_KEYS,
    PLAYER_CREATION_KEYS,
    PLAYER_DEFENDING_KEYS,
    POSSESSION_VALUE_KEYS,
    TEAM_DEFENDING_KEYS,
    TEMPO_KEYS,
    TERRITORY_KEYS,
} from './pitch-api.types.js';
import { PitchApiValidationError } from './pitch-api.validation.js';

const ENDPOINT = '/matches/m_1/detail';

type Json = Record<string, unknown>;

function metrics(keys: readonly string[], value = 1): Json {
    return Object.fromEntries(keys.map((key) => [key, value]));
}

function team(id: string): Json {
    return { id, name: `Team ${id}`, image_url: null };
}

function lineupPlayer(overrides: Json = {}): Json {
    return {
        player_id: 'p_1',
        name: 'Player One',
        shirt_number: '1',
        position_id: 11,
        is_captain: false,
        pitch_x: 0.1,
        pitch_y: 0.5,
        ...overrides,
    };
}

function lineupSide(overrides: Json = {}): Json {
    return {
        formation: '4-3-3',
        confirmed: true,
        coach: { name: 'Coach' },
        starters: [lineupPlayer()],
        subs: [lineupPlayer({ player_id: 'p_2', pitch_x: 0, pitch_y: 0 })],
        ...overrides,
    };
}

function lineups(overrides: Json = {}): Json {
    return {
        match_id: 'm_1',
        home_team: team('t_home'),
        away_team: team('t_away'),
        home: lineupSide(),
        away: lineupSide(),
        ...overrides,
    };
}

function standardEntry(overrides: Json = {}): Json {
    return {
        player: {
            id: 'p_1',
            name: 'Player One',
            position_id: null,
            image_url: 'https://example.com/p_1.png',
        },
        team_id: 't_home',
        stats: [
            {
                key: 'top_stats',
                title: 'Top stats',
                stats: {
                    'Minutes played': {
                        key: 'minutes_played',
                        stat: { type: 'integer', value: 90 },
                    },
                    'Accurate passes': {
                        key: 'accurate_passes',
                        stat: {
                            type: 'fractionWithPercentage',
                            value: 49,
                            total: 55,
                        },
                    },
                    Shotmap: { key: '', stat: { type: 'boolean', value: 0 } },
                    'Was fouled': {
                        key: 'was_fouled',
                        stat: { type: 'integer', value: null },
                    },
                },
            },
        ],
        ...overrides,
    };
}

function advancedTeam(id: string): Json {
    return {
        team: { id, name: `Team ${id}` },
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

function advancedPlayer(overrides: Json = {}): Json {
    return {
        player: { id: 'p_1', name: 'Player One', shirt_number: 1 },
        team_id: 't_home',
        minutes_played: 94,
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
        ...overrides,
    };
}

function expectFieldError(
    action: () => unknown,
    field: string,
    reason: string,
): void {
    let caught: unknown;

    try {
        action();
    } catch (error) {
        caught = error;
    }

    expect(caught).toBeInstanceOf(PitchApiValidationError);
    expect(caught).toMatchObject({ endpoint: ENDPOINT, field, reason });
}

describe('parseMatchLineupsResponse', () => {
    it('returns valid lineups', () => {
        const parsed = parseMatchLineupsResponse(lineups(), ENDPOINT);

        expect(parsed.match_id).toBe('m_1');
        expect(parsed.home.starters[0]).toEqual(lineupPlayer());
        expect(parsed.home.subs[0]).toMatchObject({ pitch_x: 0, pitch_y: 0 });
    });

    it('accepts nullable lineup fields and a null coach', () => {
        const parsed = parseMatchLineupsResponse(
            lineups({
                home: lineupSide({
                    formation: null,
                    confirmed: null,
                    coach: null,
                    starters: [
                        lineupPlayer({
                            shirt_number: null,
                            position_id: null,
                            is_captain: null,
                            pitch_x: null,
                            pitch_y: null,
                        }),
                    ],
                }),
            }),
            ENDPOINT,
        );

        expect(parsed.home).toMatchObject({
            formation: null,
            confirmed: null,
            coach: null,
        });
        expect(parsed.home.starters[0].position_id).toBeNull();
    });

    it('accepts empty starters and subs', () => {
        const parsed = parseMatchLineupsResponse(
            lineups({ away: lineupSide({ starters: [], subs: [] }) }),
            ENDPOINT,
        );

        expect(parsed.away.starters).toEqual([]);
    });

    it('drops undocumented properties', () => {
        const parsed = parseMatchLineupsResponse(
            lineups({
                extra: true,
                home: lineupSide({
                    starters: [lineupPlayer({ extra: true })],
                }),
            }),
            ENDPOINT,
        );

        expect(parsed).not.toHaveProperty('extra');
        expect(parsed.home.starters[0]).not.toHaveProperty('extra');
    });

    it('rejects a missing match_id', () => {
        expectFieldError(
            () =>
                parseMatchLineupsResponse(
                    lineups({ match_id: undefined }),
                    ENDPOINT,
                ),
            'data.match_id',
            'must be a non-empty string (received missing)',
        );
    });

    it('rejects a nullable field that is missing rather than null', () => {
        const player = lineupPlayer();
        delete player.position_id;

        expectFieldError(
            () =>
                parseMatchLineupsResponse(
                    lineups({ home: lineupSide({ subs: [player] }) }),
                    ENDPOINT,
                ),
            'data.home.subs[0].position_id',
            'must be an integer or null (received missing)',
        );
    });

    it('rejects a fractional position_id', () => {
        expectFieldError(
            () =>
                parseMatchLineupsResponse(
                    lineups({
                        away: lineupSide({
                            starters: [lineupPlayer({ position_id: 1.5 })],
                        }),
                    }),
                    ENDPOINT,
                ),
            'data.away.starters[0].position_id',
            'must be an integer or null (received number)',
        );
    });

    it('rejects a blank player_id', () => {
        expectFieldError(
            () =>
                parseMatchLineupsResponse(
                    lineups({
                        home: lineupSide({
                            starters: [lineupPlayer({ player_id: ' ' })],
                        }),
                    }),
                    ENDPOINT,
                ),
            'data.home.starters[0].player_id',
            'must be a non-empty string (received blank string)',
        );
    });

    describe('substitute names', () => {
        const withSub = (overrides: Json) =>
            lineups({
                home: lineupSide({
                    subs: [
                        lineupPlayer({ player_id: 'p_2' }),
                        lineupPlayer({ player_id: 'p_3', ...overrides }),
                    ],
                }),
            });

        it.each([
            ['empty', ''],
            ['whitespace-only', ' \t\n '],
        ])('normalises an %s name to null, keeping the rest', (_label, name) => {
            const parsed = parseMatchLineupsResponse(
                withSub({ name, extra: true }),
                ENDPOINT,
            );

            expect(parsed.home.subs).toEqual([
                lineupPlayer({ player_id: 'p_2' }),
                lineupPlayer({ player_id: 'p_3', name: null }),
            ]);
        });

        it.each([
            ['missing', undefined],
            ['null', null],
            ['number', 42],
        ])('rejects a %s name', (received, name) => {
            expectFieldError(
                () => parseMatchLineupsResponse(withSub({ name }), ENDPOINT),
                'data.home.subs[1].name',
                `must be a non-empty string (received ${received})`,
            );
        });

        it('still validates the other fields of an unnamed substitute', () => {
            expectFieldError(
                () =>
                    parseMatchLineupsResponse(
                        withSub({ name: '', player_id: ' ' }),
                        ENDPOINT,
                    ),
                'data.home.subs[1].player_id',
                'must be a non-empty string (received blank string)',
            );
            expectFieldError(
                () =>
                    parseMatchLineupsResponse(
                        withSub({ name: '', position_id: 1.5 }),
                        ENDPOINT,
                    ),
                'data.home.subs[1].position_id',
                'must be an integer or null (received number)',
            );
        });

        it('still rejects a blank starter name', () => {
            expectFieldError(
                () =>
                    parseMatchLineupsResponse(
                        lineups({
                            home: lineupSide({
                                starters: [lineupPlayer({ name: '' })],
                            }),
                        }),
                        ENDPOINT,
                    ),
                'data.home.starters[0].name',
                'must be a non-empty string (received blank string)',
            );
        });
    });

    describe('coach', () => {
        it('keeps a valid coach name unchanged', () => {
            const parsed = parseMatchLineupsResponse(
                lineups({ home: lineupSide({ coach: { name: ' Coach ' } }) }),
                ENDPOINT,
            );

            expect(parsed.home.coach).toEqual({ name: ' Coach ' });
            expect(parsed.away.coach).toEqual({ name: 'Coach' });
        });

        it.each([
            ['empty', ''],
            ['whitespace-only', ' \t\n '],
        ])('normalises an %s coach name to a null coach', (_label, name) => {
            const parsed = parseMatchLineupsResponse(
                lineups({
                    home: lineupSide({ coach: { name, extra: true } }),
                }),
                ENDPOINT,
            );

            expect(parsed.home.coach).toBeNull();
            expect(parsed.away.coach).toEqual({ name: 'Coach' });
        });

        it.each([
            ['number', 42],
            ['boolean', true],
            ['null', null],
            ['object', { first: 'A' }],
        ])('rejects a %s coach name', (received, name) => {
            expectFieldError(
                () =>
                    parseMatchLineupsResponse(
                        lineups({ away: lineupSide({ coach: { name } }) }),
                        ENDPOINT,
                    ),
                'data.away.coach.name',
                `must be a string (received ${received})`,
            );
        });

        it('rejects a coach without a name', () => {
            expectFieldError(
                () =>
                    parseMatchLineupsResponse(
                        lineups({ home: lineupSide({ coach: {} }) }),
                        ENDPOINT,
                    ),
                'data.home.coach.name',
                'must be a string (received missing)',
            );
        });

        it.each([
            ['missing', undefined],
            ['string', 'Coach'],
            ['array', [{ name: 'Coach' }]],
        ])('rejects a %s coach', (received, coach) => {
            expectFieldError(
                () =>
                    parseMatchLineupsResponse(
                        lineups({ home: lineupSide({ coach }) }),
                        ENDPOINT,
                    ),
                'data.home.coach',
                `must be an object (received ${received})`,
            );
        });

        it('still rejects a blank formation', () => {
            expectFieldError(
                () =>
                    parseMatchLineupsResponse(
                        lineups({ home: lineupSide({ formation: ' ' }) }),
                        ENDPOINT,
                    ),
                'data.home.formation',
                'must be a non-empty string (received blank string)',
            );
        });
    });

    it('rejects a missing subs array', () => {
        expectFieldError(
            () =>
                parseMatchLineupsResponse(
                    lineups({ away: lineupSide({ subs: undefined }) }),
                    ENDPOINT,
                ),
            'data.away.subs',
            'must be an array (received missing)',
        );
    });
});

describe('parseMatchPlayerStatsResponse', () => {
    it('returns valid entries, keeping zero, null and total values', () => {
        const [entry] = parseMatchPlayerStatsResponse(
            [standardEntry()],
            ENDPOINT,
        );
        const stats = entry.stats[0].stats;

        expect(entry.player.position_id).toBeNull();
        expect(stats['Minutes played'].stat).toEqual({
            type: 'integer',
            value: 90,
        });
        expect(stats['Accurate passes'].stat.total).toBe(55);
        expect(stats.Shotmap).toEqual({
            key: '',
            stat: { type: 'boolean', value: 0 },
        });
        expect(stats['Was fouled'].stat.value).toBeNull();
        expect(stats['Minutes played'].stat).not.toHaveProperty('total');
    });

    it('accepts an empty statistics array and an empty response', () => {
        expect(
            parseMatchPlayerStatsResponse(
                [standardEntry({ stats: [] })],
                ENDPOINT,
            )[0].stats,
        ).toEqual([]);
        expect(parseMatchPlayerStatsResponse([], ENDPOINT)).toEqual([]);
    });

    it('rejects data that is not an array', () => {
        expectFieldError(
            () => parseMatchPlayerStatsResponse({ players: [] }, ENDPOINT),
            'data',
            'must be an array (received object)',
        );
    });

    it('rejects a non-numeric stat value, naming the label', () => {
        const entry = standardEntry({
            stats: [
                {
                    key: 'top_stats',
                    title: 'Top stats',
                    stats: {
                        Goals: {
                            key: 'goals',
                            stat: { type: 'integer', value: '1' },
                        },
                    },
                },
            ],
        });

        expectFieldError(
            () => parseMatchPlayerStatsResponse([entry], ENDPOINT),
            'data[0].stats[0].stats["Goals"].stat.value',
            'must be a finite number or null (received string)',
        );
    });

    it('rejects a missing team_id', () => {
        expectFieldError(
            () =>
                parseMatchPlayerStatsResponse(
                    [standardEntry({ team_id: undefined })],
                    ENDPOINT,
                ),
            'data[0].team_id',
            'must be a non-empty string (received missing)',
        );
    });
});

describe('parseMatchAdvancedStatsResponse', () => {
    it('returns valid team statistics', () => {
        const parsed = parseMatchAdvancedStatsResponse(
            { match_id: 'm_1', teams: [advancedTeam('t_home')] },
            ENDPOINT,
        );

        expect(parsed.teams[0].team).toEqual({
            id: 't_home',
            name: 'Team t_home',
        });
        expect(parsed.teams[0].creation.sca_breakdown).toEqual({
            pass_live: 36,
            shot: 0,
        });
        expect(parsed.teams[0].defending.ppda).toBe(1);
    });

    it('accepts no teams', () => {
        expect(
            parseMatchAdvancedStatsResponse(
                { match_id: 'm_1', teams: [] },
                ENDPOINT,
            ).teams,
        ).toEqual([]);
    });

    it('rejects a missing metric group', () => {
        const entry = advancedTeam('t_home');
        delete entry.tempo;

        expectFieldError(
            () =>
                parseMatchAdvancedStatsResponse(
                    { match_id: 'm_1', teams: [entry] },
                    ENDPOINT,
                ),
            'data.teams[0].tempo',
            'must be an object (received missing)',
        );
    });

    it('rejects a missing metric rather than reading it as zero', () => {
        const entry = advancedTeam('t_home');
        delete (entry.passing as Json).passes;

        expectFieldError(
            () =>
                parseMatchAdvancedStatsResponse(
                    { match_id: 'm_1', teams: [entry] },
                    ENDPOINT,
                ),
            'data.teams[0].passing.passes',
            'must be a finite number or null (received missing)',
        );
    });

    it('rejects a negative sca_breakdown count', () => {
        const entry = advancedTeam('t_home');
        entry.creation = {
            ...(entry.creation as Json),
            sca_breakdown: { shot: -1 },
        };

        expectFieldError(
            () =>
                parseMatchAdvancedStatsResponse(
                    { match_id: 'm_1', teams: [entry] },
                    ENDPOINT,
                ),
            'data.teams[0].creation.sca_breakdown.shot',
            'must be a non-negative integer (received number)',
        );
    });
});

describe('parseMatchAdvancedPlayerStatsResponse', () => {
    it('returns valid player statistics', () => {
        const parsed = parseMatchAdvancedPlayerStatsResponse(
            {
                match_id: 'm_1',
                sorted_by: 'possession_value.vaep_total',
                players: [advancedPlayer()],
            },
            ENDPOINT,
        );

        expect(parsed.players[0]).toMatchObject({
            player: { id: 'p_1', shirt_number: 1 },
            team_id: 't_home',
            minutes_played: 94,
            goalkeeping: null,
        });
        expect(parsed.players[0].creation.xg_chain).toBe(1);
    });

    it('accepts goalkeeping metrics with a null claim_rate', () => {
        const parsed = parseMatchAdvancedPlayerStatsResponse(
            {
                match_id: 'm_1',
                sorted_by: null,
                players: [
                    advancedPlayer({
                        goalkeeping: {
                            ...metrics(GOALKEEPING_KEYS, 0),
                            claim_rate: null,
                        },
                    }),
                ],
            },
            ENDPOINT,
        );

        expect(parsed.players[0].goalkeeping).toMatchObject({
            claims: 0,
            claim_rate: null,
        });
    });

    it('rejects a non-finite minutes_played', () => {
        expectFieldError(
            () =>
                parseMatchAdvancedPlayerStatsResponse(
                    {
                        match_id: 'm_1',
                        sorted_by: null,
                        players: [
                            advancedPlayer({ minutes_played: Infinity }),
                        ],
                    },
                    ENDPOINT,
                ),
            'data.players[0].minutes_played',
            'must be a finite number or null (received non-finite number)',
        );
    });

    it('rejects a missing players array', () => {
        expectFieldError(
            () =>
                parseMatchAdvancedPlayerStatsResponse(
                    { match_id: 'm_1', sorted_by: null },
                    ENDPOINT,
                ),
            'data.players',
            'must be an array (received missing)',
        );
    });
});
