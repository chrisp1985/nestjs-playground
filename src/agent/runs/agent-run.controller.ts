import {
    BadRequestException,
    Controller,
    DefaultValuePipe,
    Get,
    NotFoundException,
    Param,
    ParseIntPipe,
    ParseUUIDPipe,
    Query,
    Headers,
    Sse,
} from '@nestjs/common';

import { AgentRunService } from './agent-run.service.js';
import type { MessageEvent } from '@nestjs/common';
import type { Observable } from 'rxjs';
import { AgentRunStreamService } from './agent-run-stream.service.js';

@Controller('agent-runs')
export class AgentRunController {
    constructor(
        private readonly runs: AgentRunService,
        private readonly streams: AgentRunStreamService,
    ) {}

    @Get(':runId')
    async findOne(
        @Param('runId', ParseUUIDPipe)
        runId: string,
    ) {
        const run = await this.runs.findById(runId);

        if (!run) {
            throw new NotFoundException(
                'Agent run not found',
            );
        }

        return {
            runId: run.runId,
            runType: run.runType,
            subjectId: run.subjectId,
            status: run.status,
            result: run.result,
            errorMessage: run.errorMessage,
            createdAt: run.createdAt,
            updatedAt: run.updatedAt,
            startedAt: run.startedAt,
            completedAt: run.completedAt,
        };
    }

    @Get(':runId/events')
    async listEvents(
        @Param('runId', ParseUUIDPipe)
        runId: string,

        @Query(
            'afterSequence',
            new DefaultValuePipe(0),
            ParseIntPipe,
        )
        afterSequence: number,
    ) {
        if (afterSequence < 0) {
            throw new BadRequestException(
                'Invalid event sequence',
            );
        }

        const run = await this.runs.findById(runId);

        if (!run) {
            throw new NotFoundException(
                'Agent run not found',
            );
        }

        return this.runs.listEvents(
            runId,
            afterSequence,
        );
    }

    @Sse(':runId/stream')
    async stream(
        @Param('runId', ParseUUIDPipe)
        runId: string,

        @Query(
            'afterSequence',
            new DefaultValuePipe(0),
            ParseIntPipe,
        )
        afterSequence: number,

        @Headers('last-event-id')
        lastEventId?: string,
    ): Promise<Observable<MessageEvent>> {
        const cursor =
            lastEventId
                ? Number(lastEventId)
                : afterSequence;

        if (
            !Number.isSafeInteger(cursor) ||
            cursor < 0 ||
            cursor > 2147483647 ||
            (lastEventId && !/^\d+$/.test(lastEventId))
        ) {
            throw new BadRequestException(
                'Invalid event sequence',
            );
        }

        const run = await this.runs.findById(runId);

        if (!run) {
            throw new NotFoundException(
                'Agent run not found',
            );
        }

        return this.streams.stream(runId, cursor);
    }    
}