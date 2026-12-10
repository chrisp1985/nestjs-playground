import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';

import { AcademyModule } from '../academy/academy.module.js';
import { DocumentsModule } from '../documents/documents.module.js';

import { AgentToolRegistry } from './agent-tool-registry.service.js';
import { AgentOrchestrationService } from './agent-orchestration.service.js';
import { AgentLlmService } from './agent-llm.service.js';
import { AnthropicAgentLlmService } from './agent-llm.anthropic.service.js';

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
        AgentOrchestrationService,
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