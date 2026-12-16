import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TEAM_TACTICAL_METRICS } from '../../../football/tactics/team-tactical-metrics.js';
import {
    decodeTeamMetricsRow,
    type TeamMatchRow,
} from '../../../football/tactics/team-tactical.query.js';
import type {
    TeamTacticalEvidence,
    TeamTacticalRepository,
} from '../../../football/tactics/team-tactical.repository.js';
import { TeamTacticalService } from '../../../football/tactics/team-tactical.service.js';
import { AgentToolError } from '../../types/agent-tool-error.js';
import { TeamTacticalProfileTool } from './team-tactical-profile.tool.js';

const SEASON = '2026/2027';
const day = (n: number) => new Date(Date.UTC(2026, 7, n, 15));

function match(n: number, overrides: Partial<TeamMatchRow> = {}): TeamMatchRow {
    return {
        matchId: `m_${n}`,
        leagueId: 'l_1',
        kickoffAt: day(n),
        status: 'finished',
        isHome: n % 2 === 1,
        goalsFor: 2,
        goalsAgainst: 1,
        hasTeamStatistics: true,
        formation: '4-3-3',
        hasAdvancedStatistics: true,
        ...overrides,
    };
}

function evidence(): TeamTacticalEvidence {
    const matches = [match(1), match(2), match(3, { hasAdvancedStatistics: false })];
    const row: Record<string, unknown> = {};

    for (const [category, definitions] of Object.entries(TEAM_TACTICAL_METRICS)) {
        for (const key of Object.keys(definitions)) {
            row[`${category}.${key}:matches`] = 2;
            row[`${category}.${key}:meanMatches`] = 2;
        }
    }

    Object.assign(row, {
        'passing.passes:total': 1001,
        'passing.passes:perMatch': 500.5,
        'territory.possessionPct:value': 54.3333333,
        'creation.xag:matches': 1,
    });

    return {
        club: { clubId: 'c_1', name: 'Club One', imageUrl: null },
        matches,
        metrics: decodeTeamMetricsRow(row, {
            clubMatches: 3,
            matchesWithAdvancedStatistics: 2,
        }),
    };
}

describe('TeamTacticalProfileTool', () => {
    const loadEvidence = vi.fn<TeamTacticalRepository['loadEvidence']>();
    const tool = new TeamTacticalProfileTool(
        new TeamTacticalService({
            loadEvidence,
        } as unknown as TeamTacticalRepository),
    );

    beforeEach(() => {
        vi.resetAllMocks();
        loadEvidence.mockResolvedValue(evidence());
    });

    it('defines a strict schema describing every catalogued metric', () => {
        expect(tool.definition.name).toBe('get_team_tactical_profile');
        expect(tool.definition.input_schema).toMatchObject({
            required: ['clubId', 'season'],
            additionalProperties: false,
        });
        for (const [category, metrics] of Object.entries(TEAM_TACTICAL_METRICS)) {
            for (const [key, metric] of Object.entries(metrics)) {
                expect(tool.definition.description).toContain(
                    `${key} (${metric.method})`,
                );
            }
            expect(tool.definition.description).toContain(`${category}:`);
        }
    });

    it('dispatches to the tactical service', async () => {
        await tool.execute({ clubId: 'c_1', season: SEASON });

        expect(loadEvidence).toHaveBeenCalledWith({
            clubId: 'c_1',
            season: SEASON,
            leagueId: null,
        });
    });

    it('returns compact metrics, keeping methods, coverage and limitations', async () => {
        const result = await tool.execute({ clubId: 'c_1', season: SEASON });

        expect(JSON.parse(JSON.stringify(result))).toEqual(result);
        expect(result.matches).toEqual({
            ingested: 3,
            earliestDate: '2026-08-01',
            latestDate: '2026-08-03',
            leagueIds: ['l_1'],
        });
        expect(result.results.overall).toMatchObject({
            wins: 3,
            goalsScoredPerMatch: 2,
        });
        expect(result.metrics.passing.passes).toEqual({
            method: 'sum',
            total: 1001,
            perMatch: 500.5,
        });
        expect(result.metrics.territory.possessionPct).toEqual({
            method: 'mean_of_match_values',
            value: 54.333,
        });
        expect(result.metrics.defending.ppda).toMatchObject({
            method: 'pooled_ratio',
            meanOfMatchValues: { matchesWithData: 2 },
        });
        // Provider field paths are not exposed.
        expect(JSON.stringify(result.metrics)).not.toContain('source');
        // Per-metric coverage is recoverable from partialMetrics.
        expect(result.coverage).toMatchObject({
            ingestedMatches: 3,
            matchesWithAdvancedStatistics: 2,
            partialMetrics: [
                {
                    metric: 'creation.xag',
                    matchesWithData: 1,
                    matchesWithAdvancedStatistics: 2,
                },
            ],
        });
        expect(result.aggregationMethods.mean_of_match_values).toMatch(
            /not a season-level ratio/,
        );
        expect(result.limitations.map((l) => l.code)).toEqual(
            expect.arrayContaining([
                'no_tactical_labels',
                'matches_without_advanced_statistics',
                'partial_metric_coverage',
            ]),
        );
    });

    it('reports an unknown club as not_found', async () => {
        loadEvidence.mockResolvedValue(null);

        await expect(
            tool.execute({ clubId: 'c_missing', season: SEASON }),
        ).rejects.toMatchObject({ code: 'not_found' });
    });

    it.each([
        [undefined],
        [{ clubId: 'c_1' }],
        [{ clubId: 'c_1', season: SEASON, metrics: ['ppda'] }],
        [{ clubId: 'c_1', season: 2026 }],
    ])('rejects malformed arguments %o', async (input) => {
        await expect(tool.execute(input)).rejects.toMatchObject({
            code: 'invalid_input',
        });
        expect(loadEvidence).not.toHaveBeenCalled();
    });

    it('propagates service failures as internal errors', async () => {
        loadEvidence.mockRejectedValue(new Error('timeout'));

        const error = await tool
            .execute({ clubId: 'c_1', season: SEASON })
            .catch((caught: unknown) => caught);

        expect(error).not.toBeInstanceOf(AgentToolError);
    });
});
