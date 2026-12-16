import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    CANDIDATE_METRICS,
    CANDIDATE_METRIC_IDS,
} from '../../../football/recruitment/candidate-metrics.js';
import {
    METRIC_FILTER_OPERATORS,
    SORT_DIRECTIONS,
} from '../../../football/recruitment/transfer-candidate.dto.js';
import type {
    CandidateSearchEvidence,
    TransferCandidateRepository,
} from '../../../football/recruitment/transfer-candidate.repository.js';
import { TransferCandidateService } from '../../../football/recruitment/transfer-candidate.service.js';
import { SEARCH_LIMITS } from '../../../football/recruitment/transfer-candidate.validation.js';
import { OBSERVED_POSITIONS } from '../../../football/squad/position-mapping.js';
import { emptyPlayerAggregate } from '../../../football/statistics/player-aggregation.query.js';
import { AgentToolError } from '../../types/agent-tool-error.js';
import {
    AGENT_SEARCH_LIMITS,
    DEFAULT_SUMMARY_METRICS,
    TransferCandidateSearchTool,
} from './transfer-candidate-search.tool.js';

const SEASON = '2026/2027';
const at = (iso: string) => new Date(iso);

const coverage = (
    matchesWithData: number,
    matchesWithMinutes: number,
    minutesWithData: number,
    minutesBasis: 'minutes_played' | 'advanced_minutes_played',
) => ({ matchesWithData, matchesWithMinutes, minutesWithData, minutesBasis });

/**
 * Two appearances (180 standard, 185 advanced minutes) with reported goals,
 * xG and progressive carries, and expectedAssists, tackles and every other
 * metric unreported.
 */
function candidateAggregate() {
    const aggregate = emptyPlayerAggregate('p_1');

    return {
        ...aggregate,
        appearances: 2,
        starts: 2,
        matchesWithLineupData: 2,
        minutesPlayed: { total: 180, matchesWithData: 2 },
        advancedMinutesPlayed: { total: 185, matchesWithData: 2 },
        additive: {
            ...aggregate.additive,
            goals: {
                total: 1,
                per90: 0.5,
                coverage: coverage(2, 2, 180, 'minutes_played'),
            },
            expectedGoals: {
                total: 0.8123,
                per90: 0.40615,
                coverage: coverage(2, 2, 180, 'minutes_played'),
            },
            progressiveCarries: {
                total: 9,
                per90: 4.3783784,
                coverage: coverage(2, 2, 185, 'advanced_minutes_played'),
            },
        },
        averages: {
            averageRating: {
                value: 7.25,
                coverage: coverage(2, 2, 180, 'minutes_played'),
            },
        },
        weightedAverages: {
            passAccuracy: {
                value: 81.23456,
                weightTotal: 60,
                coverage: coverage(2, 2, 185, 'advanced_minutes_played'),
            },
        },
    };
}

function evidence(
    overrides: Partial<CandidateSearchEvidence> = {},
): CandidateSearchEvidence {
    return {
        search: {
            totalEligible: 3,
            excludedByClub: 1,
            excludedWithAmbiguousClubEvidence: 0,
            playersInScope: 30,
            candidates: [
                {
                    rank: 1,
                    playerId: 'p_1',
                    name: 'Player One',
                    imageUrl: null,
                    sortValue: 0.3333333,
                    aggregate: candidateAggregate(),
                },
            ],
        },
        leagueCoverage: [
            {
                leagueId: 'l_1',
                name: 'League One',
                matches: 4,
                earliestKickoffAt: at('2026-08-01T15:00:00Z'),
                latestKickoffAt: at('2026-10-01T15:00:00Z'),
                matchesWithPlayerStatistics: 4,
                matchesWithAdvancedStatistics: 3,
                matchesWithLineups: 4,
            },
        ],
        excludedClub: { clubId: 'c_home', name: 'Home FC', imageUrl: null },
        clubs: [
            {
                playerId: 'p_1',
                clubId: 'c_a',
                name: 'Club A',
                imageUrl: null,
                appearances: 2,
                starts: 2,
                minutesPlayed: { total: 180, matchesWithData: 2 },
            },
        ],
        leagues: [
            {
                playerId: 'p_1',
                leagueId: 'l_1',
                name: 'League One',
                appearances: 2,
                starts: 2,
                minutesPlayed: { total: 180, matchesWithData: 2 },
            },
        ],
        startingSlots: [
            {
                matchId: 'm_1',
                playerId: 'p_1',
                positionId: 104,
                formation: '4-3-3',
                kickoffAt: at('2026-09-01T15:00:00Z'),
            },
            {
                matchId: 'm_2',
                playerId: 'p_1',
                positionId: 87,
                formation: '4-3-3',
                kickoffAt: at('2026-10-01T15:00:00Z'),
            },
        ],
        recentAppearances: [
            {
                playerId: 'p_1',
                matchId: 'm_2',
                kickoffAt: at('2026-10-01T15:00:00Z'),
                clubId: 'c_a',
                clubName: 'Club A',
                clubImageUrl: null,
                leagueId: 'l_1',
                leagueName: 'League One',
                withinRecruitmentLeagues: true,
                isLatestInSeason: true,
                isLatestInScope: true,
            },
        ],
        ...overrides,
    };
}

describe('TransferCandidateSearchTool', () => {
    const search = vi.fn<TransferCandidateRepository['search']>();
    const tool = new TransferCandidateSearchTool(
        new TransferCandidateService({
            search,
        } as unknown as TransferCandidateRepository),
    );

    beforeEach(() => {
        vi.resetAllMocks();
        search.mockResolvedValue(evidence());
    });

    describe('definition', () => {
        const schema = tool.definition.input_schema as unknown as {
            properties: Record<string, any>;
            required: string[];
            additionalProperties: boolean;
        };

        it('exposes the validated search contract', () => {
            expect(tool.definition.name).toBe('search_transfer_candidates');
            expect(schema.required).toEqual(['season', 'minMinutes']);
            expect(schema.additionalProperties).toBe(false);
            expect(Object.keys(schema.properties)).toEqual([
                'season',
                'leagueIds',
                'positions',
                'excludeClubId',
                'minMinutes',
                'metricFilters',
                'coverageRequirements',
                'sort',
                'includeMetrics',
                'limit',
            ]);
            // The agent's limits are tighter than the REST search's.
            expect(schema.properties.limit).toMatchObject({
                minimum: 1,
                maximum: 20,
            });
            expect(schema.properties.limit.description).toContain(
                'default 10',
            );
            expect(schema.properties.includeMetrics.maxItems).toBe(
                AGENT_SEARCH_LIMITS.maxIncludeMetrics,
            );
            expect(schema.properties.minMinutes.maximum).toBe(
                SEARCH_LIMITS.maxMinutes,
            );
            expect(schema.properties.leagueIds.maxItems).toBe(
                SEARCH_LIMITS.maxLeagueIds,
            );
        });

        it('derives positions, metrics, operators and directions from the catalogues', () => {
            expect(schema.properties.positions.items.enum).toEqual([
                ...OBSERVED_POSITIONS,
            ]);
            expect(
                schema.properties.metricFilters.items.properties.metric.enum,
            ).toEqual([...CANDIDATE_METRIC_IDS]);
            expect(
                schema.properties.metricFilters.items.properties.operator.enum,
            ).toEqual([...METRIC_FILTER_OPERATORS]);
            expect(schema.properties.sort.properties.metric.enum).toEqual([
                ...CANDIDATE_METRIC_IDS,
            ]);
            expect(
                schema.properties.sort.properties.direction.enum,
            ).toEqual([...SORT_DIRECTIONS]);

            // Appearance metrics carry no coverage, so they are not offered.
            const coverageMetrics: string[] =
                schema.properties.coverageRequirements.items.properties.metric
                    .enum;

            expect(coverageMetrics).not.toContain('minutesPlayed');
            expect(coverageMetrics).toEqual(
                CANDIDATE_METRIC_IDS.filter(
                    (id) => CANDIDATE_METRICS.get(id)!.coverage !== null,
                ),
            );
            expect(
                schema.properties.includeMetrics.items.enum,
            ).toEqual(coverageMetrics);
        });

        it('explains summaries versus detailed player statistics', () => {
            const { description } = tool.definition;

            expect(description).toContain('compact summaries');
            expect(description).toContain('get_player_statistics');
            expect(description).toContain('includeMetrics');
            expect(description).toMatch(/default 10, max 20/);
            expect(description).toContain('standingLimitations');
        });
    });

    it('dispatches the request through the service validation to the repository', async () => {
        await tool.execute({
            season: SEASON,
            leagueIds: ['l_1'],
            positions: ['striker', 'left_wing'],
            excludeClubId: 'c_home',
            minMinutes: 90,
            metricFilters: [
                { metric: 'progressiveCarries.per90', operator: 'gte', value: 2 },
            ],
            coverageRequirements: [
                { metric: 'progressiveCarries.per90', minMinutes: 180 },
            ],
            sort: { metric: 'expectedGoals.per90' },
            limit: 5,
        });

        expect(search).toHaveBeenCalledTimes(1);
        expect(search.mock.calls[0][0].criteria).toMatchObject({
            season: SEASON,
            leagueIds: ['l_1'],
            // Normalised to pitch order by the service.
            positions: ['left_wing', 'striker'],
            excludeClubId: 'c_home',
            minMinutes: 90,
            sort: { metric: 'expectedGoals.per90', direction: 'desc' },
            limit: 5,
        });
    });

    it('returns compact, JSON-serialisable candidate summaries with their evidence', async () => {
        const result = await tool.execute({
            season: SEASON,
            minMinutes: 0,
            positions: ['striker'],
            excludeClubId: 'c_home',
            sort: { metric: 'expectedGoals.per90' },
            metricFilters: [
                { metric: 'progressiveCarries.per90', operator: 'gte', value: 2 },
            ],
            coverageRequirements: [
                { metric: 'expectedGoals.per90', minMinutes: 90 },
            ],
        });

        expect(JSON.parse(JSON.stringify(result))).toEqual(result);
        expect(JSON.stringify(result)).not.toContain('imageUrl');
        expect(result).toMatchObject({
            totalEligibleCandidates: 3,
            returnedCandidates: 1,
            moreCandidatesAvailable: true,
            exclusion: {
                clubId: 'c_home',
                clubName: 'Home FC',
                excludedCandidates: 1,
            },
            dataCoverage: {
                matchesInScope: 4,
                earliestDate: '2026-08-01',
                latestDate: '2026-10-01',
            },
            criteria: {
                sort: { metric: 'expectedGoals.per90', direction: 'desc' },
                limit: 10,
            },
        });
        // Static text lives in the tool description, not in every result.
        for (const field of [
            'dataNature',
            'mostRecentObservedClubBasis',
            'positionMappingStatus',
            'format',
        ]) {
            expect(result).not.toHaveProperty(field);
        }
        expect(result.criteria.sort).not.toHaveProperty('tieBreakers');

        // Sort, filter and coverage metrics, in that order, without duplicates.
        expect(result.summaryMetrics).toEqual([
            'expectedGoals.per90',
            'progressiveCarries.per90',
        ]);

        expect(result.candidates).toEqual([
            {
                rank: 1,
                playerId: 'p_1',
                name: 'Player One',
                mostRecentObservedClub: {
                    status: 'observed',
                    clubs: [{ clubId: 'c_a', name: 'Club A' }],
                    lastAppearanceDate: '2026-10-01',
                },
                otherClubsInScope: [],
                leagueIdsInScope: ['l_1'],
                lastAppearanceInScopeDate: '2026-10-01',
                positions: {
                    lineupStarts: 2,
                    primary: 'left_wing',
                    primaryTied: true,
                    startsByPosition: { left_wing: 1, striker: 1 },
                    unknownStarts: 0,
                },
                appearances: {
                    matches: 2,
                    starts: 2,
                    matchesWithLineupData: 2,
                    minutesPlayed: { total: 180, matchesWithData: 2 },
                },
                metrics: {
                    'expectedGoals.per90': {
                        value: 0.406,
                        matches: 2,
                        minutes: 180,
                    },
                    'progressiveCarries.per90': {
                        value: 4.378,
                        matches: 2,
                        minutes: 185,
                    },
                },
            },
        ]);
    });

    it('keeps standing caveats as codes and data-dependent limitations in full', async () => {
        const result = await tool.execute({ season: SEASON, minMinutes: 0 });

        expect(result.standingLimitations).toEqual([
            'observed_performance_only',
            'most_recent_club_not_registration',
            'no_unheld_attributes',
            'no_suitability_judgement',
            'positions_from_starting_slots',
            'provisional_position_mapping',
            'missing_is_not_zero',
            'per90_eligibility',
        ]);
        expect(result.limitations).toEqual(
            expect.arrayContaining([
                {
                    code: 'small_sample',
                    message: expect.stringContaining('Only 4 ingested matches'),
                },
            ]),
        );
        expect(
            result.limitations.map((limitation) => limitation.code),
        ).not.toContain('observed_performance_only');
    });

    describe('summary metrics', () => {
        it('uses the defaults when no performance metric is requested', async () => {
            const result = await tool.execute({ season: SEASON, minMinutes: 0 });

            // The default sort, minutesPlayed, is in appearances already.
            expect(result.summaryMetrics).toEqual([...DEFAULT_SUMMARY_METRICS]);
            expect(Object.keys(result.candidates[0].metrics)).toEqual([
                ...DEFAULT_SUMMARY_METRICS,
            ]);
        });

        it('adds includeMetrics without passing them to the service', async () => {
            const result = await tool.execute({
                season: SEASON,
                minMinutes: 0,
                sort: { metric: 'goals.per90' },
                includeMetrics: ['passAccuracy', 'goals.per90', 'goals.total'],
            });

            expect(result.summaryMetrics).toEqual([
                'goals.per90',
                'passAccuracy',
                'goals.total',
            ]);
            expect(result.candidates[0].metrics).toEqual({
                'goals.per90': { value: 0.5, matches: 2, minutes: 180 },
                passAccuracy: { value: 81.235, matches: 2, weightTotal: 60 },
                'goals.total': { value: 1, matches: 2 },
            });
            expect(search.mock.calls[0][0].criteria).not.toHaveProperty(
                'includeMetrics',
            );
        });

        it('preserves missing evidence as null with zero coverage, never as a zero value', async () => {
            const aggregate = candidateAggregate();
            const base = evidence();

            search.mockResolvedValue(
                evidence({
                    search: {
                        ...base.search,
                        candidates: [
                            {
                                ...base.search.candidates[0],
                                sortValue: null,
                                aggregate: {
                                    ...aggregate,
                                    minutesPlayed: {
                                        total: null,
                                        matchesWithData: 0,
                                    },
                                },
                            },
                        ],
                    },
                }),
            );

            const result = await tool.execute({
                season: SEASON,
                minMinutes: 0,
                includeMetrics: [
                    'expectedAssists.per90',
                    'tackles.total',
                    'averageRating',
                ],
            });
            const [candidate] = result.candidates;

            expect(candidate.metrics).toEqual({
                'expectedAssists.per90': { value: null, matches: 0, minutes: 0 },
                'tackles.total': { value: null, matches: 0 },
                averageRating: { value: 7.25, matches: 2 },
            });
            expect(candidate.appearances.minutesPlayed).toEqual({
                total: null,
                matchesWithData: 0,
            });
        });

        it('lists clubs in scope other than the most recent one', async () => {
            const base = evidence();

            search.mockResolvedValue(
                evidence({
                    clubs: [
                        {
                            ...base.clubs[0],
                            clubId: 'c_old',
                            name: 'Old Club',
                            appearances: 1,
                        },
                        ...base.clubs,
                    ],
                }),
            );

            const result = await tool.execute({ season: SEASON, minMinutes: 0 });

            expect(result.candidates[0].otherClubsInScope).toEqual([
                { clubId: 'c_old', name: 'Old Club', appearances: 1 },
            ]);
        });
    });

    describe('limit', () => {
        it('defaults to 10 for the agent', async () => {
            await tool.execute({ season: SEASON, minMinutes: 0 });

            expect(search.mock.calls[0][0].criteria.limit).toBe(10);
        });

        it('accepts up to 20 and preserves moreCandidatesAvailable', async () => {
            const result = await tool.execute({
                season: SEASON,
                minMinutes: 0,
                limit: 20,
            });

            expect(search.mock.calls[0][0].criteria.limit).toBe(20);
            expect(result.criteria.limit).toBe(20);
            expect(result.moreCandidatesAvailable).toBe(true);
        });

        it.each([21, 50, 0, 2.5, '10'])(
            'rejects %o before any database work',
            async (limit) => {
                const error = await tool
                    .execute({ season: SEASON, minMinutes: 0, limit })
                    .catch((caught: unknown) => caught);

                expect(error).toBeInstanceOf(AgentToolError);
                expect(error).toMatchObject({
                    code: 'invalid_input',
                    message: 'limit must be an integer from 1 to 20',
                });
                expect(search).not.toHaveBeenCalled();
            },
        );

        it('reports a limit issue together with the service issues', async () => {
            const error = (await tool
                .execute({ season: '', minMinutes: 0, limit: 30 })
                .catch((caught: unknown) => caught)) as AgentToolError;

            expect(error.code).toBe('invalid_input');
            expect(error.message).toMatch(/limit must be an integer from 1 to 20/);
            expect(error.message).toMatch(/season must be/);
            expect(search).not.toHaveBeenCalled();
        });
    });

    it('returns an empty search as a result, not an error', async () => {
        search.mockResolvedValue(
            evidence({
                search: {
                    totalEligible: 0,
                    excludedByClub: 0,
                    excludedWithAmbiguousClubEvidence: 0,
                    playersInScope: 30,
                    candidates: [],
                },
                clubs: [],
                leagues: [],
                startingSlots: [],
                recentAppearances: [],
                excludedClub: null,
            }),
        );

        const result = await tool.execute({ season: SEASON, minMinutes: 5000 });

        expect(result).toMatchObject({
            totalEligibleCandidates: 0,
            returnedCandidates: 0,
            moreCandidatesAvailable: false,
            candidates: [],
        });
        expect(result.limitations.map((l) => l.code)).toContain(
            'no_matching_candidates',
        );
    });

    it.each([
        ['a missing minMinutes', { season: SEASON }, /minMinutes must be an integer/],
        [
            'an unsupported metric',
            {
                season: SEASON,
                minMinutes: 0,
                metricFilters: [{ metric: 'salary', operator: 'lt', value: 1 }],
            },
            /metricFilters\[0\]\.metric must be a supported metric id/,
        ],
        [
            'a prototype key as a metric',
            { season: SEASON, minMinutes: 0, sort: { metric: '__proto__' } },
            /sort\.metric must be a supported metric id/,
        ],
        [
            'an unsupported position',
            { season: SEASON, minMinutes: 0, positions: ['sweeper'] },
            /positions\[0\] must be one of/,
        ],
        [
            'an unsupported operator',
            {
                season: SEASON,
                minMinutes: 0,
                metricFilters: [{ metric: 'goals.per90', operator: '>=', value: 1 }],
            },
            /operator must be one of/,
        ],
        [
            'a non-finite value',
            {
                season: SEASON,
                minMinutes: 0,
                metricFilters: [{ metric: 'goals.per90', operator: 'gt', value: '1' }],
            },
            /value must be a finite number/,
        ],
        [
            'minMinutes on a non-per-90 coverage requirement',
            {
                season: SEASON,
                minMinutes: 0,
                coverageRequirements: [{ metric: 'goals.total', minMinutes: 90 }],
            },
            /applies only to per-90 metrics/,
        ],
        ['an excessive limit', { season: SEASON, minMinutes: 0, limit: 500 }, /limit must be an integer from 1 to 20/],
        [
            'an appearance metric in includeMetrics',
            { season: SEASON, minMinutes: 0, includeMetrics: ['minutesPlayed'] },
            /includeMetrics\[0\] must be a supported metric id/,
        ],
        [
            'an unsupported metric in includeMetrics',
            { season: SEASON, minMinutes: 0, includeMetrics: ['salary'] },
            /includeMetrics\[0\] must be a supported metric id/,
        ],
        [
            'an empty includeMetrics',
            { season: SEASON, minMinutes: 0, includeMetrics: [] },
            /includeMetrics must be an array of 1 to 10 metric ids/,
        ],
        [
            'too many includeMetrics',
            {
                season: SEASON,
                minMinutes: 0,
                includeMetrics: CANDIDATE_METRIC_IDS.filter((id) =>
                    id.endsWith('.per90'),
                ).slice(0, 11),
            },
            /includeMetrics must be an array of 1 to 10 metric ids/,
        ],
        [
            'an unexpected argument',
            { season: SEASON, minMinutes: 0, maxAge: 23 },
            /unsupported fields: maxAge/,
        ],
        ['a non-object', 'strikers please', /request must be an object/],
    ])('rejects %s before any database work', async (_case, input, message) => {
        const error = await tool
            .execute(input)
            .catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(AgentToolError);
        expect((error as AgentToolError).code).toBe('invalid_input');
        expect((error as AgentToolError).message).toMatch(message);
        expect(search).not.toHaveBeenCalled();
    });

    it('lists every validation issue at once', async () => {
        const error = (await tool
            .execute({ season: '', minMinutes: -1 })
            .catch((caught: unknown) => caught)) as AgentToolError;

        expect(error.message).toMatch(/season must be/);
        expect(error.message).toMatch(/minMinutes must be/);
    });

    it('propagates service failures as internal errors', async () => {
        search.mockRejectedValue(new Error('syntax error at or near "SELECT"'));

        const error = await tool
            .execute({ season: SEASON, minMinutes: 0 })
            .catch((caught: unknown) => caught);

        expect(error).not.toBeInstanceOf(AgentToolError);
    });
});
