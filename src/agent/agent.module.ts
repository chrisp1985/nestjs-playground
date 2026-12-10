import { Module } from '@nestjs/common';
import { AcademyModule } from '../academy/academy.module.js';
import { DocumentsModule } from '../documents/documents.module.js';
import { AgentToolRegistry } from './agent-tool-registry.service.js';
import { AcademyPlayerTool } from './tools/academy-player.tool.js';
import { PolicySearchTool } from './tools/policy-search.tool.js';

@Module({
    imports: [
        AcademyModule,
        DocumentsModule,
    ],
    providers: [
        AcademyPlayerTool,
        PolicySearchTool,
        {
            provide: AgentToolRegistry,
            useFactory: (
                academyPlayerTool: AcademyPlayerTool,
                policySearchTool: PolicySearchTool,
            ) => new AgentToolRegistry([
                academyPlayerTool,
                policySearchTool,
            ]),
            inject: [
                AcademyPlayerTool,
                PolicySearchTool,
            ],
        },
    ],
    exports: [
        AgentToolRegistry,
    ],
})
export class AgentModule {}