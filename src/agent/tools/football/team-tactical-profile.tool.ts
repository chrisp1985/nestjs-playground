import { Injectable } from '@nestjs/common';
import type Anthropic from '@anthropic-ai/sdk';
import {
    AGGREGATION_METHOD_DESCRIPTIONS,
    TEAM_TACTICAL_METRICS,
} from '../../../football/tactics/team-tactical-metrics.js';
import type {
    MeanOfMatchValuesStatistic,
    PooledRatioStatistic,
    SumStatistic,
    TeamResults,
    TeamResultSummary,
    TeamTacticalCoverage,
    TeamTacticalLimitation,
    TeamTacticalMetrics,
    TeamTacticalProfile,
    TeamTacticalScope,
    WeightedMeanStatistic,
} from '../../../football/tactics/team-tactical.dto.js';
import {
    InvalidTeamTacticalQueryError,
    STANDING_LIMITATIONS,
    TeamTacticalService,
} from '../../../football/tactics/team-tactical.service.js';
import { AgentToolError } from '../../types/agent-tool-error.js';
import type {
    AgentTool,
    AgentToolOutput,
} from '../../types/agent-tool.type.js';
import { PrivateToolEvidence } from '../../types/private-tool-evidence.js';
import {
    isoDate,
    round,
    splitLimitations,
    STANDING_LIMITATIONS_NOTE,
    TEAM_METRIC_ID_NOTE,
} from './football-tool-format.js';
import {
    idSchema,
    quoteId,
    readIdArguments,
    SEASON_DESCRIPTION,
} from './football-tool-input.js';
import { FOOTBALL_TOOL_NAMES } from './football-tool-names.js';

type TeamStatistic =
    | SumStatistic
    | WeightedMeanStatistic
    | MeanOfMatchValuesStatistic
    | PooledRatioStatistic;

/*
 * The agent-facing projection of the team tactical profile. Each metric's
 * aggregation method is stated once, in the tool description's catalogue,
 * instead of in every metric of every result; the shape of a metric also
 * identifies its method.
 */

export type CompactTeamMetric =
    /** sum */
    | { total: number | null; perMatch: number | null }
    /** weighted_mean */
    | { value: number | null; weightTotal: number | null }
    /** mean_of_match_values */
    | { value: number | null }
    /** pooled_ratio */
    | {
          value: number | null;
          numeratorTotal: number | null;
          denominatorTotal: number | null;
          meanOfMatchValues: { value: number | null; matchesWithData: number };
      };

export interface TeamTacticalToolResult {
    club: { clubId: string; name: string };
    scope: TeamTacticalScope;
    matches: {
        ingested: number;
        earliestDate: string | null;
        latestDate: string | null;
        leagueIds: string[];
    };
    results: TeamResults;
    formations: {
        matchesWithFormation: number;
        matchesWithoutFormation: number;
        frequencies: { formation: string; matches: number; proportion: number }[];
    };
    metrics: Record<string, Record<string, CompactTeamMetric>>;
    coverage: TeamTacticalCoverage;
    limitations: TeamTacticalLimitation[];
    standingLimitations: string[];
}

/** Category: metric (method), from the tactical metric catalogue. */
const TACTICAL_METRIC_CATALOGUE = Object.entries(TEAM_TACTICAL_METRICS)
    .map(
        ([category, metrics]) =>
            `${category}: ${Object.entries(metrics)
                .map(([key, metric]) => `${key} (${metric.method})`)
                .join(', ')}`,
    )
    .join('; ');

/** Method: explanation, from the tactical metric catalogue. */
const AGGREGATION_METHODS_NOTE = Object.entries(AGGREGATION_METHOD_DESCRIPTIONS)
    .map(([method, description]) => `${method}: ${description}`)
    .join(' ');

const TACTICAL_COVERAGE_NOTE =
    'Every metric is based on coverage.matchesWithAdvancedStatistics ' +
    'matches unless it is listed in coverage.partialMetrics with its own ' +
    'matchesWithData.';

@Injectable()
export class TeamTacticalProfileTool implements AgentTool {
    constructor(private readonly tacticalService: TeamTacticalService) {}

    readonly definition: Anthropic.Tool = {
        name: FOOTBALL_TOOL_NAMES.teamTacticalProfile,
        description:
            'Evidence about how a club has played in its locally ingested ' +
            'matches for a season: results (overall, home, away), formations ' +
            'used, and aggregated advanced team metrics, each with its ' +
            'aggregation method and data coverage. Use it to understand a ' +
            'club\'s playing context (e.g. possession, pressing, build-up, ' +
            'territory) when assessing what kind of player would fit. ' +
            'Reports evidence only: no style label, tactical identity or ' +
            'recruitment need is inferred, and the ingested matches need not ' +
            'be the whole season. Metrics by category, with method: ' +
            `${TACTICAL_METRIC_CATALOGUE}. Units: counts are events; ` +
            'sum metrics give total and perMatch (over the matches reporting ' +
            'them); passAccuracy and possessionPct are percentages (0-100); ' +
            'ppda is opponent passes per defensive action; ' +
            'ballRecoveryTime and sequenceTime are seconds; xag is expected ' +
            'assisted goals; fieldTilt, avgActionX, avgDefensiveActionX and ' +
            'directSpeed use the data provider\'s own definitions and scales. ' +
            'Each metric is reported without its method, which is given ' +
            'above; its fields follow from the method: sum {total, ' +
            'perMatch}, weighted_mean {value, weightTotal}, ' +
            'mean_of_match_values {value}, pooled_ratio {value, ' +
            'numeratorTotal, denominatorTotal, meanOfMatchValues}. ' +
            `${TEAM_METRIC_ID_NOTE} Methods: ` +
            `${AGGREGATION_METHODS_NOTE} Null means not reported (not ` +
            'zero); derived decimals are rounded to 3 places; dates are UTC ' +
            `kick-off dates. ${TACTICAL_COVERAGE_NOTE} ` +
            'Use it for the club context, then the squad and candidate ' +
            `tools for players. ${STANDING_LIMITATIONS_NOTE} ` +
            'Fails with not_found for an unknown ' +
            'clubId; a known club without ingested matches in scope returns ' +
            'an empty profile with a no_ingested_matches limitation.',
        input_schema: {
            type: 'object',
            properties: {
                clubId: idSchema('Club identifier from the ingested data.'),
                season: idSchema(SEASON_DESCRIPTION),
                leagueId: idSchema(
                    'Optional league identifier; omit for every league the club played in during the season.',
                ),
            },
            required: ['clubId', 'season'],
            additionalProperties: false,
        },
    };

    async execute(input: unknown): Promise<TeamTacticalToolResult> {
        return (await this.executeWithEvidence(input)).result;
    }

    async executeWithEvidence(
        input: unknown,
    ): Promise<AgentToolOutput<TeamTacticalToolResult, TeamTacticalProfile>> {
        const args = readIdArguments(
            input,
            ['clubId', 'season'],
            ['leagueId'],
        );

        let profile: TeamTacticalProfile | null;

        try {
            profile = await this.tacticalService.analyseTeamTactics(args);
        } catch (error) {
            if (error instanceof InvalidTeamTacticalQueryError) {
                throw new AgentToolError('invalid_input', error.reason);
            }

            throw error;
        }

        if (!profile) {
            throw new AgentToolError(
                'not_found',
                `No club with clubId ${quoteId(args.clubId)} exists in the ingested data`,
            );
        }

        return {
            result: formatTeamTacticalProfile(profile),
            evidence: new PrivateToolEvidence(profile),
        };
    }
}

export function formatTeamTacticalProfile(
    profile: TeamTacticalProfile,
): TeamTacticalToolResult {
    return {
        club: { clubId: profile.club.clubId, name: profile.club.name },
        scope: profile.scope,
        matches: {
            ingested: profile.matches.ingested,
            earliestDate: isoDate(profile.matches.earliestKickoffAt),
            latestDate: isoDate(profile.matches.latestKickoffAt),
            leagueIds: profile.matches.leagueIds,
        },
        results: {
            overall: compactResults(profile.results.overall),
            home: compactResults(profile.results.home),
            away: compactResults(profile.results.away),
        },
        formations: {
            ...profile.formations,
            frequencies: profile.formations.frequencies.map((frequency) => ({
                ...frequency,
                proportion: round(frequency.proportion)!,
            })),
        },
        metrics: compactMetrics(profile.metrics),
        coverage: profile.coverage,
        ...splitLimitations(
            profile.limitations.map(shortenLimitation),
            STANDING_LIMITATIONS,
        ),
    };
}

/**
 * partial_metric_coverage repeats coverage.partialMetrics in prose; the
 * result refers to it instead.
 */
function shortenLimitation(
    limitation: TeamTacticalLimitation,
): TeamTacticalLimitation {
    return limitation.code === 'partial_metric_coverage'
        ? {
              ...limitation,
              message:
                  'Some metrics are missing from some matches with advanced statistics (see coverage.partialMetrics); their totals and averages cover only the matches that report them.',
          }
        : limitation;
}

function compactResults(summary: TeamResultSummary): TeamResultSummary {
    return {
        ...summary,
        goalsScoredPerMatch: round(summary.goalsScoredPerMatch),
        goalsConcededPerMatch: round(summary.goalsConcededPerMatch),
    };
}

/**
 * Drops the per-metric coverage, which is recoverable from
 * coverage.partialMetrics, the provider field paths and the method, which
 * the tool description gives per metric.
 */
function compactMetrics(
    metrics: TeamTacticalMetrics,
): TeamTacticalToolResult['metrics'] {
    return Object.fromEntries(
        Object.entries(metrics).map(([category, group]) => [
            category,
            Object.fromEntries(
                Object.entries(group as Record<string, TeamStatistic>).map(
                    ([key, statistic]) => [key, compactMetric(statistic)],
                ),
            ),
        ]),
    );
}

function compactMetric(statistic: TeamStatistic): CompactTeamMetric {
    switch (statistic.method) {
        case 'sum':
            return {
                total: round(statistic.total),
                perMatch: round(statistic.perMatch),
            };
        case 'weighted_mean':
            return {
                value: round(statistic.value),
                weightTotal: round(statistic.weightTotal),
            };
        case 'mean_of_match_values':
            return {
                value: round(statistic.value),
            };
        case 'pooled_ratio':
            return {
                value: round(statistic.value),
                numeratorTotal: round(statistic.numeratorTotal),
                denominatorTotal: round(statistic.denominatorTotal),
                meanOfMatchValues: {
                    value: round(statistic.meanOfMatchValues.value),
                    matchesWithData:
                        statistic.meanOfMatchValues.coverage.matchesWithData,
                },
            };
    }
}
