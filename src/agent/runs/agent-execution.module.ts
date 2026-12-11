import { Module } from '@nestjs/common';

import { AgentRunModule } from './agent-run.module.js';
import { AgentRunController } from './agent-run.controller.js';

import {
    AcademyModule,
} from '../../academy/academy.module.js';

import {
    AcademyAssessmentModule,
} from '../../academy/academy-assessment.module.js';

import {
    AcademyAssessmentSubmissionController,
} from '../../academy/academy-assessment-submission.controller.js';

import {
    AgentExecutionWorkerService,
} from './agent-execution-worker.service.js';

import {
    AgentExecutionSubmissionService,
} from './agent-execution-submission.service.js';

import {
    AgentExecutionPublisherService,
} from '../../sqs/agent-execution-publisher.service.js';

import {
    AgentExecutionConsumerService,
} from '../../sqs/agent-execution-consumer.service.js';

@Module({
    imports: [
        AgentRunModule,
        AcademyModule,
        AcademyAssessmentModule,
    ],
    controllers: [
        AgentRunController,
        AcademyAssessmentSubmissionController,
    ],
    providers: [
        AgentExecutionWorkerService,
        AgentExecutionPublisherService,
        AgentExecutionConsumerService,
        AgentExecutionSubmissionService,
    ],
    exports: [
        AgentExecutionWorkerService,
        AgentExecutionPublisherService,
        AgentExecutionSubmissionService,
    ],
})
export class AgentExecutionModule {}