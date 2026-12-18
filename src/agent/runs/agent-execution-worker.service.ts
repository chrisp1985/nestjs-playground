import {
    Injectable,
    Logger,
} from '@nestjs/common';

import { AgentRunService } from './agent-run.service.js';
import type { AgentRun } from './agent-run.entity.js';

import type {
    AgentEventHandler,
} from '../types/agent-event.type.js';

import {
    AcademyPromotionAssessmentService,
} from '../../academy/academy-promotion-assessment.service.js';

import {
    TransferAnalysisService,
} from '../../football/transfer-analysis/transfer-analysis.service.js';

import {
    persistedTransferAnalysisCriteria,
    TRANSFER_ANALYSIS_RUN_TYPE,
} from '../../football/transfer-analysis/transfer-analysis.run.js';

import {
    InvalidTransferAnalysisRequestError,
} from '../../football/transfer-analysis/transfer-analysis.validation.js';

const MAX_RECEIVE_COUNT = 3;

const ACADEMY_PROMOTION_RUN_TYPE = 'academy_promotion';

/**
 * What a claimed run will do: an execution, which may be retried, or a
 * failure known before anything runs, which is permanent.
 */
type RunPlan =
    | {
        execute: (onEvent: AgentEventHandler) => Promise<unknown>;
    }
    | {
        failure: string;
    };

@Injectable()
export class AgentExecutionWorkerService {
    private readonly logger = new Logger(
        AgentExecutionWorkerService.name,
    );

    constructor(
        private readonly runs: AgentRunService,
        private readonly academyAssessment:
            AcademyPromotionAssessmentService,
        private readonly transferAnalysis:
            TransferAnalysisService,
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

        const plan = this.plan(run);

        if ('failure' in plan) {
            await this.fail(
                runId,
                processingToken,
                plan.failure,
            );

            return;
        }

        let result: unknown;

        try {
            result = await plan.execute(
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
                await this.fail(
                    runId,
                    processingToken,
                    'Agent execution retry limit reached',
                );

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

    /**
     * Resolves the workflow of a run. Each workflow keeps its own tool
     * allowlist (see agent-tool-sets.ts); nothing here widens it.
     */
    private plan(run: AgentRun): RunPlan {
        switch (run.runType) {
            case ACADEMY_PROMOTION_RUN_TYPE:
                return {
                    execute: (onEvent) =>
                        this.academyAssessment.assess(
                            run.subjectId,
                            onEvent,
                        ),
                };

            case TRANSFER_ANALYSIS_RUN_TYPE:
                return this.planTransferAnalysis(run);

            default:
                return {
                    failure: 'Unsupported agent run type',
                };
        }
    }

    private planTransferAnalysis(run: AgentRun): RunPlan {
        try {
            const criteria =
                persistedTransferAnalysisCriteria(run);

            // The whole TransferAnalysisRun is stored: the report and the
            // usage of the agent run behind it. A report with the outcome
            // insufficient_evidence is a completed run, not a failure.
            return {
                execute: (onEvent) =>
                    this.transferAnalysis.analyse(
                        criteria,
                        onEvent,
                    ),
            };
        } catch (error: unknown) {
            if (
                !(error instanceof InvalidTransferAnalysisRequestError)
            ) {
                throw error;
            }

            this.logger.error(
                `Agent run ${run.runId} has an invalid transfer analysis request: ${error.issues.join('; ')}`,
            );

            return {
                failure: 'Invalid transfer analysis request',
            };
        }
    }

    private async fail(
        runId: string,
        processingToken: string,
        errorMessage: string,
    ): Promise<void> {
        const failed = await this.runs.markFailed(
            runId,
            processingToken,
            errorMessage,
        );

        if (!failed) {
            throw new Error(
                'Agent run processing lease lost',
            );
        }
    }
}
