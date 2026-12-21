import {
    describe,
    it,
    expect,
    vi,
} from 'vitest';

import { AcademyPromotionAssessmentService } from './academy-promotion-assessment.service.js';

import type { AgentOrchestrationService } from '../agent/agent-orchestration.service.js';
import type { AgentRunResult } from '../agent/types/agent-run.type.js';
import type { AcademyPromotionAssessment } from './dto/academy-promotion-assessment.dto.js';

const assessment: AcademyPromotionAssessment = {
    recommendation: 'insufficient_evidence',
    summary: 'Oliver demonstrates strong performance.',
    reasons: [
        'Rating of 88 exceeds the minimum requirement.',
    ],
    missingEvidence: [
        'Completion of six mentoring sessions.',
    ],
    policyChunkIds: [
        'POL-001:2.0:1:0',
        'POL-002:1:1:0',
    ],
};

function createResult(): AgentRunResult {
    return {
        response: JSON.stringify(assessment),
        usage: {
            llmCalls: 3,
            toolCalls: 2,
            inputTokens: 1200,
            uncachedInputTokens: 1200,
            cacheCreationInputTokens: 0,
            cacheReadInputTokens: 0,
            outputTokens: 300,
            durationMs: 2500,
        },
        successfulTools: [
            {
                toolCallId: 'toolu_player',
                toolName: 'get_academy_player',
                input: {
                    playerId: 'ACA-001',
                },
                result: {
                    playerId: 'ACA-001',
                    rating: 88,
                },
            },
            {
                toolCallId: 'toolu_policy',
                toolName: 'search_academy_policies',
                input: {
                    query: 'Promotion requirements',
                },
                result: [
                    {
                        chunkId: 'POL-001:2.0:1:0',
                        text: 'Minimum rating is 80.',
                    },
                    {
                        chunkId: 'POL-002:1:1:0',
                        text: 'Six mentoring sessions are required.',
                    },
                ],
            },
        ],
    };
}

function setup() {
    const run =
        vi.fn<AgentOrchestrationService['run']>();

    run.mockResolvedValue(createResult());

    const service =
        new AcademyPromotionAssessmentService({
            run,
        });

    return {
        service,
        run,
    };
}

describe('AcademyPromotionAssessmentService', () => {
    it('returns a validated promotion assessment', async () => {
        const { service, run } = setup();

        const result = await service.assess('ACA-001');

        expect(result).toEqual({
            playerId: 'ACA-001',
            assessment,
            usage: createResult().usage,
        });

        expect(run).toHaveBeenCalledWith(
            expect.objectContaining({
                userPrompt: expect.stringContaining(
                    'ACA-001',
                ),
                maxIterations: 8,
                maxToolCalls: 12,
                timeoutMs: 90_000,
                // Exactly the academy tools: no football tools.
                allowedTools: [
                    'get_academy_player',
                    'search_academy_policies',
                ],
            }),
            undefined,
        );
    });

    it('rejects an invalid player identifier', async () => {
        const { service, run } = setup();

        await expect(
            service.assess('   '),
        ).rejects.toThrow(
            'A valid playerId is required',
        );

        expect(run).not.toHaveBeenCalled();
    });

    it('rejects invalid assessment JSON', async () => {
        const { service, run } = setup();

        run.mockResolvedValue({
            ...createResult(),
            response: 'Not valid JSON',
        });

        await expect(
            service.assess('ACA-001'),
        ).rejects.toThrow(
            'Agent returned invalid assessment JSON',
        );
    });

    it('rejects an invalid recommendation value', async () => {
        const { service, run } = setup();

        run.mockResolvedValue({
            ...createResult(),
            response: JSON.stringify({
                ...assessment,
                recommendation: 'promote_immediately',
            }),
        });

        await expect(
            service.assess('ACA-001'),
        ).rejects.toThrow(
            'Invalid promotion recommendation',
        );
    });

    it('rejects unverified policy citations', async () => {
        const { service, run } = setup();

        run.mockResolvedValue({
            ...createResult(),
            response: JSON.stringify({
                ...assessment,
                policyChunkIds: [
                    'POL-003:1.0:1:0',
                ],
            }),
        });

        await expect(
            service.assess('ACA-001'),
        ).rejects.toThrow(
            'Unverified policy citation',
        );
    });

    it('rejects assessments without player evidence', async () => {
        const { service, run } = setup();

        run.mockResolvedValue({
            ...createResult(),
            successfulTools: [],
        });

        await expect(
            service.assess('ACA-001'),
        ).rejects.toThrow(
            'Assessment has no retrieved player evidence',
        );
    });

    it('rejects evidence for a different player', async () => {
        const { service, run } = setup();

        const result = createResult();

        result.successfulTools[0].result = {
            playerId: 'ACA-002',
            rating: 92,
        };

        run.mockResolvedValue(result);

        await expect(
            service.assess('ACA-001'),
        ).rejects.toThrow(
            'Assessment contains evidence for an unexpected player',
        );
    });

    it('rejects definitive recommendations without policy evidence', async () => {
        const { service, run } = setup();

        const result = createResult();

        result.successfulTools =
            result.successfulTools.filter(
                (tool) =>
                    tool.toolName === 'get_academy_player',
            );

        result.response = JSON.stringify({
            ...assessment,
            recommendation: 'do_not_recommend',
            policyChunkIds: [],
        });

        run.mockResolvedValue(result);

        await expect(
            service.assess('ACA-001'),
        ).rejects.toThrow(
            'A definitive recommendation requires policy evidence',
        );
    });

    it('accepts a positive recommendation with complete evidence', async () => {
        const { service, run } = setup();

        run.mockResolvedValue(createPositiveResult());

        const result = await service.assess('ACA-001');

        expect(result.assessment.recommendation)
            .toBe('recommend');
    });

    it('rejects positive recommendations with declared missing evidence', async () => {
        const { service, run } = setup();

        const result = createPositiveResult();

        result.response = JSON.stringify({
            ...assessment,
            recommendation: 'recommend',
            missingEvidence: ['Mentoring records'],
        });

        run.mockResolvedValue(result);

        await expect(service.assess('ACA-001'))
            .rejects.toThrow(
                'Promotion cannot be recommended with missing evidence',
            );
    });   
    
    it.each([
        { mentoringSessions: null },
        { mentoringSessions: undefined },
        { mentoringSessions: -1 },
        { mentoringSessions: '8' },
        { physicalReadiness: false },
        { technicalReadiness: false },
        { tacticalReadiness: null },
        { consistentPerformance: false },
        { professionalConductAssessment: '' },
        { feedbackAssessment: null },
    ])('rejects unsupported positive recommendations: %j',
        async (invalidEvidence) => {
            const { service, run } = setup();

            const result = createPositiveResult();

            result.successfulTools[0].result = {
                ...(result.successfulTools[0].result as
                    Record<string, unknown>),
                ...invalidEvidence,
            };

            run.mockResolvedValue(result);

            await expect(service.assess('ACA-001'))
                .rejects.toThrow(
                    'Promotion recommendation is not supported by player evidence',
                );
        },
    );    
});

function createPositiveResult(): AgentRunResult {
    const result = createResult();

    result.successfulTools[0].result = {
        playerId: 'ACA-001',
        rating: 88,
        matchesAssessed: 22,
        trainingAttendance: 98,
        disciplinaryIncidents: 0,
        mentoringSessions: 8,
        technicalReadiness: true,
        tacticalReadiness: true,
        physicalReadiness: true,
        consistentPerformance: true,
        professionalConductAssessment:
            'Excellent professional conduct.',
        feedbackAssessment:
            'Responds constructively to feedback.',
    };

    result.response = JSON.stringify({
        ...assessment,
        recommendation: 'recommend',
        summary: 'Oliver meets the promotion criteria.',
        reasons: [
            'Rating exceeds the minimum requirement.',
            'Eight mentoring sessions completed.',
            'All readiness assessments are positive.',
        ],
        missingEvidence: [],
    });

    return result;
}