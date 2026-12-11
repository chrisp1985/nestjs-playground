import {
    Controller,
    HttpCode,
    HttpStatus,
    Param,
    Post,
} from '@nestjs/common';

import { AcademyService } from './academy.service.js';

import {
    AgentExecutionSubmissionService,
} from '../agent/runs/agent-execution-submission.service.js';

@Controller('academy')
export class AcademyAssessmentSubmissionController {
    constructor(
        private readonly academy: AcademyService,
        private readonly submission:
            AgentExecutionSubmissionService,
    ) {}

    @Post(':playerId/promotion-assessments')
    @HttpCode(HttpStatus.ACCEPTED)
    async submit(
        @Param('playerId') playerId: string,
    ) {
        await this.academy.findOne(playerId);

        return this.submission.submit(
            'academy_promotion',
            playerId,
        );
    }
}