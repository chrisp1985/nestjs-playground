import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AgentRun } from './agent-run.entity.js';
import { AgentRunEvent } from './agent-run-event.entity.js';
import { AgentRunService } from './agent-run.service.js';

@Module({
    imports: [
        TypeOrmModule.forFeature([
            AgentRun,
            AgentRunEvent,
        ]),
    ],
    providers: [AgentRunService],
    exports: [AgentRunService],
})
export class AgentRunModule {}