import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { AgentRun } from './agent-run.entity.js';
import { MoreThan, Repository } from 'typeorm';
import { AgentRunEvent } from './agent-run-event.entity.js';
import type { AgentEvent } from '../types/agent-event.type.js';
import { AGENT_RUN_PROCESSING_LEASE_MS } from './agent-run.lease.js';

@Injectable()
export class AgentRunService {
    constructor(
        @InjectRepository(AgentRun)
        private readonly repository: Repository<AgentRun>,

        @InjectRepository(AgentRunEvent)
        private readonly eventRepository:
            Repository<AgentRunEvent>,
    ) {}

    /**
     * Queues a run. `request` is the workflow's persisted input, stored as
     * JSONB; omit it for workflows identified by subjectId alone.
     */
    async create(
        runType: string,
        subjectId: string,
        request?: unknown,
    ): Promise<AgentRun> {
        if (
            request !== undefined &&
            JSON.stringify(request) === undefined
        ) {
            throw new Error('Agent run request is not serializable');
        }

        const run = this.repository.create({
            runType,
            subjectId,
            request: request ?? null,
            status: 'queued',
        });

        return this.repository.save(run);
    }

    async findById(
        runId: string,
    ): Promise<AgentRun | null> {
        return this.repository.findOneBy({ runId });
    }

    async claimForProcessing(
        runId: string,
    ): Promise<string | null> {
        const processingToken = randomUUID();

        const processingExpiresAt = new Date(
            Date.now() + AGENT_RUN_PROCESSING_LEASE_MS,
        );

        const result = await this.repository
            .createQueryBuilder()
            .update(AgentRun)
            .set({
                status: 'processing',
                processingToken,
                processingExpiresAt,
                startedAt: () => 'NOW()',
                errorMessage: null,
            })
            .where('"runId" = :runId', { runId })
            .andWhere(
                `(
                    status = 'queued'
                    OR (
                        status = 'processing'
                        AND "processingExpiresAt" <= NOW()
                    )
                )`,
            )
            .execute();

        return result.affected === 1
            ? processingToken
            : null;
    }    

    async markCompleted(
        runId: string,
        processingToken: string,
        result: unknown,
    ): Promise<boolean> {
        const serializedResult = JSON.stringify(result);

        if (serializedResult === undefined) {
            throw new Error('Agent result is not serializable');
        }

        const update = await this.repository
            .createQueryBuilder()
            .update(AgentRun)
            .set({
                status: 'completed',
                result: () => 'CAST(:result AS jsonb)',
                processingToken: null,
                processingExpiresAt: null,
                errorMessage: null,
                completedAt: () => 'NOW()',
            })
            .where('"runId" = :runId', { runId })
            .andWhere('"processingToken" = :processingToken', {
                processingToken,
            })
            .andWhere("status = 'processing'")
            .andWhere('"processingExpiresAt" > NOW()')
            .setParameter('result', serializedResult)
            .execute();

        return update.affected === 1;
    }    

    async markFailed(
        runId: string,
        processingToken: string,
        errorMessage: string,
    ): Promise<boolean> {
        const update = await this.repository
            .createQueryBuilder()
            .update(AgentRun)
            .set({
                status: 'failed',
                processingToken: null,
                processingExpiresAt: null,
                errorMessage,
                completedAt: () => 'NOW()',
            })
            .where('"runId" = :runId', { runId })
            .andWhere('"processingToken" = :processingToken', {
                processingToken,
            })
            .andWhere("status = 'processing'")
            .andWhere('"processingExpiresAt" > NOW()')
            .execute();

        return update.affected === 1;
    }

    async releaseForRetry(
        runId: string,
        processingToken: string,
        errorMessage: string,
    ): Promise<boolean> {
        const update = await this.repository
            .createQueryBuilder()
            .update(AgentRun)
            .set({
                status: 'queued',
                processingToken: null,
                processingExpiresAt: null,
                errorMessage,
            })
            .where('"runId" = :runId', { runId })
            .andWhere('"processingToken" = :processingToken', {
                processingToken,
            })
            .andWhere("status = 'processing'")
            .andWhere('"processingExpiresAt" > NOW()')
            .execute();

        return update.affected === 1;
    }

    async appendEvent(
        runId: string,
        processingToken: string,
        event: AgentEvent,
    ): Promise<number> {
        return this.repository.manager.transaction(
            async (manager) => {
                const runs = await manager.query(
                    `
                    SELECT "runId"
                    FROM agent_runs
                    WHERE "runId" = $1
                    FOR UPDATE
                    `,
                    [runId],
                );

                if (runs.length === 0) {
                    throw new Error('Agent run not found');
                }

                const rows: { sequence: number }[] =
                    await manager.query(
                        `
                        INSERT INTO agent_run_events (
                            "runId",
                            sequence,
                            "eventType",
                            payload
                        )
                        SELECT
                            r."runId",
                            (
                                SELECT
                                    COALESCE(MAX(e.sequence), 0) + 1
                                FROM agent_run_events e
                                WHERE e."runId" = r."runId"
                            ),
                            $3,
                            $4::jsonb
                        FROM agent_runs r
                        WHERE r."runId" = $1
                            AND r."processingToken" = $2
                            AND r.status = 'processing'
                            AND r."processingExpiresAt" > clock_timestamp()
                        RETURNING sequence
                        `,
                        [
                            runId,
                            processingToken,
                            event.type,
                            JSON.stringify(event),
                        ],
                    );

                if (rows.length !== 1) {
                    throw new Error(
                        'Agent run processing lease lost',
                    );
                }

                return rows[0].sequence;
            },
        );
    }    

    async listEvents(
        runId: string,
        afterSequence = 0,
    ): Promise<AgentRunEvent[]> {
        if (
            !Number.isInteger(afterSequence) ||
            afterSequence < 0
        ) {
            throw new Error('Invalid event sequence');
        }

        return this.eventRepository.find({
            where: {
                runId,
                sequence: MoreThan(afterSequence),
            },
            order: {
                sequence: 'ASC',
            },
            take: 100,
        });
    }    
}