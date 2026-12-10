import { Module } from '@nestjs/common';
import { AgentModule } from '../agent/agent.module.js';
import { AcademyPromotionAssessmentService } from './academy-promotion-assessment.service.js';

@Module({
    imports: [
        AgentModule,
    ],
    providers: [
        AcademyPromotionAssessmentService,
    ],
    exports: [
        AcademyPromotionAssessmentService,
    ],
})
export class AcademyAssessmentModule {}