import { inspect } from 'node:util';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
    CandidateSearchEvidence,
    TransferCandidateRepository,
} from '../../../football/recruitment/transfer-candidate.repository.js';
import { TransferCandidateService } from '../../../football/recruitment/transfer-candidate.service.js';
import type { SquadAnalysisService } from '../../../football/squad/squad-analysis.service.js';
import { emptyPlayerAggregate } from '../../../football/statistics/player-aggregation.query.js';
import type { PlayerStatisticsService } from '../../../football/statistics/player-statistics.service.js';
import type { TeamTacticalService } from '../../../football/tactics/team-tactical.service.js';
import { SuitabilityScoringService } from '../../../football/transfer-analysis/scoring/suitability-scoring.service.js';
import type {
    AgentLlmRequest,
    AgentLlmResponse,
} from '../../agent-llm.service.js';
import { AgentOrchestrationService } from '../../agent-orchestration.service.js';
import { AgentToolRegistry } from '../../agent-tool-registry.service.js';
import { TRANSFER_ASSESSMENT_TOOLS } from '../../agent-tool-sets.js';
import type { AgentEvent } from '../../types/agent-event.type.js';
import {
    candidateObservations,
    footballEvidence,
} from './football-tool-evidence.js';
import { PlayerStatisticsTool } from './player-statistics.tool.js';
import { SquadAnalysisTool } from './squad-analysis.tool.js';
import { TeamTacticalProfileTool } from './team-tactical-profile.tool.js';
import { TransferCandidateSearchTool } from './transfer-candidate-search.tool.js';

const SEASON = '2026/2027';
const IMAGE = 'https://example.invalid/private-image.png';
const at = (iso: string) => new Date(iso);

const metric = (
    per90: number,
    minutesBasis: 'minutes_played' | 'advanced_minutes_played',
) => ({
    total: per90 * 6,
    per90,
    coverage: {
        matchesWithData: 6,
        matchesWithMinutes: 6,
        minutesWithData: 540,
        minutesBasis,
    },
});

/** A striker with six starts, whose xG per 90 differs by searched league. */
function searchEvidence(
    leagueId: string,
    expectedGoals: number,
): CandidateSearchEvidence {
    const base = emptyPlayerAggregate('p_1');
    const kickoffAt = at('2026-10-01T15:00:00Z');

    return {
        search: {
            totalEligible: 1,
            excludedByClub: 0,
            excludedWithAmbiguousClubEvidence: 0,
            playersInScope: 20,
            candidates: [
                {
                    rank: 1,
                    playerId: 'p_1',
                    name: 'Player One',
                    imageUrl: IMAGE,
                    sortValue: 540,
                    aggregate: {
                        ...base,
                        appearances: 6,
                        starts: 6,
                        matchesWithLineupData: 6,
                        minutesPlayed: { total: 540, matchesWithData: 6 },
                        additive: {
                            ...base.additive,
                            goals: metric(0.4, 'minutes_played'),
                            expectedGoals: metric(
                                expectedGoals,
                                'minutes_played',
                            ),
                            expectedAssists: metric(0.1, 'minutes_played'),
                            chancesCreated: metric(
                                1,
                                'advanced_minutes_played',
                            ),
                            aerialsWon: metric(2, 'advanced_minutes_played'),
                        },
                    },
                },
            ],
        },
        leagueCoverage: [
            {
                leagueId,
                name: leagueId,
                matches: 40,
                earliestKickoffAt: at('2026-08-01T15:00:00Z'),
                latestKickoffAt: kickoffAt,
                matchesWithPlayerStatistics: 40,
                matchesWithAdvancedStatistics: 40,
                matchesWithLineups: 40,
            },
        ],
        excludedClub: null,
        clubs: [],
        leagues: [],
        startingSlots: [1, 2, 3, 4, 5, 6].map((n) => ({
            matchId: `m_${n}`,
            playerId: 'p_1',
            positionId: 104,
            formation: '4-3-3',
            kickoffAt: at(`2026-09-0${n}T15:00:00Z`),
        })),
        recentAppearances: [
            {
                playerId: 'p_1',
                matchId: 'm_6',
                kickoffAt,
                clubId: 'c_a',
                clubName: 'Club A',
                clubImageUrl: IMAGE,
                leagueId,
                leagueName: leagueId,
                withinRecruitmentLeagues: true,
                isLatestInSeason: true,
                isLatestInScope: true,
            },
        ],
    };
}

/** Deliberately not representable in the 3 decimals the LLM sees. */
const EXPECTED_GOALS: Record<string, number> = {
    l_1: 0.1500123456,
    l_2: 0.5999876543,
};

const response = (
    content: unknown[],
    stopReason: AgentLlmResponse['stop_reason'],
) =>
    ({
        content,
        stop_reason: stopReason,
        usage: { input_tokens: 1, output_tokens: 1 },
    }) as AgentLlmResponse;

const searchCall = (id: string, leagueId: string) =>
    response(
        [
            {
                type: 'tool_use',
                id,
                name: 'search_transfer_candidates',
                input: { season: SEASON, minMinutes: 90, leagueIds: [leagueId] },
            },
        ],
        'tool_use',
    );

const done = () => response([{ type: 'text', text: 'Done' }], 'end_turn');

describe('football tool evidence through an agent run', () => {
    const search = vi.fn<TransferCandidateRepository['search']>();
    const registry = new AgentToolRegistry([
        new PlayerStatisticsTool({} as PlayerStatisticsService),
        new SquadAnalysisTool({} as SquadAnalysisService),
        new TeamTacticalProfileTool({} as TeamTacticalService),
        new TransferCandidateSearchTool(
            new TransferCandidateService({
                search,
            } as unknown as TransferCandidateRepository),
        ),
    ]);

    beforeEach(() => {
        vi.resetAllMocks();
        search.mockImplementation(async ({ criteria }) => {
            const [leagueId] = criteria.leagueIds!;

            return searchEvidence(leagueId, EXPECTED_GOALS[leagueId]);
        });
    });

    async function run(leagueIds: string[]) {
        const requests: AgentLlmRequest[] = [];
        const events: AgentEvent[] = [];
        const script = [
            ...leagueIds.map((id, n) => searchCall(`toolu_${n}`, id)),
            done(),
        ];
        const service = new AgentOrchestrationService(
            {
                complete: async (request) => {
                    requests.push({
                        ...request,
                        messages: structuredClone(request.messages),
                    });

                    return script.shift()!;
                },
            },
            registry,
        );
        const result = await service.run(
            {
                systemPrompt: 'Test.',
                userPrompt: 'Test.',
                allowedTools: TRANSFER_ASSESSMENT_TOOLS,
                maxIterations: 5,
                maxOutputTokensPerCall: 100,
                maxToolCalls: 5,
                timeoutMs: 10_000,
            },
            (event) => {
                events.push(event);
            },
        );

        return { result, requests, events };
    }

    it('sends the LLM only the compact result, and retains the original', async () => {
        const { result, requests, events } = await run(['l_1']);
        const [execution] = result.successfulTools;
        const evidence = footballEvidence(
            execution,
            'search_transfer_candidates',
        )!;

        // One query serves both representations.
        expect(search).toHaveBeenCalledTimes(1);

        const original = evidence.candidates[0];

        expect(original.core.expectedGoals.per90).toBe(EXPECTED_GOALS.l_1);
        expect(original.core.expectedGoals.coverage).toEqual({
            matchesWithData: 6,
            matchesWithMinutes: 6,
            minutesWithData: 540,
            minutesBasis: 'minutes_played',
        });
        expect(original.imageUrl).toBe(IMAGE);
        expect(original.mostRecentObservedClub.club?.imageUrl).toBe(IMAGE);
        expect(original.positions.primary).toMatchObject({
            position: 'striker',
            starts: 6,
        });
        expect(evidence.criteria).toMatchObject({
            season: SEASON,
            leagueIds: ['l_1'],
            minMinutes: 90,
        });
        expect(execution.input).toEqual({
            season: SEASON,
            minMinutes: 90,
            leagueIds: ['l_1'],
        });

        const sent = JSON.stringify(requests[1].messages);

        expect(sent).toContain('Player One');
        expect(sent).toContain(
            JSON.stringify(JSON.stringify(execution.result)).slice(1, -1),
        );
        // Serialised copies, logs and events all stay free of evidence.
        for (const exposed of [
            sent,
            JSON.stringify(events),
            JSON.stringify(result),
            inspect(result, { depth: null, showHidden: true }),
        ]) {
            expect(exposed).not.toContain(IMAGE);
            expect(exposed).not.toContain(String(EXPECTED_GOALS.l_1));
        }
    });

    it('keeps one player\'s league scopes apart, each directly scorable', async () => {
        const { result } = await run(['l_1', 'l_2']);
        const observations = candidateObservations(
            result.successfulTools,
            'p_1',
        );

        expect(
            observations.map(({ toolCallId, search: { criteria } }) => [
                toolCallId,
                criteria.leagueIds,
            ]),
        ).toEqual([
            ['toolu_0', ['l_1']],
            ['toolu_1', ['l_2']],
        ]);

        const scoring = new SuitabilityScoringService();
        const scores = observations.map(({ candidate }) => {
            const scored = scoring.score({ ...candidate, role: 'striker' });

            expect(scored.status).toBe('scored');

            return scored.status === 'scored'
                ? {
                      xg: scored.components.find(
                          (item) => item.criterion === 'expectedGoals.per90',
                      )!.observed,
                      minutes: candidate.appearances.minutesPlayed.total,
                      score: scored.suitability.score,
                  }
                : null;
        });

        // Unrounded, and neither summed nor averaged across the searches.
        expect(scores).toEqual([
            expect.objectContaining({ xg: EXPECTED_GOALS.l_1, minutes: 540 }),
            expect.objectContaining({ xg: EXPECTED_GOALS.l_2, minutes: 540 }),
        ]);
        expect(scores[1]!.score).toBeGreaterThan(scores[0]!.score);
        expect(candidateObservations(result.successfulTools, 'p_2')).toEqual(
            [],
        );
    });

    it('isolates concurrent runs over the same tool instances', async () => {
        // Both searches are in flight before either returns, last first.
        let releaseFirst!: () => void;
        const secondDone = new Promise<void>((resolve) => {
            releaseFirst = resolve;
        });

        search.mockImplementation(async ({ criteria }) => {
            const [leagueId] = criteria.leagueIds!;

            if (leagueId === 'l_1') {
                await secondDone;
            }

            return searchEvidence(leagueId, EXPECTED_GOALS[leagueId]);
        });

        const firstRun = run(['l_1']);
        const second = await run(['l_2']);
        releaseFirst();
        const first = await firstRun;

        for (const [{ result }, leagueId] of [
            [first, 'l_1'],
            [second, 'l_2'],
        ] as const) {
            expect(result.successfulTools).toHaveLength(1);

            const [observation] = candidateObservations(
                result.successfulTools,
                'p_1',
            );

            expect(observation.search.criteria.leagueIds).toEqual([leagueId]);
            expect(observation.candidate.core.expectedGoals.per90).toBe(
                EXPECTED_GOALS[leagueId],
            );
        }
    });

    it('gives evidence only under the tool that produced it', async () => {
        const { result } = await run(['l_1']);

        expect(
            footballEvidence(
                result.successfulTools[0],
                'get_player_statistics',
            ),
        ).toBeNull();
    });
});
