import 'reflect-metadata';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test, type TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';

import { AppModule } from '../src/app.module.js';
import { AcademyPromotionAssessmentService } from '../src/academy/academy-promotion-assessment.service.js';
import {
    AgentLlmService,
    type AgentLlmRequest,
    type AgentLlmResponse,
} from '../src/agent/agent-llm.service.js';
import { AgentOrchestrationService } from '../src/agent/agent-orchestration.service.js';
import {
    ACADEMY_PROMOTION_TOOLS,
    CLUB_ANALYSIS_TOOLS,
    TRANSFER_ASSESSMENT_TOOLS,
} from '../src/agent/agent-tool-sets.js';
import { AgentToolRegistry } from '../src/agent/agent-tool-registry.service.js';
import type { AgentEvent } from '../src/agent/types/agent-event.type.js';
import { AgentToolError } from '../src/agent/types/agent-tool-error.js';
import { TransferAnalysisService } from '../src/football/transfer-analysis/transfer-analysis.service.js';
import { parseTransferAnalysisResult } from '../src/football/transfer-analysis/transfer-analysis.validation.js';

/*
 * The football agent tools wired through the real AppModule: dependency
 * injection, the registry, allowlists and the tools against the docker
 * Postgres. The LLM is replaced by a scripted fake, so no Anthropic call is
 * made. The module is compiled but not initialised, so no lifecycle hook
 * runs (in particular, no SQS consumer starts polling).
 *
 * Only data-independent behaviour is asserted (unknown ids, empty searches,
 * validation); the services' data handling is covered by their own e2e
 * tests. Nothing is written.
 */
describe('Football agent tools (integration)', () => {
    let moduleRef: TestingModule;
    let registry: AgentToolRegistry;
    let orchestration: AgentOrchestrationService;

    const script: AgentLlmResponse[] = [];
    const requests: AgentLlmRequest[] = [];

    const fakeLlm: AgentLlmService = {
        async complete(request) {
            // Snapshot: the orchestrator keeps appending to the same array.
            requests.push({
                ...request,
                messages: structuredClone(request.messages),
            });

            const next = script.shift();

            if (!next) {
                throw new Error('Fake LLM script exhausted');
            }

            return next;
        },
    };

    const usage = {
        input_tokens: 1,
        output_tokens: 1,
    } as AgentLlmResponse['usage'];

    const toolUse = (
        id: string,
        name: string,
        input: unknown,
    ): AgentLlmResponse => ({
        stop_reason: 'tool_use',
        usage,
        content: [
            { type: 'tool_use', id, name, input, caller: { type: 'direct' } },
        ],
    });

    const text = (value: string): AgentLlmResponse => ({
        stop_reason: 'end_turn',
        usage,
        content: [{ type: 'text', text: value, citations: null }],
    });

    const baseOptions = {
        systemPrompt: 'Integration test.',
        userPrompt: 'Integration test.',
        maxIterations: 4,
        maxOutputTokensPerCall: 256,
        maxToolCalls: 4,
        timeoutMs: 30_000,
    };

    beforeAll(async () => {
        moduleRef = await Test.createTestingModule({
            imports: [AppModule],
        })
            .overrideProvider(AgentLlmService)
            .useValue(fakeLlm)
            .compile();

        registry = moduleRef.get(AgentToolRegistry);
        orchestration = moduleRef.get(AgentOrchestrationService);
    });

    afterAll(async () => {
        await moduleRef?.get(DataSource).destroy();
    });

    it('registers the academy and football tools once each', () => {
        expect(
            registry.getDefinitions().map((tool) => tool.name).sort(),
        ).toEqual(
            [...ACADEMY_PROMOTION_TOOLS, ...TRANSFER_ASSESSMENT_TOOLS].sort(),
        );
    });

    it('scopes each workflow tool set to registered tools', () => {
        expect(
            registry
                .scope(TRANSFER_ASSESSMENT_TOOLS)
                .definitions.map((tool) => tool.name),
        ).toEqual([
            'get_player_statistics',
            'get_squad_analysis',
            'get_team_tactical_profile',
            'search_transfer_candidates',
        ]);
        expect(
            registry
                .scope(ACADEMY_PROMOTION_TOOLS)
                .definitions.map((tool) => tool.name),
        ).toEqual(['get_academy_player', 'search_academy_policies']);
    });

    describe('tools against the database', () => {
        const scope = () => registry.scope(TRANSFER_ASSESSMENT_TOOLS);
        const missing = `itest-missing-${Date.now()}`;

        it.each([
            ['get_player_statistics', { playerId: missing, season: '2026/2027' }],
            ['get_squad_analysis', { clubId: missing, season: '2026/2027' }],
            ['get_team_tactical_profile', { clubId: missing, season: '2026/2027' }],
        ])('%s reports an unknown id as not_found', async (name, input) => {
            const error = await scope()
                .execute(name, input)
                .catch((caught: unknown) => caught);

            expect(error).toBeInstanceOf(AgentToolError);
            expect(error).toMatchObject({ code: 'not_found' });
        });

        it('search_transfer_candidates returns an empty, serialisable result', async () => {
            const result = await scope().execute(
                'search_transfer_candidates',
                {
                    season: '1900/1901',
                    minMinutes: 0,
                    excludeClubId: missing,
                },
            );

            expect(JSON.parse(JSON.stringify(result))).toEqual(result);
            expect(result).toMatchObject({
                totalEligibleCandidates: 0,
                returnedCandidates: 0,
                candidates: [],
                dataCoverage: { matchesInScope: 0 },
            });
            expect(
                (result as { limitations: { code: string }[] }).limitations.map(
                    (limitation) => limitation.code,
                ),
            ).toEqual(
                expect.arrayContaining([
                    'no_ingested_matches',
                    'excluded_club_not_found',
                ]),
            );
        });

        it('search_transfer_candidates returns at most 10 compact summaries by default', async () => {
            const result = (await scope().execute(
                'search_transfer_candidates',
                {
                    season: '2026/2027',
                    minMinutes: 0,
                    sort: { metric: 'expectedGoals.per90' },
                    includeMetrics: ['passAccuracy'],
                },
            )) as {
                criteria: { limit: number };
                returnedCandidates: number;
                totalEligibleCandidates: number;
                moreCandidatesAvailable: boolean;
                summaryMetrics: string[];
                candidates: Record<string, unknown>[];
                standingLimitations: string[];
            };

            expect(JSON.parse(JSON.stringify(result))).toEqual(result);
            expect(result.criteria.limit).toBe(10);
            expect(result.candidates.length).toBeLessThanOrEqual(10);
            expect(result.moreCandidatesAvailable).toBe(
                result.totalEligibleCandidates > result.returnedCandidates,
            );
            expect(result.summaryMetrics).toEqual([
                'expectedGoals.per90',
                'passAccuracy',
            ]);
            expect(result.standingLimitations).toContain('missing_is_not_zero');

            for (const candidate of result.candidates) {
                expect(Object.keys(candidate)).toEqual([
                    'rank',
                    'playerId',
                    'name',
                    'mostRecentObservedClub',
                    'otherClubsInScope',
                    'leagueIdsInScope',
                    'lastAppearanceInScopeDate',
                    'positions',
                    'appearances',
                    'metrics',
                ]);
                expect(Object.keys(candidate.metrics as object)).toEqual(
                    result.summaryMetrics,
                );
            }
        });

        it('search_transfer_candidates enforces the agent limit of 20', async () => {
            await expect(
                scope().execute('search_transfer_candidates', {
                    season: '2026/2027',
                    minMinutes: 0,
                    limit: 21,
                }),
            ).rejects.toMatchObject({
                code: 'invalid_input',
                message: 'limit must be an integer from 1 to 20',
            });
        });

        it('search_transfer_candidates rejects invalid input before querying', async () => {
            await expect(
                scope().execute('search_transfer_candidates', {
                    season: '2026/2027',
                    minMinutes: 0,
                    sort: { metric: 'goals; DROP TABLE football_players' },
                }),
            ).rejects.toMatchObject({ code: 'invalid_input' });
        });
    });

    it('runs a transfer-scoped agent through a football tool', async () => {
        requests.length = 0;
        script.push(
            toolUse('toolu_1', 'search_transfer_candidates', {
                season: '1900/1901',
                minMinutes: 0,
            }),
            text('No candidates.'),
        );

        const events: AgentEvent[] = [];
        const result = await orchestration.run(
            { ...baseOptions, allowedTools: TRANSFER_ASSESSMENT_TOOLS },
            (event) => {
                events.push(event);
            },
        );

        expect(requests[0].tools.map((tool) => tool.name)).toEqual([
            ...TRANSFER_ASSESSMENT_TOOLS,
        ]);
        expect(result.successfulTools).toMatchObject([
            {
                toolName: 'search_transfer_candidates',
                result: { totalEligibleCandidates: 0 },
            },
        ]);
        expect(events.map((event) => event.type)).toEqual([
            'agent_started',
            'llm_call_started',
            'llm_call_completed',
            'tool_requested',
            'tool_started',
            'tool_completed',
            'llm_call_started',
            'llm_call_completed',
            'agent_completed',
        ]);
    });

    it('resolves and runs the transfer analysis through the real module', async () => {
        // Never written: an id no ingested club can have.
        const clubId = 'itest-transfer-unknown-club';

        requests.length = 0;
        script.push(
            toolUse('toolu_1', 'get_team_tactical_profile', {
                clubId,
                season: '2026/2027',
            }),
            text(
                JSON.stringify({
                    tacticalAssessment: {
                        status: 'insufficient_evidence',
                        summary: 'No matches of the club are ingested.',
                        characteristics: [],
                        limitations: [],
                    },
                    squadNeeds: [],
                    missingEvidence: ['Ingested matches of the club.'],
                }),
            ),
        );

        const events: AgentEvent[] = [];
        const { result, usage } = await moduleRef
            .get(TransferAnalysisService)
            .analyse(
                { clubId, season: '2026/2027', recommendationCount: 3 },
                (event) => {
                    events.push(event);
                },
            );

        expect(parseTransferAnalysisResult(result)).toEqual(result);
        expect(result).toMatchObject({
            outcome: 'insufficient_evidence',
            recommendations: [],
            shortfall: { requested: 3, provided: 0 },
        });
        expect(result.limitations).toContainEqual({
            code: 'target_club_data_incomplete',
            message: 'The club is not in the ingested data.',
        });
        expect(usage).toMatchObject({ llmCalls: 2, toolCalls: 1 });
        expect(requests[0].tools.map((tool) => tool.name)).toEqual([
            ...CLUB_ANALYSIS_TOOLS,
        ]);
        expect(requests[0]).toMatchObject({
            maxOutputTokens: 16_000,
            timeoutMs: 120_000,
        });
        expect(events).toContainEqual(
            expect.objectContaining({
                type: 'tool_failed',
                error: expect.stringMatching(/^not_found: /),
            }),
        );
    });

    it('ranks the whole local pool for a role, though the LLM names nobody', async () => {
        const season = '2026/2027';
        const leagueId = 'l_4WFCIZ';
        const [club]: { clubId: string }[] = await moduleRef
            .get(DataSource)
            .query(
                `SELECT home_club_id AS "clubId" FROM football_matches
                 WHERE league_id = $1 AND season = $2
                 GROUP BY home_club_id ORDER BY count(*) DESC, home_club_id
                 LIMIT 1`,
                [leagueId, season],
            );
        const need = {
            position: 'striker',
            priority: 'high',
            rationale: 'Observed usage of the position.',
            roleDescription: 'Leads the line.',
            evidence: [{ kind: 'position_usage', position: 'centre_back' }],
        };
        const scope = { clubId: club.clubId, season, leagueId };

        script.push(
            toolUse('toolu_1', 'get_team_tactical_profile', scope),
            toolUse('toolu_2', 'get_squad_analysis', scope),
            text(
                JSON.stringify({
                    tacticalAssessment: {
                        status: 'insufficient_evidence',
                        summary: 'Not judged by this test.',
                        characteristics: [],
                        limitations: [],
                    },
                    squadNeeds: [need],
                    missingEvidence: [],
                }),
            ),
            // The explanation is no valid one: the application writes it.
            text('{}'),
        );

        const { result } = await moduleRef.get(TransferAnalysisService).analyse({
            clubId: club.clubId,
            season,
            leagueId,
            recruitmentLeagueIds: [leagueId],
            recommendationCount: 5,
        });
        const { pool, roles, narrative } = result.recruitment!;

        expect(parseTransferAnalysisResult(result)).toEqual(result);
        expect(roles).toHaveLength(1);
        // More than the 20 players the agent's own search could return.
        expect(roles[0].pooledPlayers).toBeGreaterThan(20);
        expect(roles[0].pooledPlayers).toBe(
            Math.min(50, roles[0].eligiblePlayers),
        );
        expect(result.recommendations).toHaveLength(Math.min(5, pool.ranked));
        expect(narrative).toEqual({
            source: 'application',
            fallbackReason: 'invalid',
        });

        for (const { league } of result.recommendations) {
            expect(league.leagueId).toBe(leagueId);
        }
    }, 60_000);

    it('keeps the academy assessment to its own tools', async () => {
        requests.length = 0;
        script.push(
            toolUse('toolu_1', 'search_transfer_candidates', {
                season: '2026/2027',
                minMinutes: 0,
            }),
            text('not json'),
        );

        const events: AgentEvent[] = [];

        await expect(
            moduleRef
                .get(AcademyPromotionAssessmentService)
                .assess('ACA-001', (event) => {
                    events.push(event);
                }),
        ).rejects.toThrow('Agent returned invalid assessment JSON');

        expect(requests[0].tools.map((tool) => tool.name)).toEqual([
            'get_academy_player',
            'search_academy_policies',
        ]);
        // The football tool is registered but refused for this workflow.
        expect(requests[1].messages.at(-1)).toEqual({
            role: 'user',
            content: [
                {
                    type: 'tool_result',
                    tool_use_id: 'toolu_1',
                    content:
                        'not_permitted: Tool "search_transfer_candidates" is not available in this workflow',
                    is_error: true,
                },
            ],
        });
        expect(events.map((event) => event.type)).toContain('tool_failed');
    });
});
