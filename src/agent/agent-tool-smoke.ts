import Anthropic from '@anthropic-ai/sdk';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AppModule } from '../app.module.js';
import { AgentToolRegistry } from './agent-tool-registry.service.js';

async function main(): Promise<void> {
    const app = await NestFactory.createApplicationContext(
        AppModule,
        { abortOnError: false },
    );

    try {
        const config = app.get(ConfigService);
        const registry = app.get(AgentToolRegistry);

        if (config.get('LLM_PROVIDER') !== 'anthropic') {
            throw new Error(
                'This smoke test requires LLM_PROVIDER=anthropic',
            );
        }

        const client = new Anthropic({
            apiKey: config.getOrThrow<string>('ANTHROPIC_API_KEY'),
            timeout: 20_000,
            maxRetries: 0,
        });

        const model =
            config.getOrThrow<string>('ANTHROPIC_MODEL');

        const playerId = process.argv[2] ?? 'ACA-001';

        const messages: Anthropic.MessageParam[] = [
            {
                role: 'user',
                content:
                    `Retrieve academy player ${playerId} using ` +
                    'the get_academy_player tool and summarise ' +
                    'their performance evidence.',
            },
        ];

        const tools = registry.getDefinitions();

        console.log(
            'Available tools:',
            tools.map((tool) => tool.name),
        );

        const response = await client.messages.create({
            model,
            max_tokens: 1024,
            tools,
            tool_choice: {
                type: 'auto',
                disable_parallel_tool_use: true,
            },
            messages,
        });

        console.log(
            'First stop reason:',
            response.stop_reason,
        );

        console.dir(response.content, {
            depth: null,
        });

        const toolCall = response.content.find(
            (block) => block.type === 'tool_use',
        );

        if (
            response.stop_reason !== 'tool_use' ||
            !toolCall
        ) {
            throw new Error(
                'Expected Claude to request a tool',
            );
        }

        if (toolCall.name !== 'get_academy_player') {
            throw new Error('Unexpected tool request');
        }

        console.log('Executing tool:', toolCall.name);
        console.log('Tool arguments:', toolCall.input);

        const result = await registry.execute(
            toolCall.name,
            toolCall.input,
        );

        console.log('Tool execution result:');
        console.dir(result, { depth: null });

        messages.push({
            role: 'assistant',
            content: response.content,
        });

        messages.push({
            role: 'user',
            content: [
                {
                    type: 'tool_result',
                    tool_use_id: toolCall.id,
                    content: JSON.stringify(result),
                },
            ],
        });

        const finalResponse = await client.messages.create({
            model,
            max_tokens: 1024,
            tools,
            tool_choice: {
                type: 'none',
            },
            messages,
        });

        console.log(
            'Final stop reason:',
            finalResponse.stop_reason,
        );

        console.log('Final Claude response:');

        for (const block of finalResponse.content) {
            if (block.type === 'text') {
                console.log(block.text);
            }
        }
    } finally {
        await app.close();
    }
}

main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
});