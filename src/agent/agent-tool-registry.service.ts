import type Anthropic from '@anthropic-ai/sdk';
import type { AgentTool } from './types/agent-tool.type.js';

export class AgentToolRegistry {
    private readonly tools = new Map<string, AgentTool>();

    constructor(tools: readonly AgentTool[]) {
        for (const tool of tools) {
            const name = tool.definition.name;

            if (this.tools.has(name)) {
                throw new Error(
                    `Duplicate agent tool: ${name}`,
                );
            }

            this.tools.set(name, tool);
        }
    }

    getDefinitions(): Anthropic.Tool[] {
        return Array.from(
            this.tools.values(),
            (tool) => tool.definition,
        );
    }

    async execute(
        name: string,
        input: unknown,
    ): Promise<unknown> {
        const tool = this.tools.get(name);

        if (!tool) {
            throw new Error(
                `Unknown agent tool: ${name}`,
            );
        }

        return tool.execute(input);
    }
}