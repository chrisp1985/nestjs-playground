import {
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';

import { lastValueFrom, toArray } from 'rxjs';

import { AgentRunStreamService } from './agent-run-stream.service.js';
import { AgentRunService } from './agent-run.service.js';
import { AgentRun } from './agent-run.entity.js';
import type { AgentRunStatus } from './agent-run.entity.js';
import type { AgentRunEvent } from './agent-run-event.entity.js';

describe('AgentRunStreamService', () => {
    const runId = 'test-run';

    const findById =
        vi.fn<AgentRunService['findById']>();

    const listEvents =
        vi.fn<AgentRunService['listEvents']>();

    let service: AgentRunStreamService;

    function createRun(
        status: AgentRunStatus,
        errorMessage: string | null = null,
    ): AgentRun {
        return Object.assign(new AgentRun(), {
            runId,
            status,
            errorMessage,
        });
    }

    function createEvent(sequence: number): AgentRunEvent {
        return {
            runId,
            sequence,
            eventType: 'agent_started',
            payload: {
                type: 'agent_started',
                timestamp: '2026-12-13T20:00:00Z',
            },
            createdAt: new Date('2026-12-13T20:00:00Z'),
        };
    }

    beforeEach(() => {
        vi.resetAllMocks();

        const runs = {
            findById,
            listEvents,
        } as unknown as AgentRunService;

        service = new AgentRunStreamService(runs);
    });

    it('replays persisted events in order', async () => {
        findById.mockResolvedValue(
            createRun('completed'),
        );

        listEvents.mockResolvedValue([
            createEvent(1),
            createEvent(2),
            createEvent(3),
        ]);

        const messages = await lastValueFrom(
            service.stream(runId).pipe(toArray()),
        );

        expect(messages.map(message => message.type))
            .toEqual([
                'agent_event',
                'agent_event',
                'agent_event',
                'run_finished',
            ]);

        expect(messages.map(message => message.id))
            .toEqual(['1', '2', '3', '3']);
    });

    it('starts replay from the supplied cursor', async () => {
        findById.mockResolvedValue(
            createRun('completed'),
        );

        listEvents.mockResolvedValue([
            createEvent(5),
            createEvent(6),
        ]);

        const messages = await lastValueFrom(
            service.stream(runId, 4).pipe(toArray()),
        );

        expect(listEvents)
            .toHaveBeenCalledWith(runId, 4);

        expect(messages.map(message => message.id))
            .toEqual(['5', '6', '6']);
    });

    it('drains multiple batches before completing', async () => {
        findById.mockResolvedValue(
            createRun('completed'),
        );

        listEvents
            .mockResolvedValueOnce(
                Array.from(
                    { length: 100 },
                    (_, index) => createEvent(index + 1),
                ),
            )
            .mockResolvedValueOnce([
                createEvent(101),
                createEvent(102),
            ]);

        const messages = await lastValueFrom(
            service.stream(runId).pipe(toArray()),
        );

        expect(listEvents)
            .toHaveBeenNthCalledWith(1, runId, 0);

        expect(listEvents)
            .toHaveBeenNthCalledWith(2, runId, 100);

        expect(messages).toHaveLength(103);

        expect(messages.at(-1)).toMatchObject({
            type: 'run_finished',
            id: '102',
            data: {
                status: 'completed',
            },
        });
    });

    it('emits a terminal message for a failed run', async () => {
        findById.mockResolvedValue(
            createRun('failed'),
        );

        listEvents.mockResolvedValue([]);

        const messages = await lastValueFrom(
            service.stream(runId).pipe(toArray()),
        );

        expect(messages).toEqual([
            {
                type: 'run_finished',
                id: '0',
                data: {
                    status: 'failed',
                },
            },
        ]);
    });

    it('emits status changes during execution', async () => {
        findById
            .mockResolvedValueOnce(createRun('queued'))
            .mockResolvedValueOnce(createRun('processing'))
            .mockResolvedValueOnce(createRun('completed'));

        listEvents.mockResolvedValue([]);

        const messages = await lastValueFrom(
            service.stream(runId).pipe(toArray()),
        );

        expect(messages.map(message => message.type))
            .toEqual([
                'run_status',
                'run_status',
                'run_finished',
            ]);

        expect(messages.map(message => message.data))
            .toEqual([
                { status: 'queued' },
                { status: 'processing' },
                { status: 'completed' },
            ]);
    });

    it('reports a run queued again for retry, with its error message', async () => {
        const retry =
            'Attempt 1 of 3 failed: The club analysis finished, but its draft failed validation: x. Retry pending.';

        findById
            .mockResolvedValueOnce(createRun('processing'))
            .mockResolvedValueOnce(createRun('processing'))
            .mockResolvedValueOnce(createRun('queued', retry))
            .mockResolvedValueOnce(createRun('queued', retry))
            .mockResolvedValueOnce(createRun('processing'))
            .mockResolvedValueOnce(createRun('completed'));

        listEvents.mockResolvedValue([]);

        const messages = await lastValueFrom(
            service.stream(runId).pipe(toArray()),
        );

        expect(messages.map(message => message.data))
            .toEqual([
                { status: 'processing' },
                { status: 'queued', errorMessage: retry },
                { status: 'processing' },
                { status: 'completed' },
            ]);
    }, 10_000);

    it('maintains independent cursors for subscribers', async () => {
        findById.mockResolvedValue(
            createRun('completed'),
        );

        listEvents.mockResolvedValue([
            createEvent(1),
        ]);

        const stream = service.stream(runId);

        const first = await lastValueFrom(
            stream.pipe(toArray()),
        );

        const second = await lastValueFrom(
            stream.pipe(toArray()),
        );

        expect(first).toEqual(second);

        expect(listEvents)
            .toHaveBeenNthCalledWith(1, runId, 0);

        expect(listEvents)
            .toHaveBeenNthCalledWith(2, runId, 0);
    });
});