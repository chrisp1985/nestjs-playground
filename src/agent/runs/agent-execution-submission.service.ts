import {
    Injectable,
    Logger,
    ServiceUnavailableException,
} from '@nestjs/common';

import { AgentRunService } from './agent-run.service.js';

import {
    AgentExecutionPublisherService,
} from '../../sqs/agent-execution-publisher.service.js';

@Injectable()
export class AgentExecutionSubmissionService {
    private readonly logger = new Logger(
        AgentExecutionSubmissionService.name,
    );

    constructor(
        private readonly runs: AgentRunService,
        private readonly publisher:
            AgentExecutionPublisherService,
    ) {}

    /**
     * Persists the run, with its optional request, then queues it. The
     * message carries the run ID only: the worker reads everything else from
     * the database.
     */
    async submit(
        runType: string,
        subjectId: string,
        request?: unknown,
    ): Promise<{
        runId: string;
        status: 'queued';
    }> {
        const run = await this.runs.create(
            runType,
            subjectId,
            request,
        );

        try {
            await this.publisher.publish({
                runId: run.runId,
            });
        } catch (error: unknown) {
            this.logger.error(
                `Unable to confirm publication of run ${run.runId}`,
                error instanceof Error
                    ? error.stack
                    : String(error),
            );

            throw new ServiceUnavailableException(
                `Unable to confirm execution submission. Run ID: ${run.runId}`,
            );
        }

        return {
            runId: run.runId,
            status: 'queued',
        };
    }
}