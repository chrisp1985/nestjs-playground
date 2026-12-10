import type Anthropic from '@anthropic-ai/sdk';

export interface AgentTool {
    readonly definition: Anthropic.Tool;

    execute(input: unknown): Promise<unknown>;
}