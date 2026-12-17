import {
    describe,
    it,
    expect,
    vi,
} from 'vitest';
import { AgentToolRegistry } from './agent-tool-registry.service.js';
import { AgentToolError } from './types/agent-tool-error.js';
import type { AgentTool } from './types/agent-tool.type.js';
import { PrivateToolEvidence } from './types/private-tool-evidence.js';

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

    describe('executeWithEvidence', () => {
        it('wraps the result of a tool without evidence', async () => {
            const tool = createTool('plain_tool');
            tool.execute.mockResolvedValue({ rating: 88 });

            await expect(
                new AgentToolRegistry([tool]).executeWithEvidence(
                    'plain_tool',
                    {},
                ),
            ).resolves.toStrictEqual({ result: { rating: 88 } });
        });

        it('runs a tool with evidence once, not through execute', async () => {
            const evidence = new PrivateToolEvidence({ rating: 88.123 });
            const tool = {
                ...createTool('evidence_tool'),
                executeWithEvidence: vi.fn(async () => ({
                    result: { rating: 88 },
                    evidence,
                })),
            };
            const output = await new AgentToolRegistry([
                tool,
            ]).executeWithEvidence('evidence_tool', { id: 1 });

            expect(output.evidence).toBe(evidence);
            expect(tool.executeWithEvidence).toHaveBeenCalledExactlyOnceWith({
                id: 1,
            });
            expect(tool.execute).not.toHaveBeenCalled();
        });

        it('applies the allowlist', async () => {
            const tool = createTool('get_academy_player');
            const registry = new AgentToolRegistry([
                tool,
                createTool('get_squad_analysis'),
            ]);

            await expect(
                registry
                    .scope(['get_squad_analysis'])
                    .executeWithEvidence('get_academy_player', {}),
            ).rejects.toMatchObject({ code: 'not_permitted' });
            expect(tool.execute).not.toHaveBeenCalled();
        });
    });

    describe('scope', () => {
        function setup() {
            const academy = createTool('get_academy_player');
            const squad = createTool('get_squad_analysis');
            const search = createTool('search_transfer_candidates');
            const registry = new AgentToolRegistry([
                academy,
                squad,
                search,
            ]);

            return { registry, academy, squad, search };
        }

        it('presents only the allowed definitions, in allowlist order', () => {
            const { registry, squad, search } = setup();

            const scope = registry.scope([
                'search_transfer_candidates',
                'get_squad_analysis',
            ]);

            expect(scope.definitions).toEqual([
                search.definition,
                squad.definition,
            ]);
        });

        it('dispatches allowed tools', async () => {
            const { registry, squad } = setup();

            squad.execute.mockResolvedValue({ ok: true });

            await expect(
                registry
                    .scope(['get_squad_analysis'])
                    .execute('get_squad_analysis', { clubId: 'c_1' }),
            ).resolves.toEqual({ ok: true });

            expect(squad.execute).toHaveBeenCalledWith({ clubId: 'c_1' });
        });

        it('refuses a registered tool outside the allowlist without running it', async () => {
            const { registry, academy } = setup();

            const error = await registry
                .scope(['get_squad_analysis'])
                .execute('get_academy_player', { playerId: 'ACA-001' })
                .catch((caught: unknown) => caught);

            expect(error).toBeInstanceOf(AgentToolError);
            expect(error).toMatchObject({
                code: 'not_permitted',
                message:
                    'Tool "get_academy_player" is not available in this workflow',
            });
            expect(academy.execute).not.toHaveBeenCalled();
        });

        it('refuses unregistered tools the same way', async () => {
            const { registry } = setup();

            await expect(
                registry
                    .scope(['get_squad_analysis'])
                    .execute('drop_tables', {}),
            ).rejects.toMatchObject({
                code: 'not_permitted',
                message:
                    'Tool "drop_tables" is not available in this workflow',
            });
        });

        it('rejects an allowlist naming unregistered tools', () => {
            const { registry } = setup();

            expect(() =>
                registry.scope([
                    'get_squad_analysis',
                    'get_wages',
                ]),
            ).toThrow(
                'Agent tool allowlist names unregistered tools: get_wages',
            );
        });

        it('supports an empty allowlist', async () => {
            const { registry } = setup();
            const scope = registry.scope([]);

            expect(scope.definitions).toEqual([]);
            await expect(
                scope.execute('get_squad_analysis', {}),
            ).rejects.toMatchObject({ code: 'not_permitted' });
        });
    });
});
