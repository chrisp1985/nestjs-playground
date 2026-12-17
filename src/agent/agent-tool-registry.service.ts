import type Anthropic from '@anthropic-ai/sdk';
import { AgentToolError } from './types/agent-tool-error.js';
import type {
    AgentTool,
    AgentToolOutput,
} from './types/agent-tool.type.js';

/**
 * The tools one workflow may use: only these are presented to the LLM, and
 * only these can be dispatched, whatever tool name the LLM requests.
 */
export interface AgentToolScope {
    readonly definitions: Anthropic.Tool[];

    /** The LLM-facing result only. */
    execute(name: string, input: unknown): Promise<unknown>;

    /** The result with any private evidence, for application-side use. */
    executeWithEvidence(
        name: string,
        input: unknown,
    ): Promise<AgentToolOutput>;
}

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

    has(name: string): boolean {
        return this.tools.has(name);
    }

    async execute(
        name: string,
        input: unknown,
    ): Promise<unknown> {
        return this.getTool(name).execute(input);
    }

    /** Runs the tool once; tools without evidence return only a result. */
    async executeWithEvidence(
        name: string,
        input: unknown,
    ): Promise<AgentToolOutput> {
        const tool = this.getTool(name);

        return tool.executeWithEvidence
            ? tool.executeWithEvidence(input)
            : { result: await tool.execute(input) };
    }

    private getTool(name: string): AgentTool {
        const tool = this.tools.get(name);

        if (!tool) {
            throw new Error(
                `Unknown agent tool: ${name}`,
            );
        }

        return tool;
    }

    /**
     * Restricts the registry to an allowlist of tool names. Every allowed
     * name must be registered: a misconfigured workflow fails here, before
     * any LLM call, rather than silently running with fewer tools.
     */
    scope(allowedTools: readonly string[]): AgentToolScope {
        const unknown = allowedTools.filter(
            (name) => !this.tools.has(name),
        );

        if (unknown.length > 0) {
            throw new Error(
                `Agent tool allowlist names unregistered tools: ${unknown.join(', ')}`,
            );
        }

        const allowed = new Set(allowedTools);

        // Registered or not, a tool outside the allowlist is reported the
        // same way, so the LLM learns nothing about tools beyond its own
        // workflow.
        const requireAllowed = (name: string): void => {
            if (!allowed.has(name)) {
                throw new AgentToolError(
                    'not_permitted',
                    `Tool "${truncate(name)}" is not available in this workflow`,
                );
            }
        };

        return {
            definitions: [...allowed].map(
                (name) => this.tools.get(name)!.definition,
            ),
            execute: async (name, input) => {
                requireAllowed(name);

                return this.execute(name, input);
            },
            executeWithEvidence: async (name, input) => {
                requireAllowed(name);

                return this.executeWithEvidence(name, input);
            },
        };
    }
}

function truncate(name: string): string {
    return name.length > 64 ? `${name.slice(0, 64)}…` : name;
}
