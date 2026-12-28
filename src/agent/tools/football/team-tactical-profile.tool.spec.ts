import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    TEAM_TACTICAL_METRIC_IDS,
    TEAM_TACTICAL_METRICS,
} from '../../../football/tactics/team-tactical-metrics.js';
import { TEAM_METRIC_ID_NOTE } from './football-tool-format.js';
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
    const service = new TeamTacticalService({
        loadEvidence,
    } as unknown as TeamTacticalRepository);
    const tool = new TeamTacticalProfileTool(service);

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

    it('documents how result paths map to canonical metric ids', async () => {
        expect(tool.definition.description).toContain(TEAM_METRIC_ID_NOTE);

        const { metrics } = await tool.execute({
            clubId: 'c_1',
            season: SEASON,
        });

        expect(
            Object.entries(metrics)
                .flatMap(([category, group]) =>
                    Object.keys(group).map((key) => `${category}.${key}`),
                )
                .toSorted(),
        ).toEqual([...TEAM_TACTICAL_METRIC_IDS].toSorted());
    });

    it('dispatches to the tactical service', async () => {
        await tool.execute({ clubId: 'c_1', season: SEASON });

        expect(loadEvidence).toHaveBeenCalledWith({
            clubId: 'c_1',
            season: SEASON,
            leagueId: null,
        });
    });

    it('retains the unrounded service result, querying once', async () => {
        const input = { clubId: 'c_1', season: SEASON };
        const { result, evidence: retained } =
            await tool.executeWithEvidence(input);
        const original = retained!.value;

        expect(loadEvidence).toHaveBeenCalledTimes(1);
        expect(original).toEqual(await service.analyseTeamTactics(input));
        expect(original.metrics.territory.possessionPct).toMatchObject({
            value: 54.3333333,
            coverage: { matchesWithData: 2 },
        });
        expect(result.metrics.territory.possessionPct).toEqual({
            value: 54.333,
        });
    });

    it('returns compact metrics, keeping values, coverage and limitations', async () => {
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
        // The method is stated once per metric in the description, not in
        // every result; the shape still identifies it.
        expect(result.metrics.passing.passes).toEqual({
            total: 1001,
            perMatch: 500.5,
        });
        expect(result.metrics.territory.possessionPct).toEqual({
            value: 54.333,
        });
        expect(result.metrics.defending.ppda).toMatchObject({
            meanOfMatchValues: { matchesWithData: 2 },
        });
        expect(JSON.stringify(result.metrics)).not.toContain('method');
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
        expect(result).not.toHaveProperty('aggregationMethods');
        expect(result).not.toHaveProperty('format');
        expect(result.standingLimitations).toEqual([
            'ingested_matches_not_full_season',
            'no_tactical_labels',
            'provider_metric_definitions',
            'match_level_averages_not_season_ratios',
        ]);
        expect(result.limitations.map((l) => l.code)).toEqual([
            'matches_without_advanced_statistics',
            'partial_metric_coverage',
        ]);
        // The partial coverage message points at coverage.partialMetrics
        // instead of repeating it.
        expect(result.limitations[1].message).toContain(
            'coverage.partialMetrics',
        );
    });

    it('describes every metric\'s method and every aggregation method once', () => {
        const { description } = tool.definition;

        expect(description).toContain('possessionPct (mean_of_match_values)');
        expect(description).toContain('passes (sum)');
        expect(description).toMatch(
            /mean_of_match_values: .*not a season-level ratio/,
        );
        expect(description).toMatch(/pooled_ratio: /);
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
