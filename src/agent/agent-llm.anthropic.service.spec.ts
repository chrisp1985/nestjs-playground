import {
    describe,
    it,
    expect,
    vi,
    beforeEach,
} from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import { AnthropicAgentLlmService } from './agent-llm.anthropic.service.js';
import type { AgentLlmRequest } from './agent-llm.service.js';

describe('AnthropicAgentLlmService', () => {
    const create = vi.fn();

    const client = {
        messages: {
            create,
        },
    } as unknown as Anthropic;

    const service = new AnthropicAgentLlmService(
        client,
        'test-model',
    );

    const request: AgentLlmRequest = {
        systemPrompt: 'Assess academy players.',
        messages: [
            {
                role: 'user',
                content: 'Assess ACA-001',
            },
        ],
        tools: [
            {
                name: 'get_academy_player',
                description: 'Retrieve player evidence',
                input_schema: {
                    type: 'object',
                },
            },
        ],
        maxOutputTokens: 2048,
    };

    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('sends neither tools nor a tool choice when there are no tools', async () => {
        create.mockResolvedValue({
            content: [{ type: 'text', text: '{}' }],
            stop_reason: 'end_turn',
            usage: { input_tokens: 1, output_tokens: 1 },
        });

        await service.complete({ ...request, tools: [] });

        expect(create.mock.calls[0][0]).not.toHaveProperty('tools');
        expect(create.mock.calls[0][0]).not.toHaveProperty('tool_choice');
    });

    it('sends the configured request to Anthropic', async () => {
        const response = {
            content: [
                {
                    type: 'text',
                    text: 'Assessment complete',
                },
            ],
            stop_reason: 'end_turn',
            usage: {
                input_tokens: 100,
                output_tokens: 50,
            },
        };

        create.mockResolvedValue(response);

        const result = await service.complete(request);

        expect(create).toHaveBeenCalledWith(
            {
                model: 'test-model',
                max_tokens: 2048,
                system: request.systemPrompt,
                messages: request.messages,
                tools: request.tools,
                tool_choice: {
                    type: 'auto',
                    disable_parallel_tool_use: true,
                },
            },
            {
                signal: undefined,
            },
        );

        expect(result).toEqual(response);
    });

    it('returns tool requests without executing them', async () => {
        const response = {
            content: [
                {
                    type: 'tool_use',
                    id: 'toolu_123',
                    name: 'get_academy_player',
                    input: {
                        playerId: 'ACA-001',
                    },
                },
            ],
            stop_reason: 'tool_use',
            usage: {
                input_tokens: 100,
                output_tokens: 30,
            },
        };

        create.mockResolvedValue(response);

        const result = await service.complete(request);

        expect(result).toEqual(response);
        expect(create).toHaveBeenCalledTimes(1);
    });

    it('passes the cancellation signal to Anthropic', async () => {
        const controller = new AbortController();

        create.mockResolvedValue({
            content: [],
            stop_reason: 'end_turn',
            usage: {
                input_tokens: 100,
                output_tokens: 0,
            },
        });

        await service.complete(
            request,
            controller.signal,
        );

        expect(create).toHaveBeenCalledWith(
            expect.any(Object),
            {
                signal: controller.signal,
            },
        );
    });

    it('overrides the client timeout only when the request sets one', async () => {
        create.mockResolvedValue({
            content: [],
            stop_reason: 'end_turn',
            usage: { input_tokens: 1, output_tokens: 0 },
        });

        await service.complete(request);
        await service.complete({ ...request, timeoutMs: 120_000 });

        expect(create.mock.calls[0][1]).not.toHaveProperty('timeout');
        expect(create.mock.calls[1][1]).toMatchObject({ timeout: 120_000 });
    });

    describe('structured output', () => {
        const outputSchema = {
            type: 'object',
            properties: { verdict: { type: 'string' } },
            required: ['verdict'],
            additionalProperties: false,
        };

        const completed = {
            content: [{ type: 'text', text: '{"verdict":"promote"}' }],
            stop_reason: 'end_turn',
            usage: { input_tokens: 10, output_tokens: 5 },
        };

        it('sends no output format unless the request sets one', async () => {
            create.mockResolvedValue(completed);

            await service.complete(request);

            expect(create.mock.calls[0][0]).not.toHaveProperty(
                'output_config',
            );
        });

        it('sends the schema as output_config.format, alongside the tools', async () => {
            create.mockResolvedValue(completed);

            const result = await service.complete({
                ...request,
                outputSchema,
            });

            expect(create).toHaveBeenCalledWith(
                {
                    model: 'test-model',
                    max_tokens: 2048,
                    system: request.systemPrompt,
                    messages: request.messages,
                    tools: request.tools,
                    tool_choice: {
                        type: 'auto',
                        disable_parallel_tool_use: true,
                    },
                    output_config: {
                        format: {
                            type: 'json_schema',
                            schema: outputSchema,
                        },
                    },
                },
                { signal: undefined },
            );
            expect(result).toEqual(completed);
        });

        it.each(['refusal', 'max_tokens'])(
            'returns a %s stop reason unchanged, for the caller to reject',
            async (stopReason) => {
                const response = {
                    content: [{ type: 'text', text: '{"verd' }],
                    stop_reason: stopReason,
                    usage: { input_tokens: 10, output_tokens: 5 },
                };

                create.mockResolvedValue(response);

                await expect(
                    service.complete({ ...request, outputSchema }),
                ).resolves.toEqual(response);
            },
        );
    });

    describe('prompt caching', () => {
        const completed = {
            content: [{ type: 'text', text: 'Done' }],
            stop_reason: 'end_turn',
            usage: {
                input_tokens: 10,
                cache_creation_input_tokens: 0,
                cache_read_input_tokens: 900,
                output_tokens: 5,
            },
        };

        it('sends no cache control unless the request asks for caching', async () => {
            create.mockResolvedValue(completed);

            await service.complete(request);

            expect(create.mock.calls[0][0]).not.toHaveProperty(
                'cache_control',
            );
        });

        it('sends top-level automatic caching with a five-minute lifetime', async () => {
            create.mockResolvedValue(completed);

            const outputSchema = { type: 'object' };
            const result = await service.complete({
                ...request,
                outputSchema,
                promptCaching: { type: 'automatic', ttl: '5m' },
            });

            expect(create).toHaveBeenCalledWith(
                {
                    model: 'test-model',
                    max_tokens: 2048,
                    system: request.systemPrompt,
                    messages: request.messages,
                    tools: request.tools,
                    tool_choice: {
                        type: 'auto',
                        disable_parallel_tool_use: true,
                    },
                    cache_control: { type: 'ephemeral', ttl: '5m' },
                    output_config: {
                        format: {
                            type: 'json_schema',
                            schema: outputSchema,
                        },
                    },
                },
                { signal: undefined },
            );
            // Messages, system prompt and tools are sent untouched: no
            // block-level markers are added to them.
            expect(JSON.stringify(create.mock.calls[0][0].messages)).not.toContain(
                'cache_control',
            );
            // The provider's usage, cache counts included, is passed on.
            expect(result.usage).toEqual(completed.usage);
        });
    });

    it('propagates API failures', async () => {
        create.mockRejectedValue(
            new Error('Anthropic unavailable'),
        );

        await expect(
            service.complete(request),
        ).rejects.toThrow('Anthropic unavailable');
    });
});