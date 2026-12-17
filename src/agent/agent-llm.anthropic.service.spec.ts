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

    it('propagates API failures', async () => {
        create.mockRejectedValue(
            new Error('Anthropic unavailable'),
        );

        await expect(
            service.complete(request),
        ).rejects.toThrow('Anthropic unavailable');
    });
});