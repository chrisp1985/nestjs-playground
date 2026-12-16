import { Injectable } from '@nestjs/common';
import type Anthropic from '@anthropic-ai/sdk';
import { AgentLlmService } from './agent-llm.service.js';
import { AgentToolRegistry } from './agent-tool-registry.service.js';
import { toolFailureMessage } from './types/agent-tool-error.js';

import type {
    AgentRunOptions,
    AgentRunResult,
    AgentRunUsage,
    AgentToolExecution,
} from './types/agent-run.type.js';

import type {
    AgentEvent,
    AgentEventHandler,
} from './types/agent-event.type.js';

@Injectable()
export class AgentOrchestrationService {
    constructor(
        private readonly llmService: AgentLlmService,
        private readonly toolRegistry: AgentToolRegistry,
    ) {}

    async run(
        options: AgentRunOptions,
        onEvent?: AgentEventHandler,
    ): Promise<AgentRunResult> {
        const startedAt = performance.now();

        // Resolved first: an allowlist naming an unregistered tool is a
        // configuration error and fails before anything is started.
        const toolScope = this.toolRegistry.scope(
            options.allowedTools,
        );

        const signal = AbortSignal.timeout(
            options.timeoutMs,
        );

        const messages: Anthropic.MessageParam[] = [
            {
                role: 'user',
                content: options.userPrompt,
            },
        ];

        const tools = toolScope.definitions;

        const usage: AgentRunUsage = {
            llmCalls: 0,
            toolCalls: 0,
            inputTokens: 0,
            outputTokens: 0,
            durationMs: 0,
        };

        const successfulTools: AgentToolExecution[] = [];

        const emit = async (
            event: AgentEvent,
        ): Promise<void> => {
            await onEvent?.(event);
        };

        const timestamp = () =>
            new Date().toISOString();

        const elapsed = () =>
            Math.round(performance.now() - startedAt);

        try {
            await emit({
                type: 'agent_started',
                timestamp: timestamp(),
            });

            for (
                let iteration = 1;
                iteration <= options.maxIterations;
                iteration++
            ) {
                signal.throwIfAborted();

                await emit({
                    type: 'llm_call_started',
                    iteration,
                    timestamp: timestamp(),
                });

                const llmStartedAt = performance.now();

                signal.throwIfAborted();

                usage.llmCalls++;

                const response =
                    await this.llmService.complete(
                        {
                            systemPrompt:
                                options.systemPrompt,
                            messages,
                            tools,
                            maxOutputTokens:
                                options.maxOutputTokensPerCall,
                        },
                        signal,
                    );

                usage.inputTokens +=
                    response.usage.input_tokens;

                usage.outputTokens +=
                    response.usage.output_tokens;

                await emit({
                    type: 'llm_call_completed',
                    iteration,
                    timestamp: timestamp(),
                    durationMs: Math.round(
                        performance.now() - llmStartedAt,
                    ),
                    stopReason: response.stop_reason,
                    inputTokens:
                        response.usage.input_tokens,
                    outputTokens:
                        response.usage.output_tokens,
                });

                signal.throwIfAborted();

                if (response.stop_reason === 'end_turn') {
                    const text = response.content
                        .filter(
                            (block) =>
                                block.type === 'text',
                        )
                        .map((block) => block.text)
                        .join('\n')
                        .trim();

                    if (!text) {
                        throw new Error(
                            'Agent returned an empty response',
                        );
                    }

                    usage.durationMs = elapsed();

                    await emit({
                        type: 'agent_completed',
                        timestamp: timestamp(),
                        durationMs: usage.durationMs,
                    });

                    return {
                        response: text,
                        usage,
                        successfulTools,
                    };
                }

                if (response.stop_reason !== 'tool_use') {
                    throw new Error(
                        `Unexpected stop reason: ${response.stop_reason}`,
                    );
                }

                const toolCalls = response.content.filter(
                    (block) => block.type === 'tool_use',
                );

                if (toolCalls.length === 0) {
                    throw new Error(
                        'No tool requests found in response',
                    );
                }

                if (
                    usage.toolCalls + toolCalls.length >
                    options.maxToolCalls
                ) {
                    throw new Error(
                        'Maximum tool calls exceeded',
                    );
                }

                if (iteration === options.maxIterations) {
                    throw new Error(
                        'Maximum agent iterations exceeded',
                    );
                }

                messages.push({
                    role: 'assistant',
                    content: response.content,
                });

                const toolResults:
                    Anthropic.ToolResultBlockParam[] = [];

                for (const toolCall of toolCalls) {
                    signal.throwIfAborted();

                    await emit({
                        type: 'tool_requested',
                        timestamp: timestamp(),
                        toolCallId: toolCall.id,
                        toolName: toolCall.name,
                        input: toolCall.input,
                    });

                    await emit({
                        type: 'tool_started',
                        timestamp: timestamp(),
                        toolCallId: toolCall.id,
                        toolName: toolCall.name,
                    });

                    signal.throwIfAborted();

                    const toolStartedAt = performance.now();

                    usage.toolCalls++;

                    let content: string;

                    try {
                        const result =
                            await toolScope.execute(
                                toolCall.name,
                                toolCall.input,
                            );

                        signal.throwIfAborted();

                        const serialised =
                            JSON.stringify(result);

                        if (serialised === undefined) {
                            throw new Error(
                                'Tool returned no serialisable result',
                            );
                        }

                        content = serialised;
                        successfulTools.push({
                            toolCallId: toolCall.id,
                            toolName: toolCall.name,
                            input: toolCall.input,
                            result: JSON.parse(serialised),
                        });
                    } catch (toolError: unknown) {
                        signal.throwIfAborted();

                        // Only AgentToolError messages are passed on;
                        // anything else may hold internal details.
                        const error =
                            toolFailureMessage(toolError);

                        await emit({
                            type: 'tool_failed',
                            timestamp: timestamp(),
                            toolCallId: toolCall.id,
                            toolName: toolCall.name,
                            durationMs: Math.round(
                                performance.now() -
                                toolStartedAt,
                            ),
                            error,
                        });

                        toolResults.push({
                            type: 'tool_result',
                            tool_use_id: toolCall.id,
                            content: error,
                            is_error: true,
                        });

                        continue;
                    }

                    toolResults.push({
                        type: 'tool_result',
                        tool_use_id: toolCall.id,
                        content,
                    });

                    await emit({
                        type: 'tool_completed',
                        timestamp: timestamp(),
                        toolCallId: toolCall.id,
                        toolName: toolCall.name,
                        durationMs: Math.round(
                            performance.now() -
                            toolStartedAt,
                        ),
                    });
                }

                messages.push({
                    role: 'user',
                    content: toolResults,
                });
            }

            throw new Error(
                'Maximum agent iterations exceeded',
            );
        } catch (error: unknown) {
            const message = signal.aborted
                ? 'Agent execution timed out'
                : error instanceof Error
                    ? error.message
                    : 'Unknown agent execution failure';

            await emit({
                type: 'agent_failed',
                timestamp: timestamp(),
                error: message,
            });

            if (signal.aborted) {
                throw new Error(message);
            }

            throw error;
        }
    }
}