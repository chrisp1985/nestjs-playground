import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CANDIDATE_METRIC_IDS } from '../../../football/recruitment/candidate-metrics.js';
import {
    emptyPlayerAggregate,
    type PlayerAggregate,
} from '../../../football/statistics/player-aggregation.query.js';
import type { PlayerAggregationRepository } from '../../../football/statistics/player-aggregation.repository.js';
import {
    ADDITIVE_METRICS,
    AVERAGE_METRICS,
    WEIGHTED_AVERAGE_METRICS,
} from '../../../football/statistics/player-metrics.js';
import { PlayerStatisticsService } from '../../../football/statistics/player-statistics.service.js';
import { AgentToolError } from '../../types/agent-tool-error.js';
import { PLAYER_METRIC_ID_NOTE } from './football-tool-format.js';
import { PlayerStatisticsTool } from './player-statistics.tool.js';

const SEASON = '2026/2027';

function aggregate(): PlayerAggregate {
    const base = emptyPlayerAggregate('p_1');

    return {
        ...base,
        appearances: 3,
        starts: 2,
        matchesWithLineupData: 3,
        minutesPlayed: { total: 210, matchesWithData: 3 },
        advancedMinutesPlayed: { total: 221, matchesWithData: 3 },
        additive: {
            ...base.additive,
            goals: {
                total: 2,
                per90: 0.857142857,
                coverage: {
                    matchesWithData: 3,
                    matchesWithMinutes: 3,
                    minutesWithData: 210,
                    minutesBasis: 'minutes_played',
                },
            },
            // Reported in fewer matches than the other standard metrics.
            expectedGoals: {
                total: 0.4100000001,
                per90: 0.205,
                coverage: {
                    matchesWithData: 2,
                    matchesWithMinutes: 2,
                    minutesWithData: 180,
                    minutesBasis: 'minutes_played',
                },
            },
        },
    };
}

async function expectToolError(
    promise: Promise<unknown>,
    code: AgentToolError['code'],
    message: RegExp,
): Promise<void> {
    const error = await promise.catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AgentToolError);
    expect((error as AgentToolError).code).toBe(code);
    expect((error as AgentToolError).message).toMatch(message);
}

describe('PlayerStatisticsTool', () => {
    const findPlayer = vi.fn<PlayerAggregationRepository['findPlayer']>();
    const aggregateFn = vi.fn<PlayerAggregationRepository['aggregate']>();
    const repository = {
        findPlayer,
        aggregate: aggregateFn,
    } as unknown as PlayerAggregationRepository;
    const service = new PlayerStatisticsService(repository);
    const tool = new PlayerStatisticsTool(service);

    beforeEach(() => {
        vi.resetAllMocks();
        findPlayer.mockResolvedValue({
            playerId: 'p_1',
            name: 'Synthetic Player',
            imageUrl: 'https://example.invalid/p_1.png',
        });
        aggregateFn.mockResolvedValue({
            aggregates: [aggregate()],
            clubs: [
                {
                    playerId: 'p_1',
                    clubId: 'c_1',
                    name: 'Club One',
                    imageUrl: null,
                    appearances: 3,
                    starts: 2,
                    minutesPlayed: { total: 210, matchesWithData: 3 },
                },
            ],
        });
    });

    it('defines a strict schema', () => {
        expect(tool.definition.name).toBe('get_player_statistics');
        expect(tool.definition.input_schema).toMatchObject({
            type: 'object',
            required: ['playerId', 'season'],
            additionalProperties: false,
        });
        expect(
            Object.keys(tool.definition.input_schema.properties ?? {}),
        ).toEqual(['playerId', 'season', 'leagueId', 'clubId']);
        // Metric names in the description come from the catalogue.
        for (const key of [
            ...Object.keys(ADDITIVE_METRICS),
            ...Object.keys(AVERAGE_METRICS),
            ...Object.keys(WEIGHTED_AVERAGE_METRICS),
        ]) {
            expect(tool.definition.description).toContain(key);
        }
        expect(tool.definition.description).toMatch(
            /does not establish current registration/,
        );
    });

    it('documents how result paths map to canonical metric ids', async () => {
        expect(tool.definition.description).toContain(PLAYER_METRIC_ID_NOTE);

        // The documented mapping, applied to a real result, gives exactly
        // the catalogue.
        const result = await tool.execute({ playerId: 'p_1', season: SEASON });
        const ids = [
            ...Object.keys(result.totals).map((key) => `${key}.total`),
            ...Object.keys(result.per90).map((key) => `${key}.per90`),
            ...Object.keys(result.averages),
            ...Object.keys(result.weightedAverages),
            'appearances',
            'starts',
            'minutesPlayed',
        ];

        expect(ids.toSorted()).toEqual([...CANDIDATE_METRIC_IDS].toSorted());
        expect(result.appearances).toMatchObject({
            matches: expect.anything(),
            starts: expect.anything(),
            minutesPlayed: { total: expect.anything() },
        });
    });

    it('dispatches to the player statistics service with the scope', async () => {
        await tool.execute({
            playerId: 'p_1',
            season: SEASON,
            leagueId: 'l_1',
            clubId: 'c_1',
        });

        expect(findPlayer).toHaveBeenCalledWith('p_1');
        expect(aggregateFn).toHaveBeenCalledWith({
            season: SEASON,
            leagueId: 'l_1',
            clubId: 'c_1',
            playerIds: ['p_1'],
        });
    });

    it('retains the unrounded service result, querying once', async () => {
        const input = { playerId: 'p_1', season: SEASON, leagueId: 'l_1' };
        const { result, evidence } = await tool.executeWithEvidence(input);
        const original = evidence!.value;

        expect(aggregateFn).toHaveBeenCalledTimes(1);
        expect(original).toEqual(await service.getPlayerStatistics(input));
        expect(original.core.goals.per90).toBe(0.857142857);
        expect(original.core.expectedGoals.coverage.matchesWithData).toBe(2);
        expect(original.imageUrl).toBe('https://example.invalid/p_1.png');
        expect(original.scope.leagueId).toBe('l_1');
        expect(result).toEqual(await tool.execute(input));
        expect(result.per90.goals).toBe(0.857);
    });

    it('treats null optional filters as omitted', async () => {
        const result = await tool.execute({
            playerId: 'p_1',
            season: SEASON,
            leagueId: null,
        });

        expect(result.scope).toEqual({
            season: SEASON,
            leagueId: null,
            clubId: null,
        });
    });

    it('returns a compact, JSON-serialisable result that keeps coverage', async () => {
        const result = await tool.execute({ playerId: 'p_1', season: SEASON });

        expect(JSON.parse(JSON.stringify(result))).toEqual(result);
        expect(result.player).toEqual({
            playerId: 'p_1',
            name: 'Synthetic Player',
        });
        expect(JSON.stringify(result)).not.toContain('imageUrl');
        expect(result.clubsInScope).toEqual([
            {
                clubId: 'c_1',
                name: 'Club One',
                appearances: 3,
                starts: 2,
                minutesPlayed: { total: 210, matchesWithData: 3 },
            },
        ]);
        expect(result.totals.goals).toBe(2);
        expect(result.per90.goals).toBe(0.857);
        expect(result.totals.expectedGoals).toBe(0.41);
        // Not reported: null, not zero.
        expect(result.totals.tackles).toBeNull();
        expect(result.averages.averageRating).toBeNull();
        expect(result.weightedAverages.passAccuracy).toEqual({
            value: null,
            weightTotal: null,
        });
        expect(result.coverage.byMinutesBasis).toEqual({
            minutes_played: {
                matchesWithData: 0,
                matchesWithMinutes: 0,
                minutesWithData: 0,
            },
            advanced_minutes_played: {
                matchesWithData: 0,
                matchesWithMinutes: 0,
                minutesWithData: 0,
            },
        });
        // Every metric whose coverage differs is listed individually.
        expect(result.coverage.exceptions).toEqual({
            goals: {
                matchesWithData: 3,
                matchesWithMinutes: 3,
                minutesWithData: 210,
                minutesBasis: 'minutes_played',
            },
            expectedGoals: {
                matchesWithData: 2,
                matchesWithMinutes: 2,
                minutesWithData: 180,
                minutesBasis: 'minutes_played',
            },
        });
        expect(result.limitations.map((l) => l.code)).toEqual([
            'observed_not_registration',
        ]);
    });

    it('flags a player without appearances in scope', async () => {
        aggregateFn.mockResolvedValue({ aggregates: [], clubs: [] });

        const result = await tool.execute({ playerId: 'p_1', season: SEASON });

        expect(result.appearances.matches).toBe(0);
        expect(result.limitations.map((l) => l.code)).toContain(
            'no_appearances_in_scope',
        );
    });

    it('reports an unknown player as not_found', async () => {
        findPlayer.mockResolvedValue(null);

        await expectToolError(
            tool.execute({ playerId: 'p_missing', season: SEASON }),
            'not_found',
            /No player with playerId "p_missing"/,
        );
        expect(aggregateFn).not.toHaveBeenCalled();
    });

    it.each([
        ['a non-object', 'p_1', /must be a JSON object/],
        ['an array', ['p_1'], /must be a JSON object/],
        ['null', null, /must be a JSON object/],
        ['a missing playerId', { season: SEASON }, /playerId must be/],
        ['an empty season', { playerId: 'p_1', season: ' ' }, /season must be/],
        ['a numeric playerId', { playerId: 7, season: SEASON }, /playerId must be/],
        [
            'an overlong id',
            { playerId: 'p'.repeat(101), season: SEASON },
            /at most 100/,
        ],
        [
            'control characters',
            { playerId: 'p_1\n DROP', season: SEASON },
            /printable/,
        ],
        [
            'an unexpected argument',
            { playerId: 'p_1', season: SEASON, sql: 'SELECT 1' },
            /unsupported arguments: "sql"/,
        ],
        [
            'a wrong optional type',
            { playerId: 'p_1', season: SEASON, clubId: 3 },
            /clubId must be/,
        ],
    ])('rejects %s before any database work', async (_case, input, message) => {
        await expectToolError(tool.execute(input), 'invalid_input', message);
        expect(findPlayer).not.toHaveBeenCalled();
    });

    it('propagates service failures as internal errors, not tool errors', async () => {
        findPlayer.mockRejectedValue(
            new Error('connect ECONNREFUSED 127.0.0.1:5433'),
        );

        const error = await tool
            .execute({ playerId: 'p_1', season: SEASON })
            .catch((caught: unknown) => caught);

        // The orchestrator reports anything but AgentToolError generically.
        expect(error).not.toBeInstanceOf(AgentToolError);
    });
});
