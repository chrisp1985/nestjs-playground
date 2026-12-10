import { Module } from '@nestjs/common';
import { AgentModule } from '../agent/agent.module.js';
import { AcademyPromotionAssessmentService } from './academy-promotion-assessment.service.js';
import { AcademyAssessmentController } from './academy-assessment.controller.js';

@Module({
    imports: [
        AgentModule,
    ],
    controllers: [
        AcademyAssessmentController,
    ],
    providers: [
        AcademyPromotionAssessmentService,
    ],
    exports: [
        AcademyPromotionAssessmentService,
    ],
})
export class AcademyAssessmentModule {}