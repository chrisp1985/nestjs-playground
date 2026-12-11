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
} from '@nestjs/common';

import { AgentRunService } from './agent-run.service.js';

@Controller('agent-runs')
export class AgentRunController {
    constructor(
        private readonly runs: AgentRunService,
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
}