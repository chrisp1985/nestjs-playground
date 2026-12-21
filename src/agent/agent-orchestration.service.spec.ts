import {
    describe,
    it,
    expect,
    vi,
} from 'vitest';

import { AgentOrchestrationService } from './agent-orchestration.service.js';
import { AgentToolRegistry } from './agent-tool-registry.service.js';

import type {
    AgentLlmService,
    AgentLlmResponse,
} from './agent-llm.service.js';

import type { AgentTool } from './types/agent-tool.type.js';
import { AgentToolError } from './types/agent-tool-error.js';
import { PrivateToolEvidence } from './types/private-tool-evidence.js';
import type { AgentRunOptions } from './types/agent-run.type.js';
import type { AgentEvent } from './types/agent-event.type.js';

const defaultOptions: AgentRunOptions = {
    systemPrompt: 'Assess academy players.',
    userPrompt: 'Assess ACA-001',
    allowedTools: [
        'get_academy_player',
        'search_academy_policies',
    ],
    maxIterations: 8,
    maxOutputTokensPerCall: 2048,
    maxToolCalls: 12,
    timeoutMs: 90_000,
};

function createResponse(
    content: AgentLlmResponse['content'],
    stopReason: AgentLlmResponse['stop_reason'] = 'end_turn',
): AgentLlmResponse {
    return {
        content,
        stop_reason: stopReason,
        usage: {
            input_tokens: 100,
            output_tokens: 50,
        } as AgentLlmResponse['usage'],
    };
}

function textResponse(text: string): AgentLlmResponse {
    return createResponse([
        {
            type: 'text',
            text,
            citations: null,
        },
    ]);
}

function toolResponse(
    id: string,
    name: string,
    input: unknown,
): AgentLlmResponse {
    return createResponse(
        [
            {
                type: 'tool_use',
                id,
                name,
                input,
                caller: { type: 'direct' },
            },
        ],
        'tool_use',
    );
}

function setup() {
    const complete = vi.fn<AgentLlmService['complete']>();

    const llmService: AgentLlmService = {
        complete,
    };

    const playerTool = {
        definition: {
            name: 'get_academy_player',
            description: 'Retrieve academy player evidence',
            input_schema: {
                type: 'object',
            },
        },
        execute: vi.fn<AgentTool['execute']>(),
    } satisfies AgentTool;

    const policyTool = {
        definition: {
            name: 'search_academy_policies',
            description: 'Search academy policies',
            input_schema: {
                type: 'object',
            },
        },
        execute: vi.fn<AgentTool['execute']>(),
    } satisfies AgentTool;

    // Registered, but outside the academy workflow's allowlist.
    const squadTool = {
        definition: {
            name: 'get_squad_analysis',
            description: 'Analyse an observed squad',
            input_schema: {
                type: 'object',
            },
        },
        execute: vi.fn<AgentTool['execute']>(),
    } satisfies AgentTool;

    const registry = new AgentToolRegistry([
        playerTool,
        policyTool,
        squadTool,
    ]);

    const service = new AgentOrchestrationService(
        llmService,
        registry,
    );

    return {
        service,
        complete,
        playerTool,
        policyTool,
        squadTool,
    };
}

describe('AgentOrchestrationService', () => {
    it('returns a completed response without tools', async () => {
        const { service, complete } = setup();

        complete.mockResolvedValueOnce(
            textResponse('Assessment complete'),
        );

        const result = await service.run(defaultOptions);

        expect(result.response).toBe('Assessment complete');

        expect(result.usage).toMatchObject({
            llmCalls: 1,
            toolCalls: 0,
            inputTokens: 100,
            outputTokens: 50,
        });

        expect(complete).toHaveBeenCalledTimes(1);
    });

    it('executes successive tools and completes the assessment', async () => {
        const {
            service,
            complete,
            playerTool,
            policyTool,
        } = setup();

        complete
            .mockResolvedValueOnce(
                toolResponse(
                    'toolu_player',
                    'get_academy_player',
                    { playerId: 'ACA-001' },
                ),
            )
            .mockResolvedValueOnce(
                toolResponse(
                    'toolu_policy',
                    'search_academy_policies',
                    { query: 'Minimum promotion rating' },
                ),
            )
            .mockResolvedValueOnce(
                textResponse('Recommend promotion consideration'),
            );

        playerTool.execute.mockResolvedValue({
            playerId: 'ACA-001',
            rating: 88,
        });

        policyTool.execute.mockResolvedValue([
            {
                documentId: 'POL-001',
                text: 'Minimum rating is 80.',
            },
        ]);

        const result = await service.run(defaultOptions);

        expect(result.response).toBe(
            'Recommend promotion consideration',
        );

        expect(playerTool.execute).toHaveBeenCalledWith({
            playerId: 'ACA-001',
        });

        expect(policyTool.execute).toHaveBeenCalledWith({
            query: 'Minimum promotion rating',
        });

        expect(result.usage).toMatchObject({
            llmCalls: 3,
            toolCalls: 2,
            inputTokens: 300,
            outputTokens: 150,
        });

        expect(complete).toHaveBeenCalledTimes(3);

        // Strict: tools without evidence get no evidence key at all.
        expect(result.successfulTools).toStrictEqual([
            {
                toolCallId: 'toolu_player',
                toolName: 'get_academy_player',
                input: {
                    playerId: 'ACA-001',
                },
                result: {
                    playerId: 'ACA-001',
                    rating: 88,
                },
            },
            {
                toolCallId: 'toolu_policy',
                toolName: 'search_academy_policies',
                input: {
                    query: 'Minimum promotion rating',
                },
                result: [
                    {
                        documentId: 'POL-001',
                        text: 'Minimum rating is 80.',
                    },
                ],
            },
        ]);        
    });

    it('preserves tool requests and results in conversation history', async () => {
        const {
            service,
            complete,
            playerTool,
        } = setup();

        const request = toolResponse(
            'toolu_player',
            'get_academy_player',
            { playerId: 'ACA-001' },
        );

        playerTool.execute.mockResolvedValue({
            rating: 88,
        });

        complete
            .mockResolvedValueOnce(request)
            .mockImplementationOnce(async (llmRequest) => {
                expect(llmRequest.messages).toEqual([
                    {
                        role: 'user',
                        content: defaultOptions.userPrompt,
                    },
                    {
                        role: 'assistant',
                        content: request.content,
                    },
                    {
                        role: 'user',
                        content: [
                            {
                                type: 'tool_result',
                                tool_use_id: 'toolu_player',
                                content: '{"rating":88}',
                            },
                        ],
                    },
                ]);

                return textResponse('Assessment complete');
            });

        await service.run(defaultOptions);

        expect(complete).toHaveBeenCalledTimes(2);
    });

    it('prevents execution beyond the tool call limit', async () => {
        const {
            service,
            complete,
            playerTool,
        } = setup();

        playerTool.execute.mockResolvedValue({
            rating: 88,
        });

        complete
            .mockResolvedValueOnce(
                toolResponse(
                    'toolu_1',
                    'get_academy_player',
                    { playerId: 'ACA-001' },
                ),
            )
            .mockResolvedValueOnce(
                toolResponse(
                    'toolu_2',
                    'get_academy_player',
                    { playerId: 'ACA-001' },
                ),
            );

        await expect(
            service.run({
                ...defaultOptions,
                maxToolCalls: 1,
            }),
        ).rejects.toThrow('Maximum tool calls exceeded');

        expect(playerTool.execute)
            .toHaveBeenCalledTimes(1);
    });
    
    it('terminates when the iteration limit is reached', async () => {
        const {
            service,
            complete,
            playerTool,
        } = setup();

        complete.mockResolvedValue(
            toolResponse(
                'toolu_player',
                'get_academy_player',
                { playerId: 'ACA-001' },
            ),
        );

        await expect(
            service.run({
                ...defaultOptions,
                maxIterations: 1,
            }),
        ).rejects.toThrow(
            'Maximum agent iterations exceeded',
        );

        expect(complete).toHaveBeenCalledTimes(1);

        expect(playerTool.execute)
            .not.toHaveBeenCalled();
    });    

    it('rejects responses truncated by the token limit', async () => {
        const { service, complete } = setup();

        complete.mockResolvedValueOnce(
            createResponse([], 'max_tokens'),
        );

        await expect(
            service.run(defaultOptions),
        ).rejects.toThrow(
            'Unexpected stop reason: max_tokens',
        );
    });

    it('rejects empty completed responses', async () => {
        const { service, complete } = setup();

        complete.mockResolvedValueOnce(
            textResponse('   '),
        );

        await expect(
            service.run(defaultOptions),
        ).rejects.toThrow(
            'Agent returned an empty response',
        );
    });    

    it('returns a sanitised tool error to the LLM', async () => {
        const {
            service,
            complete,
            policyTool,
        } = setup();

        policyTool.execute.mockRejectedValue(
            new Error('Embedding service unavailable'),
        );

        complete
            .mockResolvedValueOnce(
                toolResponse(
                    'toolu_policy',
                    'search_academy_policies',
                    { query: 'Promotion requirements' },
                ),
            )
            .mockImplementationOnce(async (request) => {
                expect(request.messages.at(-1)).toEqual({
                    role: 'user',
                    content: [
                        {
                            type: 'tool_result',
                            tool_use_id: 'toolu_policy',
                            content: 'Tool execution failed',
                            is_error: true,
                        },
                    ],
                });

                return textResponse(
                    'Insufficient policy evidence',
                );
            });

        const events: AgentEvent[] = [];

        const result = await service.run(
            defaultOptions,
            (event) => {
                events.push(event);
            },
        );

        expect(result.response).toBe(
            'Insufficient policy evidence',
        );

        expect(result.usage.toolCalls).toBe(1);

        expect(events).toContainEqual(
            expect.objectContaining({
                type: 'tool_failed',
                toolName: 'search_academy_policies',
                error: 'Tool execution failed',
            }),
        );

        expect(result.successfulTools).toEqual([]);
        expect(result.failedTools).toEqual([
            {
                toolCallId: 'toolu_policy',
                toolName: 'search_academy_policies',
                input: { query: 'Promotion requirements' },
                code: 'internal',
            },
        ]);
    });

    it('passes a per-call timeout to the LLM only when one is set', async () => {
        const { service, complete } = setup();

        complete.mockResolvedValue(textResponse('Done'));

        await service.run(defaultOptions);
        await service.run({ ...defaultOptions, llmCallTimeoutMs: 60_000 });

        expect(complete.mock.calls[0][0]).not.toHaveProperty('timeoutMs');
        expect(complete.mock.calls[1][0]).toMatchObject({
            timeoutMs: 60_000,
        });
    });

    it('terminates execution when the deadline is exceeded', async () => {
        const { service, complete } = setup();

        complete.mockImplementationOnce(
            async (_request, signal) => {
                await new Promise<void>((resolve) => {
                    setTimeout(resolve, 50);
                });

                signal?.throwIfAborted();

                return textResponse('Late response');
            },
        );

        await expect(
            service.run({
                ...defaultOptions,
                timeoutMs: 10,
            }),
        ).rejects.toThrow('Agent execution timed out');

        expect(complete).toHaveBeenCalledTimes(1);
    });
    
    it('stops waiting for a tool call at the deadline', async () => {
        const { service, complete, playerTool } = setup();
        const events: string[] = [];

        complete.mockResolvedValueOnce(
            toolResponse(
                'toolu_player',
                'get_academy_player',
                { playerId: 'ACA-001' },
            ),
        );
        // A query that never returns, as a stuck database would.
        playerTool.execute.mockReturnValue(new Promise(() => {}));

        const startedAt = performance.now();

        await expect(
            service.run(
                { ...defaultOptions, timeoutMs: 50 },
                (event) => {
                    events.push(event.type);
                },
            ),
        ).rejects.toThrow('Agent execution timed out');

        expect(performance.now() - startedAt).toBeLessThan(1_000);
        expect(complete).toHaveBeenCalledTimes(1);
        expect(events.at(-1)).toBe('agent_failed');
        expect(events).not.toContain('tool_failed');
    });

    it('does not report a tool failure that ends after the deadline', async () => {
        const { service, complete, playerTool } = setup();

        complete.mockResolvedValueOnce(
            toolResponse(
                'toolu_player',
                'get_academy_player',
                { playerId: 'ACA-001' },
            ),
        );
        playerTool.execute.mockImplementation(
            () =>
                new Promise((_resolve, reject) => {
                    setTimeout(() => reject(new Error('late')), 100);
                }),
        );

        await expect(
            service.run({ ...defaultOptions, timeoutMs: 20 }),
        ).rejects.toThrow('Agent execution timed out');

        // The late rejection is handled, not left unhandled.
        await new Promise((resolve) => setTimeout(resolve, 150));
        expect(complete).toHaveBeenCalledTimes(1);
    });

    it('emits execution events in the correct order', async () => {
        const {
            service,
            complete,
            playerTool,
        } = setup();

        complete
            .mockResolvedValueOnce(
                toolResponse(
                    'toolu_player',
                    'get_academy_player',
                    { playerId: 'ACA-001' },
                ),
            )
            .mockResolvedValueOnce(
                textResponse('Assessment complete'),
            );

        playerTool.execute.mockResolvedValue({
            rating: 88,
        });

        const events: AgentEvent[] = [];

        await service.run(
            defaultOptions,
            (event) => {
                events.push(event);
            },
        );

        expect(events.map((event) => event.type))
            .toEqual([
                'agent_started',
                'llm_call_started',
                'llm_call_completed',
                'tool_requested',
                'tool_started',
                'tool_completed',
                'llm_call_started',
                'llm_call_completed',
                'agent_completed',
            ]);
    });

    describe('tool allowlist', () => {
        it('presents only the allowed tools to the LLM', async () => {
            const { service, complete } = setup();

            complete.mockResolvedValueOnce(textResponse('Done'));

            await service.run(defaultOptions);

            expect(
                complete.mock.calls[0][0].tools.map((tool) => tool.name),
            ).toEqual([
                'get_academy_player',
                'search_academy_policies',
            ]);
        });

        it('presents a different workflow only its own tools', async () => {
            const { service, complete } = setup();

            complete.mockResolvedValueOnce(textResponse('Done'));

            await service.run({
                ...defaultOptions,
                allowedTools: ['get_squad_analysis'],
            });

            expect(
                complete.mock.calls[0][0].tools.map((tool) => tool.name),
            ).toEqual(['get_squad_analysis']);
        });

        it('refuses a registered but unauthorised tool call without running it', async () => {
            const { service, complete, squadTool } = setup();
            const message =
                'not_permitted: Tool "get_squad_analysis" is not available in this workflow';

            complete
                .mockResolvedValueOnce(
                    toolResponse(
                        'toolu_squad',
                        'get_squad_analysis',
                        { clubId: 'c_1', season: '2026/2027' },
                    ),
                )
                .mockImplementationOnce(async (request) => {
                    expect(request.messages.at(-1)).toEqual({
                        role: 'user',
                        content: [
                            {
                                type: 'tool_result',
                                tool_use_id: 'toolu_squad',
                                content: message,
                                is_error: true,
                            },
                        ],
                    });

                    return textResponse('Cannot use that tool');
                });

            const events: AgentEvent[] = [];
            const result = await service.run(
                defaultOptions,
                (event) => {
                    events.push(event);
                },
            );

            expect(squadTool.execute).not.toHaveBeenCalled();
            expect(result.successfulTools).toEqual([]);
            expect(result.usage.toolCalls).toBe(1);
            // The usual event sequence, so the timeline shows the refusal.
            expect(
                events
                    .filter((event) => 'toolCallId' in event)
                    .map((event) => event.type),
            ).toEqual([
                'tool_requested',
                'tool_started',
                'tool_failed',
            ]);
            expect(events).toContainEqual(
                expect.objectContaining({
                    type: 'tool_failed',
                    toolName: 'get_squad_analysis',
                    error: message,
                }),
            );
        });

        it('fails before any LLM call when the allowlist names an unregistered tool', async () => {
            const { service, complete } = setup();
            const onEvent = vi.fn();

            await expect(
                service.run(
                    {
                        ...defaultOptions,
                        allowedTools: ['get_wages'],
                    },
                    onEvent,
                ),
            ).rejects.toThrow(
                'Agent tool allowlist names unregistered tools: get_wages',
            );

            expect(complete).not.toHaveBeenCalled();
            expect(onEvent).not.toHaveBeenCalled();
        });
    });

    describe('private evidence', () => {
        function setupEvidenceTool() {
            const complete = vi.fn<AgentLlmService['complete']>();
            const executeWithEvidence = vi.fn<
                NonNullable<AgentTool['executeWithEvidence']>
            >();
            const tool: AgentTool = {
                definition: {
                    name: 'evidence_tool',
                    input_schema: { type: 'object' },
                },
                execute: async (input) =>
                    (await executeWithEvidence(input)).result,
                executeWithEvidence,
            };
            const service = new AgentOrchestrationService(
                { complete },
                new AgentToolRegistry([tool]),
            );

            complete
                .mockResolvedValueOnce(
                    toolResponse('toolu_1', 'evidence_tool', { id: 'a' }),
                )
                .mockResolvedValueOnce(textResponse('Done'));

            return {
                complete,
                executeWithEvidence,
                run: (onEvent?: (event: AgentEvent) => void) =>
                    service.run(
                        { ...defaultOptions, allowedTools: ['evidence_tool'] },
                        onEvent,
                    ),
            };
        }

        it('is retained with the execution but never sent or emitted', async () => {
            const { complete, executeWithEvidence, run } = setupEvidenceTool();
            const original = { secret: 'PRIVATE', value: 0.123456789 };

            executeWithEvidence.mockResolvedValue({
                result: { value: 0.123 },
                evidence: new PrivateToolEvidence(original),
            });

            const events: AgentEvent[] = [];
            const result = await run((event) => events.push(event));
            const [execution] = result.successfulTools;

            expect(execution.evidence?.value).toBe(original);
            expect(execution.result).toEqual({ value: 0.123 });
            expect(executeWithEvidence).toHaveBeenCalledTimes(1);

            expect(complete.mock.calls[1][0].messages.at(-1)).toEqual({
                role: 'user',
                content: [
                    {
                        type: 'tool_result',
                        tool_use_id: 'toolu_1',
                        content: '{"value":0.123}',
                    },
                ],
            });

            for (const exposed of [complete.mock.calls, events, result]) {
                expect(JSON.stringify(exposed)).not.toContain('PRIVATE');
            }

            expect(
                events.find((event) => event.type === 'tool_completed'),
            ).toEqual({
                type: 'tool_completed',
                timestamp: expect.any(String),
                toolCallId: 'toolu_1',
                toolName: 'evidence_tool',
                durationMs: expect.any(Number),
            });
        });

        it('retains the original input even if the tool changes it', async () => {
            const { executeWithEvidence, run } = setupEvidenceTool();

            executeWithEvidence.mockImplementation(async (input) => {
                (input as { id: string }).id = 'changed';

                return { result: {} };
            });

            const result = await run();

            expect(result.successfulTools[0].input).toEqual({ id: 'a' });
        });

        it('retains nothing for a failed execution', async () => {
            const { executeWithEvidence, run } = setupEvidenceTool();

            executeWithEvidence.mockResolvedValue({
                // Not serialisable, so the call fails.
                result: undefined,
                evidence: new PrivateToolEvidence('PRIVATE'),
            });

            expect((await run()).successfulTools).toEqual([]);
        });
    });

    describe('tool errors', () => {
        it('passes an AgentToolError message to the LLM and the timeline', async () => {
            const { service, complete, playerTool } = setup();
            const message =
                'invalid_input: playerId must be a non-empty string';

            playerTool.execute.mockRejectedValue(
                new AgentToolError(
                    'invalid_input',
                    'playerId must be a non-empty string',
                ),
            );

            complete
                .mockResolvedValueOnce(
                    toolResponse(
                        'toolu_player',
                        'get_academy_player',
                        { playerId: '' },
                    ),
                )
                .mockImplementationOnce(async (request) => {
                    expect(request.messages.at(-1)).toMatchObject({
                        content: [
                            {
                                tool_use_id: 'toolu_player',
                                content: message,
                                is_error: true,
                            },
                        ],
                    });

                    return textResponse('Retry needed');
                });

            const events: AgentEvent[] = [];

            await service.run(defaultOptions, (event) => {
                events.push(event);
            });

            expect(events).toContainEqual(
                expect.objectContaining({
                    type: 'tool_failed',
                    error: message,
                }),
            );
        });

        it('never passes internal error details to the LLM', async () => {
            const { service, complete, playerTool } = setup();

            playerTool.execute.mockRejectedValue(
                new Error(
                    'password authentication failed for user "postgres" at SELECT * FROM football_players',
                ),
            );

            complete
                .mockResolvedValueOnce(
                    toolResponse(
                        'toolu_player',
                        'get_academy_player',
                        { playerId: 'ACA-001' },
                    ),
                )
                .mockResolvedValueOnce(textResponse('Unavailable'));

            const events: AgentEvent[] = [];

            await service.run(defaultOptions, (event) => {
                events.push(event);
            });

            const secondCall = JSON.stringify(complete.mock.calls[1][0]);

            expect(secondCall).toContain('Tool execution failed');
            expect(secondCall).not.toMatch(/password|SELECT|postgres/);
            expect(JSON.stringify(events)).not.toMatch(
                /password|SELECT|postgres/,
            );
        });
    });
    describe('structured output', () => {
        const outputSchema = {
            type: 'object',
            properties: { verdict: { type: 'string' } },
            required: ['verdict'],
            additionalProperties: false,
        };

        it('sends no output schema when the run sets none', async () => {
            const { service, complete } = setup();

            complete.mockResolvedValueOnce(textResponse('Done'));

            await service.run(defaultOptions);

            expect(complete.mock.calls[0][0]).not.toHaveProperty(
                'outputSchema',
            );
        });

        it('sends the schema on every call, keeps the tool loop and returns the structured answer', async () => {
            const { service, complete, playerTool } = setup();

            playerTool.execute.mockResolvedValue({
                playerId: 'ACA-001',
                rating: 88,
            });
            complete
                .mockResolvedValueOnce(
                    toolResponse(
                        'toolu_player',
                        'get_academy_player',
                        { playerId: 'ACA-001' },
                    ),
                )
                .mockResolvedValueOnce(textResponse('{"verdict":"promote"}'));

            const events: AgentEvent[] = [];
            const result = await service.run(
                { ...defaultOptions, outputSchema },
                (event) => {
                    events.push(event);
                },
            );

            expect(complete).toHaveBeenCalledTimes(2);

            for (const [request] of complete.mock.calls) {
                expect(request.outputSchema).toBe(outputSchema);
                expect(request.tools.map((tool) => tool.name)).toEqual([
                    'get_academy_player',
                    'search_academy_policies',
                ]);
            }

            expect(playerTool.execute).toHaveBeenCalledWith({
                playerId: 'ACA-001',
            });
            expect(result.response).toBe('{"verdict":"promote"}');
            expect(result.successfulTools).toHaveLength(1);
            expect(result.usage).toMatchObject({
                llmCalls: 2,
                toolCalls: 1,
                inputTokens: 200,
                outputTokens: 100,
            });
            expect(events.map((event) => event.type)).toEqual([
                'agent_started',
                'llm_call_started',
                'llm_call_completed',
                'tool_requested',
                'tool_started',
                'tool_completed',
                'llm_call_started',
                'llm_call_completed',
                'agent_completed',
            ]);
        });

        it.each(['refusal', 'max_tokens'] as const)(
            'fails on a %s stop reason without returning partial output',
            async (stopReason) => {
                const { service, complete } = setup();

                complete.mockResolvedValueOnce(
                    createResponse(
                        [{ type: 'text', text: '{"verd', citations: null }],
                        stopReason,
                    ),
                );

                const events: AgentEvent[] = [];

                await expect(
                    service.run({ ...defaultOptions, outputSchema }, (event) => {
                        events.push(event);
                    }),
                ).rejects.toThrow(`Unexpected stop reason: ${stopReason}`);
                expect(events.at(-1)).toMatchObject({ type: 'agent_failed' });
            },
        );
    });

    describe('prompt caching', () => {
        const promptCaching = { type: 'automatic', ttl: '5m' } as const;

        function cachedResponse(
            response: AgentLlmResponse,
            usage: {
                input_tokens: number;
                cache_creation_input_tokens: number | null;
                cache_read_input_tokens: number | null;
                output_tokens: number;
            },
        ): AgentLlmResponse {
            return {
                ...response,
                usage: usage as AgentLlmResponse['usage'],
            };
        }

        it('sends no caching when the run sets none', async () => {
            const { service, complete } = setup();

            complete.mockResolvedValueOnce(textResponse('Done'));

            await service.run(defaultOptions);

            expect(complete.mock.calls[0][0]).not.toHaveProperty(
                'promptCaching',
            );
        });

        it('sends the caching configuration on every call and keeps the full history', async () => {
            const { service, complete, playerTool } = setup();
            const sent: unknown[] = [];

            complete.mockImplementation(async (request) => {
                sent.push(structuredClone(request.messages));

                return sent.length === 1
                    ? toolResponse('toolu_1', 'get_academy_player', {
                        playerId: 'ACA-001',
                    })
                    : textResponse('Done');
            });
            playerTool.execute.mockResolvedValueOnce({ id: 'ACA-001' });

            const result = await service.run({
                ...defaultOptions,
                promptCaching,
            });

            expect(result.response).toBe('Done');
            expect(complete).toHaveBeenCalledTimes(2);

            for (const [request] of complete.mock.calls) {
                expect(request.promptCaching).toEqual(promptCaching);
            }

            // The second call resends the whole conversation: caching does
            // not trim or rewrite history.
            expect(sent[1]).toEqual([
                { role: 'user', content: 'Assess ACA-001' },
                {
                    role: 'assistant',
                    content: toolResponse('toolu_1', 'get_academy_player', {
                        playerId: 'ACA-001',
                    }).content,
                },
                {
                    role: 'user',
                    content: [
                        {
                            type: 'tool_result',
                            tool_use_id: 'toolu_1',
                            content: '{"id":"ACA-001"}',
                        },
                    ],
                },
            ]);
        });

        it('records cached and uncached input per call and sums it without double counting', async () => {
            const { service, complete, playerTool } = setup();

            complete
                .mockResolvedValueOnce(
                    cachedResponse(
                        toolResponse('toolu_1', 'get_academy_player', {
                            playerId: 'ACA-001',
                        }),
                        {
                            input_tokens: 5,
                            cache_creation_input_tokens: 1_000,
                            cache_read_input_tokens: 0,
                            output_tokens: 40,
                        },
                    ),
                )
                .mockResolvedValueOnce(
                    cachedResponse(textResponse('Done'), {
                        input_tokens: 20,
                        cache_creation_input_tokens: 300,
                        cache_read_input_tokens: 1_000,
                        output_tokens: 60,
                    }),
                );
            playerTool.execute.mockResolvedValueOnce({ id: 'ACA-001' });

            const events: AgentEvent[] = [];
            const result = await service.run(
                { ...defaultOptions, promptCaching },
                (event) => {
                    events.push(event);
                },
            );

            expect(
                events.filter((event) => event.type === 'llm_call_completed'),
            ).toEqual([
                expect.objectContaining({
                    iteration: 1,
                    inputTokens: 1_005,
                    uncachedInputTokens: 5,
                    cacheCreationInputTokens: 1_000,
                    cacheReadInputTokens: 0,
                    outputTokens: 40,
                }),
                expect.objectContaining({
                    iteration: 2,
                    inputTokens: 1_320,
                    uncachedInputTokens: 20,
                    cacheCreationInputTokens: 300,
                    cacheReadInputTokens: 1_000,
                    outputTokens: 60,
                }),
            ]);
            expect(result.usage).toEqual({
                llmCalls: 2,
                toolCalls: 1,
                inputTokens: 2_325,
                uncachedInputTokens: 25,
                cacheCreationInputTokens: 1_300,
                cacheReadInputTokens: 1_000,
                outputTokens: 100,
                durationMs: expect.any(Number),
            });
            expect(result.usage.inputTokens).toBe(
                result.usage.uncachedInputTokens +
                result.usage.cacheCreationInputTokens +
                result.usage.cacheReadInputTokens,
            );
        });

        it('counts absent or null cache usage as zero', async () => {
            const { service, complete } = setup();

            complete.mockResolvedValueOnce(
                cachedResponse(textResponse('Done'), {
                    input_tokens: 70,
                    cache_creation_input_tokens: null,
                    cache_read_input_tokens: null,
                    output_tokens: 7,
                }),
            );

            const result = await service.run(defaultOptions);

            expect(result.usage).toMatchObject({
                inputTokens: 70,
                uncachedInputTokens: 70,
                cacheCreationInputTokens: 0,
                cacheReadInputTokens: 0,
                outputTokens: 7,
            });
        });
    });
});
