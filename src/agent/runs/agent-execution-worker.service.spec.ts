import {
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';

import { AgentExecutionWorkerService } from './agent-execution-worker.service.js';

import type { AgentRunService } from './agent-run.service.js';

import type {
    AcademyPromotionAssessmentService,
} from '../../academy/academy-promotion-assessment.service.js';

import type {
    TransferAnalysisService,
} from '../../football/transfer-analysis/transfer-analysis.service.js';

import type {
    AgentEventHandler,
} from '../types/agent-event.type.js';

describe('AgentExecutionWorkerService', () => {
    const runs = {
        claimForProcessing: vi.fn(),
        findById: vi.fn(),
        appendEvent: vi.fn(),
        markCompleted: vi.fn(),
        markFailed: vi.fn(),
        releaseForRetry: vi.fn(),
    };

    const academyAssessment = {
        assess: vi.fn(),
    };

    const transferAnalysis = {
        analyse: vi.fn(),
    };

    const runId = 'test-run-id';
    const token = 'processing-token';

    const run = {
        runId,
        runType: 'academy_promotion',
        subjectId: 'ACA-001',
        status: 'processing',
    };

    const result = {
        playerId: 'ACA-001',
        assessment: {
            recommendation: 'insufficient_evidence',
        },
    };

    let service: AgentExecutionWorkerService;

    beforeEach(() => {
        vi.resetAllMocks();

        runs.claimForProcessing.mockResolvedValue(token);
        runs.findById.mockResolvedValue(run);
        runs.appendEvent.mockResolvedValue(1);
        runs.markCompleted.mockResolvedValue(true);
        runs.markFailed.mockResolvedValue(true);
        runs.releaseForRetry.mockResolvedValue(true);

        academyAssessment.assess.mockResolvedValue(result);

        service = new AgentExecutionWorkerService(
            runs as unknown as AgentRunService,
            academyAssessment as unknown as
                AcademyPromotionAssessmentService,
            transferAnalysis as unknown as
                TransferAnalysisService,
        );
    });

    it('executes an assessment and persists its result', async () => {
        await service.process(runId, 1);

        expect(academyAssessment.assess)
            .toHaveBeenCalledWith(
                'ACA-001',
                expect.any(Function),
            );

        expect(runs.markCompleted)
            .toHaveBeenCalledWith(
                runId,
                token,
                result,
            );
    });

    it('persists events emitted during execution', async () => {
        const event = {
            type: 'agent_started',
            timestamp: new Date().toISOString(),
        };

        academyAssessment.assess.mockImplementation(
            async (
                _playerId: string,
                onEvent: AgentEventHandler,
            ) => {
                await onEvent({
                    ...event,
                    type: 'agent_started',
                });

                return result;
            },
        );

        await service.process(runId, 1);

        expect(runs.appendEvent)
            .toHaveBeenCalledWith(
                runId,
                token,
                event,
            );
    });

    it('does not execute an already completed run', async () => {
        runs.claimForProcessing.mockResolvedValue(null);

        runs.findById.mockResolvedValue({
            ...run,
            status: 'completed',
        });

        await service.process(runId, 1);

        expect(academyAssessment.assess)
            .not.toHaveBeenCalled();

        expect(runs.markCompleted)
            .not.toHaveBeenCalled();
    });

    it('rejects a run owned by another worker', async () => {
        runs.claimForProcessing.mockResolvedValue(null);

        await expect(
            service.process(runId, 1),
        ).rejects.toThrow(
            'Agent run is not available for processing',
        );

        expect(academyAssessment.assess)
            .not.toHaveBeenCalled();
    });

    it('releases a failed execution for retry', async () => {
        academyAssessment.assess.mockRejectedValue(
            new Error('Provider unavailable'),
        );

        await expect(
            service.process(runId, 1),
        ).rejects.toThrow('Provider unavailable');

        expect(runs.releaseForRetry)
            .toHaveBeenCalledWith(
                runId,
                token,
                'Agent execution failed; retry pending',
            );

        expect(runs.markCompleted)
            .not.toHaveBeenCalled();
    });

    it('marks a run failed after the final receive', async () => {
        academyAssessment.assess.mockRejectedValue(
            new Error('Provider unavailable'),
        );

        await service.process(runId, 3);

        expect(runs.markFailed)
            .toHaveBeenCalledWith(
                runId,
                token,
                'Agent execution retry limit reached',
            );

        expect(runs.releaseForRetry)
            .not.toHaveBeenCalled();
    });

    it('rejects completion when ownership has been lost', async () => {
        runs.markCompleted.mockResolvedValue(false);

        await expect(
            service.process(runId, 1),
        ).rejects.toThrow(
            'Agent run processing lease lost',
        );
    });

    it('fails unsupported agent run types', async () => {
        runs.findById.mockResolvedValue({
            ...run,
            runType: 'unknown_type',
        });

        await service.process(runId, 1);

        expect(runs.markFailed)
            .toHaveBeenCalledWith(
                runId,
                token,
                'Unsupported agent run type',
            );

        expect(academyAssessment.assess)
            .not.toHaveBeenCalled();
    });
    it('does not dispatch an academy run to transfer analysis', async () => {
        await service.process(runId, 1);

        expect(transferAnalysis.analyse)
            .not.toHaveBeenCalled();
    });

    describe('football transfer analysis', () => {
        const criteria = {
            clubId: 'c_home',
            season: '2026/2027',
            leagueId: 'l_home',
            recruitmentLeagueIds: ['l_1'],
            recommendationCount: 2,
            positions: ['striker'],
        };

        const transferRun = {
            runId,
            runType: 'football_transfer_analysis',
            subjectId: 'c_home',
            request: criteria,
            status: 'processing',
        };

        const usage = {
            llmCalls: 3,
            toolCalls: 2,
            inputTokens: 300,
            outputTokens: 30,
            durationMs: 1200,
        };

        const analysis = {
            result: {
                outcome: 'recommendations',
                criteria,
            },
            usage,
        };

        beforeEach(() => {
            runs.findById.mockResolvedValue(transferRun);
            transferAnalysis.analyse.mockResolvedValue(analysis);
        });

        it('analyses the persisted criteria and stores the result and usage', async () => {
            await service.process(runId, 1);

            expect(transferAnalysis.analyse)
                .toHaveBeenCalledWith(
                    criteria,
                    expect.any(Function),
                );

            expect(academyAssessment.assess)
                .not.toHaveBeenCalled();

            expect(runs.markCompleted)
                .toHaveBeenCalledWith(
                    runId,
                    token,
                    { result: analysis.result, usage },
                );
        });

        it('persists events through the processing lease', async () => {
            const started = {
                type: 'agent_started' as const,
                timestamp: '2026-12-18T12:00:00.000Z',
            };
            const llmCall = {
                type: 'llm_call_started' as const,
                iteration: 1,
                timestamp: '2026-12-18T12:00:01.000Z',
            };

            transferAnalysis.analyse.mockImplementation(
                async (
                    _criteria: unknown,
                    onEvent: AgentEventHandler,
                ) => {
                    await onEvent(started);
                    await onEvent(llmCall);

                    return analysis;
                },
            );

            await service.process(runId, 1);

            expect(runs.appendEvent.mock.calls).toEqual([
                [runId, token, started],
                [runId, token, llmCall],
            ]);

            expect(
                runs.appendEvent.mock.invocationCallOrder[1],
            ).toBeLessThan(
                runs.markCompleted.mock.invocationCallOrder[0],
            );
        });

        it('completes a run whose report has insufficient evidence', async () => {
            const insufficient = {
                result: {
                    outcome: 'insufficient_evidence',
                    criteria,
                    recommendations: [],
                    missingEvidence: ['Matches of the club.'],
                },
                usage,
            };

            transferAnalysis.analyse.mockResolvedValue(insufficient);

            await service.process(runId, 1);

            expect(runs.markCompleted)
                .toHaveBeenCalledWith(runId, token, insufficient);

            expect(runs.markFailed).not.toHaveBeenCalled();
            expect(runs.releaseForRetry).not.toHaveBeenCalled();
        });

        it.each([
            ['missing', null],
            ['not an object', 'c_home'],
            ['invalid', { ...criteria, recommendationCount: 0 }],
            ['carrying unknown fields', { ...criteria, budget: 1 }],
            ['for another club', { ...criteria, clubId: 'c_other' }],
        ])(
            'fails permanently, without running the agent, when the stored request is %s',
            async (_label, request) => {
                runs.findById.mockResolvedValue({
                    ...transferRun,
                    request,
                });

                await service.process(runId, 1);

                expect(transferAnalysis.analyse)
                    .not.toHaveBeenCalled();

                expect(runs.markFailed)
                    .toHaveBeenCalledWith(
                        runId,
                        token,
                        'Invalid transfer analysis request',
                    );

                expect(runs.releaseForRetry)
                    .not.toHaveBeenCalled();
                expect(runs.markCompleted)
                    .not.toHaveBeenCalled();
            },
        );

        it('rejects a permanent failure when the lease has been lost', async () => {
            runs.findById.mockResolvedValue({
                ...transferRun,
                request: null,
            });
            runs.markFailed.mockResolvedValue(false);

            await expect(
                service.process(runId, 1),
            ).rejects.toThrow('Agent run processing lease lost');
        });

        it('releases a failed analysis for retry', async () => {
            transferAnalysis.analyse.mockRejectedValue(
                new Error('Transfer analysis failed (unverifiable_output)'),
            );

            await expect(
                service.process(runId, 2),
            ).rejects.toThrow('unverifiable_output');

            expect(runs.releaseForRetry)
                .toHaveBeenCalledWith(
                    runId,
                    token,
                    'Agent execution failed; retry pending',
                );
            expect(runs.markCompleted).not.toHaveBeenCalled();
        });

        it('marks the run failed after the final receive', async () => {
            transferAnalysis.analyse.mockRejectedValue(
                new Error('Provider unavailable'),
            );

            await service.process(runId, 3);

            expect(runs.markFailed)
                .toHaveBeenCalledWith(
                    runId,
                    token,
                    'Agent execution retry limit reached',
                );
            expect(runs.releaseForRetry).not.toHaveBeenCalled();
        });

        it('does not analyse a duplicate delivery of a finished run', async () => {
            runs.claimForProcessing.mockResolvedValue(null);
            runs.findById.mockResolvedValue({
                ...transferRun,
                status: 'completed',
            });

            await service.process(runId, 2);

            expect(transferAnalysis.analyse).not.toHaveBeenCalled();
            expect(runs.markCompleted).not.toHaveBeenCalled();
            expect(runs.markFailed).not.toHaveBeenCalled();
        });

        it('rejects completion when ownership has been lost', async () => {
            runs.markCompleted.mockResolvedValue(false);

            await expect(
                service.process(runId, 1),
            ).rejects.toThrow('Agent run processing lease lost');
        });
    });
});