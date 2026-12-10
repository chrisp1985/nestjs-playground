import {
    describe,
    it,
    expect,
    vi,
} from 'vitest';
import { AgentToolRegistry } from './agent-tool-registry.service.js';
import type { AgentTool } from './types/agent-tool.type.js';

function createTool(name: string) {
    return {
        definition: {
            name,
            description: `Test tool ${name}`,
            input_schema: {
                type: 'object',
            },
        },
        execute: vi.fn<AgentTool['execute']>(),
    } satisfies AgentTool;
}

describe('AgentToolRegistry', () => {
    it('returns all registered tool definitions', () => {
        const first = createTool('first_tool');
        const second = createTool('second_tool');

        const registry = new AgentToolRegistry([
            first,
            second,
        ]);

        expect(registry.getDefinitions()).toEqual([
            first.definition,
            second.definition,
        ]);
    });

    it('executes the requested tool', async () => {
        const first = createTool('first_tool');
        const second = createTool('second_tool');

        second.execute.mockResolvedValue({
            rating: 88,
        });

        const registry = new AgentToolRegistry([
            first,
            second,
        ]);

        const input = { playerId: 'ACA-001' };

        const result = await registry.execute(
            'second_tool',
            input,
        );

        expect(result).toEqual({ rating: 88 });

        expect(second.execute)
            .toHaveBeenCalledWith(input);

        expect(first.execute)
            .not.toHaveBeenCalled();
    });

    it('rejects unknown tools', async () => {
        const registry = new AgentToolRegistry([
            createTool('first_tool'),
        ]);

        await expect(
            registry.execute('unknown_tool', {}),
        ).rejects.toThrow(
            'Unknown agent tool: unknown_tool',
        );
    });

    it('rejects duplicate tool registrations', () => {
        expect(
            () => new AgentToolRegistry([
                createTool('duplicate'),
                createTool('duplicate'),
            ]),
        ).toThrow(
            'Duplicate agent tool: duplicate',
        );
    });

    it('propagates tool execution errors', async () => {
        const tool = createTool('failing_tool');

        tool.execute.mockRejectedValue(
            new Error('Tool execution failed'),
        );

        const registry = new AgentToolRegistry([tool]);

        await expect(
            registry.execute('failing_tool', {}),
        ).rejects.toThrow(
            'Tool execution failed',
        );
    });

    it('supports an empty tool registry', () => {
        const registry = new AgentToolRegistry([]);

        expect(registry.getDefinitions()).toEqual([]);
    });
});