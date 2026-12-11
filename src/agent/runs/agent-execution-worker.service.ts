import {
    Injectable,
    Logger,
} from '@nestjs/common';

import { AgentRunService } from './agent-run.service.js';

import {
    AcademyPromotionAssessmentService,
} from '../../academy/academy-promotion-assessment.service.js';

const MAX_RECEIVE_COUNT = 3;

@Injectable()
export class AgentExecutionWorkerService {
    private readonly logger = new Logger(
        AgentExecutionWorkerService.name,
    );

    constructor(
        private readonly runs: AgentRunService,
        private readonly academyAssessment:
            AcademyPromotionAssessmentService,
    ) {}

    async process(
        runId: string,
        receiveCount: number,
    ): Promise<void> {
        if (
            !Number.isInteger(receiveCount) ||
            receiveCount < 1
        ) {
            throw new Error('Invalid receive count');
        }

        const processingToken =
            await this.runs.claimForProcessing(runId);

        const run = await this.runs.findById(runId);

        if (!run) {
            throw new Error('Agent run not found');
        }

        if (!processingToken) {
            if (
                run.status === 'completed' ||
                run.status === 'failed'
            ) {
                return;
            }

            throw new Error(
                'Agent run is not available for processing',
            );
        }

        if (run.runType !== 'academy_promotion') {
            const failed = await this.runs.markFailed(
                runId,
                processingToken,
                'Unsupported agent run type',
            );

            if (!failed) {
                throw new Error(
                    'Agent run processing lease lost',
                );
            }

            return;
        }

        let result: unknown;

        try {
            result = await this.academyAssessment.assess(
                run.subjectId,
                async (event) => {
                    await this.runs.appendEvent(
                        runId,
                        processingToken,
                        event,
                    );
                },
            );
        } catch (error: unknown) {
            this.logger.error(
                `Agent run ${runId} execution failed`,
                error instanceof Error
                    ? error.stack
                    : String(error),
            );

            if (receiveCount >= MAX_RECEIVE_COUNT) {
                const failed = await this.runs.markFailed(
                    runId,
                    processingToken,
                    'Agent execution retry limit reached',
                );

                if (!failed) {
                    throw new Error(
                        'Agent run processing lease lost',
                    );
                }

                return;
            }

            const released = await this.runs.releaseForRetry(
                runId,
                processingToken,
                'Agent execution failed; retry pending',
            );

            if (!released) {
                throw new Error(
                    'Agent run processing lease lost',
                );
            }

            throw error;
        }

        const completed = await this.runs.markCompleted(
            runId,
            processingToken,
            result,
        );

        if (!completed) {
            throw new Error(
                'Agent run processing lease lost',
            );
        }

        this.logger.log(
            `Agent run ${runId} completed`,
        );
    }
}