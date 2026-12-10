import {
    Controller,
    Logger,
    Param,
    Post,
    Res,
} from '@nestjs/common';

import type { Response } from 'express';

import {
    AcademyPromotionAssessmentService,
} from './academy-promotion-assessment.service.js';

@Controller('academy')
export class AcademyAssessmentController {
    private readonly logger = new Logger(
        AcademyAssessmentController.name,
    );

    constructor(
        private readonly assessmentService:
            AcademyPromotionAssessmentService,
    ) {}

    @Post(':playerId/promotion-assessment/stream')
    async assess(
        @Param('playerId') playerId: string,
        @Res() response: Response,
    ): Promise<void> {
        response.status(200);

        response.setHeader(
            'Content-Type',
            'text/event-stream; charset=utf-8',
        );

        response.setHeader(
            'Cache-Control',
            'no-cache, no-transform',
        );

        response.setHeader(
            'X-Accel-Buffering',
            'no',
        );

        response.flushHeaders();

        const send = (data: unknown): void => {
            if (
                !response.writableEnded &&
                !response.destroyed
            ) {
                response.write(
                    `data: ${JSON.stringify(data)}\n\n`,
                );
            }
        };

        try {
            const result =
                await this.assessmentService.assess(
                    playerId,
                    (event) => {
                        send({
                            type: 'agent_event',
                            event,
                        });
                    },
                );

            send({
                type: 'assessment_completed',
                result,
            });
        } catch {
            this.logger.error(
                'Academy promotion assessment failed',
            );

            send({
                type: 'assessment_failed',
                error: 'Promotion assessment failed',
            });
        } finally {
            if (
                !response.writableEnded &&
                !response.destroyed
            ) {
                response.end();
            }
        }
    }
}