import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';

import { AcademyModule } from '../academy/academy.module.js';
import { DocumentsModule } from '../documents/documents.module.js';
import { FootballAnalyticsModule } from '../football/football-analytics.module.js';

import { AgentToolRegistry } from './agent-tool-registry.service.js';
import { AgentOrchestrationService } from './agent-orchestration.service.js';
import { AgentLlmService } from './agent-llm.service.js';
import { AnthropicAgentLlmService } from './agent-llm.anthropic.service.js';

import { AcademyPlayerTool } from './tools/academy-player.tool.js';
import { PolicySearchTool } from './tools/policy-search.tool.js';
import { PlayerStatisticsTool } from './tools/football/player-statistics.tool.js';
import { SquadAnalysisTool } from './tools/football/squad-analysis.tool.js';
import { TeamTacticalProfileTool } from './tools/football/team-tactical-profile.tool.js';
import { TransferCandidateSearchTool } from './tools/football/transfer-candidate-search.tool.js';

const TOOLS = [
    AcademyPlayerTool,
    PolicySearchTool,
    PlayerStatisticsTool,
    SquadAnalysisTool,
    TeamTacticalProfileTool,
    TransferCandidateSearchTool,
] as const;

@Module({
    imports: [
        AcademyModule,
        DocumentsModule,
        // Read-only football analytics only: not FootballModule, whose
        // PitchAPI client and ingestion the agent must not use.
        FootballAnalyticsModule,
    ],
    providers: [
        ...TOOLS,
        AgentOrchestrationService,
        {
            // Every tool is registered here; each workflow restricts itself
            // to its own tools with AgentRunOptions.allowedTools
            // (see agent-tool-sets.ts).
            provide: AgentToolRegistry,
            useFactory: (
                ...tools: InstanceType<(typeof TOOLS)[number]>[]
            ) => new AgentToolRegistry(tools),
            inject: [...TOOLS],
        },
        {
            provide: AgentLlmService,
            inject: [ConfigService],
            useFactory: (
                config: ConfigService,
            ): AgentLlmService => {
                const provider = config.get<string>(
                    'LLM_PROVIDER',
                    'fake',
                );

                if (provider === 'fake') {
                    return {
                        async complete() {
                            throw new Error(
                                'Agent execution requires an implemented agent LLM provider',
                            );
                        },
                    };
                }

                if (provider !== 'anthropic') {
                    throw new Error(
                        `Unsupported LLM_PROVIDER: ${provider}`,
                    );
                }

                const client = new Anthropic({
                    apiKey: config.getOrThrow<string>(
                        'ANTHROPIC_API_KEY',
                    ),
                    timeout: 20_000,
                    maxRetries: 0,
                });

                const model =
                    config.getOrThrow<string>(
                        'ANTHROPIC_MODEL',
                    );

                return new AnthropicAgentLlmService(
                    client,
                    model,
                );
            },
        },
    ],
    exports: [
        AgentToolRegistry,
        AgentOrchestrationService,
    ],
})
export class AgentModule {}
