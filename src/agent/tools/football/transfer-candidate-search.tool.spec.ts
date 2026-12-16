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
import { TransferCandidateSearchTool } from './transfer-candidate-search.tool.js';

const SEASON = '2026/2027';
const at = (iso: string) => new Date(iso);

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
                    aggregate: {
                        ...emptyPlayerAggregate('p_1'),
                        appearances: 2,
                        starts: 2,
                    },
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
                'limit',
            ]);
            expect(schema.properties.limit).toMatchObject({
                minimum: 1,
                maximum: SEARCH_LIMITS.maxLimit,
            });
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

    it('returns a compact, JSON-serialisable result with its evidence', async () => {
        const result = await tool.execute({
            season: SEASON,
            minMinutes: 0,
            positions: ['striker'],
            excludeClubId: 'c_home',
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
            dataNature: { observedPerformanceOnly: true },
            positionMappingStatus: 'provisional',
        });
        expect(result.mostRecentObservedClubBasis).toMatch(
            /does not establish current registration/,
        );

        const [candidate] = result.candidates;

        expect(candidate).toMatchObject({
            rank: 1,
            playerId: 'p_1',
            sortValue: 0.333,
            mostRecentObservedClub: {
                status: 'observed',
                club: { clubId: 'c_a', name: 'Club A' },
                lastAppearanceDate: '2026-10-01',
                evidenceMatchIds: ['m_2'],
            },
            mostRecentAppearanceInScope: {
                matchId: 'm_2',
                date: '2026-10-01',
                clubId: 'c_a',
                leagueId: 'l_1',
            },
            clubsInScope: [
                {
                    clubId: 'c_a',
                    minutesPlayed: { total: 180, matchesWithData: 2 },
                },
            ],
            positions: {
                lineupStarts: 2,
                primary: { position: 'left_wing', starts: 1 },
                primaryTied: true,
                matchedRequestedPositions: [
                    {
                        position: 'striker',
                        starts: 1,
                        shareOfStartsPct: 50,
                        isPrimary: false,
                    },
                ],
            },
        });
        expect(result.limitations.map((l) => l.code)).toEqual(
            expect.arrayContaining([
                'observed_performance_only',
                'most_recent_club_not_registration',
                'no_suitability_judgement',
                'small_sample',
            ]),
        );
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
        ['an excessive limit', { season: SEASON, minMinutes: 0, limit: 500 }, /limit must be an integer from 1 to 50/],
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
