import 'reflect-metadata';

import {
    afterAll,
    afterEach,
    beforeAll,
    describe,
    expect,
    it,
} from 'vitest';

import { DataSource } from 'typeorm';

import { AgentRun } from '../src/agent/runs/agent-run.entity.js';
import { AgentRunEvent } from '../src/agent/runs/agent-run-event.entity.js';
import { AgentRunService } from '../src/agent/runs/agent-run.service.js';

import type { AgentEvent } from '../src/agent/types/agent-event.type.js';

describe('AgentRunService (integration)', () => {
    let dataSource: DataSource;
    let service: AgentRunService;

    const createdRunIds: string[] = [];

    beforeAll(async () => {
        dataSource = new DataSource({
            type: 'postgres',
            host: process.env.DB_HOST,
            port: Number(process.env.DB_PORT),
            database: process.env.DB_NAME,
            username: process.env.DB_USER,
            password: process.env.DB_PASSWORD,
            entities: [AgentRun, AgentRunEvent],
            synchronize: false,
        });

        await dataSource.initialize();

        service = new AgentRunService(
            dataSource.getRepository(AgentRun),
            dataSource.getRepository(AgentRunEvent),
        );
    });

    afterEach(async () => {
        if (createdRunIds.length > 0) {
            await dataSource
                .getRepository(AgentRun)
                .delete(createdRunIds);

            createdRunIds.length = 0;
        }
    });

    afterAll(async () => {
        if (dataSource?.isInitialized) {
            await dataSource.destroy();
        }
    });

    async function createRun(): Promise<AgentRun> {
        const run = await service.create(
            'integration_test',
            'TEST-001',
        );

        createdRunIds.push(run.runId);

        return run;
    }

    async function claimRun(runId: string): Promise<string> {
        const token = await service.claimForProcessing(runId);

        if (!token) {
            throw new Error('Expected successful claim');
        }

        return token;
    }

    function createEvent(): AgentEvent {
        return {
            type: 'agent_started',
            timestamp: new Date().toISOString(),
        };
    }

    it('creates and retrieves a queued run', async () => {
        const run = await createRun();

        expect(run.runId).toEqual(expect.any(String));
        expect(run.status).toBe('queued');

        const retrieved = await service.findById(run.runId);

        expect(retrieved).toMatchObject({
            runId: run.runId,
            runType: 'integration_test',
            subjectId: 'TEST-001',
            status: 'queued',
        });
    });

    it('stores no request for a run identified by its subject alone', async () => {
        const run = await createRun();

        expect(
            (await service.findById(run.runId))?.request,
        ).toBeNull();
    });

    it('persists a run request as JSONB', async () => {
        const request = {
            clubId: 'c_home',
            season: '2026/2027',
            leagueId: null,
            recruitmentLeagueIds: ['l_1', 'l_2'],
            recommendationCount: 3,
            positions: ['striker'],
        };

        const run = await service.create(
            'integration_test',
            'c_home',
            request,
        );

        createdRunIds.push(run.runId);

        expect(
            (await service.findById(run.runId))?.request,
        ).toEqual(request);

        const [row]: { type: string }[] = await dataSource.query(
            'SELECT jsonb_typeof(request) AS type FROM agent_runs WHERE "runId" = $1',
            [run.runId],
        );

        expect(row.type).toBe('object');
    });

    it('allows only one concurrent worker to claim a run', async () => {
        const run = await createRun();

        const claims = await Promise.all([
            service.claimForProcessing(run.runId),
            service.claimForProcessing(run.runId),
            service.claimForProcessing(run.runId),
        ]);

        const successfulClaims = claims.filter(
            token => token !== null,
        );

        expect(successfulClaims).toHaveLength(1);

        const persisted = await service.findById(run.runId);

        expect(persisted?.status).toBe('processing');

        expect(persisted?.processingToken)
            .toBe(successfulClaims[0]);
    });

    it('persists a completed result and rejects another claim', async () => {
        const run = await createRun();
        const token = await claimRun(run.runId);

        const result = {
            recommendation: 'insufficient_evidence',
            policyChunkIds: ['POL-001:1.0:1:0'],
        };

        expect(
            await service.markCompleted(
                run.runId,
                token,
                result,
            ),
        ).toBe(true);

        const persisted = await service.findById(run.runId);

        expect(persisted).toMatchObject({
            status: 'completed',
            result,
            processingToken: null,
            processingExpiresAt: null,
            completedAt: expect.any(Date),
        });

        expect(
            await service.claimForProcessing(run.runId),
        ).toBeNull();
    });

    it('reclaims an expired lease and rejects stale writes', async () => {
        const run = await createRun();
        const tokenA = await claimRun(run.runId);

        await dataSource.query(
            `
            UPDATE agent_runs
            SET "processingExpiresAt" =
                clock_timestamp() - INTERVAL '1 second'
            WHERE "runId" = $1
            `,
            [run.runId],
        );

        const tokenB = await claimRun(run.runId);

        expect(tokenB).not.toBe(tokenA);

        expect(
            await service.markCompleted(
                run.runId,
                tokenA,
                { stale: true },
            ),
        ).toBe(false);

        await expect(
            service.appendEvent(
                run.runId,
                tokenA,
                createEvent(),
            ),
        ).rejects.toThrow('Agent run processing lease lost');

        expect(
            await service.markCompleted(
                run.runId,
                tokenB,
                { stale: false },
            ),
        ).toBe(true);
    });

    it('assigns unique sequences to concurrent events', async () => {
        const run = await createRun();
        const token = await claimRun(run.runId);

        const sequences = await Promise.all(
            Array.from({ length: 10 }, () =>
                service.appendEvent(
                    run.runId,
                    token,
                    createEvent(),
                ),
            ),
        );

        expect(sequences.sort((a, b) => a - b))
            .toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

        const events = await service.listEvents(run.runId);

        expect(events).toHaveLength(10);

        expect(events.map(event => event.sequence))
            .toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    });

    it('retrieves only events after the supplied sequence', async () => {
        const run = await createRun();
        const token = await claimRun(run.runId);
        const event = createEvent();

        for (let i = 0; i < 5; i++) {
            await service.appendEvent(
                run.runId,
                token,
                event,
            );
        }

        const events = await service.listEvents(
            run.runId,
            3,
        );

        expect(events.map(event => event.sequence))
            .toEqual([4, 5]);

        expect(events[0].payload).toEqual(event);

        expect(events[0].eventType)
            .toBe('agent_started');
    });

    it('releases a run for retry and preserves event history', async () => {
        const run = await createRun();
        const tokenA = await claimRun(run.runId);

        await service.appendEvent(
            run.runId,
            tokenA,
            createEvent(),
        );

        expect(
            await service.releaseForRetry(
                run.runId,
                tokenA,
                'Temporary provider failure',
            ),
        ).toBe(true);

        expect(
            await service.findById(run.runId),
        ).toMatchObject({
            status: 'queued',
            processingToken: null,
            errorMessage: 'Temporary provider failure',
        });

        const tokenB = await claimRun(run.runId);

        expect(tokenB).not.toBe(tokenA);

        const sequence = await service.appendEvent(
            run.runId,
            tokenB,
            createEvent(),
        );

        expect(sequence).toBe(2);
    });

    it('marks a run permanently failed', async () => {
        const run = await createRun();
        const token = await claimRun(run.runId);

        expect(
            await service.markFailed(
                run.runId,
                token,
                'Invalid assessment request',
            ),
        ).toBe(true);

        expect(
            await service.findById(run.runId),
        ).toMatchObject({
            status: 'failed',
            errorMessage: 'Invalid assessment request',
            processingToken: null,
            completedAt: expect.any(Date),
        });

        expect(
            await service.claimForProcessing(run.runId),
        ).toBeNull();
    });
});