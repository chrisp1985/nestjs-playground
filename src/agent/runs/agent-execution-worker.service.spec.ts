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
});